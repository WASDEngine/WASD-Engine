#include "WasdDirectX.h"
#include "Modules/ModuleManager.h"

// The engine's file ends with its own module, which the build tool compiles on Windows only.
#pragma push_macro("IMPLEMENT_MODULE")
#undef IMPLEMENT_MODULE
#define IMPLEMENT_MODULE(ModuleImplClass, ModuleName)
#include "ShaderFormatD3D.cpp"
#pragma pop_macro("IMPLEMENT_MODULE")

/** The engine's DirectX shader format for DirectX 12 alone: the compiler for DirectX 11 exists only on Windows. */
class FWasdShaderFormatD3D final : public FShaderFormatD3D
{
public:
	using FShaderFormatD3D::FShaderFormatD3D;

	virtual void GetSupportedFormats(TArray<FName>& Formats) const override
	{
		Formats.Add(TEXT("PCD3D_SM6"));
	}
};

class FWasdShaderFormatD3DModule final : public IShaderFormatModule, public FDxcModuleWrapper
{
public:
	virtual IShaderFormat* GetShaderFormat() override
	{
		if (!Format)
		{
			Format = MakeUnique<FWasdShaderFormatD3D>(GetModuleVersionHash());
		}
		return Format.Get();
	}

private:
	TUniquePtr<FWasdShaderFormatD3D> Format;
};

IMPLEMENT_MODULE(FWasdShaderFormatD3DModule, WasdShaderFormatD3D)
