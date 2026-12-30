/**
 * The clean-up of what WASD Engine up to 1.3.2 kept in the plugin's data folder for an Unreal Engine from Epic Games: the
 * plugins that it compiled for one, and copies of their source.
 * @module @deepseek-ai/dsh-unreal/src/removed-plugins
 */
import { rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isUnused, nodeDownloadHost, removeOldDownloads } from '@deepseek-ai/dsh-game-mcp/kit'

/** The folders with the compiled plugins, among them compilations that were cut off, and with the copies of the source. */
const FOLDERS = ['plugin', 'payload'] as const

/**
 * Delete these folders, as far as the system lets it. What such a version of WASD Engine used or made in the last day stays
 * with its folder for a later start, since a game of it may still run.
 * @param dataRoot - the plugin's absolute data folder.
 * @param signal - stops the clean-up before its next step.
 * @returns once the clean-up ended; it never rejects.
 */
export async function removeCompiledPlugins(dataRoot: string, signal: AbortSignal): Promise<void> {
  for (const folder of FOLDERS.map(name => join(dataRoot, name))) {
    const isUnneeded = async (name: string): Promise<boolean> => !signal.aborted && await isUnused(join(folder, name))
    await removeOldDownloads(nodeDownloadHost, folder, isUnneeded).catch((_missing: unknown) => {
      // ENOENT where no such version of WASD Engine compiled a plugin, or once the folder is gone.
    })
    await rmdir(folder).catch((_kept: unknown) => {
      // ENOTEMPTY while something in it stays, and ENOENT without the folder.
    })
  }
}
