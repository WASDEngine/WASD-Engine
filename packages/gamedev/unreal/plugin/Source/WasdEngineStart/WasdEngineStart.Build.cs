using UnrealBuildTool;

public class WasdEngineStart : ModuleRules
{
	public WasdEngineStart(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
		PrivateDependencyModuleNames.Add("Core");
	}
}
