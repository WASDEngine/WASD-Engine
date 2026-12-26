using System.IO;
using UnrealBuildTool;

public class WasdWindowsTargetPlatformControls : ModuleRules
{
	public WasdWindowsTargetPlatformControls(ReadOnlyTargetRules Target) : base(Target)
	{
		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"Core", "CoreUObject", "TargetPlatform", "DesktopPlatform", "AudioPlatformConfiguration", "Engine", "RHI",
		});
		PrivateIncludePathModuleNames.Add("TextureCompressor");
		// The engine compiles its own module of these controls on Windows only. The second folder's name is Epic's spelling.
		string Windows = Path.Combine(EngineDirectory, "Source", "Developer", "Windows");
		PrivateIncludePaths.Add(Path.Combine(Windows, "WindowsTargetPlatformSettings", "Public"));
		PrivateIncludePaths.Add(Path.Combine(Windows, "WindowsTargetPlatfomControls", "Public"));
	}
}
