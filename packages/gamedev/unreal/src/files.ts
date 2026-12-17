/**
 * Small file system helpers of this plugin.
 * @module @deepseek-ai/dsh-unreal/src/files
 */
import { readdir, stat } from 'node:fs/promises'
import type { Dirent } from 'node:fs'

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
 * List a folder's entries in name order.
 * @param folder - absolute folder.
 * @returns the entries; an absent or unreadable folder has none.
 */
export async function listFolder(folder: string): Promise<Dirent[]> {
  try {
    const entries = await readdir(folder, { withFileTypes: true })
    return entries.sort((left, right) => left.name.localeCompare(right.name, 'en'))
  } catch (error) {
    if (isNodeErrno(error, 'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM')) return []
    throw error
  }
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
