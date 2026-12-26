// The engine's DirectX 12 shader compiler, on the build of Microsoft's compiler (DXC) that Epic ships for a Mac.
#include "WasdDirectX.h"

THIRD_PARTY_INCLUDES_START
#include <dxc/Support/dxcapi.use.h>
#include <dxc/Support/ErrorCodes.h>
#include <dxc/DXIL/DxilConstants.h>
#include <ShaderConductor/ShaderConductor.hpp>
THIRD_PARTY_INCLUDES_END

namespace WasdDirectX
{
	/** The compiler's arguments as this system's wide strings, which hold 32 bits a character, unlike the engine's. */
	class FWideArguments
	{
	public:
		FWideArguments(const TCHAR* const* Arguments, uint32 Count)
		{
			Strings.reserve(Count);
			for (uint32 Index = 0; Index < Count; ++Index)
			{
				std::wstring& String = Strings.emplace_back();
				for (const TCHAR* Character = Arguments[Index]; *Character; ++Character)
				{
					String.push_back(static_cast<wchar_t>(*Character));
				}
			}
			for (const std::wstring& String : Strings)
			{
				Pointers.push_back(String.c_str());
			}
		}

		const wchar_t** Get() { return Pointers.data(); }

	private:
		std::vector<std::wstring> Strings;
		std::vector<const wchar_t*> Pointers;
	};
}

namespace UE::ShaderCompilerCommon
{
	/** The compiler's own allocator: the engine offers its allocator to it on Windows only. */
	static IMalloc* GetDxcMalloc() { return nullptr; }
}

using IDxcBlobUtf16 = IDxcBlobWide;
#define WCHAR TCHAR
#define LPCWSTR const TCHAR*
#define Compile(Source, Arguments, Count, ...) Compile(Source, WasdDirectX::FWideArguments(Arguments, Count).Get(), Count, __VA_ARGS__)

#include "D3DShaderCompilerDXC.cpp"
