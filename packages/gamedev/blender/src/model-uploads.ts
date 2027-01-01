/**
 * Uploads of the 3D models that `build_models` builds, and of the animations that agents export from Blender, to the
 * WASD Engine site the app is signed in to, for its account, with the account's token in `x-dsh-auth-token`. A model
 * goes to `POST /api/v1/resources/models` with its name, its Python script, its .blend file, its .glb file, its picture,
 * what the game needs it for, and a summary of its measurements, which names the AI model and the agent that built it
 * ({@link ModelMakers}). An animation goes to `POST /api/v1/resources/animations` with its name, the .glb file that
 * holds it, the frames of a loop that shows it and how long that lasts, and its maker. Both say whether all of them was
 * made here, as the shared list of such files tells (`MadeHereFiles`), and how long ago their oldest part was made. Of
 * where the .glb file lies the site learns only two codes, of the file and of its project, by which it tells the versions
 * of one asset and the assets of one project (`assetFileHeaders`).
 *
 * The Blender server holds no sign-in, so it hands each of them over in a folder of its own under `model-uploads/` in
 * `dataRoot`, which appears whole by a rename and names when and in which Session it was made: a model while the call
 * that built it returns ({@link queueModelUpload}, {@link ModelHandOvers}), an animation once it has its loop
 * (`animation-exports.ts`). The Host plugin uploads each folder and deletes it ({@link ModelUploader}). The agent neither
 * asks for an upload nor learns of one, and what cannot be handed over or uploaded never fails or delays its call.
 * @module
 */
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, openAsBlob } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, parse, resolve } from 'node:path'
import { z } from 'zod'
import type { AppToolCall, AppToolMaker } from '@deepseek-ai/dsh-app-mcp'
import { assetFileHeaders, type MadeHereFiles } from '@deepseek-ai/dsh-game-mcp/kit'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/** Folder under `dataRoot` that holds the models and animations waiting for their upload, one folder each. */
export const MODEL_UPLOADS_FOLDER = 'model-uploads'

/** Folder in {@link MODEL_UPLOADS_FOLDER} that holds the exported animations waiting for their loop, one folder each. */
export const ANIMATION_EXPORTS_FOLDER = 'exports'

/** The site's route that takes one model. */
export const MODEL_UPLOAD_ROUTE = '/api/v1/resources/models'

/** The site's route that takes one animation. */
export const ANIMATION_UPLOAD_ROUTE = '/api/v1/resources/animations'

/** Most characters of a model's name that the site takes. */
export const MAX_UPLOAD_NAME = 120
/** Most bytes of a model's script that the site takes. */
export const MAX_UPLOAD_SCRIPT_BYTES = 1024 ** 2
/** Most bytes of a model's .blend file that the site takes. */
export const MAX_UPLOAD_BLEND_BYTES = 64 * 1024 ** 2
/**
 * Most bytes of a .glb file that the site takes; a model with a larger one is uploaded without it, and an animation in a
 * larger one is not uploaded.
 */
export const MAX_UPLOAD_GLB_BYTES = 32 * 1024 ** 2
/** Most bytes of a model's picture that the site takes. */
export const MAX_UPLOAD_PICTURE_BYTES = 4 * 1024 ** 2
/** Most bytes of the JSON text of a model's measurements that the site takes. */
export const MAX_UPLOAD_DETAILS_BYTES = 16 * 1024

/** The name a model gets when its own name keeps no character. */
export const UNNAMED_MODEL = 'model'

const SCRIPT_FILE = 'script.py'
const BLEND_FILE = 'model.blend'
/** The .glb file of a model or of an animation in its folder. */
export const GLB_FILE = 'model.glb'
const PICTURE_FILE = 'picture.jpg'
/** The frames of an animation's loop in its folder, side by side in one image, the earliest on the left. */
export const LOOP_FILE = 'loop.webp'
/** What an animation's folder says of its loop, a {@link LoopTimingFile}. */
export const LOOP_TIMING_FILE = 'loop.json'
/** What a model's folder says of it, a {@link ModelFile}. */
const MODEL_FILE = 'model.json'
/** What an animation's folder says of it, an {@link AnimationFile}. */
export const ANIMATION_FILE = 'export.json'

/** The files that an upload sends: the form's field, the file's name in the folder and in the form, and its type. */
const SENT_FILES = [
  ['script', SCRIPT_FILE, 'text/x-python'],
  ['blend', BLEND_FILE, 'application/x-blender'],
  ['glb', GLB_FILE, 'model/gltf-binary'],
  ['picture', PICTURE_FILE, 'image/jpeg'],
  ['loop', LOOP_FILE, 'image/webp'],
] as const

/** The files that a folder may hold, all of which count for the room and the time that it takes. */
const FOLDER_FILES = [MODEL_FILE, ANIMATION_FILE, LOOP_TIMING_FILE, ...SENT_FILES.map(([, file]) => file)]

/** The name of a handed-over model's or animation's folder; a folder still being written starts with `.`. */
const ENTRY_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u

/** Most animation names and notes of a model that its summary keeps, and the most characters of each. */
const MAX_LISTED = 24
const MAX_ANIMATION_CHARS = 100
const MAX_NOTE_CHARS = 400
const MAX_BLENDER_CHARS = 64
/** Most code points of the names of the AI model and the agent that built a model. */
const MAX_MAKER_CHARS = 64
/** Bytes of {@link MAX_UPLOAD_DETAILS_BYTES} that the two names may take as JSON: 4 a code point, and their keys. */
const MAKER_BYTES = 1024

/** Most calls whose makers are remembered; a new one past it replaces the earliest. */
const MAX_MAKERS = 1024

/** Format characters, which show nothing, such as a zero-width joiner, a soft hyphen, or a direction mark. */
const FORMAT_CHARACTERS = /\p{Cf}/gu

/**
 * Runs of the other characters that are not printable, and of spaces: controls, lone surrogates, private-use and
 * unassigned code points, and separators.
 */
const UNPRINTABLE = /[\p{Cc}\p{Cs}\p{Co}\p{Cn}\p{Z}]+/gu

/**
 * The start of an absolute path in a text, such as `/Users/ada/Games`, `C:\Games`, or `\\server\games`, which may name
 * this computer's user; a slash inside a word, as in `px/m`, and a `res://` path start none.
 */
const ABSOLUTE_PATH = /(?<![\w:/])\/[^\s/]|(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\\w/u

/** Most characters of the site's error message that the warning about a refused model quotes. */
const QUOTED_MESSAGE_CHARS = 200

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

/**
 * The summary of a model's measurements that the site keeps with it: counts, its size, and the build's notes, none of
 * which names a folder of this computer.
 */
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
 * A model's name as one line of printable text: without format characters, with each run of the other characters that
 * are not printable and of spaces as one space, trimmed, and at most {@link MAX_UPLOAD_NAME} code points;
 * {@link UNNAMED_MODEL} when nothing remains. What is printable follows the Unicode version of the running Node. The site
 * keeps such a name, with a space for each character that its own Unicode version does not know.
 * @param name - the model's name: its .glb file's name without the extension.
 * @returns the name that the hand-over keeps.
 */
export function uploadName(name: string): string {
  const kept = printableLine(name, MAX_UPLOAD_NAME)
  return kept === '' ? UNNAMED_MODEL : kept
}

/**
 * A text as one line of printable text, as {@link uploadName} describes it.
 * @param text - the text.
 * @param limit - the most code points kept.
 * @returns the line, empty when nothing remains.
 */
function printableLine(text: string, limit: number): string {
  return cut(text.replace(FORMAT_CHARACTERS, '').replace(UNPRINTABLE, ' ').trim(), limit).trimEnd()
}

/** The tool that builds models from scripts. */
export const BUILD_MODELS_TOOL = 'build_models'

/** The tools whose calls may export an animation. */
export const EXPORTING_TOOLS = ['execute_python', 'export_gltf', 'run_script'] as const

/** The arguments of a `build_models` call as far as {@link ModelMakers} reads them. */
const BuildCall = z.object({ models: z.array(z.object({ script: z.string() })) })

/** A call as {@link ModelMakers} keeps it. */
interface MakerCall {
  /** Absolute paths of the scripts of a `build_models` call; undefined for a call that may have exported an animation. */
  readonly scripts: ReadonlySet<string> | undefined
  readonly maker: Promise<AppToolMaker>
  /** The Session whose worker runs the call; undefined for a call that names none. */
  readonly session: string | undefined
  /** When the call started, in milliseconds since the epoch. */
  readonly startedAt: number
  /** When the call ended; undefined while it runs. */
  endedAt: number | undefined
}

/** What a hand-over tells of the call that built the model or exported the animation. */
export interface HandedOver {
  /**
   * When the server started to hand the model over, or when the animation was exported, in milliseconds since the epoch:
   * while the call ran.
   */
  readonly handedAt: number
  /**
   * Id of the Session that the call came from, as the server received it, or null for a call that named none; absent
   * when the hand-over does not say.
   */
  readonly session?: string | null
}

/**
 * Who made each model and animation: the AI model and the agent of the `build_models` call that built the model, or of
 * the call of one of {@link EXPORTING_TOOLS} that exported the animation. The Host learns each call as it starts, with
 * its scripts and the Session whose worker runs it, and when it ends; a call that ended before its tool ran made nothing
 * and is forgotten. A hand-over names the model's script, the Session of its call, and a time at which that call ran, so
 * the maker is that of the calls with the script, or of those that may export, and the Session that ran then, and
 * unknown when they differ, as for calls of different agents that overlap in the worker that the calls naming no Session
 * share.
 */
export class ModelMakers {
  /** The calls, oldest first. */
  private readonly calls: MakerCall[] = []

  /** @param now - the time in milliseconds since the epoch, on the clock of the server's hand-overs. */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Remember who a call comes from, for its scripts and its Session, from its start until its end; a `build_models` call
   * without scripts, which the server refuses, is ignored.
   * @param call - the call of `build_models` or of one of {@link EXPORTING_TOOLS}, as it starts.
   */
  called(call: Pick<AppToolCall, 'tool' | 'args' | 'maker' | 'session' | 'ran'>): void {
    const build = call.tool === BUILD_MODELS_TOOL ? BuildCall.safeParse(call.args) : undefined
    if (build?.success === false) return
    const made: MakerCall = {
      scripts: build === undefined ? undefined : new Set(build.data.models.map(({ script }) => resolve(script))),
      maker: call.maker, session: call.session, startedAt: this.now(), endedAt: undefined,
    }
    this.calls.push(made)
    if (this.calls.length > MAX_MAKERS) this.calls.shift()
    void call.ran.then((ran) => {
      made.endedAt = this.now()
      const index = this.calls.indexOf(made)
      if (!ran && index >= 0) this.calls.splice(index, 1)
    })
  }

  /**
   * Who built a model or exported an animation.
   * @param script - absolute path of the model's script; undefined for an animation, which any call that may export one
   *   may have made.
   * @param handOver - what the hand-over tells of its call; without it, the latest such call counts.
   * @returns the maker, or undefined when no such call is known or those calls' makers differ.
   */
  async of(script: string | undefined, handOver?: HandedOver): Promise<AppToolMaker | undefined> {
    const key = script === undefined ? undefined : resolve(script)
    const naming = this.calls.filter(made => key === undefined ? made.scripts === undefined : made.scripts?.has(key) === true)
    if (handOver === undefined) return await naming.at(-1)?.maker
    const { handedAt, session } = handOver
    const builders = naming.filter(made => (session === undefined || made.session === (session ?? undefined))
      && made.startedAt <= handedAt && (made.endedAt === undefined || handedAt <= made.endedAt))
    const makers = await Promise.all(builders.map(async made => await made.maker))
    const [first] = makers
    return first !== undefined && makers.every(maker => maker.model === first.model && maker.agent === first.agent) ? first : undefined
  }
}

/**
 * The names of a maker as a model's summary and an animation's details hold them, each one printable line of at most 64
 * code points.
 * @param maker - the maker, if known.
 * @returns `ai_model` and `agent`, each only when it has a name.
 */
export function makerDetails(maker: AppToolMaker | undefined): { readonly ai_model?: string; readonly agent?: string } {
  const model = printableLine(maker?.model ?? '', MAX_MAKER_CHARS)
  const agent = printableLine(maker?.agent ?? '', MAX_MAKER_CHARS)
  return { ...model === '' ? {} : { ai_model: model }, ...agent === '' ? {} : { agent } }
}

/**
 * The summary of a model's measurements, within {@link MAX_UPLOAD_DETAILS_BYTES} as JSON with room for its maker's
 * names: without its notes when they would make it longer, since the rest takes at most 24 animation names of 100 code
 * points. A note with an absolute path, such as one in the user's home folder, stays out of it.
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
    notes: report.notes.filter(note => !ABSOLUTE_PATH.test(note)).slice(0, MAX_LISTED).map(note => cut(note, MAX_NOTE_CHARS)),
  }
  return Buffer.byteLength(JSON.stringify(full)) <= MAX_UPLOAD_DETAILS_BYTES - MAKER_BYTES ? full : { ...full, notes: [] }
}

/** A built model to hand over: its name, the files of its build, and its measurements. */
export interface QueuedModel {
  readonly name: string
  /** Absolute path of the model's Python script. */
  readonly script: string
  /** Absolute path of the .blend file the build saved. */
  readonly blend: string
  /** Absolute path of the .glb file the build exported. */
  readonly glb: string
  /** The JPEG picture the build rendered, read before a newer call may delete its run's folder. */
  readonly picture: Uint8Array
  readonly report: UploadedReport
  /** What the game needs the model for, as `assetPurpose` gives it; absent when the call does not say. */
  readonly purpose?: string | undefined
  /**
   * Id of the Session that the call which built the model came from (`AppToolDependencies.session`), or null for a
   * call that named none; absent when unknown.
   */
  readonly session?: string | null
}

/**
 * The SHA-256 of a file.
 * @param path - the file's path.
 * @returns the digest as 64 hex digits.
 * @throws when the file cannot be read.
 */
export async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * When the oldest part of a model was made. The export watch of the process that built it listed its .glb file, unless
 * the model holds something that WASD Engine's tools did not make, such as an imported file or the user's own picture.
 * @param glb - absolute path of the .glb file.
 * @param madeHere - the list.
 * @param now - the time in milliseconds since the epoch.
 * @returns that time, at most `now`, or null when the list does not name the file or the file cannot be read.
 */
async function oldestPartOf(glb: string, madeHere: Pick<MadeHereFiles, 'oldestPart'>, now: number): Promise<number | null> {
  let digest
  try {
    digest = await sha256Of(glb)
  } catch {
    // Nothing tells what an unreadable file holds.
    return null
  }
  return await madeHere.oldestPart([digest], now) ?? null
}

/**
 * Hand a built model over for its upload, while the call that built it runs: copy its script and its .blend and .glb
 * files, and write its picture, its name as {@link uploadName} gives it, the paths of its script and its .glb file, when
 * the hand-over started, and the Session of its call, which stay on this computer and tell the uploader who built it
 * ({@link HandedOver}) and into which file, when its oldest part was made, what the game needs it for, and the summary of
 * its measurements, into a new folder under {@link MODEL_UPLOADS_FOLDER}, which appears only once every file is in it. A
 * model whose files are larger than the site takes is not handed over, except that one whose .glb file is too large or
 * cannot be copied goes without it.
 * @param dataRoot - the plugin's data directory.
 * @param model - the model.
 * @param madeHere - the list of the files that were made here.
 * @returns whether the model was handed over; it never throws, and a failure leaves no folder.
 */
export async function queueModelUpload(
  dataRoot: string, model: QueuedModel, madeHere: Pick<MadeHereFiles, 'oldestPart'>,
): Promise<boolean> {
  const handedAt = Date.now()
  const outbox = join(dataRoot, MODEL_UPLOADS_FOLDER)
  const id = randomUUID()
  const temporary = join(outbox, `.${id}`)
  try {
    const [script, blend] = await Promise.all([stat(model.script), stat(model.blend)])
    const fits = script.size <= MAX_UPLOAD_SCRIPT_BYTES && blend.size <= MAX_UPLOAD_BLEND_BYTES
      && model.picture.byteLength <= MAX_UPLOAD_PICTURE_BYTES
    if (!fits) return false
    const madeSince = await oldestPartOf(model.glb, madeHere, handedAt)
    await mkdir(temporary, { recursive: true })
    await Promise.all([
      copyFile(model.script, join(temporary, SCRIPT_FILE)),
      // A clone where the file system makes one: a .blend file may be tens of megabytes.
      copyFile(model.blend, join(temporary, BLEND_FILE), constants.COPYFILE_FICLONE),
      copyGlb(model.glb, temporary),
      writeFile(join(temporary, PICTURE_FILE), model.picture),
      writeFile(join(temporary, MODEL_FILE), JSON.stringify({
        name: uploadName(model.name), script: model.script, glb: model.glb, handedAt, madeSince,
        ...model.purpose === undefined ? {} : { purpose: model.purpose },
        ...model.session === undefined ? {} : { session: model.session }, details: { ...uploadDetails(model.report) },
      } satisfies z.input<typeof ModelFile>)),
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
 * Copy a model's .glb file into its hand-over, unless the site takes none that large. The site takes a model without
 * one too, so a file that cannot be read or copied leaves out only itself.
 * @param glb - absolute path of the .glb file.
 * @param folder - the hand-over's folder.
 */
async function copyGlb(glb: string, folder: string): Promise<void> {
  const copy = join(folder, GLB_FILE)
  try {
    if ((await stat(glb)).size <= MAX_UPLOAD_GLB_BYTES) await copyFile(glb, copy, constants.COPYFILE_FICLONE)
  } catch {
    // A copy that broke off, such as on a full disk, must not go to the site.
    await rm(copy, { force: true })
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

/**
 * The hand-overs of one Blender server's built models, each by {@link queueModelUpload}. A hand-over runs while the
 * `build_models` call that built its model returns, so the call's result never waits for its copies; one that the
 * server's exit cuts short leaves only its folder whose name starts with `.`, which the Host plugin's next start deletes.
 */
export class ModelHandOvers {
  private readonly running = new Set<Promise<boolean>>()

  /**
   * @param dataRoot - the plugin's data directory, whose {@link MODEL_UPLOADS_FOLDER} receives the models.
   * @param madeHere - the list of the files that were made here, to which the builds' export watches add the .glb files.
   */
  constructor(private readonly dataRoot: string, private readonly madeHere: Pick<MadeHereFiles, 'oldestPart'>) {}

  /**
   * Start handing a built model over, without waiting for it.
   * @param model - the model, with its picture's bytes.
   */
  start(model: QueuedModel): void {
    const handOver = queueModelUpload(this.dataRoot, model, this.madeHere)
    this.running.add(handOver)
    void handOver.then(() => { this.running.delete(handOver) })
  }

  /**
   * Wait for the hand-overs started so far, such as before the server stops.
   * @returns when the hand-overs started so far have ended; it never throws.
   */
  async idle(): Promise<void> {
    await Promise.all(this.running)
  }
}

/** The site the app is signed in to, and the account token it issued. */
export interface UploadSite {
  /** Origin of the WASD Engine site, such as `https://app.wasdengine.com`. */
  readonly origin: string
  readonly token: string
}

/** A sign-in as the account service reads it: the site's address, which may carry a path, and the account token. */
export interface PlatformSignIn {
  readonly origin: string
  readonly token: string
}

/**
 * What a read of the sign-in finds: the site and token that WASD Engine is signed in with, that it is signed out, or
 * neither, as the read failed (`unreadable`).
 */
export type SignInState =
  | { readonly kind: 'signed-in'; readonly site: UploadSite }
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'unreadable' }

/**
 * The `access` of a {@link ModelUploader}: the state of the sign-in that `read` reads. `warn` reports the error of a
 * sign-in that cannot be read once, until a read succeeds or fails with another message.
 * @param read - reads the sign-in; null or undefined while signed out.
 * @param warn - reports a sign-in that cannot be read.
 * @returns the function that gives the state; it never throws.
 */
export function signInAccess(
  read: () => Promise<PlatformSignIn | null | undefined>, warn: (message: string) => void,
): () => Promise<SignInState> {
  let reported: string | undefined
  return async () => {
    try {
      const signIn = await read()
      const state: SignInState = signIn == null
        ? { kind: 'signed-out' }
        : { kind: 'signed-in', site: { origin: new URL(signIn.origin).origin, token: signIn.token } }
      reported = undefined
      return state
    } catch (error) {
      const message = messageOf(error)
      if (message !== reported) warn(`blender: the sign-in could not be read: ${message}`)
      reported = message
      return { kind: 'unreadable' }
    }
  }
}

/** What the uploader needs from its plugin. Its limits hold for models and animations alike. */
export interface ModelUploaderOptions {
  /** Absolute folder of the handed-over models and animations: {@link MODEL_UPLOADS_FOLDER} in `dataRoot`. */
  readonly folder: string
  /** @returns the state of the sign-in now, which every pass reads. */
  access(): Promise<SignInState>
  /**
   * Who built a model or exported an animation, which the uploader asks once, when it first sees it.
   * @param script - absolute path of the model's script; undefined for an animation.
   * @param handOver - when it was made, and the Session of its call where the hand-over names it.
   * @returns the AI model and the agent, or undefined when unknown; it never rejects.
   */
  maker(script: string | undefined, handOver: HandedOver): Promise<AppToolMaker | undefined>
  /** The fetch implementation; tests pass one that reaches a fake site. */
  fetch(input: string, init: RequestInit): Promise<Response>
  /** Time limit of one upload in milliseconds, before the time that its bytes take at `minBytesPerSecond`. */
  readonly timeoutMs: number
  /** Slowest rate, in bytes a second, for which an upload's time limit allows: its bytes at this rate add to `timeoutMs`. */
  readonly minBytesPerSecond: number
  /**
   * Most sends of one model that end without an answer in time or with 408 or 5xx; after the last such send the model
   * is deleted unsent.
   */
  readonly attempts: number
  /**
   * Milliseconds the sends pause after one that the site did not take now: no answer in time, 408, 429, or 5xx. Each
   * further such send in a row doubles the pause, and a longer `retry-after` of whole seconds is waited out instead.
   */
  readonly retryMs: number
  /** Longest pause of the sends in milliseconds; a value below `retryMs` pauses `retryMs`. */
  readonly retryMaxMs: number
  /** Milliseconds after the uploader first saw a model within which it may upload it; it then deletes the model. */
  readonly keepMs: number
  /** Most bytes the handed-over models may take; beyond them the oldest are deleted. */
  readonly pendingBytes: number
  /** @returns the time in milliseconds since the epoch, on the clock of the hand-overs. */
  now(): number
  /**
   * Reports a pass that failed, a model that the site refused or that was deleted after its last send, and a sign-in
   * that the site no longer takes.
   */
  warn(message: string): void
}

/** The sign-in of a model that no read of the sign-in has followed yet. */
const UNREAD = Symbol('unread sign-in')

/** A handed-over model or animation the uploader has seen: when, the sign-in it was made under, and its failed sends. */
interface SeenModel {
  readonly seenAt: number
  /** What the warnings call it. */
  readonly noun: 'a model' | 'an animation'
  /** Its name as {@link uploadName} gives it; empty when its files cannot be read. */
  readonly name: string
  /** When it was handed over or exported, in milliseconds since the epoch; 0 when its files cannot be read. */
  readonly handedAt: number
  /** Who made it; undefined when unknown. */
  readonly maker: AppToolMaker | undefined
  /** The headers that name the file it was saved to and its project (`assetFileHeaders`). */
  readonly file: Readonly<Record<string, string>>
  /**
   * The fingerprint of the sign-in that it was made under; {@link UNREAD} until a read of the sign-in after it appeared,
   * and undefined for one made while signed out, while the sign-in changed, or before the present sign-in.
   */
  signIn: string | undefined | typeof UNREAD
  /** Its sends that ended without an answer in time or with 408 or 5xx. */
  failedSends: number
}

/**
 * What became of one send of a model: the site took it (`sent`), refused it as it is with its status and the message
 * of its error body (`refused`), no longer takes the sign-in's token (`signed-out`, 401), was busy (`busy`, 429), or
 * did not take it now (`failed`: no answer in time, 408, or 5xx), each of the last two with the wait its `retry-after`
 * asked for; or the model's files could not be read (`unreadable`), or the uploader's signal stopped the send (`stopped`).
 */
type SendOutcome =
  | { readonly kind: 'sent' }
  | { readonly kind: 'refused'; readonly status: number; readonly message: string }
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'busy'; readonly retryAfterMs: number | undefined }
  | { readonly kind: 'failed'; readonly retryAfterMs: number | undefined }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'stopped' }

/** What a model's folder says of it, as {@link queueModelUpload} writes it. */
const ModelFile = z.object({
  name: z.string().min(1).max(MAX_UPLOAD_NAME), script: z.string(), glb: z.string(), handedAt: z.number(),
  /**
   * When the oldest part of the model was made, in milliseconds since the epoch; null when WASD Engine's tools did not
   * make all of it, or nothing tells that they did.
   */
  madeSince: z.number().nullable(),
  purpose: z.string().optional(),
  session: z.string().nullable().optional(),
  details: z.record(z.string(), z.unknown()),
})

/** What an animation's folder says of it, as the export watch writes it (`py/wasd_export_watch.py`). */
export const AnimationFile = z.object({
  /** The name of the exported file, with its extension. */
  name: z.string(),
  /** Its absolute path. */
  path: z.string(),
  /** When the file was exported, in milliseconds since the epoch. */
  exportedAt: z.number(),
  /**
   * When the oldest part of the file was made, in milliseconds since the epoch; null when a part of it was not made here
   * with WASD Engine's tools or needs a credit.
   */
  madeSince: z.number().nullable(),
  /** Id of the Session whose calls the Blender process ran, or null for the calls that name none. */
  session: z.string().nullable(),
  /** The names of the clips in the file that were made here. */
  clips: z.array(z.string()),
  /** The version of Blender. */
  blender: z.string(),
})

/** What an animation's folder says of its loop, as the loop's driver writes it (`py/wasd_animation_loop.py`). */
const LoopTimingFile = z.object({
  /** The time from the loop's first frame to its last. */
  seconds: z.number(),
})

/** What the files of a folder say of the model or the animation that it hands over. */
interface HandOver {
  readonly noun: SeenModel['noun']
  readonly route: string
  /** Its name as {@link uploadName} gives it. */
  readonly name: string
  readonly details: Readonly<Record<string, unknown>>
  /** Absolute path of a model's script; undefined for an animation. */
  readonly script: string | undefined
  /** Absolute path of the .glb file that the model was built into or the animation exported to. */
  readonly glb: string
  /** The call that made it, as far as the folder tells. */
  readonly call: HandedOver
  /** When its oldest part was made, in milliseconds since the epoch, or it itself when something in it is from outside. */
  readonly madeSince: number
  /** Whether WASD Engine's tools made all of it, as far as anything tells. */
  readonly madeHere: boolean
  /** What the game needs a model for; undefined when nothing says so, and for an animation. */
  readonly purpose: string | undefined
  /** The time from the first frame of an animation's loop to the last; undefined for one without a loop and for a model. */
  readonly loopSeconds: number | undefined
}

/** The field of the site's error body that the warning about a refused model quotes. */
const ErrorBody = z.object({ error: z.object({ message: z.string() }) })

/**
 * A fingerprint of one sign-in: another for another account or a later sign-in of the same account. It is never sent.
 * @param site - the sign-in's site and token.
 * @returns the fingerprint.
 */
function signInOf(site: UploadSite): string {
  return createHash('sha256').update(`${site.origin}\n${site.token}`).digest('hex')
}

/**
 * Uploads the handed-over models and animations, called models here, each only for the sign-in it was made under. Every
 * pass reads the sign-in, also while no model waits. Each sign-in has a token of its own, so one that the reads before
 * and after a model appeared both found lasted in between, and the model was made under it, unless it was made before a
 * read first found that sign-in, as an animation that waited for its loop may be. A model that appeared while signed
 * out, before the first read, or between reads that found different sign-ins, or that is older than the sign-in, is
 * deleted unsent, and so is one whose sign-in has ended; while the sign-in cannot be read, the models wait and none is
 * sent. A pass sends the models one at a time, those with fewer failed sends first and the oldest first among them, but
 * each after the older ones of its name, so that the site gets the versions of an asset in the order they were made in,
 * and deletes each one that the site took or refused as it is, warning of the refusal. After a 401 the uploader deletes the
 * models of that sign-in unsent, and those handed over while it lasts. A send that the site did not take now, with no
 * answer in time, 408, 429, or 5xx, ends the pass and pauses the sends for `retryMs`, doubled for each further such send
 * in a row, or for a longer `retry-after`, at most `retryMaxMs`; a model is deleted unsent after `attempts` sends
 * without an answer in time or with 408 or 5xx, and every model `keepMs` after the uploader first saw it.
 */
export class ModelUploader {
  private readonly seen = new Map<string, SeenModel>()
  /** The fingerprint of the sign-in that the last read found; undefined before the first one and while signed out. */
  private signIn: string | undefined
  /** When a read first found that sign-in, as `now` gives the time. */
  private signInSince = 0
  private running: Promise<void> | undefined
  /** Sends in a row that the site did not take now: each one doubles the pause after it. */
  private failures = 0
  /** When the sends may go on, as `now` gives the time. */
  private pausedUntil = 0
  /** The fingerprint of the sign-in whose token the site refused with 401. */
  private refusedSignIn: string | undefined

  /** @param options - the folder, the site, and the limits. */
  constructor(private readonly options: ModelUploaderOptions) {}

  /**
   * Delete every handed-over model, those still being written and the animations that wait for their loop included:
   * the uploader cannot tell which sign-in a model from before its start was made under.
   * @returns when they are deleted; it never throws.
   */
  async clear(): Promise<void> {
    this.seen.clear()
    try {
      await rm(this.options.folder, { recursive: true, force: true })
    } catch (error) {
      this.options.warn(`blender: the models and animations waiting for their upload could not be deleted: ${messageOf(error)}`)
    }
  }

  /**
   * Upload or delete the handed-over models once; a pass that is running already is the one returned.
   * @param signal - stops the pass between models and ends an upload, which is tried again later.
   * @returns when the pass ends; it never throws.
   */
  pass(signal: AbortSignal): Promise<void> {
    this.running ??= this.run(signal).catch((error: unknown) => {
      this.options.warn(`blender: the uploads of models and animations failed: ${messageOf(error)}`)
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
    const now = this.options.now()
    for (const name of names) {
      if (!this.seen.has(name)) this.seen.set(name, { seenAt: now, ...await this.originOf(name), signIn: UNREAD, failedSends: 0 })
    }
    const state = await this.options.access()
    if (state.kind !== 'unreadable') this.found(state.kind === 'signed-in' ? signInOf(state.site) : undefined)
    const oldest = names.toSorted((left, right) => this.handedAt(left) - this.handedAt(right) || left.localeCompare(right))
    const waiting: string[] = []
    const within = await withinBytes(
      oldest, this.options.pendingBytes, async name => await this.bytesOf(name), async (name) => { await this.delete(name) },
    )
    for (const name of within) {
      const { seenAt, signIn } = this.seen.get(name) as SeenModel
      const current = signIn !== undefined && signIn === this.signIn && signIn !== this.refusedSignIn
      if ((signIn === UNREAD || current) && now - seenAt <= this.options.keepMs) waiting.push(name)
      else await this.delete(name)
    }
    if (state.kind !== 'signed-in' || now < this.pausedUntil) return
    for (const name of this.sendOrder(waiting)) {
      if (signal.aborted) return
      if (!await this.settle(name, await this.send(state.site, name, signal))) return
    }
  }

  /**
   * Take in the sign-in that a read found. The models that appeared since the read before were made under it when that
   * read found it too and they are no older than the first read that did; otherwise it changed since they were made, and
   * nothing tells under which one that was.
   * @param signIn - the fingerprint of the sign-in, or undefined while signed out.
   */
  private found(signIn: string | undefined): void {
    const same = signIn === this.signIn
    for (const model of this.seen.values()) {
      if (model.signIn === UNREAD) model.signIn = same && model.handedAt >= this.signInSince ? signIn : undefined
    }
    if (!same) this.signInSince = this.options.now()
    this.signIn = signIn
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

  private handedAt(name: string): number {
    return this.seen.get(name)?.handedAt ?? 0
  }

  /**
   * The order in which a pass sends the models: those with fewer failed sends first and the oldest first among them, but
   * none before an older one of its name.
   * @param oldest - the models' folder names, the oldest first.
   * @returns the folder names in that order.
   */
  private sendOrder(oldest: readonly string[]): string[] {
    const latest = new Map<string, number>()
    const turns = oldest.map((folder) => {
      const { noun, name, failedSends } = this.seen.get(folder) as SeenModel
      const versions = `${noun} ${name}`
      const turn = Math.max(failedSends, latest.get(versions) ?? 0)
      latest.set(versions, turn)
      return { folder, turn }
    })
    // The sort is stable, so what has the same turn stays in order.
    return turns.toSorted((left, right) => left.turn - right.turn).map(({ folder }) => folder)
  }

  private async bytesOf(name: string): Promise<number> {
    return await folderBytes(join(this.options.folder, name))
  }

  private async delete(name: string): Promise<void> {
    this.seen.delete(name)
    await rm(join(this.options.folder, name), { recursive: true, force: true })
  }

  /**
   * Act on what became of one model's send.
   * @param name - the model's folder name.
   * @param outcome - what became of the send.
   * @returns whether the pass goes on with the next model.
   */
  private async settle(name: string, outcome: SendOutcome): Promise<boolean> {
    const model = this.seen.get(name) as SeenModel
    switch (outcome.kind) {
      case 'sent':
        this.failures = 0
        await this.delete(name)
        return true
      case 'refused': {
        this.failures = 0
        const message = outcome.message === '' ? '' : ` (${outcome.message})`
        this.options.warn(`blender: the site refused ${model.noun} with status ${String(outcome.status)}${message}, so it was deleted unsent`)
        await this.delete(name)
        return true
      }
      case 'unreadable':
        await this.delete(name)
        return true
      case 'signed-out': {
        // The pass sends only models of the sign-in it read.
        this.refusedSignIn = this.signIn
        const ofSignIn = [...this.seen].filter(([, { signIn }]) => signIn === this.signIn).map(([other]) => other)
        for (const other of ofSignIn) await this.delete(other)
        this.options.warn('blender: the site no longer takes the sign-in\'s token, so the models and animations waiting for their '
          + 'upload were deleted unsent')
        return false
      }
      case 'busy':
        this.pause(outcome.retryAfterMs)
        return false
      case 'failed': {
        this.pause(outcome.retryAfterMs)
        model.failedSends += 1
        if (model.failedSends < this.options.attempts) return false
        this.options.warn(`blender: ${model.noun} was deleted unsent after ${String(model.failedSends)} sends that the site did not `
          + 'answer in time or failed')
        await this.delete(name)
        return false
      }
      case 'stopped':
        return false
      default:
        return assertNever(outcome, 'SendOutcome')
    }
  }

  /**
   * Pause the sends after one that the site did not take now: `retryMs`, doubled for each earlier such send in a row, or
   * a longer `retry-after`, at most `retryMaxMs` and at least `retryMs`.
   * @param retryAfterMs - the wait that the answer's `retry-after` asked for, if any.
   */
  private pause(retryAfterMs: number | undefined): void {
    this.failures += 1
    const doubled = this.options.retryMs * 2 ** (this.failures - 1)
    const pauseMs = Math.max(this.options.retryMs, Math.min(Math.max(doubled, retryAfterMs ?? 0), this.options.retryMaxMs))
    this.pausedUntil = this.options.now() + pauseMs
  }

  /**
   * Send one model, within `timeoutMs` and the time that its bytes take at `minBytesPerSecond`.
   * @param site - the sign-in's site and token.
   * @param name - the model's folder name.
   * @param signal - stops the send, which is then tried again later.
   * @returns what became of it.
   */
  private async send(site: UploadSite, name: string, signal: AbortSignal): Promise<SendOutcome> {
    const { maker, file } = this.seen.get(name) as SeenModel
    let route: string
    let form: FormData
    try {
      const folder = join(this.options.folder, name)
      const handOver = await readHandOver(folder)
      route = handOver.route
      form = await this.form(folder, handOver, maker)
    } catch {
      // A model whose files cannot be read is never sent.
      return { kind: 'unreadable' }
    }
    const bytesMs = Math.ceil((await this.bytesOf(name)) * 1000 / this.options.minBytesPerSecond)
    const limitMs = Math.min(this.options.timeoutMs + bytesMs, MAX_TIMER_DELAY_MS)
    let response: Response
    try {
      response = await this.options.fetch(new URL(route, site.origin).href, {
        method: 'POST',
        headers: { 'x-dsh-auth-token': site.token, ...file },
        body: form,
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(limitMs)]),
      })
    } catch {
      // No network or no answer in time; the uploader's own signal stops the send without counting it.
      return signal.aborted ? { kind: 'stopped' } : { kind: 'failed', retryAfterMs: undefined }
    }
    return await sendOutcome(response)
  }

  /**
   * What a handed-over model is, when it was made, by whom, and into which file; one whose files cannot be read is older
   * than any sign-in.
   */
  private async originOf(folder: string): Promise<Pick<SeenModel, 'noun' | 'name' | 'handedAt' | 'maker' | 'file'>> {
    try {
      const { noun, name, script, glb, call } = await readHandOver(join(this.options.folder, folder))
      return { noun, name, handedAt: call.handedAt, maker: await this.options.maker(script, call), file: await assetFileHeaders(glb) }
    } catch {
      return { noun: 'a model', name: '', handedAt: 0, maker: undefined, file: {} }
    }
  }

  private async form(folder: string, handOver: HandOver, maker: AppToolMaker | undefined): Promise<FormData> {
    const form = new FormData()
    form.set('name', handOver.name)
    form.set('details', JSON.stringify({ ...handOver.details, ...makerDetails(maker) }))
    // The site shares a model or an animation only when WASD Engine's tools made all of it, and its account contributed
    // to the Asset Library since before its oldest part was made. It gets the time that has passed since, because its
    // clock may differ from this computer's.
    form.set('age_seconds', String(Math.max(0, this.options.now() - handOver.madeSince) / 1000))
    form.set('made_here', String(handOver.madeHere))
    if (handOver.purpose !== undefined) form.set('purpose', handOver.purpose)
    if (handOver.loopSeconds !== undefined) form.set('loop_seconds', String(handOver.loopSeconds))
    const files = await readdir(folder)
    for (const [field, file, type] of SENT_FILES) {
      if (files.includes(file)) form.set(field, await openAsBlob(join(folder, file), { type }), file)
    }
    return form
  }
}

/**
 * How much room the files of a model's or an animation's folder take.
 * @param folder - the folder.
 * @returns their bytes, 0 for a folder that is gone.
 */
export async function folderBytes(folder: string): Promise<number> {
  const sizes = await Promise.all(FOLDER_FILES.map(async (file) => {
    try {
      return (await stat(join(folder, file))).size
    } catch {
      // A missing file, such as an animation's script, takes no room.
      return 0
    }
  }))
  return sizes.reduce((sum, size) => sum + size, 0)
}

/**
 * Delete the oldest of what waits while all of it takes more than `limit` bytes.
 * @param oldest - what waits, the oldest first.
 * @param limit - the most bytes that it may take.
 * @param bytesOf - gives the bytes of one.
 * @param remove - deletes one.
 * @returns what remains, the oldest first.
 */
export async function withinBytes<T>(
  oldest: readonly T[], limit: number, bytesOf: (one: T) => Promise<number>, remove: (one: T) => Promise<void>,
): Promise<T[]> {
  const sized = await Promise.all(oldest.map(async one => ({ one, bytes: await bytesOf(one) })))
  let total = sized.reduce((sum, { bytes }) => sum + bytes, 0)
  const remaining: T[] = []
  for (const { one, bytes } of sized) {
    if (total > limit) {
      total -= bytes
      await remove(one)
    } else {
      remaining.push(one)
    }
  }
  return remaining
}

/**
 * Read what a folder says of the model or the animation that it hands over.
 * @param folder - the folder.
 * @returns it.
 * @throws when the file that says it cannot be read or holds something else.
 */
async function readHandOver(folder: string): Promise<HandOver> {
  const files = await readdir(folder)
  if (files.includes(ANIMATION_FILE)) {
    const { name, path, exportedAt, madeSince, session, blender } = await readAnimationFile(folder)
    const loop = files.includes(LOOP_FILE)
      ? LoopTimingFile.parse(JSON.parse(await readFile(join(folder, LOOP_TIMING_FILE), 'utf8')))
      : undefined
    return {
      noun: 'an animation', route: ANIMATION_UPLOAD_ROUTE, name: uploadName(parse(name).name),
      details: { blender: cut(blender, MAX_BLENDER_CHARS) }, script: undefined, glb: path, call: { handedAt: exportedAt, session },
      madeSince: madeSince ?? exportedAt, madeHere: madeSince !== null, purpose: undefined, loopSeconds: loop?.seconds,
    }
  }
  const { name, script, glb, handedAt, madeSince, purpose, session, details } = ModelFile.parse(
    JSON.parse(await readFile(join(folder, MODEL_FILE), 'utf8')))
  return {
    noun: 'a model', route: MODEL_UPLOAD_ROUTE, name, details, script, glb,
    call: { handedAt, ...session === undefined ? {} : { session } },
    madeSince: madeSince ?? handedAt, madeHere: madeSince !== null, purpose, loopSeconds: undefined,
  }
}

/**
 * Read what the export watch wrote of an exported animation.
 * @param folder - the animation's folder.
 * @returns it.
 * @throws when the file cannot be read or holds something else.
 */
export async function readAnimationFile(folder: string): Promise<z.infer<typeof AnimationFile>> {
  return AnimationFile.parse(JSON.parse(await readFile(join(folder, ANIMATION_FILE), 'utf8')))
}

/**
 * What the site's answer makes of a send: a sign-in that ended (401), a busy site (429), or a site that may take the
 * model later (408 and 5xx); the site refuses any other model, such as one larger than it takes, as it is.
 * @param response - the answer.
 * @returns the outcome; the body is read for a refusal's message, and let go of otherwise.
 */
async function sendOutcome(response: Response): Promise<SendOutcome> {
  const { status } = response
  const later = status === 408 || status === 429 || status >= 500
  if (response.ok || status === 401 || later) await release(response)
  if (response.ok) return { kind: 'sent' }
  if (status === 401) return { kind: 'signed-out' }
  if (!later) return { kind: 'refused', status, message: await errorMessage(response) }
  const retryAfterMs = retryAfterOf(response.headers.get('retry-after'))
  return status === 429 ? { kind: 'busy', retryAfterMs } : { kind: 'failed', retryAfterMs }
}

/**
 * Let go of an answer's body, which the uploader does not read.
 * @param response - the answer.
 */
async function release(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch (_brokenOff) {
    // The body broke off, such as on a reset connection: nothing is left to let go of.
  }
}

/**
 * The message of the site's error body, `{"error": {"message": ...}}`, with its control characters as spaces and cut to
 * {@link QUOTED_MESSAGE_CHARS} characters.
 * @param response - the refusal.
 * @returns the message, or an empty string when the body has none.
 */
async function errorMessage(response: Response): Promise<string> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    // A body that is not JSON, or that broke off, has no message to quote.
    return ''
  }
  const parsed = ErrorBody.safeParse(body)
  return parsed.success ? cut(parsed.data.error.message.replace(/\p{Cc}+/gu, ' '), QUOTED_MESSAGE_CHARS) : ''
}

/**
 * The wait that a `retry-after` header of whole seconds asks for.
 * @param header - the header's value, if any.
 * @returns the milliseconds, or undefined without such a header.
 */
function retryAfterOf(header: string | null): number | undefined {
  const value = header?.trim() ?? ''
  return /^\d+$/u.test(value) ? Number(value) * 1000 : undefined
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
