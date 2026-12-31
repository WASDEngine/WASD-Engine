/**
 * Unreal projects on disk: finding the one a call names, what starting it needs to know, and which of its files changed
 * since its game started or behind its editor's back.
 * @module @deepseek-ai/dsh-unreal/src/project
 */
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { isNetworkPath } from '@deepseek-ai/dsh-game-mcp/kit'
import { argumentError, UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, isNodeErrno, listFolder, readUnrealText } from './files.ts'

/** An Unreal project. */
export interface UnrealProject {
  /** The folder that holds the project file. */
  readonly dir: string
  /** The absolute `.uproject` file. */
  readonly file: string
  /** The project's name: its file's name without the extension. */
  readonly name: string
  /** The map its game opens, such as `/Game/Maps/Level1`; absent when the project names none that {@link checkMap} takes. */
  readonly map?: string
}

/** Folders that Unreal writes beside a `Content` folder, which hold no part of a game and may hold very many files. */
const GENERATED = new Set(['Binaries', 'DerivedDataCache', 'Intermediate', 'Saved'])

/** The folders of a project that Unreal reads. */
const READ_FOLDERS: readonly string[] = ['Config', 'Content', 'Plugins']

/** The files that hold Unreal's assets, levels among them. */
const ASSET = /\.(?:uasset|umap)$/u

/** Most files whose size and time are read at once. */
const FILE_READS = 16

/** How many folders deep below the searched one a project may lie. */
const SEARCH_DEPTH = 3

/** The section of `DefaultEngine.ini` that names the project's maps. */
const MAPS_SECTION = '[/script/enginesettings.gamemapssettings]'

/**
 * The package name of a map, such as `/Game/Maps/Level1`, in any language, that Unreal opens from its command line on every
 * system. It has none of the characters that Unreal refuses in all package names, `INVALID_LONGPACKAGE_CHARACTERS` in its
 * `NameTypes.h`, of which `?` and `#` would start options of the map. It has none either that Unreal takes in the name of a
 * folder or a level, and misreads on its command line: white space of other kinds, which ends the name, as some control
 * characters do; `=`, since Unreal finds an option such as `EXEC=` in the middle of a word; `$`, a quotation mark on a Mac;
 * and an en dash, at which Unreal ends. Nor does it end in `Commandlet`: Unreal would run a program of that name in place of
 * the game, and show its log in a window when there is none. Any other character does no harm; a `+` separates maps only in
 * options that nothing here passes.
 */
const MAP_NAME = /^(?!.*commandlet$)(?:\/[^\s\p{Cc}/\\:*?"<>|',.&!~@#=$\u2013]+){2,}$/iu

/** Whether a folder may hold a part of a game; in `Content` a folder named as a generated one is the game's own. */
function isGameFolder(name: string, inContent = false): boolean {
  if (name.startsWith('.') || name === 'node_modules') return false
  return inContent || !GENERATED.has(name)
}

/**
 * Find the project at a path: the `.uproject` file that it names, or the nearest one in the folder there, at most
 * {@link SEARCH_DEPTH} folders down.
 * @param path - absolute file or folder.
 * @param signal - cancellation.
 * @returns the absolute project file, or undefined when there is none.
 */
export async function findProjectFile(path: string, signal: AbortSignal): Promise<string | undefined> {
  if (path.endsWith('.uproject') && await exists(path, 'file')) return path
  let level = [path]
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
    return (await readUnrealText(path)).text
  } catch (error) {
    if (isNodeErrno(error, 'ENOENT')) return ''
    throw error
  }
}

/** The map that the project's settings name for its game: the last one that they set. */
function readGameMap(settings: string): string | undefined {
  let section = ''
  let map: string | undefined
  for (const line of settings.split(/\r?\n/u).map(text => text.trim())) {
    if (line.startsWith('[')) section = line.toLowerCase()
    // The value is the map's package, `/Game/Maps/Level1`, with or without the object in it, `.Level1`.
    else if (section === MAPS_SECTION) map = /^GameDefaultMap\s*=\s*"?([^".]+)/u.exec(line)?.[1] ?? map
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
  const map = readGameMap(await readOptional(join(dir, 'Config', 'DefaultEngine.ini')))
  return { dir, file, name: basename(file, '.uproject'), ...map === undefined || !MAP_NAME.test(map) ? {} : { map } }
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
  const file = await findProjectFile(path, signal)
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
export async function ifReadable<T>(look: Promise<T>): Promise<T | undefined> {
  try {
    return await look
  } catch (error) {
    if (isNodeErrno(error, 'ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM')) return undefined
    throw error
  }
}

/**
 * Name a file or folder by its path below a folder, as Unreal names its content.
 * @param folder - the absolute folder.
 * @param path - the absolute path in it.
 * @returns the path below it, with `/` between its parts on every system.
 */
export function pathBelow(folder: string, path: string): string {
  return relative(folder, path).split(sep).join('/')
}

/**
 * Follow a link to a folder.
 * @param link - the link's path.
 * @param holders - the real paths of the folders that hold the links followed so far.
 * @returns those with the folder that holds this link; undefined when the link leads to one of them or to a folder above
 * one, where following it would never end.
 */
export async function throughLink(link: string, holders: readonly string[]): Promise<readonly string[] | undefined> {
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
 * The maps of a project's own content whose names {@link checkMap} takes.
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
  return maps.filter(map => MAP_NAME.test(map))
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

/**
 * Whether a file lies in a folder of its project.
 * @param folder - the folder relative to the project's, with `/` separators.
 * @param path - the file's path, given the same way.
 * @returns true also where one of the two has other letter cases, as on a disk that takes both.
 */
export function isBelow(folder: string, path: string): boolean {
  return path.toLowerCase().startsWith(`${folder.toLowerCase()}/`)
}

/**
 * Look at the files of a project and of its plugins that its editor reads once, as it starts or when it first needs them,
 * and writes itself: the project file, settings, the descriptions of plugins, assets, and levels.
 * @param project - the project.
 * @param signal - cancellation.
 * @param without - a folder whose files the look leaves out, relative to the project's with `/` separators.
 * @returns the files.
 */
export async function editorFiles(project: UnrealProject, signal: AbortSignal, without?: string): Promise<FilesOnDisk> {
  const paths = [project.file]
  const take = (path: string): Promise<void> => {
    const place = pathBelow(project.dir, path)
    if (without !== undefined && isBelow(without, place)) return Promise.resolve()
    // In a plugin, the first of these folders below the plugin's own says what a file is. The editor reads no C++ code.
    const folder = /^(?:Plugins\/.+?\/)?(Config|Content|Source)\//u.exec(place)?.[1]
    if (folder !== 'Source' && (folder === 'Config' || path.endsWith('.uplugin') || ASSET.test(path))) paths.push(path)
    return Promise.resolve()
  }
  for (const folder of READ_FOLDERS) await visitFiles(join(project.dir, folder), folder === 'Content' ? 'content' : 'other', signal, take)
  return await readStates(project, paths, signal)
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

/**
 * Check the map that a call names.
 * @param map - the map as the call gives it: a package name such as `/Game/Maps/Level1`.
 * @returns the map.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for anything else, and for a map that Unreal cannot open from its command line.
 */
export function checkMap(map: string): string {
  if (!MAP_NAME.test(map)) {
    throw argumentError(`map must be a map's package name such as /Game/Maps/Level1, not ${JSON.stringify(map)}. A map whose name holds white space, =, $, or an `
      + 'en dash (–), or ends in Commandlet, needs another name first, since Unreal misreads that on its command line.')
  }
  return map
}
