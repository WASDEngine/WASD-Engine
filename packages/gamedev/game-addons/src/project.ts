/**
 * Locate a game's add-on record without starting either engine, and decide where an installation may start a Godot
 * project for a game that has none yet. Both kinds of project can use the Blender store.
 * @module @deepseek-ai/dsh-game-addons/src/project
 */
import type { Dirent } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, parse, resolve } from 'node:path'
import { resolveGodotProject } from '@deepseek-ai/dsh-godot'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { GameAddonError } from './errors.ts'
import { within } from './paths.ts'

/** The same maximum search depth as the Godot and Unreal tools. */
const SEARCH_DEPTH = 3
const GODOT_FILE = 'project.godot'
const UNREAL_FILE = '.uproject'

/**
 * Two slashes of either kind start a path on another computer, such as `\\host\share`, which opening on Windows signs in
 * to. The rule is that of `isNetworkPath` in `@deepseek-ai/dsh-game-mcp/kit`; to import it, `verify-package-dependencies`
 * would need a reviewed exception.
 */
export const NETWORK_PATH = /^[\\/]{2}/u

/** How the tools of an engine look for the nearest project, so that this plugin works on the project that they do. */
interface ProjectSearch {
  /** Whether a file is the engine's project file. */
  readonly isProject: (name: string) => boolean
  /** Whether the search leaves out a folder and all below it. */
  readonly skips: (name: string) => boolean
  /** The order of a folder's entries, which decides between projects at the same depth. */
  readonly order: (left: string, right: string) => number
}

const GODOT_SKIPS: ReadonlySet<string> = new Set(['.git', 'node_modules', '.godot', '.agents', '.wasdengine'])
const UNREAL_SKIPS: ReadonlySet<string> = new Set(['node_modules', 'Binaries', 'DerivedDataCache', 'Intermediate', 'Saved'])

/** The search of the Godot tools, `resolveGodotProject`. */
const GODOT: ProjectSearch = {
  isProject: name => name === GODOT_FILE,
  skips: name => GODOT_SKIPS.has(name),
  order: (left, right) => left < right ? -1 : 1,
}

/** The search of the Unreal tools, `findProjectFile` of `@deepseek-ai/dsh-unreal`. */
const UNREAL: ProjectSearch = {
  // A Mac keeps what another disk cannot hold of a file in one whose name starts with ._ beside it.
  isProject: name => name.endsWith(UNREAL_FILE) && !name.startsWith('._'),
  skips: name => name.startsWith('.') || UNREAL_SKIPS.has(name),
  order: (left, right) => left.localeCompare(right, 'en'),
}

/** No game project where a call looked. Its code is `GAME_ADDON_PROJECT_NOT_FOUND`. */
export class NoGameProjectError extends GameAddonError {
  /**
   * @param message - where the call looked and what to pass.
   * @param folder - absolute path of the folder that the call named, or of the working directory of a call that named none.
   */
  constructor(message: string, readonly folder: string) {
    super(message, 'GAME_ADDON_PROJECT_NOT_FOUND')
    this.name = 'NoGameProjectError'
  }
}

/** A folder that holds an engine's project file, and how many levels below the searched folder it lies. */
interface FoundProject {
  readonly dir: string
  readonly depth: number
}

/** A folder's entries; none for one that is absent or unreadable. */
async function entries(folder: string): Promise<Dirent[]> {
  try {
    return await readdir(folder, { withFileTypes: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM') return []
    throw error
  }
}

/** The project that an engine's tools find: the nearest one, and of several at the same depth the first. */
async function nearest(
  root: string, { isProject, skips, order }: ProjectSearch, limit: number, list: (folder: string) => Promise<Dirent[]>, signal: AbortSignal,
): Promise<FoundProject | undefined> {
  let level = [root]
  for (let depth = 0; depth <= limit && level.length > 0; depth++) {
    const next: string[] = []
    for (const dir of level) {
      const found = (await list(dir)).toSorted((left, right) => order(left.name, right.name))
      signal.throwIfAborted()
      if (found.some(entry => entry.isFile() && isProject(entry.name))) return { dir, depth }
      for (const entry of found) if (entry.isDirectory() && !skips(entry.name)) next.push(join(dir, entry.name))
    }
    level = next
  }
  return undefined
}

/**
 * Look for the project that the Godot tools and the one that the Unreal tools find, and take the nearer one, so a nested
 * sample project never wins over the game; at the same depth, the Godot project.
 * @param cwd - absolute working directory.
 * @param requested - a project folder or its project.godot or .uproject file, relative to cwd or absolute. Only an omitted
 *   path searches.
 * @param signal - cancellation.
 * @returns the folder with the nearest project descriptor.
 * @throws {NoGameProjectError} when there is no project.
 * @throws {GameAddonError} when its folder holds several.
 * @throws {ToolArgsError} for a requested path on another computer, before anything is opened.
 */
export async function addonProject(cwd: string, requested: string | undefined, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  if (requested !== undefined && NETWORK_PATH.test(requested)) throw new ToolArgsError([`${requested} is a network path; pass a folder on this computer.`])
  const named = resolve(cwd, requested ?? '.')
  if (requested !== undefined && basename(named) === GODOT_FILE) {
    try {
      return (await resolveGodotProject(cwd, requested, signal)).dir
    } catch (error) {
      if (error instanceof Error && error.name === 'GodotProjectError') throw new NoGameProjectError(error.message, dirname(named))
      throw error
    }
  }
  const listed = new Map<string, Promise<Dirent[]>>()
  const list = async (folder: string): Promise<Dirent[]> => {
    const seen = listed.get(folder) ?? entries(folder)
    listed.set(folder, seen)
    return await seen
  }
  const isFile = named.endsWith(UNREAL_FILE) && (await list(dirname(named))).some(entry => entry.isFile() && entry.name === basename(named))
  const root = isFile ? dirname(named) : named
  const limit = requested === undefined ? SEARCH_DEPTH : 0
  const godot = await nearest(root, GODOT, limit, list, signal)
  // The nearest project is the game, whichever engine it is made with.
  const unreal = await nearest(root, UNREAL, godot === undefined ? limit : godot.depth - 1, list, signal)
  const { dir } = unreal ?? godot ?? {}
  if (dir === undefined) {
    const where = requested === undefined ? `${root} or the ${SEARCH_DEPTH} folder levels below it` : root
    throw new NoGameProjectError(`No project.godot or .uproject file in ${where}. Pass the project folder.`, root)
  }
  const projects = (await list(dir)).filter(entry => entry.isFile() && (GODOT.isProject(entry.name) || UNREAL.isProject(entry.name)))
  if (projects.length > 1) {
    throw new GameAddonError(`Several game projects are in ${dir}. Pass a folder with just one project.godot or .uproject file.`, 'GAME_ADDON_PROJECT_NOT_FOUND')
  }
  return dir === godot?.dir ? (await resolveGodotProject(dir, '.', signal)).dir : dir
}

/** The files that make a folder a game project, of either engine. */
const EITHER: ProjectSearch = {
  isProject: name => GODOT.isProject(name) || UNREAL.isProject(name),
  skips: name => GODOT.skips(name) || UNREAL.skips(name),
  order: GODOT.order,
}

/**
 * Check that an installation may start a Godot project in a folder. Godot imports every file below a project's folder, so
 * neither a disk nor the home folder becomes one, nor a folder such as Documents, which lies in the home folder and
 * holds files. Godot leaves a folder with a `project.godot` of its own out of the project around it, and a project
 * around another one takes that one's place, so the folder lies in no game project and has none below it. Godot does not
 * look into a folder whose name starts with a dot, such as the `.agents/worktrees` of a game, so one of those starts apart
 * from the project around it.
 * @param folder - absolute path of the folder, which holds no project file.
 * @param signal - cancellation.
 * @throws {NoGameProjectError} when the folder does not exist or is none of a new game, with what to pass instead.
 */
export async function checkNewProjectFolder(folder: string, signal: AbortSignal): Promise<void> {
  const refused = (message: string): NoGameProjectError => new NoGameProjectError(message, folder)
  let real: string
  try {
    real = await realpath(folder)
    if (!(await stat(real)).isDirectory()) throw refused(`${folder} is a file. Pass the folder of the game.`)
  } catch (error) {
    if (error instanceof NoGameProjectError) throw error
    throw refused(`There is no folder ${folder}. Create it first, or pass the folder of the game.`)
  }
  const home = await realpath(homedir()).catch(() => homedir())
  if (real === parse(real).root || within(real, home)) {
    throw refused(`${folder} is a disk or holds the home folder, so no game project starts there. Pass the folder of one game.`)
  }
  if (dirname(real) === home && (await entries(real)).some(entry => !entry.name.startsWith('.'))) {
    throw refused(`${folder} holds other files and no project.godot, so no game project starts there by itself. Pass the folder of one game, or write its project.godot first if this is one.`)
  }
  for (let inner = real; dirname(inner) !== inner && !basename(inner).startsWith('.'); inner = dirname(inner)) {
    signal.throwIfAborted()
    const parent = dirname(inner)
    if ((await entries(parent)).some(entry => entry.isFile() && EITHER.isProject(entry.name))) {
      throw refused(`${folder} lies in the game project ${parent}. Pass that folder.`)
    }
  }
  const below = await nearest(real, EITHER, SEARCH_DEPTH, entries, signal)
  if (below !== undefined) throw refused(`No project.godot or .uproject file in ${folder}, but the game project ${below.dir} lies in it. Pass that folder.`)
}
