// The engine's file of this name reads names as 16-bit text, which the compiler's library gives as 32-bit text here.
#pragma once

#include "String/BytesToHex.h"

/**
 * Reads a shader's hash, and its debug data when the caller asks for them and the compiler wrote some. The engine's shader
 * compiler calls it by this name. Without a name from the compiler, the debug data are named after the hash.
 */
static HRESULT RetrieveDebugNameAndBlob(TRefCountPtr<IDxcResult>& Shader, FString& DebugName, IDxcBlob** DebugData, DxcShaderHash& Hash)
{
	TRefCountPtr<IDxcBlob> Digest;
	TRefCountPtr<IDxcBlobWide> DigestName;
	const HRESULT Read = Shader->GetOutput(DXC_OUT_SHADER_HASH, IID_PPV_ARGS(Digest.GetInitReference()), DigestName.GetInitReference());
	if (FAILED(Read))
	{
		return Read;
	}
	if (Digest->GetBufferSize() != sizeof(Hash))
	{
		return E_FAIL;
	}
	FMemory::Memcpy(&Hash, Digest->GetBufferPointer(), sizeof(Hash));
	DebugName = BytesToHex(Hash.HashDigest, sizeof(Hash.HashDigest)) + TEXT(".pdb");
	if (DebugData == nullptr || !Shader->HasOutput(DXC_OUT_PDB))
	{
		return S_OK;
	}

	TRefCountPtr<IDxcBlobWide> Name;
	const HRESULT Written = Shader->GetOutput(DXC_OUT_PDB, IID_PPV_ARGS(DebugData), Name.GetInitReference());
	if (SUCCEEDED(Written) && Name.IsValid())
	{
		DebugName = StringCast<TCHAR>(Name->GetStringPointer()).Get();
	}
	return Written;
}
