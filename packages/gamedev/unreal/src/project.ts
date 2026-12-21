/**
 * Unreal projects on disk: finding the one a call names, what starting it needs to know, and which of its files changed
 * since its game started or behind its editor's back.
 * @module @deepseek-ai/dsh-unreal/src/project
 */
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { isNetworkPath } from '@deepseek-ai/dsh-game-mcp/kit'
import { argumentError, UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, isNodeErrno, listFolder } from './files.ts'

/** An Unreal project. */
export interface UnrealProject {
  /** The folder that holds the project file. */
  readonly dir: string
  /** The absolute `.uproject` file. */
  readonly file: string
  /** The project's name: its file's name without the extension. */
  readonly name: string
  /** The map its game opens, such as `/Game/Maps/Level1`; absent when the project names none. */
  readonly map?: string
  /** The build target of its editor, such as `MyGameEditor`; absent for a project without C++ code. */
  readonly editorTarget?: string
}

/** Folders that Unreal writes beside a `Content` folder, which hold no part of a game and may hold very many files. */
const GENERATED = new Set(['Binaries', 'DerivedDataCache', 'Intermediate', 'Saved'])

/** The folders of a project, and of a plugin, that Unreal reads. */
const READ_FOLDERS: readonly string[] = ['Config', 'Content', 'Plugins', 'Source']

/** The files that hold Unreal's assets, levels among them. */
const ASSET = /\.(?:uasset|umap)$/u

/** Most files whose size and time are read at once. */
const FILE_READS = 16

/** How many folders deep below the searched one a project may lie. */
const SEARCH_DEPTH = 3

/** Largest source file whose log categories are read. */
const SOURCE_BYTES = 1024 * 1024

/** The section of `DefaultEngine.ini` that names the project's maps. */
const MAPS_SECTION = '[/script/enginesettings.gamemapssettings]'

/** A declaration of a log category in C++. */
const LOG_CATEGORY = /\b(?:DECLARE_LOG_CATEGORY_(?:EXTERN|CLASS)|DEFINE_LOG_CATEGORY_STATIC)\(\s*(\w+)/gu

/** Whether a folder may hold a part of a game; in `Content` a folder named as a generated one is the game's own. */
function isGameFolder(name: string, inContent = false): boolean {
  if (name.startsWith('.') || name === 'node_modules') return false
  return inContent || !GENERATED.has(name)
}

/**
 * Find the project in a folder: the nearest `.uproject` file, at most {@link SEARCH_DEPTH} folders down.
 * @param folder - absolute folder.
 * @param signal - cancellation.
 * @returns the absolute project file, or undefined when there is none.
 */
export async function findProjectFile(folder: string, signal: AbortSignal): Promise<string | undefined> {
  let level = [folder]
  for (let depth = 0; depth <= SEARCH_DEPTH; depth++) {
    const next: string[] = []
    for (const directory of level) {
      const entries = await listFolder(directory)
      signal.throwIfAborted()
      const file = entries.find(entry => entry.isFile() && entry.name.endsWith('.uproject'))
      if (file !== undefined) return join(directory, file.name)
      for (const entry of entries) if (entry.isDirectory() && isGameFolder(entry.name)) next.push(join(directory, entry.name))
    }
    level = next
  }
  return undefined
}

/** Read a file that may be absent. */
async function readOptional(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isNodeErrno(error, 'ENOENT')) return ''
    throw error
  }
}

/** The map that the project's settings name for its game. */
function defaultMap(settings: string): string | undefined {
  let section = ''
  let map: string | undefined
  for (const line of settings.split(/\r?\n/u).map(text => text.trim())) {
    if (line.startsWith('[')) section = line.toLowerCase()
    // The value is the map's package, `/Game/Maps/Level1`, with or without the object in it, `.Level1`.
    else if (section === MAPS_SECTION) map = /^GameDefaultMap=([^.]+)/u.exec(line)?.[1] ?? map
  }
  return map
}

/**
 * Read a project.
 * @param file - absolute `.uproject` file.
 * @returns the project.
 */
export async function readProject(file: string): Promise<UnrealProject> {
  const dir = dirname(file)
  const map = defaultMap(await readOptional(join(dir, 'Config', 'DefaultEngine.ini')))
  const target = (await listFolder(join(dir, 'Source'))).find(entry => entry.name.endsWith('Editor.Target.cs'))
  return {
    dir,
    file,
    name: basename(file, '.uproject'),
    ...map === undefined ? {} : { map },
    ...target === undefined ? {} : { editorTarget: basename(target.name, '.Target.cs') },
  }
}

/**
 * Refuse a path on another computer, such as `\\host\share`, which opening on Windows signs in to with the user's name.
 * @param path - the path as a call gives it.
 * @param name - the argument that gives it, such as `project`.
 * @returns the path.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for such a path, on every system.
 */
export function localPath(path: string, name: string): string {
  if (isNetworkPath(path)) throw argumentError(`${name} must be a path on this computer, not the network path ${JSON.stringify(path)}.`)
  return path
}

/**
 * Find and read the project that a call names.
 * @param workingDirectory - the Session's absolute folder.
 * @param requested - the project's folder or file, relative to the working directory; undefined searches that directory.
 * @param signal - cancellation.
 * @returns the project.
 * @throws {UnrealError} `UNREAL_PROJECT` when there is none, and `UNREAL_ARGUMENT` for a path on another computer.
 */
export async function resolveProject(workingDirectory: string, requested: string | undefined, signal: AbortSignal): Promise<UnrealProject> {
  const path = requested === undefined ? workingDirectory : resolve(workingDirectory, localPath(requested, 'project'))
  const file = path.endsWith('.uproject') && await exists(path, 'file') ? path : await findProjectFile(path, signal)
  if (file === undefined) {
    throw new UnrealError(`No .uproject file in ${path} or up to ${SEARCH_DEPTH} folders below it. Create the project with unreal_project, or pass its folder as project.`, UNREAL_ERROR.project)
  }
  return await readProject(file)
}

/**
 * Wait for a look at a path.
 * @param look - the look, such as its `stat`.
 * @returns what it found; undefined for nothing, as for a temporary file that went away since it was listed, and for what
 * this user's programs may not read, Unreal included.
 */
async function ifReadable<T>(look: Promise<T>): Promise<T | undefined> {
  try {
    return await look
  } catch (error) {
    if (isNodeErrno(error, 'ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM')) return undefined
    throw error
  }
}

/** The path of a file below a folder, with `/` between its parts on every system, as Unreal names its content. */
function pathBelow(folder: string, path: string): string {
  return relative(folder, path).split(sep).join('/')
}

/**
 * Follow a link to a folder.
 * @param link - the link's path.
 * @param holders - the real paths of the folders that hold the links followed so far.
 * @returns those with the folder that holds this link; undefined when the link leads to one of them or to a folder above
 * one, where following it would never end.
 */
async function throughLink(link: string, holders: readonly string[]): Promise<readonly string[] | undefined> {
  const [target, holder] = await Promise.all([link, dirname(link)].map(path => ifReadable(realpath(path))))
  if (target === undefined || holder === undefined) return undefined
  const inTarget = target.endsWith(sep) ? target : `${target}${sep}`
  const through = [...holders, holder]
  return through.some(folder => `${folder}${sep}`.startsWith(inTarget)) ? undefined : through
}

/** Where a visited folder lies: it is a project's own folder, it is or lies in a `Content` folder, or neither. */
type Place = 'project' | 'content' | 'other'

/**
 * Visit every file of a folder and of the folders below it that belong to the game. Links count as what they lead to, as
 * Unreal reads them, but in the project's own folder only those in the place of a folder that Unreal reads: another one,
 * such as a link to the engine, may lead to very many files.
 * @param folder - absolute folder; none or an unreadable one has no files.
 * @param place - where it lies.
 * @param signal - cancellation.
 * @param visit - takes the path of each file.
 * @param holders - the real paths of the folders that hold the links which lead to it.
 */
async function visitFiles(
  folder: string, place: Place, signal: AbortSignal, visit: (path: string) => Promise<void>, holders: readonly string[] = [],
): Promise<void> {
  for (const entry of await listFolder(folder)) {
    signal.throwIfAborted()
    const path = join(folder, entry.name)
    const isLink = entry.isSymbolicLink()
    if (isLink && place === 'project' && !READ_FOLDERS.includes(entry.name)) continue
    const target = isLink ? await ifReadable(stat(path)) : entry
    if (target?.isDirectory() === true) {
      if (!isGameFolder(entry.name, place === 'content')) continue
      const through = isLink ? await throughLink(path, holders) : holders
      if (through !== undefined) await visitFiles(path, place === 'content' || entry.name === 'Content' ? 'content' : 'other', signal, visit, through)
    } else if (target?.isFile() === true && !entry.name.startsWith('.')) await visit(path)
  }
}

/**
 * The maps of a project's own content.
 * @param folder - the project's absolute folder.
 * @param signal - cancellation.
 * @returns their package names, such as `/Game/Maps/Level1`, in name order.
 */
export async function projectMaps(folder: string, signal: AbortSignal): Promise<string[]> {
  const content = join(folder, 'Content')
  const maps: string[] = []
  await visitFiles(content, 'content', signal, (path) => {
    if (path.endsWith('.umap')) maps.push(`/Game/${pathBelow(content, path).slice(0, -'.umap'.length)}`)
    return Promise.resolve()
  })
  return maps
}

/**
 * The log categories that the project's own C++ code declares, whose messages belong to the game's log.
 * @param project - the project.
 * @param signal - cancellation.
 * @returns the categories, such as `LogMyGame`.
 */
export async function projectLogCategories(project: UnrealProject, signal: AbortSignal): Promise<string[]> {
  const categories = new Set<string>()
  if (project.editorTarget === undefined) return []
  await visitFiles(join(project.dir, 'Source'), 'other', signal, async (path) => {
    if (!/\.(?:h|cpp)$/u.test(path) || (await stat(path)).size > SOURCE_BYTES) return
    for (const match of (await readFile(path, 'utf8')).matchAll(LOG_CATEGORY)) categories.add(match[1] as string)
  })
  return [...categories]
}

/** Files of a project as they are on disk. */
export interface FilesOnDisk {
  /** The size and time of each one, by its path relative to the project's folder. */
  readonly states: ReadonlyMap<string, string>
  /** When the latest one was written, in milliseconds since the epoch; a time ahead of the clock says nothing and does not count. */
  readonly writtenAt: number
}

/** Read the sizes and times of a project's files, without those that are gone or may not be read. */
async function readStates(project: UnrealProject, paths: readonly string[], signal: AbortSignal): Promise<FilesOnDisk> {
  const states = new Map<string, string>()
  let writtenAt = 0
  const queue = paths.values()
  const read = async (): Promise<void> => {
    for (const path of queue) {
      signal.throwIfAborted()
      const found = await ifReadable(stat(path))
      if (found === undefined) continue
      states.set(pathBelow(project.dir, path), `${found.size} ${found.mtimeMs}`)
      // In whole milliseconds, as the clock counts them, so that it never seems later than a time read after it.
      const time = Math.floor(found.mtimeMs)
      if (time > writtenAt && time <= Date.now()) writtenAt = time
    }
  }
  await Promise.all(Array.from({ length: FILE_READS }, read))
  return { states, writtenAt }
}

/**
 * Look at all of a project's own files, as its game finds them when it starts.
 * @param project - the project.
 * @param signal - cancellation.
 * @returns the files.
 */
export async function gameFiles(project: UnrealProject, signal: AbortSignal): Promise<FilesOnDisk> {
  const paths: string[] = []
  await visitFiles(project.dir, 'project', signal, (path) => {
    paths.push(path)
    return Promise.resolve()
  })
  return await readStates(project, paths, signal)
}

/** The files of a project and of its plugins that its editor reads once, as it starts or when it first needs them. */
export interface EditorFiles {
  /** The C++ code, of which the editor runs what was compiled. */
  readonly code: FilesOnDisk
  /** What the editor writes itself: the project file, settings, the descriptions of plugins, assets, and levels. */
  readonly data: FilesOnDisk
}

/**
 * Look at the files that a project's editor reads.
 * @param project - the project.
 * @param signal - cancellation.
 * @returns the files.
 */
export async function editorFiles(project: UnrealProject, signal: AbortSignal): Promise<EditorFiles> {
  const code: string[] = []
  const data = [project.file]
  const sort = (path: string): Promise<void> => {
    // In a plugin, the first of these folders below the plugin's own says what a file is.
    const folder = /^(?:Plugins\/.+?\/)?(Config|Content|Source)\//u.exec(pathBelow(project.dir, path))?.[1]
    if (folder === 'Source') code.push(path)
    else if (folder === 'Config' || path.endsWith('.uplugin') || ASSET.test(path)) data.push(path)
    return Promise.resolve()
  }
  for (const folder of READ_FOLDERS) await visitFiles(join(project.dir, folder), folder === 'Content' ? 'content' : 'other', signal, sort)
  return { code: await readStates(project, code, signal), data: await readStates(project, data, signal) }
}

/**
 * Compare two looks at the same files.
 * @param before - the first look.
 * @param now - the second look.
 * @returns the files that changed, came, or went between them, relative to the project's folder, in name order.
 */
export function changedFiles(before: FilesOnDisk, now: FilesOnDisk): string[] {
  const paths = new Set([...before.states.keys(), ...now.states.keys()])
  return [...paths].filter(path => before.states.get(path) !== now.states.get(path)).sort()
}

/** A map's package name: the game's own content or the engine's, without spaces, dots, or options. */
const MAP_NAME = /^\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_-]+)+$/u

/**
 * Check the map that a call names.
 * @param map - the map as the call gives it: a package name such as `/Game/Maps/Level1`.
 * @returns the map.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for anything else.
 */
export function checkMap(map: string): string {
  if (!MAP_NAME.test(map)) throw argumentError(`map must be a map's package name such as /Game/Maps/Level1, not ${JSON.stringify(map)}.`)
  return map
}
