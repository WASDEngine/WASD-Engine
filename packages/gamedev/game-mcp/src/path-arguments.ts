/**
 * The arguments of a game tool's call that hold file paths. Agents name a file from their project folder, as their own
 * shell does, so a relative path becomes an absolute one before a tool uses it: for a connected agent's call, from its
 * game project folder ({@link projectFolder}), and for a Session's call, from the Session's working directory
 * ({@link sessionFiles}, and `@deepseek-ai/dsh-app-mcp` for the tools of an app MCP server).
 * @module @deepseek-ai/dsh-game-mcp/src/path-arguments
 */

import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isNetworkPath, pathWithin } from './plugin-kit.ts'

/** The file that makes its folder a Godot project. */
const GODOT_PROJECT = 'project.godot'

/** The file that makes its folder an Unreal project. */
const UNREAL_PROJECT = /^(?!\._).+\.uproject$/iu

/** Start of a Godot path, which names a file from the folder that holds {@link GODOT_PROJECT}. */
const RES = 'res://'

/** A path of a scheme, such as {@link RES} or `user://save.dat`. */
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//iu

/** A path in the user's home folder. */
const HOME = /^~(?:$|[\\/])/u

/** Most arguments that a refusal names. */
const MAX_NAMED = 3

/** The arguments of a tool's call that hold a path or a list of paths, by name, at any depth. */
export interface PathArguments {
  /** All of them. */
  readonly names: ReadonlySet<string>
  /**
   * Those that name files which the call only reads. Such a file may be another project's, as a picture of the style to
   * follow is, so it does not tell which project the call works on. The call may write every other.
   */
  readonly read?: ReadonlySet<string>
  /** Those whose relative paths start from the folder that the call's `folder` names, and so stay as they are. */
  readonly inFolder?: ReadonlySet<string>
}

/** A call's arguments with absolute paths. */
export interface AbsolutePathArguments<T> {
  /** The arguments; a path listed in `unresolved` stays as the call gave it. */
  readonly args: T
  /** Where the paths stand that start from no known folder, such as `models[0].script`. */
  readonly unresolved: readonly string[]
}

/**
 * Whether a path names its place by itself, so that no folder comes before it.
 * @param path - the path as a call gives it.
 * @returns true for an absolute or a network path, one in the user's home folder, and one of a scheme, such as `res://`.
 */
export function startsItself(path: string): boolean {
  return isAbsolute(path) || isNetworkPath(path) || HOME.test(path) || SCHEME.test(path)
}

/**
 * Make one path absolute.
 * @param path - the path as the call gave it.
 * @param folder - absolute folder that a relative path starts from, if known.
 * @returns the absolute path, or undefined when the path starts from no known folder.
 */
function absolutePath(path: string, folder: string | undefined): string | undefined {
  if (isAbsolute(path)) return path
  if (HOME.test(path)) return join(homedir(), path.slice(1))
  if (folder === undefined) return undefined
  // A Session's folder may hold the Godot project in a folder of its own, where a res:// path would start.
  if (path.startsWith(RES)) return existsSync(join(folder, GODOT_PROJECT)) ? resolve(folder, path.slice(RES.length)) : undefined
  return SCHEME.test(path) ? undefined : resolve(folder, path)
}

/**
 * Replace each path among a call's arguments. Left out are a path on another computer ({@link isNetworkPath}), so that
 * nothing looks it up before the tool refuses it, and text that cannot be a path, because it is empty or has several
 * lines: the tool's schema refuses it, or takes it as what it is, such as a script's code.
 * @param args - the arguments.
 * @param names - names of the arguments that hold paths.
 * @param replaced - gives the new path, from the path, its argument's name, and its place, such as `models[0].script`.
 * @returns the arguments.
 */
function withPaths<T extends object>(
  args: T, names: ReadonlySet<string>, replaced: (path: string, name: string, place: string) => string,
): T {
  const walk = (value: unknown, place: string, name: string | undefined): unknown => {
    if (typeof value === 'string') {
      return name === undefined || value === '' || /[\r\n]/u.test(value) || isNetworkPath(value) ? value : replaced(value, name, place)
    }
    if (Array.isArray(value)) return value.map((item: unknown, index) => walk(item, `${place}[${String(index)}]`, name))
    return typeof value === 'object' && value !== null ? fields(value, `${place}.`) : value
  }
  const fields = (value: object, prefix: string): { [key: string]: unknown } =>
    Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item, `${prefix}${key}`, names.has(key) ? key : undefined)]))
  // Only strings changed, and each into another string, so the arguments keep their type.
  return fields(args, '') as T
}

/**
 * Make the file paths among a call's arguments absolute: a relative path starts from `folder`, a `res://` path from it
 * too when it holds `project.godot`, and `~` is the user's home folder.
 * @param args - the arguments.
 * @param paths - the arguments that hold paths.
 * @param folder - absolute folder that relative paths start from; undefined when unknown.
 * @returns the arguments, and the places of the paths that start from no known folder. A path on another computer, and
 *   text that cannot be a path, stays as it is, for the tool to refuse.
 */
export function absolutePaths<T extends object>(
  args: T, paths: PathArguments, folder: string | undefined,
): AbsolutePathArguments<T> {
  const unresolved: string[] = []
  const absolute = withPaths(args, paths.names, (path, name, place) => {
    if (paths.inFolder?.has(name) === true && !startsItself(path)) return path
    const found = absolutePath(path, folder)
    if (found === undefined) unresolved.push(place)
    return found ?? path
  })
  return { args: absolute, unresolved }
}

/** Whether a folder is a game project's: it holds `project.godot` or a `.uproject` file. */
function isProject(folder: string): boolean {
  if (existsSync(join(folder, GODOT_PROJECT))) return true
  try {
    return readdirSync(folder).some(name => UNREAL_PROJECT.test(name))
  } catch (_unreadable) {
    // A folder that the call has yet to make, or that WASD Engine may not read.
    return false
  }
}

/**
 * The game projects that hold some paths.
 * @param paths - absolute paths, which need not exist.
 * @param folders - the project folders that the agent's calls named.
 * @returns for each path, the nearest folder at or above it that is one of `folders` or a game project's, each folder
 *   once.
 */
function projectsOf(paths: readonly string[], folders: readonly string[]): string[] {
  const projectOf = (path: string): string | undefined => {
    for (let folder = path; ; folder = dirname(folder)) {
      if (folders.some(known => pathWithin(known, folder) === '') || isProject(folder)) return folder
      if (dirname(folder) === folder) return undefined
    }
  }
  return [...new Set(paths.flatMap(path => projectOf(path) ?? []))]
}

/**
 * The folder that the relative paths of a connected agent's call start from. In this order, it is the game project that
 * holds the absolute paths which the call may write; the only project that has a file or folder which the call reads by a
 * relative path, among those that the agent's calls named and those that hold the absolute paths it reads; or the only
 * project that the agent's calls named. Another folder may be the one that the agent means, and a file written there
 * may take the place of another game's, so none is guessed.
 * @param args - the call's arguments.
 * @param paths - the arguments that hold paths.
 * @param folders - the project folders that the agent's calls named.
 * @returns the folder, or undefined when it is not certain.
 */
export function projectFolder(args: object, paths: PathArguments, folders: readonly string[]): string | undefined {
  const written: string[] = []
  const readAbsolute: string[] = []
  const readRelative: string[] = []
  withPaths(args, paths.names, (path, name) => {
    const absolute = absolutePath(path, undefined)
    const reads = paths.read?.has(name) === true
    if (absolute === undefined) {
      if (reads) readRelative.push(path)
    } else {
      (reads ? readAbsolute : written).push(absolute)
    }
    return path
  })
  const around = projectsOf(written, folders)
  if (around.length > 0) return around.length === 1 ? around[0] : undefined
  const holding = [...new Set([...folders, ...projectsOf(readAbsolute, folders)])].filter(folder => readRelative.some((path) => {
    const file = absolutePath(path, folder)
    return file !== undefined && existsSync(file)
  }))
  if (holding.length === 1) return holding[0]
  return folders.length === 1 ? folders[0] : undefined
}

/**
 * Make the file paths of a connected agent's call absolute, from the folder of {@link projectFolder}.
 * @param args - the call's arguments.
 * @param paths - the arguments that hold paths.
 * @param folders - the project folders that the agent's calls named, `projects` of the call.
 * @param refusal - makes the tool's error for paths that start from no certain folder, given its message.
 * @returns the arguments.
 * @throws what `refusal` makes.
 */
export function projectPaths<T extends object>(
  args: T, paths: PathArguments, folders: readonly string[], refusal: (message: string) => Error,
): T {
  const { args: absolute, unresolved } = absolutePaths(args, paths, projectFolder(args, paths, folders))
  if (unresolved.length > 0) throw refusal(unresolvedPathsText(unresolved))
  return absolute
}

/**
 * The resolver of the files that a plugin's tool calls name: an absolute path, or one in the user's home folder, as it
 * is, and any other from the calling Session's working directory, as {@link absolutePaths} completes it.
 * @param ctx - the plugin's context, with the working directory service.
 * @param refusal - makes the tool's error, given its message.
 * @param argument - the name of the argument, for the message.
 * @returns the resolver. It rejects with that error for a path on another computer, for one that starts from no known
 *   folder, and for a relative one without a Session.
 */
export function sessionFiles<A>(
  ctx: { readonly workingDirectory: { ensure(agent: A, signal: AbortSignal): Promise<string> } },
  refusal: (message: string) => Error, argument = 'path',
): (requested: string, exec: { readonly agent?: A; readonly signal: AbortSignal }) => Promise<string> {
  return async (requested, exec) => {
    if (isNetworkPath(requested)) throw refusal(`${requested} is a network path; pass a path on this computer.`)
    const own = absolutePath(requested, undefined)
    if (own !== undefined) return own
    if (exec.agent === undefined) throw refusal(`Pass ${argument} as an absolute path.`)
    const path = absolutePath(requested, await ctx.workingDirectory.ensure(exec.agent, exec.signal))
    if (path === undefined) throw refusal(unresolvedPathsText([requested]))
    return path
  }
}

/**
 * Why a call with paths that start from no known folder does not run.
 * @param unresolved - the places of those paths, at least one.
 * @param instead - what to pass besides absolute paths, such as `, or pass project`; empty for nothing else.
 * @returns the text for the agent.
 */
export function unresolvedPathsText(unresolved: readonly string[], instead = ''): string {
  const others = unresolved.length - MAX_NAMED
  const places = new Intl.ListFormat('en').format([...unresolved.slice(0, MAX_NAMED), ...others > 0 ? [`${String(others)} more`] : []])
  const [starts, pass] = unresolved.length === 1 ? ['starts', 'its absolute path'] : ['start', 'absolute paths']
  return `WASD Engine cannot tell which folder ${places} ${starts} from. Pass ${pass}${instead}.`
}
