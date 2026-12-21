/**
 * The clean-up of what tools that WASD Engine no longer has kept in its data folder, such as the GIMP runtime that
 * releases up to 1.2.3 unpacked on Windows: each start deletes their data folders in the background.
 * @module
 */
import { readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/** The name of the folder in which the worker pool of an earlier release kept its workers' folders: its process id. */
const SERVER_FOLDER = /^[1-9]\d{0,9}$/u

/**
 * Delete a path and what it holds, as far as the system lets it.
 * @param path - the absolute path.
 */
async function removeQuietly(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  } catch (error) {
    // EBUSY or EPERM from a held file, as under a virus scan: what stays wastes space, and the next start tries again.
    void error
  }
}

/**
 * Whether a process with this id runs.
 * @param pid - the process id.
 * @returns true also for a process of another user.
 */
function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // ESRCH when there is none; EPERM when it runs under another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Whether a server process of an earlier release may still use a tool's data folder, whose worker pool kept its workers'
 * folders in `workers/<process id>` there.
 * @param folder - the absolute data folder.
 * @returns true while such a process runs, and when the folder's `workers` cannot be read.
 */
async function serverRuns(folder: string): Promise<boolean> {
  let names: string[]
  try {
    names = await readdir(join(folder, 'workers'))
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    return code !== 'ENOENT' && code !== 'ENOTDIR'
  }
  // A folder named after this process was left by an earlier process with the same id.
  return names.some(name => SERVER_FOLDER.test(name) && Number(name) !== process.pid && processRuns(Number(name)))
}

/**
 * Delete a tool's data folder, as far as the system lets it. It first moves to `.<name>.removed` beside it, since
 * Windows refuses to move a folder that a program runs from, and a deletion that was cut short leaves the rest there
 * for the next start.
 * @param folder - the absolute data folder.
 * @param signal - stops the deletion before the folder moves.
 */
async function removeFolder(folder: string, signal: AbortSignal): Promise<void> {
  const removed = join(dirname(folder), `.${basename(folder)}.removed`)
  await removeQuietly(removed)
  if (signal.aborted || await serverRuns(folder)) return
  try {
    await rename(folder, removed)
  } catch (error) {
    // ENOENT once it is gone. Otherwise a program holds it, as on Windows while one runs from it, or what an earlier
    // deletion left is in the way: the next start tries again.
    void error
    return
  }
  await removeQuietly(removed)
}

/**
 * Delete the data folders of tools that WASD Engine no longer has, one after another, as far as the system lets it. A
 * folder stays while a server process of an earlier release that may use it runs.
 * @param folders - absolute folders.
 * @param signal - stops the clean-up before its next step.
 * @returns once the clean-up ended; it never rejects.
 */
export async function removeToolData(folders: readonly string[], signal: AbortSignal): Promise<void> {
  for (const folder of folders) {
    if (signal.aborted) return
    await removeFolder(folder, signal)
  }
}
