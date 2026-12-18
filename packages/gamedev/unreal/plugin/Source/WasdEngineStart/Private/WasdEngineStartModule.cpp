#include "CoreGlobals.h"
#include "HAL/PlatformOutputDevices.h"
#include "Misc/CommandLine.h"
#include "Misc/Parse.h"
#include "Modules/ModuleManager.h"

/**
 * Prepares a process that the WASD Engine app started, which `-WasdPort=` says, before the project's own code runs in it.
 * Any other start of Unreal leaves this module idle.
 */
class FWasdEngineStartModule final : public IModuleInterface
{
public:
	virtual void StartupModule() override
	{
		int32 Port = 0;
		if (!FParse::Value(FCommandLine::Get(), TEXT("-WasdPort="), Port))
		{
			return;
		}
		// After a crash, the usual error device shows the mouse cursor until it is visible, which on a Mac never ends while
		// another program hides it, and on Windows copies the error to the clipboard.
		GError = FPlatformOutputDevices::GetError();
	}
};

IMPLEMENT_MODULE(FWasdEngineStartModule, WasdEngineStart)
