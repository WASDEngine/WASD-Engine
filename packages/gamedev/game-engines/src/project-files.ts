/**
 * Which engine the files of a game project are made for: the one whose project file, Godot's `project.godot` or Unreal
 * Engine's `.uproject`, lies nearest to the project's folder.
 * @module @deepseek-ai/dsh-game-engines/src/project-files
 */
import type { Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { GameEngineId } from './types.ts'

/** How many folders deep below a project's folder its project file may lie, as for the engines' tools. */
const SEARCH_DEPTH = 3

/** Folders that hold no game of their own, besides the hidden ones: packages, and what Unreal Engine generates. */
const SKIPPED: ReadonlySet<string> = new Set(['node_modules', 'Binaries', 'DerivedDataCache', 'Intermediate', 'Saved'])

/** The engine that a file with this name is the project file of. */
function engineOf(name: string): GameEngineId | undefined {
  if (name === 'project.godot') return 'godot'
  // A Mac keeps what another disk cannot hold of a file in one whose name starts with ._ beside it.
  return name.endsWith('.uproject') && !name.startsWith('._') ? 'unreal' : undefined
}

async function entries(folder: string): Promise<Dirent[]> {
  try {
    return await readdir(folder, { withFileTypes: true })
  } catch {
    // A folder that is gone or may not be read holds no project file for the engines' tools either.
    return []
  }
}

/**
 * Tell a project's engine by its files.
 * @param folder - absolute project folder.
 * @param signal - cancellation, which rejects with its reason.
 * @returns the engine whose project file lies nearest, Godot where both lie equally near, or undefined without one.
 */
export async function engineOfFiles(folder: string, signal: AbortSignal): Promise<GameEngineId | undefined> {
  let level = [folder]
  for (let depth = 0; depth <= SEARCH_DEPTH; depth++) {
    const found = new Set<GameEngineId | undefined>()
    const next: string[] = []
    for (const directory of level) {
      const listed = await entries(directory)
      signal.throwIfAborted()
      for (const entry of listed) {
        if (entry.isFile()) found.add(engineOf(entry.name))
        else if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED.has(entry.name)) next.push(join(directory, entry.name))
      }
    }
    if (found.has('godot')) return 'godot'
    if (found.has('unreal')) return 'unreal'
    level = next
  }
  return undefined
}
