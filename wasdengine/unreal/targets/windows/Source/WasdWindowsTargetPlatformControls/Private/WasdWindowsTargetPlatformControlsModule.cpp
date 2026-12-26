#include "CoreMinimal.h"
#include "Interfaces/ITargetPlatformControlsModule.h"
#include "Interfaces/ITargetPlatformSettingsModule.h"
#include "Modules/ModuleManager.h"
#include "Windows/WindowsPlatformProperties.h"
#include "GenericWindowsTargetPlatformControls.h"

/** Offers the engine's controls of a Windows game, which build its textures and other assets, for each of its settings. */
class FWasdWindowsTargetPlatformControlsModule final : public ITargetPlatformControlsModule
{
public:
	virtual void GetTargetPlatformControls(TArray<ITargetPlatformControls*>& Platforms, FName& SettingsModule) override
	{
		if (ITargetPlatformSettingsModule* Module = FModuleManager::GetModulePtr<ITargetPlatformSettingsModule>(SettingsModule))
		{
			for (ITargetPlatformSettings* Settings : Module->GetTargetPlatformSettings())
			{
				Platforms.Add(new TGenericWindowsTargetPlatformControls<FWindowsPlatformProperties<false, false, false>>(Settings));
			}
		}
	}
};

IMPLEMENT_MODULE(FWasdWindowsTargetPlatformControlsModule, WasdWindowsTargetPlatformControls)
