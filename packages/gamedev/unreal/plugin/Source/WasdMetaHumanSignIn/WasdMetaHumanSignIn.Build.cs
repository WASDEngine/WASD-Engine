using System.IO;
using UnrealBuildTool;

public class WasdMetaHumanSignIn : ModuleRules
{
	public WasdMetaHumanSignIn(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PrivateDependencyModuleNames.Add("Core");
		// The same plugin must compile against an installation without the optional MetaHuman SDK.
		bool HasSDK = File.Exists(Path.Combine(EngineDirectory, "Plugins/MetaHuman/MetaHumanSDK/Source/MetaHumanSDKEditor/Public/Cloud/MetaHumanServiceRequest.h"));
		PrivateDefinitions.Add(HasSDK ? "WASD_HAS_METAHUMAN_SDK=1" : "WASD_HAS_METAHUMAN_SDK=0");
		if (HasSDK)
		{
			PrivateDependencyModuleNames.AddRange(new string[] { "CoreUObject", "Engine", "HTTP", "MetaHumanSDKEditor" });
		}
	}
}
