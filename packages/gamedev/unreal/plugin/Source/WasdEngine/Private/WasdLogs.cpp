#include "WasdLogs.h"

#include "Dom/JsonObject.h"
#include "HAL/PlatformTLS.h"
#include "Misc/CoreDelegates.h"
#include "Misc/ScopeLock.h"

namespace
{
	constexpr int32 MaxEntries = 2000;
	constexpr int32 MaxCaptured = 400;
	constexpr int32 MaxMessageLength = 16384;

	/** Whether a warning is about the engine itself, whatever the project does. */
	bool IsEngineNoise(const FName& Category, const TCHAR* Text)
	{
		static const TSet<FName> Categories = {
			TEXT("LogEditorDataStorageUI"), TEXT("LogGenericPlatformMisc"), TEXT("LogModelContextProtocol"), TEXT("LogTextureGraph"),
		};
		const auto Says = [&Category, Text](const TCHAR* Source, const FStringView Start) {
			return Category == Source && FStringView(Text).StartsWith(Start);
		};
		return Categories.Contains(Category)
			// How long the engine worked, such as "Took 162.68ms to ProcessLoadedPackages"; LogStreaming also says which assets are missing.
			|| Says(TEXT("LogStreaming"), TEXTVIEW("Took "))
			// A Mac says it at every start with sound, and the sound plays.
			|| Says(TEXT("LogAudioMixerAudioUnit"), TEXTVIEW("Error querying Sample Rate"))
			// The Blueprint functions that were running when a check failed, of which there were none.
			|| Says(TEXT("LogOutputDevice"), TEXTVIEW("\n\nScript Stack (0 frames)"));
	}

	/** Whether an error is only the system's last one, which a crash on Windows logs although it need not have to do with it. */
	bool IsSystemError(const FName& Category, const TCHAR* Text)
	{
		return Category == TEXT("LogWindows") && FStringView(Text).StartsWith(TEXTVIEW("Windows GetLastError: "));
	}
}

FWasdLogs::FWasdLogs(const TArray<FString>& ProjectCategories) : Own({ TEXT("LogBlueprintUserMessages"), TEXT("LogTemp") })
{
	for (const FString& Category : ProjectCategories)
	{
		Own.Add(FName(Category));
	}
	EnsureHandle = FCoreDelegates::OnEnsureFailed.AddRaw(this, &FWasdLogs::AddEnsure);
}

FWasdLogs::~FWasdLogs()
{
	FCoreDelegates::OnEnsureFailed.Remove(EnsureHandle);
}

void FWasdLogs::Serialize(const TCHAR* Text, const ELogVerbosity::Type Verbosity, const FName& Category)
{
	const ELogVerbosity::Type Level = static_cast<ELogVerbosity::Type>(Verbosity & ELogVerbosity::VerbosityMask);
	if (Verbosity == ELogVerbosity::SetColor || Level == ELogVerbosity::NoLogging)
	{
		return;
	}
	const uint32 Thread = FPlatformTLS::GetCurrentThreadId();
	const bool bError = Level <= ELogVerbosity::Error && !IsSystemError(Category, Text);
	const bool bWarning = Level == ELogVerbosity::Warning && !IsEngineNoise(Category, Text);
	const bool bOwn = bProjectRuns && Level > ELogVerbosity::Warning && Level <= ELogVerbosity::Log && Own.Contains(Category);
	FScopeLock Scope(&Lock);
	// Of a failed ensure the output has the heading, since AddEnsure adds the rest. A line of the game's own is an entry,
	// which the app shows beside the output, so the output leaves it out.
	if (CapturingThread.IsSet() && CapturingThread.GetValue() == Thread && !Reporting.Contains(Thread) && !bOwn)
	{
		if (Captured.Num() < MaxCaptured)
		{
			Captured.Add(FString(Text).Left(MaxMessageLength));
		}
		else
		{
			++DroppedCaptured;
		}
	}
	if (!bError && !bWarning && !bOwn)
	{
		return;
	}
	const TCHAR* Name = bError ? TEXT("error") : bWarning ? TEXT("warning") : TEXT("stdout");
	// Every line after such a heading is a message. AddEnsure gets the ensure as a whole, and the app reads a crash from the printed log.
	if (const FStringView Line(Text); Line == TEXTVIEW("=== Handled ensure: ===") || Line == TEXTVIEW("=== Critical error: ==="))
	{
		Reporting.Add(Thread, Name);
	}
	if (!Reporting.Contains(Thread))
	{
		Add(Name, FString::Printf(TEXT("%s: %s"), *Category.ToString(), Text));
	}
}

void FWasdLogs::AddEnsure(const ANSICHAR*, const ANSICHAR*, int32, const TCHAR*, const TCHAR* Message)
{
	FScopeLock Scope(&Lock);
	// Without the heading, as when a debugger watches, the log has the ensure as one message already.
	if (const TCHAR* Level = nullptr; Reporting.RemoveAndCopyValue(FPlatformTLS::GetCurrentThreadId(), Level))
	{
		Add(Level, FString(Message).Replace(TEXT("\r\n"), TEXT("\n")).TrimEnd());
	}
}

void FWasdLogs::Add(const TCHAR* Level, const FString& Message)
{
	if (Entries.Num() >= MaxEntries)
	{
		// Keep the newest, as the app does: what a long request or frame logged last tells how it ended. A quarter goes at
		// once, so that a flood of entries moves the others only once per 500 of them.
		Entries.RemoveAt(0, MaxEntries / 4, EAllowShrinking::No);
		DroppedEntries += MaxEntries / 4;
	}
	Entries.Add({ Level, Message.Left(MaxMessageLength) });
}

TArray<TSharedPtr<FJsonValue>> FWasdLogs::Take()
{
	TArray<FEntry> Taken;
	{
		FScopeLock Scope(&Lock);
		Swap(Taken, Entries);
	}
	TArray<TSharedPtr<FJsonValue>> Values;
	Values.Reserve(Taken.Num());
	for (const FEntry& Entry : Taken)
	{
		const TSharedRef<FJsonObject> Object = MakeShared<FJsonObject>();
		Object->SetStringField(TEXT("level"), Entry.Level);
		Object->SetStringField(TEXT("message"), Entry.Message);
		Values.Add(MakeShared<FJsonValueObject>(Object));
	}
	return Values;
}

int32 FWasdLogs::Dropped() const
{
	FScopeLock Scope(&Lock);
	return DroppedEntries;
}

void FWasdLogs::BeginCapture()
{
	FScopeLock Scope(&Lock);
	Captured.Reset();
	DroppedCaptured = 0;
	CapturingThread = FPlatformTLS::GetCurrentThreadId();
}

TArray<FString> FWasdLogs::EndCapture(int32& Dropped)
{
	FScopeLock Scope(&Lock);
	CapturingThread.Reset();
	Dropped = DroppedCaptured;
	return MoveTemp(Captured);
}
