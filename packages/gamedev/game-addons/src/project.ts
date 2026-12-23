/**
 * Locate a game's add-on record without starting either engine. Both kinds of project can use the Blender store.
 * @module @deepseek-ai/dsh-game-addons/src/project
 */
import type { Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { resolveGodotProject } from '@deepseek-ai/dsh-godot'
import { GameAddonError } from './errors.ts'

/** The same maximum search depth as the Godot and Unreal tools. */
const SEARCH_DEPTH = 3
const SKIP = new Set(['node_modules', 'Binaries', 'DerivedDataCache', 'Intermediate', 'Saved'])

async function entries(folder: string): Promise<Dirent[]> {
  try {
    return await readdir(folder, { withFileTypes: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM') return []
    throw error
  }
}

/**
 * Look for both descriptors in the same breadth-first pass, so a nested sample project never wins over the game.
 * @param cwd - absolute working directory.
 * @param requested - a project folder or project.godot, relative to cwd or absolute. Only an omitted path searches.
 * @param signal - cancellation.
 * @returns the folder with the nearest project descriptor.
 * @throws {GameAddonError} when there is no single nearest project.
 */
export async function addonProject(cwd: string, requested: string | undefined, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const root = resolve(cwd, requested ?? '.')
  if (requested !== undefined && basename(root) === 'project.godot') return (await resolveGodotProject(cwd, requested, signal)).dir
  let level = [root]
  const limit = requested === undefined ? SEARCH_DEPTH : 0
  for (let depth = 0; depth <= limit && level.length > 0; depth++) {
    const next: string[] = []
    let found: { dir: string; godot: boolean } | undefined
    for (const dir of level) {
      const files = await entries(dir)
      signal.throwIfAborted()
      for (const entry of files) {
        if (entry.name.startsWith('.')) continue
        if (entry.isDirectory() && !SKIP.has(entry.name) && depth < limit) next.push(join(dir, entry.name))
        const godot = entry.name === 'project.godot'
        if (!entry.isFile() || (!godot && !entry.name.endsWith('.uproject'))) continue
        if (found !== undefined) {
          throw new GameAddonError(`Several game projects match ${root}. Pass a folder with just one project.godot or .uproject file.`, 'GAME_ADDON_PROJECT_NOT_FOUND')
        }
        found = { dir, godot }
      }
    }
    if (found !== undefined) return found.godot ? (await resolveGodotProject(cwd, found.dir, signal)).dir : found.dir
    level = next
  }
  const where = requested === undefined ? `${root} or the ${SEARCH_DEPTH} folder levels below it` : root
  throw new GameAddonError(`No project.godot or .uproject file in ${where}. Pass the project folder.`, 'GAME_ADDON_PROJECT_NOT_FOUND')
}
