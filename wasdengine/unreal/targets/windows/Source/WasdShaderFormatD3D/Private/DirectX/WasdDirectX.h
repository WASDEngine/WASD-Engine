// The part of the DirectX headers that the engine's DirectX 12 shader compiler needs, on a system without a Windows SDK.
// The types come from the open-source headers in the engine; only what those leave out is here.
#pragma once

#include "CoreMinimal.h"

THIRD_PARTY_INCLUDES_START
#include <d3d12shader.h>
#include <dxc/dxcapi.h>
THIRD_PARTY_INCLUDES_END

// d3d12.h
#define D3D12_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT 128
#define D3D12_COMMONSHADER_SAMPLER_REGISTER_COUNT 16
#define D3D12_MAX_SHADER_VISIBLE_DESCRIPTOR_HEAP_SIZE_TIER_2 1000000
#define D3D12_MAX_SHADER_VISIBLE_SAMPLER_HEAP_SIZE 2048

// amd_ags.h
#define AGS_DX12_SHADER_INSTRINSICS_SPACE_ID 0x7FFF0ADE

// d3dcompiler.h: the compiler for DirectX 11 exists only on Windows, so its code compiles here but never finds it.
#define CONST const
#define WINAPI
#define __in
#define __out
#define __in_bcount(Size)
#define D3DCOMPILE_DEBUG (1 << 0)
#define D3DCOMPILE_SKIP_VALIDATION (1 << 1)
#define D3DCOMPILE_SKIP_OPTIMIZATION (1 << 2)
#define D3DCOMPILE_PACK_MATRIX_ROW_MAJOR (1 << 3)
#define D3DCOMPILE_AVOID_FLOW_CONTROL (1 << 9)
#define D3DCOMPILE_PREFER_FLOW_CONTROL (1 << 10)
#define D3DCOMPILE_ENABLE_BACKWARDS_COMPATIBILITY (1 << 12)
#define D3DCOMPILE_OPTIMIZATION_LEVEL0 (1 << 14)
#define D3DCOMPILE_OPTIMIZATION_LEVEL1 0
#define D3DCOMPILE_OPTIMIZATION_LEVEL2 ((1 << 14) | (1 << 15))
#define D3DCOMPILE_OPTIMIZATION_LEVEL3 (1 << 15)
#define D3DCOMPILE_WARNINGS_ARE_ERRORS (1 << 18)
#define D3DCOMPILE_DEBUG_NAME_FOR_SOURCE (1 << 22)
#define D3DCOMPILE_DEBUG_NAME_FOR_BINARY (1 << 23)
#define D3DCOMPILER_STRIP_REFLECTION_DATA 1
#define D3DCOMPILER_STRIP_DEBUG_INFO 2
#define D3DCOMPILER_STRIP_TEST_BLOBS 4
#define EXCEPTION_EXECUTE_HANDLER 1
#define EXCEPTION_CONTINUE_SEARCH 0

enum D3D_BLOB_PART { D3D_BLOB_PDB = 14, D3D_BLOB_DEBUG_NAME = 20 };

struct D3D_SHADER_DATA
{
	LPCVOID pBytecode;
	SIZE_T BytecodeLength;
};

typedef HRESULT (*pD3DCompile)(LPCVOID, SIZE_T, LPCSTR, const D3D_SHADER_MACRO*, ID3DInclude*, LPCSTR, LPCSTR, UINT, UINT, ID3DBlob**, ID3DBlob**);
typedef HRESULT (*pD3DDisassemble)(LPCVOID, SIZE_T, UINT, LPCSTR, ID3DBlob**);

inline HMODULE LoadLibrary(const TCHAR*) { return nullptr; }
inline void* GetProcAddress(HMODULE, const ANSICHAR*) { return nullptr; }

// d3d11shader.h, whose reflection types have the members of DirectX 12's
#define ID3D11ShaderReflection ID3D12ShaderReflection
#define ID3D11ShaderReflectionConstantBuffer ID3D12ShaderReflectionConstantBuffer
#define ID3D11ShaderReflectionVariable ID3D12ShaderReflectionVariable
#define D3D11_SHADER_DESC D3D12_SHADER_DESC
#define D3D11_SHADER_BUFFER_DESC D3D12_SHADER_BUFFER_DESC
#define D3D11_SHADER_VARIABLE_DESC D3D12_SHADER_VARIABLE_DESC
#define D3D11_SHADER_INPUT_BIND_DESC D3D12_SHADER_INPUT_BIND_DESC
#define D3D11_SIGNATURE_PARAMETER_DESC D3D12_SIGNATURE_PARAMETER_DESC
#define D3D11_COMMONSHADER_CONSTANT_BUFFER_API_SLOT_COUNT 14
#define D3D11_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT 128
#define D3D11_COMMONSHADER_SAMPLER_SLOT_COUNT 16
#define D3D11_PS_CS_UAV_REGISTER_COUNT 8
