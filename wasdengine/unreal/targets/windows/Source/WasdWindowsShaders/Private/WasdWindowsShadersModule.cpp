#include "Misc/Paths.h"
#include "Modules/ModuleManager.h"
#include "ShaderCore.h"

/**
 * Declares the shaders that the engine declares only on Windows. The Windows game program looks for every one of them as
 * it starts, and ends without one, so a game cooked on a Mac has to bring them. The other files of this module include the
 * engine's own declarations, and this one names the folders of their source files.
 */
class FWasdWindowsShadersModule final : public IModuleInterface
{
public:
	virtual void StartupModule() override
	{
		MapShaders(TEXT("/Plugin/WmfMedia"), TEXT("Media/WmfMedia"));
		MapShaders(TEXT("/Plugin/ExrReaderShaders"), TEXT("Media/ImgMedia"));
		MapShaders(TEXT("/NFORDenoise"), TEXT("Experimental/NFORDenoise"));
	}

private:
	static void MapShaders(const TCHAR* VirtualFolder, const TCHAR* Plugin)
	{
		if (!AllShaderSourceDirectoryMappings().Contains(VirtualFolder))
		{
			AddShaderSourceDirectoryMapping(VirtualFolder, FPaths::Combine(FPaths::EnginePluginsDir(), Plugin, TEXT("Shaders")));
		}
	}
};

IMPLEMENT_MODULE(FWasdWindowsShadersModule, WasdWindowsShaders)
