/**
 * Local requirements for creating a MetaHuman. Both the engine picker and the tool check the same assets before
 * the editor can start. The editor checks the preset itself for local textures and an existing facial rig.
 * @module @deepseek-ai/dsh-unreal/src/creator
 */
import { glob, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { UnrealEngine } from './engine.ts'
import { isNodeErrno } from './files.ts'

/** The plugin that Unreal loads for a Creator request. */
export const CREATOR = 'MetaHumanCharacter'

/** The Creator editor module and its SDK dependency in the two managed runtimes. */
const LIBRARIES = {
  Mac: { editor: 'Mac/libUnrealEditor-MetaHumanCharacterEditor.dylib', eos: 'ThirdParty/EOSSDK/Mac/libEOSSDK-Mac-Shipping.dylib' },
  Win64: { editor: 'Win64/UnrealEditor-MetaHumanCharacterEditor.dll', eos: 'Win64/EOSSDK-Win64-Shipping.dll' },
} as const

/** The plugin's contents live in the engine that runs the project, including for an Epic Launcher installation. */
function pluginFolder(root: string): string {
  return join(root, 'Engine', 'Plugins', 'MetaHuman', CREATOR)
}

/**
 * Locate Core Data in the same engine as Creator.
 * @param root - the engine folder.
 * @returns the root of the optional files installed by Epic or included in WASD Engine's build.
 */
export function creatorDataFolder(root: string): string {
  return join(pluginFolder(root), 'Content', 'Optional')
}

async function hasFile(path: string): Promise<boolean> {
  try {
    const file = await stat(path)
    return file.isFile() && file.size > 0
  } catch (error) {
    if (isNodeErrno(error, 'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM')) return false
    throw error
  }
}

/** Stop at the first usable file in each group. Launcher updates can leave empty folders behind. */
async function hasAsset(cwd: string, pattern: string): Promise<boolean> {
  for await (const name of glob(pattern, { cwd })) {
    if (await hasFile(join(cwd, name))) return true
  }
  return false
}

/**
 * Check the local editor and asset requirements without starting Unreal or contacting Epic.
 * @param engine - Unreal installation to inspect.
 * @returns the missing component, or `included` if the files and plugins needed for a dressed character are present.
 */
export async function creatorStatus(engine: UnrealEngine): Promise<'plugin' | 'data' | 'included'> {
  const { root, own } = engine
  const plugin = pluginFolder(root)
  if (!await hasFile(join(plugin, `${CREATOR}.uplugin`))) return 'plugin'
  if (own !== undefined) {
    for (const name of [CREATOR, 'MetaHumanSDK', 'RigLogic']) {
      if (!own.plugins.has(name) || !own.runtimePlugins.has(name) || !own.gamePlugins.has(name)) return 'plugin'
    }
    const { editor, eos } = LIBRARIES[engine.platform.name]
    if (!await hasFile(join(plugin, 'Binaries', editor)) || !await hasFile(join(root, 'Engine/Binaries', eos))) return 'plugin'
  }
  const data = creatorDataFolder(root)
  if (!await hasFile(join(data, 'Clothing', 'WI_DefaultGarment.uasset'))) return 'data'
  const assets = await Promise.all([
    hasAsset(data, 'BodyTextures/*.uasset'),
    hasAsset(data, 'Body/**/*.dna'),
    hasAsset(data, 'Animation/**/*.uasset'),
    hasAsset(data, 'Presets/**/*.uasset'),
    hasAsset(data, 'TextureSynthesis/**/*.ar'),
    hasAsset(data, 'Grooms/Bindings/Hair/WI_Hair_*.uasset'),
  ])
  return assets.every(Boolean) ? 'included' : 'data'
}
