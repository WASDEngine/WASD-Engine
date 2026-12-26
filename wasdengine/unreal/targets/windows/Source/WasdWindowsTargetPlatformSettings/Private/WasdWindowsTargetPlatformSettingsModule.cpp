#include "CoreMinimal.h"
#include "Interfaces/ITargetPlatformSettingsModule.h"
#include "Modules/ModuleManager.h"
#include "Windows/WindowsPlatformProperties.h"
#include "GenericWindowsTargetPlatformSettings.h"

/** The engine's settings of a Windows game, with shaders for DirectX 12 alone, whichever ones the project asks for. */
class FWasdWindowsTargetPlatformSettings final : public TGenericWindowsTargetPlatformSettings<FWindowsPlatformProperties<false, false, false>>
{
public:
	virtual void GetAllPossibleShaderFormats(TArray<FName>& Formats) const override
	{
		Formats.AddUnique(TEXT("PCD3D_SM6"));
	}

	virtual void GetAllTargetedShaderFormats(TArray<FName>& Formats) const override
	{
		Formats = { TEXT("PCD3D_SM6") };
	}
};

class FWasdWindowsTargetPlatformSettingsModule final : public ITargetPlatformSettingsModule
{
public:
	virtual void GetTargetPlatformSettings(TArray<ITargetPlatformSettings*>& Platforms) override
	{
		Platforms.Add(new FWasdWindowsTargetPlatformSettings());
	}
};

IMPLEMENT_MODULE(FWasdWindowsTargetPlatformSettingsModule, WasdWindowsTargetPlatformSettings)
