using System.IO;
using UnrealBuildTool;

public class WasdShaderWorkers : ModuleRules
{
	public WasdShaderWorkers(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.NoPCHs;
		bUseUnity = false;
		PrivateIncludePaths.Add(Path.Combine(EngineDirectory, "Source", "Runtime", "RenderCore", "Internal"));
		PrivateIncludePathModuleNames.AddRange(new string[] { "DistributedBuildInterface", "TargetPlatform" });
		PrivateDependencyModuleNames.AddRange(new string[] { "Core", "RenderCore", "RHI", "TargetPlatform" });
	}
}
