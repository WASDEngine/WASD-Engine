/** Stand-ins for Creator in the build, Launcher and character tests. */
export const CREATOR_PLUGINS = ['MetaHumanCharacter', 'MetaHumanSDK', 'RigLogic']
const PLUGIN = 'Engine/Plugins/MetaHuman/MetaHumanCharacter'
export const OPTIONAL = `${PLUGIN}/Content/Optional`
const ASSETS = {
  [`${PLUGIN}/MetaHumanCharacter.uplugin`]: '{}',
  [`${OPTIONAL}/Animation/TemplateAnimations/Idle.uasset`]: 'asset',
  [`${OPTIONAL}/Body/FixedCompatibility/body.dna`]: 'asset',
  [`${OPTIONAL}/BodyTextures/skin.uasset`]: 'asset',
  [`${OPTIONAL}/Clothing/WI_DefaultGarment.uasset`]: 'asset',
  [`${OPTIONAL}/Grooms/Bindings/Hair/WI_Hair_A.uasset`]: 'asset',
  [`${OPTIONAL}/Presets/Ada.uasset`]: 'asset',
  [`${OPTIONAL}/TextureSynthesis/TS/compressed.ar`]: 'asset',
}

export const CREATOR_FILES = {
  ...ASSETS,
  [`${PLUGIN}/Binaries/Mac/libUnrealEditor-MetaHumanCharacterEditor.dylib`]: 'editor',
  'Engine/Binaries/ThirdParty/EOSSDK/Mac/libEOSSDK-Mac-Shipping.dylib': 'editor',
}
export const WINDOWS_CREATOR_FILES = {
  ...ASSETS,
  [`${PLUGIN}/Binaries/Win64/UnrealEditor-MetaHumanCharacterEditor.dll`]: 'editor',
  'Engine/Binaries/Win64/EOSSDK-Win64-Shipping.dll': 'eos',
}

// The same inventory as the Python fixture in wasdengine/unreal/test_runtime.py.
export const CREATOR_DIGEST = 'e30fb8d3eb24743ce940b54fdf02426dd8642b68e7656444a8988b5324d6015a'
