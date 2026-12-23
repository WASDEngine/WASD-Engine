#include "WasdHarness.h"

#include "Engine/Engine.h"
#include "Engine/LocalPlayer.h"
#include "Engine/World.h"
#include "HAL/PlatformMisc.h"
#include "HAL/PlatformProcess.h"
#include "HAL/PlatformTime.h"
#include "Misc/App.h"
#include "Misc/CommandLine.h"
#include "Misc/CoreDelegates.h"
#include "Misc/EngineVersion.h"
#include "Misc/OutputDeviceRedirector.h"
#include "Misc/Parse.h"
#include "Misc/Paths.h"
#include "Misc/ScopeLock.h"
#include "Misc/StringOutputDevice.h"
#include "Templates/UnrealTemplate.h"
#include "UObject/UObjectGlobals.h"
#if PLATFORM_WINDOWS
#include "Windows/WindowsHWrapper.h"
#endif
#include <cstdlib>
#include <thread>

DEFINE_LOG_CATEGORY_STATIC(LogWasdEngine, Log, All);

namespace
{
	constexpr int32 ProtocolVersion = 3;
	/** A main loop that is silent for longer is reported as busy. */
	constexpr double BusySeconds = 1.0;
	/** How long an orderly exit may take before the process ends at once. */
	constexpr double QuitSeconds = 20.0;
	/** Most lines of what a request printed that its answer holds: the first ones. */
	constexpr int32 MaxPrintedLines = 400;
	/** Most characters of each of those lines, and of an error that an answer names. */
	constexpr int32 MaxLineChars = 16384;

	TArray<FString> ProjectLogCategories()
	{
		FString List;
		TArray<FString> Categories;
		FParse::Value(FCommandLine::Get(), TEXT("-WasdLogs="), List, false);
		List.ParseIntoArray(Categories, TEXT(","));
		return Categories;
	}
}

FWasdHarness::~FWasdHarness()
{
	FCoreDelegates::OnEndFrame.Remove(FrameHandle);
	FCoreDelegates::OnEnginePreExit.Remove(ExitHandle);
	FCoreUObjectDelegates::PreLoadMap.Remove(MapHandle);
	if (Logs.IsValid())
	{
		GLog->RemoveOutputDevice(Logs.Get());
	}
	SayGoodbye();
	Connection.Close();
}

bool FWasdHarness::Start(const int32 Port, const FString& InToken)
{
	Token = InToken;
	Logs = MakeUnique<FWasdLogs>(ProjectLogCategories());
	LastFrame = FPlatformTime::Seconds();
	if (!Connection.Open(Port, [this] { if (bSaidHello) { SendBusy(); } }))
	{
		return false;
	}
	GLog->AddOutputDevice(Logs.Get());
	FrameHandle = FCoreDelegates::OnEndFrame.AddRaw(this, &FWasdHarness::TickFrame);
	ExitHandle = FCoreDelegates::OnEnginePreExit.AddRaw(this, &FWasdHarness::SayGoodbye);
	// The first map loads before the first frame, and its actors begin to play while it does.
	MapHandle = FCoreUObjectDelegates::PreLoadMap.AddLambda([this](const FString&) { Logs->ProjectRuns(); });
	return true;
}

void FWasdHarness::SayHello()
{
	const TSharedRef<FJsonObject> Hello = MakeShared<FJsonObject>();
	Hello->SetStringField(TEXT("type"), TEXT("hello"));
	Hello->SetNumberField(TEXT("protocol"), ProtocolVersion);
	Hello->SetStringField(TEXT("token"), Token);
	Hello->SetNumberField(TEXT("pid"), FPlatformProcess::GetCurrentProcessId());
	Hello->SetStringField(TEXT("godot"), FString::Printf(TEXT("Unreal Engine %s"), *FEngineVersion::Current().ToString(EVersionComponent::Patch)));
	Hello->SetStringField(TEXT("project"), FApp::GetProjectName());
	// Two projects may have the same name.
	if (FPaths::IsProjectFilePathSet())
	{
		Hello->SetStringField(TEXT("projectFile"), FPaths::ConvertRelativePathToFull(FPaths::GetProjectFilePath()));
	}
	Describe(*Hello);
	Connection.Send(Hello);
	bSaidHello = true;
}

void FWasdHarness::TickFrame()
{
	// A request that runs whole frames of Unreal must not start the next request within itself.
	if (bInFrame)
	{
		return;
	}
	const TGuardValue<bool> Guard(bInFrame, true);
	const double Now = FPlatformTime::Seconds();
	const double Busy = Now - LastFrame - BusySeconds;
	{
		FScopeLock Scope(&FrameLock);
		LastFrame = Now;
		LastFrameNumber = GFrameCounter;
	}
	Logs->ProjectRuns();
	if (Connection.IsLost() && !bQuitting)
	{
		UE_LOG(LogWasdEngine, Display, TEXT("WASD Engine closed the connection; quitting."));
		bSaidGoodbye = true;
		Quit();
	}
	if (!bSaidHello)
	{
		if (bQuitting || !GetReady())
		{
			return;
		}
		// Getting ready may have taken long, which no sign of life needs to excuse any more.
		LastFrame = FPlatformTime::Seconds();
		SayHello();
	}
	// What the last frame and the other threads logged since.
	SendLogs();
	// Before the requests that arrive now, which have spent no time yet.
	if (Busy > 0)
	{
		Spare(Busy);
	}
	while (const TSharedPtr<FJsonObject> Message = Connection.Receive())
	{
		Dispatch(Message.ToSharedRef());
	}
	Tick(Now);
}

void FWasdHarness::Dispatch(const TSharedRef<FJsonObject>& Message)
{
	FString Type;
	int64 Id = 0;
	Message->TryGetStringField(TEXT("type"), Type);
	Message->TryGetNumberField(TEXT("id"), Id);
	if (Type == TEXT("quit"))
	{
		bHostQuit = true;
		Quit();
	}
	else if (Type == TEXT("eval"))
	{
		Evaluate(Id, *Message);
	}
	else if (!Handle(Type, Id, Message))
	{
		Refuse(Id, FString::Printf(TEXT("WASD Engine does not support %s for Unreal games"), *Type));
	}
}

void FWasdHarness::Evaluate(const int64 Id, const FJsonObject& Message)
{
	const TSharedRef<FJsonObject> Value = MakeShared<FJsonObject>();
	TArray<TSharedPtr<FJsonValue>> Lines;
	int32 Dropped = 0;
	// The answer holds the first lines that the request printed, and droppedOutput how many others it printed: those past
	// the limit here, and those that a list of them left out already.
	const auto Print = [&Lines, &Dropped](const TArray<FString>& Output, const int32 LeftOut)
	{
		for (const FString& Line : Output)
		{
			if (Lines.Num() < MaxPrintedLines)
			{
				Lines.Add(MakeShared<FJsonValueString>(Line.Left(MaxLineChars)));
			}
			else
			{
				++Dropped;
			}
		}
		Dropped += LeftOut;
	};
	FString Source;
	const TCHAR* Less = nullptr;
	UWorld* World = FindWorld();
	Value->SetField(TEXT("value"), MakeShared<FJsonValueNull>());
	if (Message.TryGetStringField(TEXT("code"), Source))
	{
		bool bLevelChanges = true;
		Message.TryGetBoolField(TEXT("levelChanges"), bLevelChanges);
		const FWasdPythonResult Result = RunCode(Source, World, bLevelChanges);
		Print(Result.Output, Result.DroppedOutput);
		if (Result.Value.IsValid())
		{
			Value->SetField(TEXT("value"), Result.Value);
		}
		if (!Result.Error.IsEmpty())
		{
			Value->SetStringField(TEXT("error"), Result.Error.Left(MaxLineChars));
		}
		Less = TEXT("The code ran: end it with a smaller value, such as a part or the length of it, and print less.");
	}
	else if (Message.TryGetStringField(TEXT("expression"), Source))
	{
		FStringOutputDevice Printed;
		Printed.SetAutoEmitLineTerminator(true);
		Logs->BeginCapture();
		// The player passes a command on to the viewport, the game instance, and the engine, and then to the functions that
		// Blueprints and C++ mark Exec: the controller's, the pawn's, the HUD's, the game mode's, and the cheat manager's.
		ULocalPlayer* Player = World == nullptr || !World->IsGameWorld() ? nullptr : GEngine->GetFirstGamePlayer(World);
		const bool bAnswered = Player != nullptr ? Player->Exec(World, *Source, Printed) : GEngine->Exec(World, *Source, Printed);
		TArray<FString> Output;
		Printed.ParseIntoArrayLines(Output);
		int32 Logged = 0;
		Output.Append(Logs->EndCapture(Logged));
		Print(Output, Logged);
		if (!bAnswered)
		{
			Value->SetStringField(TEXT("error"), FString::Printf(TEXT("Unreal knows no console command %s"), *Source));
		}
	}
	Value->SetArrayField(TEXT("output"), Lines);
	if (Dropped > 0)
	{
		Value->SetNumberField(TEXT("droppedOutput"), Dropped);
	}
	const TSharedRef<FJsonObject> Fields = MakeShared<FJsonObject>();
	Fields->SetObjectField(TEXT("value"), Value);
	Fields->SetStringField(TEXT("valueType"), TEXT("result"));
	Answer(Id, Fields, Less);
}

void FWasdHarness::Answer(const int64 Id, const TSharedRef<FJsonObject>& Fields, const TCHAR* Less)
{
	// What the request logged belongs to its answer.
	SendLogs();
	Fields->SetStringField(TEXT("type"), TEXT("result"));
	Fields->SetNumberField(TEXT("id"), Id);
	Fields->SetBoolField(TEXT("ok"), true);
	// The app would close the connection for a larger message, which therefore did not go out.
	if (const int64 Bytes = Connection.Send(Fields); Bytes > FWasdConnection::MaxMessageBytes)
	{
		Refuse(Id, TooLarge(TEXT("The answer"), Bytes - 1, Less));
	}
}

void FWasdHarness::Refuse(const int64 Id, const FString& Message)
{
	SendLogs();
	const TSharedRef<FJsonObject> Fields = MakeShared<FJsonObject>();
	Fields->SetStringField(TEXT("type"), TEXT("result"));
	Fields->SetNumberField(TEXT("id"), Id);
	Fields->SetBoolField(TEXT("ok"), false);
	Fields->SetStringField(TEXT("error"), Message.Left(MaxLineChars));
	Connection.Send(Fields);
}

FString FWasdHarness::TooLarge(const FString& What, const int64 Bytes, const TCHAR* Less)
{
	// Both numbers leave out the byte of the message's kind, as the Godot runner's harness counts them.
	FString Text = FString::Printf(TEXT("%s takes %lld bytes, more than the %lld bytes that a message to WASD Engine may hold."), *What, Bytes, FWasdConnection::MaxMessageBytes - 1);
	if (Less != nullptr)
	{
		Text.Appendf(TEXT(" %s"), Less);
	}
	return Text;
}

void FWasdHarness::Quit()
{
	if (bQuitting)
	{
		return;
	}
	bQuitting = true;
	SayGoodbye();
	// The main loop ends with this frame, before the exit that this bounds, which may stall.
	std::thread([]
	{
		FPlatformProcess::SleepNoStats(static_cast<float>(QuitSeconds));
		const uint8 Code = GIsCriticalError ? 3 : 0;
#if PLATFORM_WINDOWS
		::TerminateProcess(::GetCurrentProcess(), Code);
#else
		_Exit(Code);
#endif
	}).detach();
	FPlatformMisc::RequestExit(false, TEXT("WasdEngine"));
}

void FWasdHarness::SayGoodbye()
{
	if (bSaidGoodbye || !bSaidHello)
	{
		return;
	}
	bSaidGoodbye = true;
	SendLogs();
	const TSharedRef<FJsonObject> Exit = MakeShared<FJsonObject>();
	Exit->SetStringField(TEXT("type"), TEXT("exit"));
	Exit->SetStringField(TEXT("cause"), bHostQuit ? TEXT("host") : TEXT("game"));
	Connection.Send(Exit);
}

void FWasdHarness::SendLogs()
{
	const TArray<TSharedPtr<FJsonValue>> Entries = Logs->Take();
	SendLogs(Entries);
}

void FWasdHarness::SendLogs(const TConstArrayView<TSharedPtr<FJsonValue>> Entries)
{
	if (Entries.IsEmpty())
	{
		return;
	}
	const TSharedRef<FJsonObject> Message = MakeShared<FJsonObject>();
	Message->SetStringField(TEXT("type"), TEXT("logs"));
	Message->SetArrayField(TEXT("entries"), TArray<TSharedPtr<FJsonValue>>(Entries));
	// One entry fits, since the log keeps 16,384 characters of each.
	if (Connection.Send(Message) > FWasdConnection::MaxMessageBytes && Entries.Num() > 1)
	{
		const int32 Half = Entries.Num() / 2;
		SendLogs(Entries.Left(Half));
		SendLogs(Entries.RightChop(Half));
	}
}

void FWasdHarness::SendBusy()
{
	FScopeLock Scope(&FrameLock);
	const double Now = FPlatformTime::Seconds();
	const double Silent = Now - LastFrame;
	if (Silent < BusySeconds || Now - LastBusy < BusySeconds)
	{
		return;
	}
	LastBusy = Now;
	const TSharedRef<FJsonObject> Message = MakeShared<FJsonObject>();
	Message->SetStringField(TEXT("type"), TEXT("busy"));
	Message->SetNumberField(TEXT("frame"), static_cast<double>(LastFrameNumber.load()));
	Message->SetNumberField(TEXT("ms"), FMath::FloorToDouble(Silent * 1000));
	Connection.Send(Message);
}
