/**
 * The add-ons that WASD Engine installs by itself before a game needs them: the ones whose catalog entry names a tool
 * of the app's set-up in `toolSetup`, such as MakeHuman, which fills the Blender add-on store, and the animation
 * libraries, whose archives wait in the cache for the projects that install them.
 * @module @deepseek-ai/dsh-game-addons/src/setup
 */
import type { InstallationSteps } from '@deepseek-ai/dsh-game-tool-setup'
import type { ArchivePin } from './download.ts'
import type { GameAddonManager } from './manager.ts'
import type { GameAddon, GameAddonToolSetup } from './types.ts'

/** The size of several archives together. */
function bytesOf(archives: readonly ArchivePin[]): number {
  return archives.reduce((total, { bytes }) => total + bytes, 0)
}

/**
 * The catalog's add-ons that belong to a tool of the set-up.
 * @param manager - the add-on manager.
 * @param tool - the tool.
 * @returns the entries in catalog order.
 */
export function setupAddons(manager: GameAddonManager, tool: GameAddonToolSetup): GameAddon[] {
  return manager.catalog.entries.filter(addon => addon.toolSetup === tool)
}

/**
 * How the add-ons that belong to a tool of the set-up are found and installed. The add-ons that the user turned off are
 * left out, and the tool is `unsupported` once that is all of them.
 * @param manager - the add-on manager, whose own installations share the downloads.
 * @param tool - the tool.
 * @returns the steps, for one installation.
 */
export function addonSetup(manager: GameAddonManager, tool: GameAddonToolSetup): InstallationSteps {
  const addons = setupAddons(manager, tool)
  const used = (): GameAddon[] => addons.filter(addon => manager.allowed(addon.id))
  const missing = async (): Promise<ArchivePin[]> => (await Promise.all(used().map(addon => manager.missingArchives(addon)))).flat()
  /** The size of what the last look found missing. */
  let missingBytes = 0
  return {
    async look() {
      if (used().length === 0) return 'unsupported'
      const archives = await missing()
      missingBytes = bytesOf(archives)
      return archives.length === 0 ? 'ready' : 'missing'
    },
    bytes: () => missingBytes,
    async install(progress, signal) {
      const archives = await missing()
      const totalBytes = bytesOf(archives)
      let arrived = 0
      for (const archive of archives) {
        const before = arrived
        await manager.archives.get(archive, signal, (receivedBytes) => { progress.downloading(before + receivedBytes, totalBytes) })
        arrived += archive.bytes
      }
      progress.installing()
      for (const addon of used()) await manager.fillStore(addon, signal)
    },
  }
}
