/**
 * Small file system helpers of this plugin.
 * @module @deepseek-ai/dsh-unreal/src/files
 */
import { constants, type Dirent } from 'node:fs'
import { cp, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { nodeRuntimeUnpackHost, renameHeldFolder } from '@deepseek-ai/dsh-app-mcp'

/**
 * Whether an error is a file system error with one of the codes.
 * @param error - what was thrown.
 * @param codes - the codes, such as `ENOENT`.
 * @returns true for such an error.
 */
export function isNodeErrno(error: unknown, ...codes: readonly string[]): boolean {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' && codes.includes(error.code)
}

/**
 * How the names start of the files in which a Mac keeps what a disk, such as an exFAT one, cannot hold of another file or
 * folder: `._Race.uproject` for `Race.uproject`. The Mac moves and deletes each with its file.
 */
const SIDE_FILE = '._'

/**
 * List a folder's entries in name order, without the files that a Mac keeps beside others.
 * @param folder - absolute folder.
 * @returns the entries; an absent or unreadable folder has none.
 */
export async function listFolder(folder: string): Promise<Dirent[]> {
  try {
    const entries = await readdir(folder, { withFileTypes: true })
    return entries.filter(({ name }) => !name.startsWith(SIDE_FILE)).sort((left, right) => left.name.localeCompare(right.name, 'en'))
  } catch (error) {
    if (isNodeErrno(error, 'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM')) return []
    throw error
  }
}

/**
 * List everything below a folder, for an archive of it: each file, and each link as a link, at any depth.
 * @param root - absolute folder.
 * @returns their `/`-separated paths below it, in an order that is the same on every computer.
 * @throws when a folder in it cannot be read.
 */
export async function folderFiles(root: string): Promise<string[]> {
  const files: string[] = []
  // Node's own recursive listing goes on into linked folders.
  const walk = async (folder: string, before: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(join(folder, entry.name), `${before}${entry.name}/`)
      else files.push(`${before}${entry.name}`)
    }
  }
  await walk(root, '')
  return files.sort()
}

/**
 * Whether a path names an existing file or folder.
 * @param path - absolute path.
 * @param kind - what it must be.
 * @returns false when nothing of that kind is there.
 */
export async function exists(path: string, kind: 'file' | 'folder'): Promise<boolean> {
  try {
    const found = await stat(path)
    return kind === 'file' ? found.isFile() : found.isDirectory()
  } catch (error) {
    if (isNodeErrno(error, 'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM')) return false
    throw error
  }
}

/**
 * Rename a folder or file, and try again for about 10 s while another program holds it or a file in it, as a virus
 * scanner on Windows holds files that were just written.
 * @param from - absolute path.
 * @param to - its new path, where nothing is.
 * @throws the last attempt's error.
 */
export async function moveFolder(from: string, to: string): Promise<void> {
  await renameHeldFolder(nodeRuntimeUnpackHost(0), from, to)
}

/**
 * Delete a file or folder that nothing needs any more, as far as the system lets it.
 * @param path - absolute path; nothing has to be there.
 * @returns once it is gone, or stays because a program holds a file in it for more than half a second.
 */
export async function removeUnneeded(path: string): Promise<void> {
  // Node's own retries start over in each folder above a held file, which takes minutes for one three folders down.
  for (const pauseMs of [0, 100, 200, 300]) {
    await delay(pauseMs)
    try {
      await rm(path, { recursive: true, force: true })
      return
    } catch (error) {
      // Windows refuses to delete a file that a program has open; what stays takes space and breaks nothing.
      void error
    }
  }
}

/**
 * Move a folder to a place that may hold an earlier one, which stays until the new one lies whole beside it. A place on
 * another disk gets a copy.
 * @param from - absolute folder, which nothing needs where it is.
 * @param place - its new absolute path.
 * @param signal - cancellation, which leaves the earlier folder in its place.
 */
export async function replaceFolder(from: string, place: string, signal: AbortSignal): Promise<void> {
  const beside = `${place}.new`
  await mkdir(dirname(place), { recursive: true })
  await rm(beside, { recursive: true, force: true })
  try {
    try {
      await moveFolder(from, beside)
    } catch (error) {
      if (!isNodeErrno(error, 'EXDEV')) throw error
      await cp(from, beside, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
    }
    signal.throwIfAborted()
    await rm(place, { recursive: true, force: true })
    await moveFolder(beside, place)
  } finally {
    await removeUnneeded(beside)
  }
}

/** The byte order marks that text files start with, by the encoding that each stands for. */
const BYTE_ORDER_MARKS = [
  ['utf8', Buffer.from([0xEF, 0xBB, 0xBF])],
  ['utf16le', Buffer.from([0xFF, 0xFE])],
  ['utf16be', Buffer.from([0xFE, 0xFF])],
] as const

/** The text of a file, and how the file holds it. */
export interface UnrealText {
  /** The text, without the byte order mark. */
  readonly text: string
  /** The encoding that the file's byte order mark stands for; undefined for UTF-8 without one. */
  readonly mark: (typeof BYTE_ORDER_MARKS)[number][0] | undefined
}

/**
 * Read a text file as Unreal does, by its byte order mark. Unreal itself writes a project or plugin file as UTF-16 once
 * it holds a character beyond ASCII, such as in its description.
 * @param path - absolute file, such as a `.uproject`, `.uplugin`, or `.ini` file.
 * @returns its text, and how the file holds it.
 */
export async function readUnrealText(path: string): Promise<UnrealText> {
  const bytes = await readFile(path)
  const [mark, start] = BYTE_ORDER_MARKS.find(([, start]) => bytes.subarray(0, start.length).equals(start)) ?? []
  const body = bytes.subarray(start?.length ?? 0)
  // Node swaps an even number of bytes alone; an odd one at the end belongs to no character.
  if (mark === 'utf16be') return { text: Buffer.from(body.subarray(0, body.length - body.length % 2)).swap16().toString('utf16le'), mark }
  return { text: body.toString(mark), mark }
}

/**
 * Hold a text in a file as another file does, such as the one that it takes the place of.
 * @param file - the text, and the byte order mark of the other file.
 * @returns the bytes of the file.
 */
export function unrealTextBytes(file: UnrealText): Buffer {
  const { text, mark } = file
  if (mark === undefined) return Buffer.from(text)
  const bytes = Buffer.from(`\uFEFF${text}`, mark === 'utf8' ? mark : 'utf16le')
  return mark === 'utf16be' ? bytes.swap16() : bytes
}

/**
 * Parse JSON that another program wrote.
 * @param text - the text, which may be cut off or no JSON at all.
 * @returns the value, or undefined for such text.
 */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (_invalid) {
    // Text that another program is still writing, or that is no JSON, holds no value.
    return undefined
  }
}
