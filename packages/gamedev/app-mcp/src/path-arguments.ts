/**
 * The arguments of an app MCP server's tools that hold file paths. Agents name a file from their project folder, as
 * their own shell does, so a relative path becomes an absolute one before a tool gets it: in the server for a Session's
 * call, from the working directory that the Host's MCP client names (`session-scope.ts`), and in the Host for a
 * connected agent's call, from its game project folder (`game-mcp.ts`).
 *
 * @module
 */

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

/** Start of a Godot path, which names a file from the folder that holds `project.godot`. */
const RES = 'res://'

/** A path of another scheme, such as `user://save.dat`, which names no file from a folder. */
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//iu

/** Most arguments that a refusal names. */
const MAX_NAMED = 3

/** A call's arguments with absolute paths. */
export interface AbsolutePathArguments<T> {
  /** The arguments; a path listed in `unresolved` stays as the call gave it. */
  readonly args: T
  /** The absolute paths of the relative ones that start from the folder. */
  readonly completed: readonly string[]
  /** Where the paths stand that start from no known folder, such as `models[0].script`. */
  readonly unresolved: readonly string[]
}

/**
 * Make one path absolute.
 * @param path - the path as the call gave it.
 * @param folder - absolute folder that a relative path starts from, if known.
 * @returns the absolute path, or undefined when the path starts from no known folder.
 */
function absolutePath(path: string, folder: string | undefined): string | undefined {
  if (isAbsolute(path)) return path
  if (/^~(?:$|[\\/])/u.test(path)) return join(homedir(), path.slice(1))
  if (folder === undefined) return undefined
  // A Session's folder may hold the Godot project in a folder of its own, where a res:// path would start.
  if (path.startsWith(RES)) return existsSync(join(folder, 'project.godot')) ? resolve(folder, path.slice(RES.length)) : undefined
  return SCHEME.test(path) ? undefined : resolve(folder, path)
}

/**
 * Make the file paths among a call's arguments absolute: a relative path starts from `folder`, a `res://` path from it
 * too when it holds `project.godot`, and `~` is the user's home folder.
 * @param args - the arguments.
 * @param names - names of the arguments that hold a path or a list of paths, at any depth.
 * @param folder - absolute folder that relative paths start from; undefined when unknown.
 * @returns the arguments, the paths that became absolute, and the places of those that start from no known folder. Text
 *   that cannot be a path, because it is empty or has several lines, stays as it is and is in neither: the tool's
 *   schema refuses it, or takes it as what it is, such as a script's code.
 */
export function absolutePaths<T extends object>(
  args: T, names: ReadonlySet<string>, folder: string | undefined,
): AbsolutePathArguments<T> {
  const completed: string[] = []
  const unresolved: string[] = []
  const text = (value: string, place: string): string => {
    if (value === '' || /[\r\n]/u.test(value)) return value
    const absolute = absolutePath(value, folder)
    if (absolute === undefined) unresolved.push(place)
    else if (absolute !== value) completed.push(absolute)
    return absolute ?? value
  }
  const walk = (value: unknown, place: string, isPath: boolean): unknown => {
    if (typeof value === 'string') return isPath ? text(value, place) : value
    if (Array.isArray(value)) return value.map((item: unknown, index) => walk(item, `${place}[${String(index)}]`, isPath))
    return typeof value === 'object' && value !== null ? fields(value, `${place}.`) : value
  }
  const fields = (value: object, prefix: string): { [key: string]: unknown } =>
    Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item, `${prefix}${key}`, names.has(key))]))
  // Only strings changed, and each into another string, so the arguments keep their type.
  return { args: fields(args, '') as T, completed, unresolved }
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
