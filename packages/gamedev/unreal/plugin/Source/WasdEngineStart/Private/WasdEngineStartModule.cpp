#include "CoreGlobals.h"
#include "HAL/PlatformOutputDevices.h"
#include "Misc/CommandLine.h"
#include "Misc/ConfigCacheIni.h"
#include "Misc/CoreDelegates.h"
#include "Misc/Parse.h"
#include "Modules/ModuleManager.h"

namespace
{
	/**
	 * Keep a crash from Unreal's crash reporter, which would send it to Epic Games without a question and, on a Mac, show up
	 * in the Dock. The log tells the app about the crash. The user's own setting for Unreal Editor decides, and this changes
	 * it in the memory of the crashed process alone and not before the crash: the process also starts the cache server that
	 * it shares with the user's editor by that setting, and would restart the server for another value.
	 */
	void SkipCrashReporter()
	{
		if (FConfigFile* Settings = GConfig == nullptr ? nullptr : GConfig->Find(GEditorSettingsIni))
		{
			Settings->NoSave = true;
			Settings->SetBool(TEXT("/Script/UnrealEd.CrashReportsPrivacySettings"), TEXT("bSendUnattendedBugReports"), false);
		}
	}
}

/**
 * Prepares a WASD Engine session or its isolated MetaHuman sign-in process before the project's own code runs in it.
 * Any other start of Unreal leaves this module idle.
 */
class FWasdEngineStartModule final : public IModuleInterface
{
public:
	virtual void StartupModule() override
	{
		int32 Port = 0;
		if (!FParse::Value(FCommandLine::Get(), TEXT("-WasdPort="), Port) && !FParse::Param(FCommandLine::Get(), TEXT("WasdMetaHumanSignIn")))
		{
			return;
		}
		// After a crash, the usual error device shows the mouse cursor until it is visible, which on a Mac never ends while
		// another program hides it, and on Windows copies the error to the clipboard.
		GError = FPlatformOutputDevices::GetError();
		FCoreDelegates::OnHandleSystemError.AddStatic(&SkipCrashReporter);
		// Unreal would also report a check that failed (ensure), after which the process goes on.
		FCommandLine::Append(TEXT(" -nocrashreports"));
		// On Windows, a process that Unreal starts beside this one would also report that it ended without a goodbye, as when
		// the app had to end it.
		FCrashOverrideParameters Monitor;
		Monitor.bSetCrashReportClientMessageText = false;
		Monitor.SendUnattendedBugReports = false;
		FCoreDelegates::CrashOverrideParamsChanged.Broadcast(Monitor);
	}
};

IMPLEMENT_MODULE(FWasdEngineStartModule, WasdEngineStart)
