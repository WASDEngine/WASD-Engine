using System.IO;
using UnrealBuildTool;

public class WasdWindowsShaders : ModuleRules
{
	public WasdWindowsShaders(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.NoPCHs;
		bUseUnity = false;
		string Plugins = Path.Combine(EngineDirectory, "Plugins");
		PrivateIncludePaths.AddRange(new string[]
		{
			Path.Combine(Plugins, "Media", "WmfMedia", "Source", "WmfMedia", "Public"),
			Path.Combine(Plugins, "Media", "WmfMedia", "Source", "WmfMedia", "Private", "Wmf"),
			Path.Combine(Plugins, "Media", "ImgMedia", "Source", "ExrReaderGpu", "Public"),
			Path.Combine(Plugins, "Media", "ImgMedia", "Source", "ExrReaderGpu", "Private"),
			Path.Combine(Plugins, "Experimental", "NFORDenoise", "Source", "NFORDenoise", "Private"),
		});
		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"Core", "CoreUObject", "Engine", "Eigen", "Projects", "RenderCore", "Renderer", "RHI",
		});
	}
}
