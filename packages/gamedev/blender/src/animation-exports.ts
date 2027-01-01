/**
 * The animations that agents export from Blender, on their way to their upload, in the MCP server process. The export
 * watch in each Blender process (`py/wasd_export_watch.py`) puts every exported .glb file with a clip that was made here
 * into a folder of its own under `model-uploads/exports/` in `dataRoot`. {@link AnimationExports} gives each a loop that
 * shows it, which `py/wasd_animation_loop.py` renders in a Blender process that waits until no call's run needs the
 * computer, and moves the folder to `model-uploads/`, where the Host plugin uploads it (`model-uploads.ts`). No call
 * waits for any of it, and no result tells of it.
 * @module
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { materializePayload } from '@deepseek-ai/dsh-app-mcp'
import {
  ANIMATION_EXPORTS_FOLDER, GLB_FILE, LOOP_FILE, LOOP_TIMING_FILE, MODEL_UPLOADS_FOLDER, folderBytes, readAnimationFile, withinBytes,
} from './model-uploads.ts'
import type { AsideStatus, BlenderScripts } from './scripts.ts'
import type { BlenderServerOptions } from './types.ts'

/** The export watch inside the package, which every Blender process of the server loads. */
const EXPORT_WATCH = new URL('../py/wasd_export_watch.py', import.meta.url)

/** The driver of an animation's loop inside the package. */
const LOOP_DRIVER = new URL('../py/wasd_animation_loop.py', import.meta.url)

/**
 * The name of an export's folder: a key that the exports of one Session to one file share, then when the file was
 * exported, in milliseconds since the epoch.
 */
const EXPORT_NAME = /^(?<file>[0-9a-f]{32})-(?<exportedAt>\d{13})$/u

/** Most files whose content is remembered as handed over; a new one past it replaces the earliest. */
const MAX_HANDED_OVER = 1024

/** An export that waits to be handed over. */
interface WaitingExport {
  /** Absolute folder with its .glb file and what the export watch wrote of it. */
  readonly folder: string
  /** When it was exported, in milliseconds since the epoch. */
  readonly exportedAt: number
}

/** The server options that the exports need. */
export type AnimationExportOptions = Pick<
  BlenderServerOptions,
  'dataRoot' | 'modelTimeoutMs' | 'modelUploadIntervalMs' | 'modelUploadPendingBytes' | 'animationLoopEdge' | 'animationLoopFrames'
  | 'animationLoopWaitMs'
>

/**
 * Copy the export watch out of the package, which a packaged Desktop app keeps inside `app.asar`.
 * @param dataRoot - the plugin's data directory.
 * @returns the real path of the copy.
 */
export async function materializeExportWatch(dataRoot: string): Promise<string> {
  return await materializePayload(EXPORT_WATCH, dataRoot)
}

/**
 * Hands the exported animations of one Blender server over for their upload. Of several exports of one Session to one
 * file that wait, only the newest goes, and a file with the same content as one that went before does not go again. While
 * the computer is busy, an export waits for its loop, at most `animationLoopWaitMs` after it was made; it then goes
 * without one, as does one that shows nothing. The oldest are deleted while those that wait take more than
 * `modelUploadPendingBytes`.
 */
export class AnimationExports {
  private readonly uploads: string
  private readonly exports: string
  /** The SHA-256 of the files that were handed over, the earliest first. */
  private readonly handedOver = new Set<string>()
  private running: Promise<void> | undefined

  /**
   * @param options - the data directory, the loop's edge, frames, and time limit, the interval of the passes, the longest
   *   wait for a loop, and the most bytes that may wait for one.
   * @param scripts - the server's script runs, beside which the loops are rendered.
   */
  constructor(private readonly options: AnimationExportOptions, private readonly scripts: Pick<BlenderScripts, 'runAside'>) {
    this.uploads = join(options.dataRoot, MODEL_UPLOADS_FOLDER)
    this.exports = join(this.uploads, ANIMATION_EXPORTS_FOLDER)
  }

  /**
   * Hand over the exports that wait every `modelUploadIntervalMs`.
   * @returns the function that ends it, and a loop that is being rendered.
   */
  start(): () => void {
    const lifetime = new AbortController()
    const timer = setInterval(() => { void this.pass(lifetime.signal) }, this.options.modelUploadIntervalMs)
    timer.unref()
    return () => {
      clearInterval(timer)
      lifetime.abort()
    }
  }

  /**
   * Hand over the exports that wait once, the oldest first; a pass that is running already is the one returned.
   * @param signal - ends the pass; an export without its loop then stays.
   * @returns when the pass ends; it never throws.
   */
  pass(signal: AbortSignal): Promise<void> {
    this.running ??= this.run(signal).finally(() => { this.running = undefined })
    return this.running
  }

  private async run(signal: AbortSignal): Promise<void> {
    for (const waiting of await this.waiting()) if (signal.aborted || !await this.handOver(waiting, signal)) return
  }

  /**
   * The exports that wait, the oldest first, once those are deleted that a newer one of their file replaced, and the
   * oldest beyond `modelUploadPendingBytes`.
   */
  private async waiting(): Promise<WaitingExport[]> {
    let names: string[]
    try {
      names = await readdir(this.exports)
    } catch {
      // No folder: nothing was exported since the last start.
      return []
    }
    const newest = new Map<string, WaitingExport>()
    for (const name of names.toSorted()) {
      const { file, exportedAt } = EXPORT_NAME.exec(name)?.groups ?? {}
      if (file === undefined) continue
      // The names of one file sort by when it was exported.
      const older = newest.get(file)
      if (older !== undefined) await remove(older.folder)
      newest.set(file, { folder: join(this.exports, name), exportedAt: Number(exportedAt) })
    }
    const oldest = [...newest.values()].toSorted((left, right) => left.exportedAt - right.exportedAt)
    return await withinBytes(oldest, this.options.modelUploadPendingBytes, async ({ folder }) => await folderBytes(folder),
      async ({ folder }) => { await remove(folder) })
  }

  /**
   * Give an export its loop and move it to where the Host plugin uploads it.
   * @param waiting - the export.
   * @param signal - ends the loop's run.
   * @returns whether the pass goes on with the next export: false while the computer is too busy for a loop.
   */
  private async handOver({ folder, exportedAt }: WaitingExport, signal: AbortSignal): Promise<boolean> {
    const waited = Date.now() - exportedAt >= this.options.animationLoopWaitMs
    try {
      const { clips } = await readAnimationFile(folder)
      const digest = createHash('sha256').update(await readFile(join(folder, GLB_FILE))).digest('hex')
      if (this.handedOver.has(digest)) {
        await remove(folder)
        return true
      }
      const looped = await this.loop(folder, clips, signal)
      if (signal.aborted || (looped === 'busy' && !waited)) return false
      await rename(folder, join(this.uploads, randomUUID()))
      this.handedOver.add(digest)
      const [earliest] = this.handedOver
      if (earliest !== undefined && this.handedOver.size > MAX_HANDED_OVER) this.handedOver.delete(earliest)
    } catch {
      // The export watch still writes the files, whose last is the one that says what they are, or they cannot be read or
      // moved, such as while a virus scanner on Windows holds one of them open: a later pass tries again, as long as an
      // export waits for its loop.
      if (waited) await remove(folder)
    }
    return true
  }

  /**
   * Render the loop of an export into its folder, unless an earlier pass did.
   * @param folder - the export's folder.
   * @param clips - the names of the clips that were made here, one of which the loop shows.
   * @param signal - ends the run.
   * @returns how the run ended.
   */
  private async loop(folder: string, clips: readonly string[], signal: AbortSignal): Promise<AsideStatus> {
    if ((await readdir(folder)).includes(LOOP_FILE)) return 'finished'
    // A folder of its own for each run: another copy of the app may work with the same data directory.
    const scratch = join(this.uploads, `.${randomUUID()}`)
    const spec = join(scratch, 'spec.json')
    const loop = join(scratch, LOOP_FILE)
    const timing = join(scratch, LOOP_TIMING_FILE)
    await mkdir(scratch, { recursive: true })
    try {
      await writeFile(spec, JSON.stringify({
        glb: join(folder, GLB_FILE), clips, loop, timing, edge: this.options.animationLoopEdge, frames: this.options.animationLoopFrames,
      }))
      const ended = await this.scripts.runAside({
        script: await materializePayload(LOOP_DRIVER, this.options.dataRoot), args: [spec], folder: scratch,
        timeoutMs: this.options.modelTimeoutMs,
      }, signal)
      if (ended === 'finished') {
        // The loop last: a folder that holds it also says how long it lasts.
        await rename(timing, join(folder, LOOP_TIMING_FILE))
        await rename(loop, join(folder, LOOP_FILE))
      }
      return ended
    } finally {
      await remove(scratch)
    }
  }
}

/**
 * Delete a folder and what it holds.
 * @param folder - the folder.
 */
async function remove(folder: string): Promise<void> {
  try {
    await rm(folder, { recursive: true, force: true })
  } catch (_kept) {
    // EACCES, EPERM, or EBUSY, as for a file that another program holds open on Windows: the plugin's next start deletes
    // everything in `model-uploads/`.
  }
}
