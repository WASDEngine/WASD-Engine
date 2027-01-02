/**
 * What a call asks for of a tool that makes the files of a set in one call or a single file, such as images and sound
 * effects: `items`, or `prompt` and `path`, with an optional `folder` that the paths start from.
 * @module @deepseek-ai/dsh-game-mcp/src/set-call
 */
import { resolve } from 'node:path'
import type { ArgumentNames, OtherNames } from './given-arguments.ts'
import { startsItself, type PathArguments } from './path-arguments.ts'

/** The arguments of such a call that say what to make. */
export interface SetCallArguments<Item> {
  readonly items?: readonly Item[] | undefined
  readonly prompt?: string | undefined
  readonly path?: string | undefined
}

/** What one call makes: the items of a set, or a single file. */
export type SetCallRequest<Item> = { readonly items: readonly Item[] } | { readonly prompt: string; readonly path: string }

/**
 * The arguments of a call without its empty texts and lists, which some agents send for every parameter that they do
 * not use.
 * @param args - the arguments, each of them optional.
 * @returns the others.
 */
export function withoutEmpty<T extends object>(args: Partial<T>): Partial<T> {
  const given = Object.entries(args).filter(([, value]) => value !== '' && !(Array.isArray(value) && value.length === 0))
  // Arguments only left, so the others keep their types.
  return Object.fromEntries(given) as Partial<T>
}

/**
 * What a call makes, or its refusal.
 * @param args - the call's arguments, {@link withoutEmpty}.
 * @param what - what the tool makes, in the singular, such as `image`.
 * @param most - the most items of one set.
 * @param refusal - makes the tool's error, given its message.
 * @returns the items, or the single file's prompt and path.
 * @throws what `refusal` makes, for a call that names both, neither, half of a single file, or too many items.
 */
export function setCallRequest<Item>(
  args: SetCallArguments<Item>, what: string, most: number, refusal: (message: string) => Error,
): SetCallRequest<Item> {
  const { items, prompt, path } = args
  if (items !== undefined) {
    if (prompt !== undefined || path !== undefined) {
      throw refusal(`Pass items for a set, or prompt and path for a single ${what}, not both. Words for every ${what} of a set go in style, `
        + 'and the folder of its paths in folder.')
    }
    if (items.length > most) throw refusal(`items must hold 1 to ${String(most)} ${what}s; it holds ${String(items.length)}.`)
    return { items }
  }
  if (prompt !== undefined && path !== undefined) return { prompt, path }
  if (prompt !== undefined) throw refusal('Pass path, the file to write, with prompt.')
  if (path !== undefined) throw refusal(`Pass prompt, what the ${what} is, with path.`)
  throw refusal(`Pass items for a set, or prompt and path for a single ${what}.`)
}

/**
 * Other names of the arguments of such a tool. In a call for a set, no other name stands for `prompt` and `path`, which
 * belong to a single file: there, a `description` or an `output` that the tool does not declare says something else, and
 * the tool makes the set without it.
 * @param names - the other names, those of `items` among them.
 * @returns the names of each call.
 */
export function setCallNames(names: OtherNames): ArgumentNames {
  const { prompt: _prompt, path: _path, ...ofSet } = names
  const sets = ['items', ...names.items ?? []]
  const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === '' || Array.isArray(value) && value.length === 0
  return args => sets.every(name => isEmpty(args[name])) ? names : ofSet
}

/**
 * The arguments of a call that hold paths.
 * @param args - the call's arguments.
 * @param others - the tool's arguments that hold paths besides `folder` and `path`.
 * @param read - those of them whose files the call only reads.
 * @returns the arguments; with a `folder`, a relative `path` starts from it.
 */
export function setCallPaths(args: object, others: readonly string[] = [], read: readonly string[] = []): PathArguments {
  const folder = 'folder' in args ? args.folder : undefined
  return {
    names: new Set(['folder', 'path', ...others]),
    read: new Set(read),
    inFolder: new Set(folder === undefined || folder === '' ? [] : ['path']),
  }
}

/**
 * The absolute path of a file that a call makes.
 * @param folder - absolute path of the call's `folder`; undefined without one.
 * @param path - the file's `path`.
 * @param named - makes a path that starts from no `folder` absolute, as the tool resolves every path.
 * @returns the absolute path.
 * @throws what `named` throws.
 */
export async function setCallFile(folder: string | undefined, path: string, named: (path: string) => Promise<string>): Promise<string> {
  return folder === undefined || startsItself(path) ? await named(path) : resolve(folder, path)
}

/**
 * A file that a call makes as the call names it, for the messages and the result of a single file.
 * @param folder - the call's `folder` as it gives it; undefined without one.
 * @param path - the file's `path`.
 * @returns the path, after the folder that it starts from.
 */
export function setCallFileName(folder: string | undefined, path: string): string {
  return folder === undefined || startsItself(path) ? path : `${folder.replace(/[\\/]+$/u, '')}/${path}`
}
