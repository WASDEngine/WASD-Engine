#include "Containers/Ticker.h"
#include "Engine/GameEngine.h"
#include "Framework/Application/SlateApplication.h"
#include "HAL/IConsoleManager.h"
#include "HAL/PlatformMisc.h"
#include "IImageWrapperModule.h"
#include "Misc/CommandLine.h"
#include "Misc/CoreDelegates.h"
#include "Misc/Parse.h"
#include "Modules/ModuleManager.h"
#include "WasdEditorHarness.h"
#include "WasdGameHarness.h"
#if PLATFORM_WINDOWS
#include "Windows/WindowsHWrapper.h"
#endif

DEFINE_LOG_CATEGORY_STATIC(LogWasdEngineModule, Log, All);

/**
 * Starts a WASD Engine session with its port and token, or loads the separate sign-in module for Settings.
 */
class FWasdEngineModule final : public IModuleInterface
{
public:
	virtual void StartupModule() override
	{
		int32 Port = 0;
		FString Token;
		if (!FParse::Value(FCommandLine::Get(), TEXT("-WasdPort="), Port) || !FParse::Value(FCommandLine::Get(), TEXT("-WasdToken="), Token))
		{
			if (GIsEditor && FParse::Param(FCommandLine::Get(), TEXT("WasdMetaHumanSignIn"))
				&& !FModuleManager::Get().LoadModule(TEXT("WasdMetaHumanSignIn")))
			{
				FPlatformMisc::RequestExit(false, TEXT("WasdMetaHumanSignIn"));
			}
			return;
		}
		RequestFullSpeed();
		// The console command ShowLog would open its window.
		GLogConsole = nullptr;
		// DumpGPU and StopFPSChart would show the folder of what they wrote in Finder or File Explorer.
		for (const TCHAR* Name : { TEXT("r.DumpGPU.Explore"), TEXT("t.FPSChart.OpenFolderOnDump") })
		{
			if (IConsoleVariable* Explore = IConsoleManager::Get().FindConsoleVariable(Name))
			{
				Explore->Set(0, ECVF_SetByCode);
			}
		}
		RefuseLaunches();
		LaunchTicker = FTSTicker::GetCoreTicker().AddTicker(FTickerDelegate::CreateLambda([this](float)
		{
			RefuseLaunches();
			return true;
		}), 1.0f);
		Harness = GIsEditor ? MakeUnique<FWasdEditorHarness>() : MakeGame();
		if (Harness.IsValid() && Harness->Start(Port, Token))
		{
			return;
		}
		UE_LOG(LogWasdEngineModule, Error, TEXT("%s"), Harness.IsValid() ? TEXT("WASD Engine, which started this process, does not answer.") : TEXT("The game has no window that WASD Engine can show."));
		GLog->Flush();
		// Nobody could see or stop this process, and it has nothing to save yet. An orderly exit here would still open the game's map.
		FPlatformMisc::RequestExitWithStatus(true, 1, TEXT("WasdEngine"));
	}

	virtual void ShutdownModule() override
	{
		Harness.Reset();
		if (LaunchTicker.IsValid())
		{
			FTSTicker::RemoveTicker(LaunchTicker);
			LaunchTicker.Reset();
			if (FCoreDelegates::ShouldLaunchUrl.GetHandle() == LaunchHandle)
			{
				FCoreDelegates::ShouldLaunchUrl.Unbind();
			}
		}
	}

private:
	/**
	 * Opening a page or a file hands it to another application, which shows a window: `help` on Windows, the tables of
	 * DumpShaderStats, DumpShaderPipelineStats, and DumpMaterialStats, and code that launches a URL, such as an agent's
	 * Python, which no check of the app sees. Unreal asks FCoreDelegates::ShouldLaunchUrl before it opens one, and the HTTP
	 * module binds that delegate when it starts, also after this module, so this binds it again whenever another binding
	 * took its place.
	 */
	void RefuseLaunches()
	{
		if (FCoreDelegates::ShouldLaunchUrl.IsBound() && FCoreDelegates::ShouldLaunchUrl.GetHandle() == LaunchHandle)
		{
			return;
		}
		FCoreDelegates::ShouldLaunchUrl.BindStatic(&RefuseLaunch);
		LaunchHandle = FCoreDelegates::ShouldLaunchUrl.GetHandle();
	}

	static bool RefuseLaunch(const TCHAR* Url)
	{
		UE_LOG(LogWasdEngineModule, Warning, TEXT("Did not open %s: Unreal runs without a window here."), Url);
		return false;
	}

	/**
	 * Windows gives its full speed and exact timers to programs that the user sees or hears. This process shows no window of
	 * its own, so it asks for them.
	 */
	static void RequestFullSpeed()
	{
#if PLATFORM_WINDOWS
		// Windows 10 knows only the first and refuses a request that names both.
		for (const uint32 Throttling : {uint32{PROCESS_POWER_THROTTLING_EXECUTION_SPEED}, uint32{PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION}})
		{
			PROCESS_POWER_THROTTLING_STATE State = {};
			State.Version = PROCESS_POWER_THROTTLING_CURRENT_VERSION;
			State.ControlMask = Throttling;
			::SetProcessInformation(::GetCurrentProcess(), ProcessPowerThrottling, &State, sizeof(State));
		}
#endif
	}

	static TUniquePtr<FWasdHarness> MakeGame()
	{
		const UGameEngine* Game = Cast<UGameEngine>(GEngine);
		const TSharedPtr<SWindow> Window = Game == nullptr ? nullptr : Game->GameViewportWindow.Pin();
		if (!Window.IsValid() || !FSlateApplication::IsInitialized())
		{
			return nullptr;
		}
		// Pictures are encoded on other threads, which cannot load the module.
		FModuleManager::LoadModuleChecked<IImageWrapperModule>(TEXT("ImageWrapper"));
		TUniquePtr<FWasdGameHarness> Side = MakeUnique<FWasdGameHarness>(Window.ToSharedRef());
		return Side->HasView() ? MoveTemp(Side) : nullptr;
	}

	TUniquePtr<FWasdHarness> Harness;
	/** Binds FCoreDelegates::ShouldLaunchUrl again once another binding took its place. */
	FTSTicker::FDelegateHandle LaunchTicker;
	/** This module's binding of FCoreDelegates::ShouldLaunchUrl. */
	FDelegateHandle LaunchHandle;
};

IMPLEMENT_MODULE(FWasdEngineModule, WasdEngine)
