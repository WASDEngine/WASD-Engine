// What the engine's DirectX 12 and DirectX 11 shader compilers share.
#include "WasdDirectX.h"

// The DirectX 11 names below stand for DirectX 12's types here, so two functions that differ only by those types would
// be one function to the linker, and DirectX 12 shaders would be read by DirectX 11's rules.
#define IsCompatibleBinding IsCompatibleBindingOfDirectX11
#define ExtractParameterMapFromD3DShader ExtractParameterMapFromDirectX11Shader

#include "D3DShaderCompiler.cpp"
