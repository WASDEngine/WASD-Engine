/**
 * The hidden folders in which a packaged game or a new project comes together beside its place. Such a folder goes away
 * with its work, also when WASD Engine closes. A crash leaves it there with up to a few GB, and perhaps with the earlier
 * game that a new one was about to replace; the next work finds it by a record in the plugin's data folder, puts that
 * game back, and deletes the rest.
 * @module @deepseek-ai/dsh-unreal/src/work-folders
 */
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, isNodeErrno, listFolder, moveFolder, removeUnneeded } from './files.ts'

/** The folder in a work folder that holds an earlier game, under its own name, while a new one takes its place. */
export const PREVIOUS = 'previous'

/** The names of the records, which the work folders have too after a dot, and of the locks on them. */
const RECORD = /^((?:package|new-project)-[\da-f]{6})(?:\.lock)?$/u

/** Whether nothing is at a path, not even a link that leads nowhere. */
async function isFree(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return false
  } catch (error) {
    if (isNodeErrno(error, 'ENOENT')) return true
    throw error
  }
}

/** Move the earlier game in a work folder back to its place, unless something is there. */
async function putBack(work: string): Promise<void> {
  const previous = join(work, PREVIOUS)
  for (const { name } of await listFolder(previous)) {
    const place = join(dirname(work), name)
    if (await isFree(place)) await moveFolder(join(previous, name), place)
  }
}

/** Delete a work folder, unless it holds an earlier game that has yet to go back, since nothing is at its place. */
async function discard(work: string): Promise<void> {
  const previous = join(work, PREVIOUS)
  const games = await listFolder(previous)
  for (const { name } of games) if (await isFree(join(dirname(work), name))) return
  // A deletion that is cut off leaves a part of a game, which must never go back.
  if (games.length > 0) await moveFolder(previous, join(work, 'replaced'))
  await removeUnneeded(work)
}

/** Gives work its folders, and deletes those of work that ended or was cut off. */
export class WorkFolders {
  /** Aborts when the plugin stops. */
  private readonly lifetime = new AbortController()
  private readonly running = new Set<Promise<unknown>>()

  /**
   * @param records - absolute folder for a record of each work folder, which other Hosts of this computer share.
   * @param closeMs - longest time that {@link dispose} waits, in milliseconds.
   */
  constructor(private readonly records: string, private readonly closeMs: number) {}

  /**
   * Do work in a hidden folder of its own beside the place of its result, and delete the folder afterwards. What earlier
   * work left anywhere because its process ended goes first.
   * @param kind - what comes together, which names the folder.
   * @param folder - the absolute folder that gets the result; it exists.
   * @param signal - cancellation.
   * @param work - does the work in the folder that it is given, until the signal that it is given aborts, which also
   *   happens when the plugin stops.
   * @returns the work's result.
   */
  async use<T>(
    kind: 'package' | 'new-project', folder: string, signal: AbortSignal, work: (folder: string, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const running = this.run(kind, folder, AbortSignal.any([signal, this.lifetime.signal]), work)
    this.running.add(running)
    try {
      return await running
    } finally {
      this.running.delete(running)
    }
  }

  /**
   * End the work, and refuse any more.
   * @returns once the work deleted its folders, or after `closeMs`; the next work then deletes what stays.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort(new UnrealError('The Unreal plugin stopped.', UNREAL_ERROR.unavailable))
    await Promise.race([Promise.allSettled([...this.running]), delay(this.closeMs, undefined, { ref: false })])
  }

  private async run<T>(
    kind: string, folder: string, signal: AbortSignal, work: (folder: string, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted()
    await mkdir(this.records, { recursive: true })
    await this.sweep(signal)
    const name = `${kind}-${randomBytes(3).toString('hex')}`
    const record = join(this.records, name)
    const path = join(folder, `.${name}`)
    // The lock tells every other Host that this work goes on. The record comes first, so that no folder lacks one.
    return await withFileLock(record, async () => {
      await writeFile(record, folder)
      try {
        await mkdir(path)
        // Keeps the folder out of the versions of a project that it lies in, and out of the user's own repository.
        await writeFile(join(path, '.gitignore'), '*\n')
        return await work(path, signal)
      } finally {
        // How the work ended counts, not whether its folder could go; the next work tries again.
        await this.finish(record, path).catch(() => {})
      }
    })
  }

  /** Delete the folder of work that ended, and then its record. */
  private async finish(record: string, path: string): Promise<void> {
    await discard(path)
    if (await isFree(path)) await rm(record, { force: true })
  }

  /** Clear up after all work that was cut off. */
  private async sweep(signal: AbortSignal): Promise<void> {
    const names = (await listFolder(this.records)).flatMap(({ name }) => RECORD.exec(name)?.[1] ?? [])
    for (const name of new Set(names)) {
      signal.throwIfAborted()
      try {
        await withFileLock(join(this.records, name), () => this.clear(name), { waitMs: 0 })
      } catch (error) {
        // The work goes on in its Host, or it left something that cannot move or go now: the next work looks again.
        void error
      }
    }
  }

  /** Clear up after one work that was cut off. */
  private async clear(name: string): Promise<void> {
    const record = join(this.records, name)
    const folder = await readFile(record, 'utf8')
    const path = join(folder, `.${name}`)
    if (await isFree(path)) {
      // Without the folder around it, it may lie on a disk that is not connected now.
      if (await exists(folder, 'folder')) await rm(record, { force: true })
      return
    }
    await putBack(path)
    // The record stays until a later look finds nothing, since a build tool that outlived its Host may still write there.
    await discard(path)
  }
}
