// The shaders of Unreal's reader of EXR images for Windows (ExrReaderGpu), which its files declare only where
// PLATFORM_WINDOWS is set.
#include "CoreMinimal.h"
#include "GlobalShader.h"
#include "ShaderCore.h"
#include "ShaderParameterMacros.h"
#include "ShaderParameterStruct.h"
#include "ShaderParameterUtils.h"

#define EXRREADERGPU_API
#pragma push_macro("PLATFORM_WINDOWS")
#undef PLATFORM_WINDOWS
#define PLATFORM_WINDOWS 1
#include "ExrSwizzlingShader.cpp"
#pragma pop_macro("PLATFORM_WINDOWS")
