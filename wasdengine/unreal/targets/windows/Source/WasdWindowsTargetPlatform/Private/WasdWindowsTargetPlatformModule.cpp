#include "CoreMinimal.h"
#include "Common/TargetPlatformBase.h"
#include "Interfaces/ITargetPlatformModule.h"
#include "Modules/ModuleManager.h"

/** Joins the settings and the controls of a Windows game into the target platform that the cooker takes. */
class FWasdWindowsTargetPlatformModule final : public ITargetPlatformModule
{
public:
	virtual void GetTargetPlatforms(TArray<ITargetPlatform*>& Platforms) override
	{
	}

	virtual void GetTargetPlatforms(TArray<ITargetPlatform*>& Platforms, TArray<ITargetPlatformSettings*> AllSettings, TArray<ITargetPlatformControls*> AllControls) override
	{
		for (ITargetPlatformControls* Controls : AllControls)
		{
			Platforms.Add(new FTargetPlatformMerged(Controls->GetTargetPlatformSettings(), Controls));
		}
	}
};

IMPLEMENT_MODULE(FWasdWindowsTargetPlatformModule, WasdWindowsTargetPlatform)
