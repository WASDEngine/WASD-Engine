/**
 * The WASD Engine site as the plugins call it: requests to its API that never follow a redirect and carry the
 * signed-in account's token in `x-dsh-auth-token` when there is one, and its JSON answers and error bodies, which every
 * caller reads alike. Each caller names how its failures read ({@link SiteFailures}), so they keep its error class and
 * words. A failure to reach the site names the reasons that `fetch` wraps. A file body ({@link SiteFile}) is read from
 * one open handle as the request sends it, and an upload that breaks off before the whole file was read is sent again,
 * as is one that the site refuses while the account has another upload running. One whose answer was lost after the
 * whole file was read is looked up on the site, which may have stored the file all the same.
 * @module @deepseek-ai/dsh-wasd-plugins/src/site-client
 */
import type { FileHandle } from 'node:fs/promises'
import { open } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'
import type { Dispatcher } from 'undici'
import { fetchFailureText } from '@deepseek-ai/dsh-game-mcp/kit'
import { z } from 'zod'

/** The signed-in site: its origin and the account's token. */
export interface SiteAccess {
  /** Origin of the WASD Engine site, such as `https://app.wasdengine.com`. */
  readonly origin: string
  /** The signed-in account's token; empty for a public route. */
  readonly token: string
  /** `accountKey` of the signed-in account (`game-link.ts`), when the app knows the account's ID. */
  readonly account?: string
}

/** How a caller's failures read. */
export interface SiteFailures {
  /**
   * Builds the caller's error.
   * @param message - what went wrong and what to do.
   * @param code - the site's error code, when it sent one.
   * @param options - the cause.
   * @returns the error.
   */
  readonly error: (message: string, code?: string, options?: ErrorOptions) => Error
  /** What the user does once signed in again, such as `try again`. */
  readonly again: string
  /** The site's error codes that read as messages of their own, with those messages. */
  readonly codes?: Readonly<Record<string, string>>
}

/** A request body and its media type. */
export interface SiteBody {
  /** The body. */
  readonly data: BodyInit
  /** Its `content-type`. */
  readonly type: string
}

/** A file sent as the request body. */
export interface SiteFile {
  /** Absolute path of the file. */
  readonly file: string
  /** Its `content-type`. */
  readonly type: string
  /**
   * Reads what the site stored of this upload, for one whose answer was lost after the whole file was sent: the JSON
   * that the upload's own answer would have held, or undefined while the site has not stored it. When it throws, that
   * stays open, and the next look asks again. An upload without it is not looked up, and it must be one whose file
   * replaces what an earlier upload of it stored, because it may be sent twice.
   * @param site - the client's own calls, with the time limit of one look.
   * @param bytes - the file's size.
   * @returns the upload's answer, or undefined.
   */
  readonly stored?: (site: SiteClient, bytes: number) => Promise<object | undefined>
}

/**
 * Milliseconds before each new attempt of a file upload that broke off before the whole file was read: two attempts
 * after the first.
 */
export const UPLOAD_RETRY_MS: readonly number[] = [2_000, 8_000]

/**
 * Milliseconds in all that a file upload waits when the site refuses it for now. The site takes one upload of an account
 * at a time, and keeps one whose connection broke for a minute, in case the rest of it still arrives.
 */
const TURN_WAIT_MS = 120_000

/**
 * Milliseconds a file upload waits for the site's answer once the file is sent, and then for each part of that answer:
 * as long as the site holds a connection open without traffic. The site answers once it has stored the file, which for
 * a large build can take longer than the 300 s that `fetch` waits by itself.
 */
const UPLOAD_ANSWER_MS = 650_000

/** Milliseconds before each look for a file whose upload lost its answer, three minutes in all. */
const LOOK_MS: readonly number[] = [0, 5_000, 10_000, 15_000, 30_000, 60_000, 60_000]

/** Bytes of a file for which the looks go on for another minute, as the site stores a large build for minutes. */
const BYTES_PER_LOOK = 480 * 1024 * 1024

/** Milliseconds one look may take. */
const LOOK_TIMEOUT_MS = 30_000

/**
 * When to look for a file whose upload lost its answer: at once, then at growing intervals for three minutes, past
 * which a server that the site is replacing stores nothing more, and for another minute per 480 MiB of the file.
 * @param bytes - the file's size.
 * @returns the milliseconds before each look.
 */
function lookPausesMs(bytes: number): readonly number[] {
  return [...LOOK_MS, ...Array.from({ length: Math.floor(bytes / BYTES_PER_LOOK) }, () => 60_000)]
}

/** Bytes read from an uploaded file at a time. */
const UPLOAD_CHUNK_BYTES = 1024 * 1024

const ErrorJson = z.object({
  // `error` in the site's own answers. A load balancer or a proxy that answers in the site's place has another body.
  type: z.string().optional(),
  error: z.object({ message: z.string(), type: z.string().optional(), code: z.string().optional() }),
})

/** An attempt of a file upload that ended without an answer of the site's. */
interface LostUpload {
  /** Whether the whole file was read, so that the site may have stored it. */
  readonly whole: boolean
  /** The file's size. */
  readonly bytes: number
}

/**
 * How one attempt of a file upload ended: with the site's answer, with a server's on the way that answered in its place
 * ({@link fromGateway}), or with a connection that failed.
 */
type UploadEnd =
  | { readonly kind: 'answered'; readonly response: Response }
  | LostUpload & { readonly kind: 'gateway'; readonly response: Response }
  | LostUpload & { readonly kind: 'broken'; readonly error: unknown }

/**
 * What the looks for a lost upload found: its answer, that the site had not stored it at the last look, or nothing, as
 * the last look failed.
 */
type Lookup = { readonly kind: 'stored'; readonly response: Response } | { readonly kind: 'absent' | 'unknown' }

/**
 * How long the site asks an upload to wait that it refused for now, as while another upload of the account runs.
 * @param response - the site's answer.
 * @returns the milliseconds, or undefined for an answer that asks for no wait.
 */
function askedWaitMs(response: Response): number | undefined {
  const seconds = response.status === 429 ? Number(response.headers.get('retry-after')) : 0
  return seconds > 0 ? seconds * 1_000 : undefined
}

/** The end of the error of an upload that the site may have stored. */
const MAYBE_STORED = ' The whole file was sent before the connection broke, so WASD Engine may have stored it.'

/** One caller's view of the site's API. */
export class SiteClient {
  /**
   * @param access - the signed-in site.
   * @param fetchUrl - HTTP client.
   * @param signal - cancellation of every call.
   * @param failures - how the caller's failures read.
   * @param uploadRetryMs - milliseconds before each new attempt of a file upload that broke off.
   */
  constructor(
    private readonly access: SiteAccess,
    private readonly fetchUrl: typeof fetch,
    private readonly signal: AbortSignal,
    private readonly failures: SiteFailures,
    private readonly uploadRetryMs: readonly number[] = UPLOAD_RETRY_MS,
  ) {}

  /**
   * Send one request to the site's API. A file body is read from one open handle as the request sends it, so a program
   * that touches the file meanwhile, such as a backup or a virus scanner, does not break the upload, and its length is
   * declared. The answer to a file upload is read whole before the file closes.
   *
   * An upload that breaks off before the whole file was read is sent again after each of the client's retry delays: the
   * site stores nothing of a body it did not get whole. One that breaks off later may have been stored, or may still be
   * stored, so it is never sent again. The client looks for it ({@link SiteFile.stored}) and answers with what the site
   * stored, or fails, saying what it knows. An upload that a server on the way answers in the site's place with a 502
   * or 504, as when a deploy of the site cuts it off, is sent once more, unless the client finds it on the site first,
   * or cannot look. An upload that the site refuses with a 429 is sent again after the wait that its answer asks for,
   * as long as those waits stay within two minutes in all: the site stored nothing of it. When the attempt before the
   * refused one went out whole, though, the site may be storing that one still, so the upload fails and says so.
   * @param method - HTTP method.
   * @param path - path on the site, with any query.
   * @param body - the request body, if any.
   * @returns the response, whatever its status.
   * @throws {Error} the caller's, when the site cannot be reached; the abort reason when the signal aborts; the file
   * system's error when the file cannot be opened.
   */
  async call(method: string, path: string, body?: SiteBody | SiteFile): Promise<Response> {
    if (body !== undefined && 'file' in body) return await this.upload(method, path, body)
    try {
      return await this.send(method, path, body)
    } catch (error) {
      if (this.signal.aborted) throw error
      throw this.unreachable(error, '')
    }
  }

  private async upload(method: string, path: string, body: SiteFile): Promise<Response> {
    let breaks = 0
    let resent = false
    let patienceMs = TURN_WAIT_MS
    // How the attempt ended whose whole file went out, which the site had not stored yet when it was sent once more.
    let pending: string | undefined
    for (;;) {
      const end = await this.sendFile(method, path, body)
      if (end.kind === 'answered') {
        const waitMs = askedWaitMs(end.response)
        if (waitMs === undefined || waitMs > patienceMs) return end.response
        if (pending !== undefined) throw this.stillAbsent(pending)
        patienceMs -= waitMs
        await setTimeout(waitMs, undefined, { signal: this.signal })
        continue
      }
      const looked = end.whole && body.stored !== undefined ? await this.lookUp(body.stored, end.bytes) : undefined
      if (looked?.kind === 'stored') return looked.response
      if (end.kind === 'gateway') {
        const why = `a server on the way answered HTTP ${String(end.response.status)}`
        if (looked?.kind === 'unknown') throw this.failures.error(`Cannot reach WASD Engine at ${this.access.origin}: ${why}.${MAYBE_STORED}`)
        if (resent && looked?.kind === 'absent') throw this.stillAbsent(why)
        if (resent) return end.response
        resent = true
        if (looked?.kind === 'absent') pending = why
        await setTimeout(this.uploadRetryMs[0], undefined, { signal: this.signal })
        continue
      }
      if (looked?.kind === 'absent') throw this.stillAbsent(fetchFailureText(end.error), { cause: end.error })
      if (end.whole) throw this.unreachable(end.error, MAYBE_STORED)
      const delay = this.uploadRetryMs[breaks]
      breaks++
      if (delay === undefined) {
        const times = breaks === 1 ? '' : `, ${String(breaks)} times`
        throw this.unreachable(end.error, ` The upload broke off before the whole file was sent${times}.`)
      }
      await setTimeout(delay, undefined, { signal: this.signal })
    }
  }

  private async sendFile(method: string, path: string, body: SiteFile): Promise<UploadEnd> {
    const handle = await open(body.file, 'r')
    try {
      const { size: bytes } = await handle.stat()
      const progress = { read: 0 }
      try {
        const sent = { data: fileStream(handle, bytes, progress), type: body.type }
        const answer = await this.send(method, path, sent, bytes)
        const { status, statusText, headers } = answer
        const response = new Response(await answer.arrayBuffer(), { status, statusText, headers })
        if (await fromGateway(response)) return { kind: 'gateway', response, whole: progress.read >= bytes, bytes }
        return { kind: 'answered', response }
      } catch (error) {
        if (this.signal.aborted) throw error
        return { kind: 'broken', error, whole: progress.read >= bytes, bytes }
      }
    } finally {
      await handle.close()
    }
  }

  private async lookUp(stored: NonNullable<SiteFile['stored']>, bytes: number): Promise<Lookup> {
    let kind: 'absent' | 'unknown' = 'unknown'
    for (const pause of lookPausesMs(bytes)) {
      await setTimeout(pause, undefined, { signal: this.signal })
      const signal = AbortSignal.any([this.signal, AbortSignal.timeout(LOOK_TIMEOUT_MS)])
      try {
        const answer = await stored(new SiteClient(this.access, this.fetchUrl, signal, this.failures), bytes)
        if (answer !== undefined) return { kind: 'stored', response: Response.json(answer) }
        kind = 'absent'
      } catch (_notAnswered) {
        this.signal.throwIfAborted()
        kind = 'unknown'
      }
    }
    return { kind }
  }

  private async send(method: string, path: string, body: SiteBody | undefined, length?: number): Promise<Response> {
    const init: RequestInit & { duplex?: 'half' } = {
      method,
      redirect: 'error',
      signal: this.signal,
      headers: {
        ...this.access.token === '' ? {} : { 'x-dsh-auth-token': this.access.token },
        ...body === undefined ? {} : { 'content-type': body.type },
        ...length === undefined ? {} : { 'content-length': String(length) },
      },
      ...body === undefined ? {} : { body: body.data },
      // Node's fetch sends a stream body only in half duplex.
      ...body?.data instanceof ReadableStream ? { duplex: 'half' } : {},
    }
    const url = new URL(path, this.access.origin)
    return await this.fetchUrl(url, length === undefined ? init : await withUploadLimits(init))
  }

  /** The caller's error for an upload that the site had not stored at the last look for it, but may still store. */
  private stillAbsent(why: string, options?: ErrorOptions): Error {
    return this.failures.error(`The connection to WASD Engine at ${this.access.origin} broke after the whole file was sent: ${why}. WASD Engine had still not stored it minutes later, but may do so yet: look at the game's page before you ${this.failures.again}.`, undefined, options)
  }

  private unreachable(error: unknown, note: string): Error {
    const why = fetchFailureText(error)
    return this.failures.error(`Cannot reach WASD Engine at ${this.access.origin}: ${note === '' ? why : `${why}.${note}`}`, undefined, { cause: error })
  }

  /**
   * The caller's error for a response that failed: an expired sign-in, one of the site's codes that reads as a message
   * of its own, the site's message, or its status when it sent none or a server on the way failed in its place.
   * @param response - the failed response, whose body this reads.
   * @param doing - what the request did, such as `list the game's servers`.
   * @returns the error.
   */
  async failure(response: Response, doing: string): Promise<Error> {
    const body = await errorBody(response)
    const message = body?.error.message
    const code = body?.error.code ?? body?.error.type
    const { error, again, codes } = this.failures
    if (response.status === 401) return error(`The WASD Engine sign-in has expired. Ask the user to sign in to WASD Engine again, then ${again}.`, code)
    const coded = code === undefined ? undefined : codes?.[code]
    if (coded !== undefined) return error(coded, code)
    if (message === undefined || (response.status >= 500 && body?.type !== 'error')) {
      return error(`WASD Engine could not ${doing} (HTTP ${response.status}). Try again later.`, code)
    }
    return error(`WASD Engine could not ${doing}: ${message}`, code)
  }

  /**
   * A successful response's JSON body.
   * @param response - the response.
   * @param schema - what the body must be.
   * @param doing - what the request did.
   * @returns the body.
   * @throws {Error} the caller's {@link failure} for a failed response, or one saying that the site answered unexpectedly
   * or that the connection broke off during the answer; the abort reason when the signal aborts.
   */
  async json<T>(response: Response, schema: z.ZodType<T>, doing: string): Promise<T> {
    if (!response.ok) throw await this.failure(response, doing)
    let body: unknown
    try {
      body = await response.json()
    } catch (error) {
      if (this.signal.aborted) throw error
      if (!(error instanceof SyntaxError)) throw this.unreachable(error, '')
      // A body that is not JSON, such as a network's sign-in page in the site's place, fails the schema below.
    }
    const parsed = schema.safeParse(body)
    if (!parsed.success) throw this.failures.error(`WASD Engine answered in an unexpected way while trying to ${doing}.`)
    return parsed.data
  }
}

/**
 * The error JSON of a failed response.
 * @param response - the response, whose body this reads.
 * @returns the error, or undefined for any other body.
 */
async function errorBody(response: Response): Promise<z.infer<typeof ErrorJson> | undefined> {
  let body: unknown
  try {
    body = await response.json()
  } catch (_notJson) {
    // SyntaxError: a body that is not JSON fails the schema below, and the status alone explains the failure.
  }
  return ErrorJson.safeParse(body).data
}

/**
 * Whether a server on the way, such as the site's load balancer or a proxy, answered a request in the site's place: a
 * 502 or 504 without the site's own error JSON.
 * @param response - the answer, whose body stays unread.
 * @returns true for such an answer.
 */
async function fromGateway(response: Response): Promise<boolean> {
  if (response.status !== 502 && response.status !== 504) return false
  return (await errorBody(response.clone()))?.type !== 'error'
}

/* jscpd:ignore-start -- the sound and image plugins wait for the WASD Engine API the same way, and share no runtime
 * package with this one that may load undici. */
/**
 * A request's options with the process's undici dispatcher, which routes by the proxy settings, and the time limits of
 * an upload: {@link UPLOAD_ANSWER_MS} for the answer's headers and for each part of its body.
 * @param init - the request's options.
 * @returns the options to pass to `fetch`.
 */
async function withUploadLimits(init: RequestInit): Promise<RequestInit> {
  const { Dispatcher1Wrapper, getGlobalDispatcher } = await import('undici')
  const limits = { headersTimeout: UPLOAD_ANSWER_MS, bodyTimeout: UPLOAD_ANSWER_MS }
  const waiting = getGlobalDispatcher()
    .compose(dispatch => (options, handler) => dispatch({ ...options, ...limits }, handler))
  // Dispatcher1Wrapper lets the fetch of an older Node, whose undici is older than this one, use the dispatcher.
  const dispatcher = new Dispatcher1Wrapper(waiting)
  // proxy-exempt: the process's dispatcher, which routes by the proxy settings, with the time limits of an upload.
  const request: RequestInit & { readonly dispatcher: Dispatcher } = { ...init, dispatcher }
  return request
}
/* jscpd:ignore-end */

/**
 * A stream of a file's first `size` bytes, read from its open handle at each byte's position, that counts the bytes it
 * read in `progress`. It reads nothing ahead of the request, so nothing counts while no connection is open. A file that
 * shrank since its size was read ends the stream short of the declared length, which fails the request.
 * @param handle - the open file.
 * @param size - bytes to send.
 * @param progress - the bytes read so far.
 * @param progress.read - the count.
 * @returns the stream.
 */
function fileStream(handle: FileHandle, size: number, progress: { read: number }): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const left = size - progress.read
      const chunk = new Uint8Array(Math.min(UPLOAD_CHUNK_BYTES, left))
      const { bytesRead } = left === 0 ? { bytesRead: 0 } : await handle.read(chunk, 0, chunk.byteLength, progress.read)
      if (bytesRead === 0) {
        controller.close()
        return
      }
      progress.read += bytesRead
      controller.enqueue(chunk.subarray(0, bytesRead))
    },
  }, { highWaterMark: 0 })
}
