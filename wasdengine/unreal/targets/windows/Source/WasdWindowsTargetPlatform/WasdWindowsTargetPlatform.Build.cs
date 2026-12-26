using UnrealBuildTool;

public class WasdWindowsTargetPlatform : ModuleRules
{
	public WasdWindowsTargetPlatform(ReadOnlyTargetRules Target) : base(Target)
	{
		PrivateDependencyModuleNames.AddRange(new string[] { "Core", "TargetPlatform", "DesktopPlatform" });
	}
}
