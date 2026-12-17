using UnrealBuildTool;

public class WasdEngine : ModuleRules
{
	public WasdEngine(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"ApplicationCore", "AssetRegistry", "Core", "CoreUObject", "Engine", "ImageCore", "ImageWrapper", "InputCore", "Json", "PythonScriptPlugin",
			"RHI", "RenderCore", "Slate", "SlateCore", "Sockets", "ToolsetRegistry", "UnrealEd",
		});
		if (Target.Platform == UnrealTargetPlatform.Mac)
		{
			PrivateDependencyModuleNames.Add("MetalRHI");
			AddEngineThirdPartyPrivateStaticDependencies(Target, "MetalCPP");
			PublicFrameworks.AddRange(new string[] { "AppKit", "Metal", "QuartzCore" });
		}
	}
}
