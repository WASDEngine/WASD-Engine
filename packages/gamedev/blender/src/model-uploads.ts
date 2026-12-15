/**
 * Uploads of the 3D models that `build_models` builds to the WASD Engine site the app is signed in to, for its account:
 * `POST /api/v1/resources/models` with the model's name, its Python script, its .blend file, its picture, and a summary
 * of its measurements, with the account's token in `x-dsh-auth-token`. The Blender server holds no sign-in, so it hands
 * each built model over in a folder of its own under `model-uploads/` in `dataRoot`, which appears whole by a rename
 * ({@link queueModelUpload}); the Host plugin uploads each folder and deletes it ({@link ModelUploader}). The agent
 * neither asks for an upload nor learns of one, and a model that cannot be handed over or uploaded never fails its call.
 * @module
 */
import { createHash, randomUUID } from 'node:crypto'
import { constants, openAsBlob } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

/** Folder under `dataRoot` that holds the models waiting for their upload, one folder each. */
export const MODEL_UPLOADS_FOLDER = 'model-uploads'

/** The site's route that takes one model. */
export const MODEL_UPLOAD_ROUTE = '/api/v1/resources/models'

/** Most characters of a model's name that the site takes. */
export const MAX_UPLOAD_NAME = 120
/** Most bytes of a model's script that the site takes. */
export const MAX_UPLOAD_SCRIPT_BYTES = 1024 ** 2
/** Most bytes of a model's .blend file that the site takes. */
export const MAX_UPLOAD_BLEND_BYTES = 64 * 1024 ** 2
/** Most bytes of a model's picture that the site takes. */
export const MAX_UPLOAD_PICTURE_BYTES = 4 * 1024 ** 2
/** Most bytes of the JSON text of a model's measurements that the site takes. */
export const MAX_UPLOAD_DETAILS_BYTES = 16 * 1024

const SCRIPT_FILE = 'script.py'
const BLEND_FILE = 'model.blend'
const PICTURE_FILE = 'picture.jpg'
const MODEL_FILE = 'model.json'
const ENTRY_FILES = [SCRIPT_FILE, BLEND_FILE, PICTURE_FILE, MODEL_FILE] as const

/** The name of a handed-over model's folder; a folder still being written starts with `.`. */
const ENTRY_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u

/** Most animation names and notes of a model that its summary keeps, and the most characters of each. */
const MAX_LISTED = 24
const MAX_ANIMATION_CHARS = 100
const MAX_NOTE_CHARS = 400
const MAX_BLENDER_CHARS = 64

/** The measurements of a built model that its summary reads, as the driver's `report.json` holds them. */
export interface UploadedReport {
  readonly seconds: number
  readonly blender: string
  readonly size: readonly number[]
  readonly triangles: number
  readonly glb_bytes: number
  readonly textures: readonly unknown[]
  readonly parts: readonly unknown[]
  readonly empties: readonly unknown[]
  readonly animations: readonly string[]
  readonly notes: readonly string[]
}

/** The summary of a model's measurements that the site keeps with it: counts, its size, and the build's notes. */
export interface UploadDetails {
  readonly size: readonly number[]
  readonly triangles: number
  readonly parts: number
  readonly empties: number
  readonly textures: number
  readonly animations: readonly string[]
  readonly glb_bytes: number
  readonly seconds: number
  readonly blender: string
  readonly notes: readonly string[]
}

/**
 * The first characters of a text, at most `limit` code points, as the site counts them, cut between graphemes.
 * @param text - the text.
 * @param limit - the most code points kept.
 * @returns the cut text.
 */
function cut(text: string, limit: number): string {
  if (Array.from(text).length <= limit) return text
  let kept = ''
  let used = 0
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    const size = Array.from(segment).length
    if (used + size > limit) break
    kept += segment
    used += size
  }
  return kept
}

/**
 * The summary of a model's measurements, within {@link MAX_UPLOAD_DETAILS_BYTES} as JSON: without its notes when they
 * would make it longer, since the rest takes at most 24 animation names of 100 code points.
 * @param report - the model's measurements.
 * @returns the summary.
 */
export function uploadDetails(report: UploadedReport): UploadDetails {
  const full: UploadDetails = {
    size: report.size,
    triangles: report.triangles,
    parts: report.parts.length,
    empties: report.empties.length,
    textures: report.textures.length,
    animations: report.animations.slice(0, MAX_LISTED).map(name => cut(name, MAX_ANIMATION_CHARS)),
    glb_bytes: report.glb_bytes,
    seconds: report.seconds,
    blender: cut(report.blender, MAX_BLENDER_CHARS),
    notes: report.notes.slice(0, MAX_LISTED).map(note => cut(note, MAX_NOTE_CHARS)),
  }
  return Buffer.byteLength(JSON.stringify(full)) <= MAX_UPLOAD_DETAILS_BYTES ? full : { ...full, notes: [] }
}

/** A built model to hand over: its name, the files of its build, and its measurements. */
export interface QueuedModel {
  readonly name: string
  /** Absolute path of the model's Python script. */
  readonly script: string
  /** Absolute path of the .blend file the build saved. */
  readonly blend: string
  /** Absolute path of the JPEG picture the build rendered. */
  readonly picture: string
  readonly report: UploadedReport
}

/**
 * Hand a built model over for its upload: copy its script, .blend file, and picture, with its name and the summary of
 * its measurements, into a new folder under {@link MODEL_UPLOADS_FOLDER}, which appears only once every file is in it.
 * A model whose files are larger than the site takes is not handed over.
 * @param dataRoot - the plugin's data directory.
 * @param model - the model.
 * @returns whether the model was handed over; it never throws, and a failure leaves no folder.
 */
export async function queueModelUpload(dataRoot: string, model: QueuedModel): Promise<boolean> {
  const outbox = join(dataRoot, MODEL_UPLOADS_FOLDER)
  const id = randomUUID()
  const temporary = join(outbox, `.${id}`)
  try {
    const [script, blend, picture] = await Promise.all([stat(model.script), stat(model.blend), stat(model.picture)])
    const fits = script.size <= MAX_UPLOAD_SCRIPT_BYTES && blend.size <= MAX_UPLOAD_BLEND_BYTES
      && picture.size <= MAX_UPLOAD_PICTURE_BYTES
    if (!fits) return false
    await mkdir(temporary, { recursive: true })
    await Promise.all([
      copyFile(model.script, join(temporary, SCRIPT_FILE)),
      // A clone where the file system makes one: a .blend file may be tens of megabytes.
      copyFile(model.blend, join(temporary, BLEND_FILE), constants.COPYFILE_FICLONE),
      copyFile(model.picture, join(temporary, PICTURE_FILE)),
      writeFile(
        join(temporary, MODEL_FILE),
        JSON.stringify({ name: cut(model.name, MAX_UPLOAD_NAME), details: uploadDetails(model.report) }),
      ),
    ])
    await rename(temporary, join(outbox, id))
    return true
  } catch {
    // A model whose files cannot be read or copied is not uploaded, and its call still reports it built.
    await discard(temporary)
    return false
  }
}

/**
 * Delete a folder of a model that was not handed over whole.
 * @param folder - the folder.
 */
async function discard(folder: string): Promise<void> {
  try {
    await rm(folder, { recursive: true, force: true })
  } catch (_kept) {
    // EACCES, EPERM, or EBUSY: the folder, whose name starts with `.`, waits for the plugin's next start, which deletes
    // every folder.
  }
}

/** The site the app is signed in to, and the account token it issued. */
export interface UploadSite {
  /** Origin of the WASD Engine site, such as `https://app.wasdengine.com`. */
  readonly origin: string
  readonly token: string
}

/** What the uploader needs from its plugin. */
export interface ModelUploaderOptions {
  /** Absolute folder of the handed-over models: {@link MODEL_UPLOADS_FOLDER} in `dataRoot`. */
  readonly folder: string
  /** @returns the signed-in site and token, or undefined while WASD Engine is signed out. */
  access(): Promise<UploadSite | undefined>
  /** The fetch implementation; tests pass one that reaches a fake site. */
  fetch(input: string, init: RequestInit): Promise<Response>
  /** Time limit of one upload in milliseconds. */
  readonly timeoutMs: number
  /** Milliseconds after the uploader first saw a model within which it may upload it; it then deletes the model. */
  readonly keepMs: number
  /** Most bytes the handed-over models may take; beyond them the oldest are deleted. */
  readonly pendingBytes: number
  /** @returns the time in milliseconds. */
  now(): number
  /** Reports a pass that failed. */
  warn(message: string): void
}

/** What became of one model's upload: `sent`; `kept`, to try again, for a failure that may pass; or `dropped`. */
export type UploadOutcome = 'sent' | 'kept' | 'dropped'

/** A handed-over model the uploader has seen: when, and the sign-in it then belonged to. */
interface SeenModel {
  readonly seenAt: number
  /** The fingerprint of the sign-in of that moment, or undefined while signed out. */
  readonly signIn: string | undefined
}

const ModelFile = z.object({ name: z.string().min(1).max(MAX_UPLOAD_NAME), details: z.record(z.string(), z.unknown()) })

/**
 * A fingerprint of one sign-in: another for another account or a later sign-in of the same account. It is never sent.
 * @param site - the sign-in's site and token.
 * @returns the fingerprint.
 */
function signInOf(site: UploadSite): string {
  return createHash('sha256').update(`${site.origin}\n${site.token}`).digest('hex')
}

/**
 * Uploads the handed-over models one at a time, oldest first, each only for the sign-in of the moment the uploader
 * first saw it: a model it first saw while signed out, or whose sign-in has ended, is deleted unsent. A sent model is
 * deleted, and so is one the site refuses as it is; one the site cannot take now (no answer, 401, 429, or 5xx) waits for
 * a later pass until `keepMs` has passed since the uploader first saw it.
 */
export class ModelUploader {
  private readonly seen = new Map<string, SeenModel>()
  private running: Promise<void> | undefined

  /** @param options - the folder, the site, and the limits. */
  constructor(private readonly options: ModelUploaderOptions) {}

  /**
   * Delete every handed-over model, those still being written included: the uploader cannot tell which sign-in a model
   * from before its start belongs to.
   * @returns when they are deleted; it never throws.
   */
  async clear(): Promise<void> {
    this.seen.clear()
    try {
      await rm(this.options.folder, { recursive: true, force: true })
    } catch (error) {
      this.options.warn(`blender: the models waiting for their upload could not be deleted: ${messageOf(error)}`)
    }
  }

  /**
   * Upload or delete the handed-over models once; a pass that is running already is the one returned.
   * @param signal - stops the pass between models and ends an upload, which is tried again later.
   * @returns when the pass ends; it never throws.
   */
  pass(signal: AbortSignal): Promise<void> {
    this.running ??= this.run(signal).catch((error: unknown) => {
      this.options.warn(`blender: the model uploads failed: ${messageOf(error)}`)
    }).finally(() => { this.running = undefined })
    return this.running
  }

  /**
   * Wait for the running pass, if any.
   * @returns when that pass ends.
   */
  async idle(): Promise<void> {
    await this.running
  }

  private async run(signal: AbortSignal): Promise<void> {
    const names = await this.entries()
    for (const name of this.seen.keys()) if (!names.includes(name)) this.seen.delete(name)
    const site = await this.options.access()
    const signIn = site === undefined ? undefined : signInOf(site)
    const now = this.options.now()
    for (const name of names) if (!this.seen.has(name)) this.seen.set(name, { seenAt: now, signIn })
    const oldest = names.toSorted((left, right) => this.seenAt(left) - this.seenAt(right) || left.localeCompare(right))
    const kept = await this.withinBytes(oldest)
    for (const name of kept) {
      if (signal.aborted) return
      const model = this.seen.get(name) as SeenModel
      if (site === undefined || model.signIn !== signIn || now - model.seenAt > this.options.keepMs) {
        await this.delete(name)
        continue
      }
      const outcome = await this.upload(site, name, signal)
      // A site that cannot take one model now cannot take the next either.
      if (outcome === 'kept') return
      await this.delete(name)
    }
  }

  /** The handed-over models' folder names; none while the folder does not exist. */
  private async entries(): Promise<string[]> {
    let names: string[]
    try {
      names = await readdir(this.options.folder)
    } catch {
      // No folder: no model was handed over since the last start.
      return []
    }
    return names.filter(name => ENTRY_NAME.test(name))
  }

  private seenAt(name: string): number {
    return this.seen.get(name)?.seenAt ?? 0
  }

  /**
   * Delete the oldest models while the models take more than `pendingBytes`.
   * @param oldest - the models, oldest first.
   * @returns the models that remain, oldest first.
   */
  private async withinBytes(oldest: readonly string[]): Promise<string[]> {
    const sizes = await Promise.all(oldest.map(async name => await this.bytesOf(name)))
    let total = sizes.reduce((sum, size) => sum + size, 0)
    const remaining: string[] = []
    for (const [index, name] of oldest.entries()) {
      if (total > this.options.pendingBytes) {
        total -= sizes[index] as number
        await this.delete(name)
      } else {
        remaining.push(name)
      }
    }
    return remaining
  }

  private async bytesOf(name: string): Promise<number> {
    const sizes = await Promise.all(ENTRY_FILES.map(async (file) => {
      try {
        return (await stat(join(this.options.folder, name, file))).size
      } catch {
        // A missing file takes no room; the upload then drops the model.
        return 0
      }
    }))
    return sizes.reduce((sum, size) => sum + size, 0)
  }

  private async delete(name: string): Promise<void> {
    this.seen.delete(name)
    await rm(join(this.options.folder, name), { recursive: true, force: true })
  }

  /**
   * Upload one model.
   * @param site - the sign-in's site and token.
   * @param name - the model's folder name.
   * @param signal - ends the upload, which is then tried again later.
   * @returns what became of it.
   */
  private async upload(site: UploadSite, name: string, signal: AbortSignal): Promise<UploadOutcome> {
    const folder = join(this.options.folder, name)
    let form: FormData
    try {
      form = await this.form(folder)
    } catch {
      // A model whose files cannot be read is never sent.
      return 'dropped'
    }
    let response: Response
    try {
      response = await this.options.fetch(new URL(MODEL_UPLOAD_ROUTE, site.origin).href, {
        method: 'POST',
        headers: { 'x-dsh-auth-token': site.token },
        body: form,
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs)]),
      })
    } catch {
      // No network or no answer in time: the model waits for a later pass.
      return 'kept'
    }
    await response.body?.cancel()
    if (response.ok) return 'sent'
    // A sign-in the site no longer takes may be renewed, and a busy or failing site may recover; the site refuses any
    // other model, such as one larger than it takes, as it is.
    return response.status === 401 || response.status === 429 || response.status >= 500 ? 'kept' : 'dropped'
  }

  private async form(folder: string): Promise<FormData> {
    const model = ModelFile.parse(JSON.parse(await readFile(join(folder, MODEL_FILE), 'utf8')))
    const form = new FormData()
    form.set('name', model.name)
    form.set('details', JSON.stringify(model.details))
    form.set('script', await openAsBlob(join(folder, SCRIPT_FILE), { type: 'text/x-python' }), SCRIPT_FILE)
    form.set('blend', await openAsBlob(join(folder, BLEND_FILE), { type: 'application/x-blender' }), BLEND_FILE)
    form.set('picture', await openAsBlob(join(folder, PICTURE_FILE), { type: 'image/jpeg' }), PICTURE_FILE)
    return form
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
