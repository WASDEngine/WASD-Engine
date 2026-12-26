using System.IO;
using UnrealBuildTool;

public class WasdShaderFormatD3D : ModuleRules
{
	public WasdShaderFormatD3D(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.NoPCHs;
		bUseUnity = false;

		string Source = Path.Combine(EngineDirectory, "Source");
		PrivateIncludePaths.AddRange(new string[]
		{
			Path.Combine(ModuleDirectory, "Private", "DirectX"),
			Path.Combine(Source, "Developer", "Windows", "ShaderFormatD3D", "Private"),
			Path.Combine(Source, "Developer", "ShaderCompilerCommon", "Internal"),
			Path.Combine(Source, "Developer", "HlslParser", "Internal"),
			Path.Combine(Source, "Runtime", "RenderCore", "Internal"),
			Path.Combine(Source, "Runtime", "D3D12RHI", "Public"),
			Path.Combine(EngineDirectory, "Shaders", "Shared"),
		});
		PrivateIncludePathModuleNames.Add("TargetPlatform");
		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"Core", "RenderCore", "RHI", "ShaderPreprocessor", "ShaderCompilerCommon", "HlslParser",
		});

		string ShaderConductor = Path.Combine(Source, "ThirdParty", "ShaderConductor", "ShaderConductor");
		PublicSystemIncludePaths.AddRange(new string[]
		{
			// Direct3D 12's reflection types, which Epic ships for a Mac beside Apple's shader converter.
			Path.Combine(Source, "ThirdParty", "Apple", "MetalShaderConverter", "include", "mac"),
			Path.Combine(ShaderConductor, "Include"),
			Path.Combine(ShaderConductor, "External", "DirectXShaderCompiler", "include"),
			Path.Combine(ShaderConductor, "External", "SPIRV-Headers", "include"),
			Path.Combine(Source, "ThirdParty", "SPIRV-Reflect", "SPIRV-Reflect"),
		});
		PublicAdditionalLibraries.Add(Path.Combine(EngineDirectory, "Binaries", "ThirdParty", "ShaderConductor", "Mac", "libdxcompiler.dylib"));
	}
}
