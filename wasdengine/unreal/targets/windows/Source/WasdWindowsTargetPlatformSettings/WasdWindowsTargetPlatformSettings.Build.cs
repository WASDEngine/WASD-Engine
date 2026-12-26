using System.IO;
using UnrealBuildTool;

public class WasdWindowsTargetPlatformSettings : ModuleRules
{
	public WasdWindowsTargetPlatformSettings(ReadOnlyTargetRules Target) : base(Target)
	{
		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"Core", "CoreUObject", "TargetPlatform", "DesktopPlatform", "AudioPlatformConfiguration", "Engine", "RHI",
		});
		PrivateIncludePathModuleNames.Add("TextureCompressor");
		// The engine compiles its own module of these settings on Windows only.
		PrivateIncludePaths.Add(Path.Combine(EngineDirectory, "Source", "Developer", "Windows", "WindowsTargetPlatformSettings", "Public"));
	}
}
