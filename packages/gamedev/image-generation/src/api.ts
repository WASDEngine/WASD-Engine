/**
 * The WASD Engine API's image route, which makes images with Google's Nano Banana 2.1 and prices them against the
 * signed-in account: `POST /v1/images/generate`. Each call sends the account's token in `x-dsh-auth-token` and never
 * follows redirects. A failed call throws {@link ImageRequestError} with a message that says what the agent or the user
 * can do and a code that says what failed, and {@link classifyFailure} tells the set runner what such a failure means
 * for the item and the set. {@link waitingFetch} sends the requests.
 * @module @deepseek-ai/dsh-image-generation/src/api
 */
import { z } from 'zod'
import type { Dispatcher } from 'undici'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { gatewayStatusFailure, requestNeverSent, retryAfterSeconds, type GatewayPauses, type SetFailure } from '@deepseek-ai/dsh-game-mcp/kit'
import { IMAGE_ERROR, type ImageErrorCode } from './errors.ts'
import type { GeneratedImage, ImageAspectRatio, ImageFormat, ImageSize, SentImage } from './types.ts'

/** Largest image file the client reads; a 4K PNG stays well below it. */
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024

/** Largest error body the client reads. */
const MAX_ERROR_BYTES = 1024 * 1024

/**
 * How the gateway's refusal (422) begins when Nano Banana answered without an image, which one more try may fix and
 * which costs nothing.
 */
const NO_IMAGE_REFUSAL = 'Nano Banana answered without an image'

/**
 * The sentence that ends the message of a request that may have reached the API without an image coming back: the API
 * charges an image once it has it, also when the answer does not arrive.
 */
export const MAYBE_CHARGED = 'The image may have been made and charged.'

/**
 * Pause before an item is tried again after a connection that never sent its request, a 502, a 504, or the API's
 * refusal of an answer without an image.
 */
const RETRY_PAUSE_MS = 2_000

/** Pause before an item is tried again after a 503; a second 503 stops the set. */
const UNAVAILABLE_PAUSE_MS = 5_000

/** The pauses before an item that met a gateway status is tried again. */
const PAUSES: GatewayPauses = { retryMs: RETRY_PAUSE_MS, unavailableMs: UNAVAILABLE_PAUSE_MS }

/**
 * What a failed request met: an error status; a connection that never sent the request (`unsent`); no image back from
 * a request that may have reached the API, because the connection failed or the API answered without a file
 * (`unanswered`); a signed-out app; the API's refusal of an answer without an image (`no-image`); no answer within the
 * generation's time limit; or an image that the API answered with, and so charged, but that did not arrive whole.
 */
export type ImageFailureKind = 'status' | 'unsent' | 'unanswered' | 'signed-out' | 'no-image' | 'timeout' | 'lost'

/** What an {@link ImageRequestError} carries beside its message and status. */
export interface ImageFailureDetails {
  /** What the request met. Default: `status` with a status, else `unanswered`. */
  readonly kind?: ImageFailureKind | undefined
  /** Seconds the API asked to wait before trying again, from its `retry-after` header. */
  readonly retryAfterSeconds?: number | undefined
  /** The API's own message, when its error body had one. */
  readonly apiMessage?: string | undefined
}

/**
 * The code of a failed request: `IMAGE_ACCOUNT` for a signed-out app or a refused sign-in (401, 403),
 * `IMAGE_USAGE_LIMIT` for the usage limit (402), `IMAGE_BUSY` for a busy API (429), `IMAGE_NOT_SAVED` for an image whose
 * download broke off, and `IMAGE_REQUEST` for any other failure.
 * @param kind - what the request met.
 * @param status - the HTTP status, if a response arrived.
 * @returns the code.
 */
function requestCode(kind: ImageFailureKind, status: number | undefined): ImageErrorCode {
  if (kind === 'signed-out' || status === 401 || status === 403) return IMAGE_ERROR.account
  if (kind === 'lost') return IMAGE_ERROR.notSaved
  if (status === 402) return IMAGE_ERROR.usageLimit
  if (status === 429) return IMAGE_ERROR.busy
  return IMAGE_ERROR.request
}

/** A request the API refused or could not finish; the message is model-facing, and the code says what failed. */
export class ImageRequestError extends HarnessError {
  /** What the request met. */
  readonly kind: ImageFailureKind
  /** Seconds the API asked to wait before trying again, when it said. */
  readonly retryAfterSeconds: number | undefined
  /** The API's own message, when its error body had one. */
  readonly apiMessage: string | undefined
  /**
   * @param message - what happened and what to do.
   * @param status - the HTTP status, or undefined when no response arrived.
   * @param details - the failure's kind, the API's retry-after, and the API's own message.
   */
  constructor(message: string, readonly status?: number, details: ImageFailureDetails = {}) {
    const kind = details.kind ?? (status === undefined ? 'unanswered' : 'status')
    super(message, requestCode(kind, status))
    this.kind = kind
    this.retryAfterSeconds = details.retryAfterSeconds
    this.apiMessage = details.apiMessage
  }
}

/**
 * What a failed generation means for its item and for the set, as the set runner of `@deepseek-ai/dsh-game-mcp/kit`
 * reads it. A busy API (429) waits its retry-after and tries again. A connection that never sent the request, a 502 or
 * 504, and the API's refusal of an answer without an image (422) are tried once more; a 503 once more, and then the set
 * stops. A signed-out app, a refused sign-in (401, 403), and the usage limit (402) stop the set. Any other refusal, such
 * as Google's safety filters (422), fails the item alone. So does a request that may have reached the API without an
 * image coming back, as when the connection failed, the API answered without a file, or no answer came in the
 * generation's time limit, an image that did not arrive whole, and a failure on this computer: the API may have made and
 * charged that image, and trying again could pay for it twice.
 * @param error - what the generation threw.
 * @returns what the runner does.
 */
export function classifyFailure(error: unknown): SetFailure {
  if (!(error instanceof ImageRequestError)) return { kind: 'fail' }
  switch (error.kind) {
    case 'signed-out':
      return { kind: 'stop' }
    case 'no-image':
    case 'unsent':
      return { kind: 'retry', afterMs: RETRY_PAUSE_MS, times: 1 }
    case 'unanswered':
    case 'timeout':
    case 'lost':
      return { kind: 'fail' }
    case 'status':
      return gatewayStatusFailure(error.status, error.retryAfterSeconds, PAUSES)
  }
}

/** The signed-in account's credential for one request. */
export interface ImageAccess {
  /** The account's token. */
  readonly token: string
  /** Report that the API refused the token, which signs the account out when it is still the stored one. */
  reject(): Promise<void>
}

/** What the client needs from its plugin. */
export interface ImageApiOptions {
  /** Origin of the WASD Engine API, such as `https://api.wasdengine.com`. */
  readonly apiOrigin: string
  /**
   * The signed-in account's credential for a request URL.
   * @param url - the request URL.
   * @returns the credential, or undefined while signed out.
   */
  readonly access: (url: string) => Promise<ImageAccess | undefined>
  /** HTTP client; the plugin passes {@link waitingFetch}. */
  readonly fetch: typeof fetch
}

/**
 * `fetch` through the process's undici dispatcher, which routes by the proxy settings, waiting up to `waitMs` for an
 * answer's headers and for each part of its body. undici's own limits, 300 s each, are shorter than the API's longest
 * generations, and a generation they cut off may still be made and charged.
 * @param waitMs - how long a request waits for the answer's headers, and then for each part of its body.
 * @returns the HTTP client.
 */
export function waitingFetch(waitMs: number): typeof fetch {
  return async (input, init) => {
    const { Dispatcher1Wrapper, getGlobalDispatcher } = await import('undici')
    const limits = { headersTimeout: waitMs, bodyTimeout: waitMs }
    const waiting = getGlobalDispatcher().compose(dispatch => (options, handler) => dispatch({ ...options, ...limits }, handler))
    // Dispatcher1Wrapper lets the fetch of an older Node, whose undici is older than this one, use the dispatcher.
    // proxy-exempt: the process's dispatcher, which routes by the proxy settings, with the time limits of these requests.
    const request: RequestInit & { readonly dispatcher: Dispatcher } = { ...init, dispatcher: new Dispatcher1Wrapper(waiting) }
    return await fetch(input, request)
  }
}

/** One generation, as the tool asks for it. */
export interface GenerationRequest {
  readonly prompt: string
  /** Images to edit or to match, in the order the prompt refers to them. */
  readonly images: readonly SentImage[]
  readonly aspectRatio: ImageAspectRatio
  readonly size: ImageSize
}

const ErrorJson = z.object({ error: z.object({ message: z.string() }) })

/** The file type of each image media type the API answers with. */
const FORMATS: Readonly<Record<string, ImageFormat>> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp' }

/**
 * Read a response body up to a size.
 * @throws ImageRequestError when it is larger.
 */
async function readBounded(response: Response, limit: number, signal: AbortSignal): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? Number.NaN)
  if (declared > limit) {
    await response.body?.cancel()
    throw new ImageRequestError(`WASD Engine answered with ${declared} bytes, more than the ${limit} this tool reads.`, response.status)
  }
  const chunks: Buffer[] = []
  let size = 0
  // Leaving the loop by a throw cancels the body through the iterator; the stream is locked to it meanwhile.
  for await (const chunk of response.body ?? []) {
    signal.throwIfAborted()
    size += chunk.byteLength
    if (size > limit) throw new ImageRequestError(`WASD Engine answered with more than the ${limit} bytes this tool reads.`, response.status)
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks, size)
}

/** A positive integer header, or undefined. */
function dimension(response: Response, name: string): number | undefined {
  const value = Number(response.headers.get(name))
  return Number.isInteger(value) && value > 0 ? value : undefined
}

/** The WASD Engine image API as the tool calls it. */
export class ImageApi {
  /** @param options - API origin, credential, and HTTP client. */
  constructor(private readonly options: ImageApiOptions) {}

  /**
   * Make one image.
   * @param request - the prompt, the images to send, and the image's shape and size.
   * @param signal - cancellation; a generation the API finished is still charged.
   * @returns the image file as the API returned it.
   * @throws ImageRequestError when the app is signed out, the request is never sent (kind `unsent`), the connection
   * fails after it opened or the API answers without an image file (kind `unanswered`, which the API may have charged),
   * the API refuses the request, or the image's download breaks off after the API answered with it, also when the
   * signal stops it (kind `lost`); the signal's reason when it aborts before the API answers with an image.
   */
  async generate(request: GenerationRequest, signal: AbortSignal): Promise<GeneratedImage> {
    const url = new URL('/v1/images/generate', this.options.apiOrigin).href
    const access = await this.options.access(url)
    if (access === undefined) {
      throw new ImageRequestError('WASD Engine is signed out, and images are made through the signed-in account. Ask the user to sign in to WASD Engine, then try again.', undefined, { kind: 'signed-out' })
    }
    const body = {
      prompt: request.prompt,
      images: request.images.map(image => ({ mime_type: image.mimeType, data: image.data.toString('base64') })),
      aspect_ratio: request.aspectRatio,
      size: request.size,
    }
    let response: Response
    try {
      response = await this.options.fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'x-dsh-auth-token': access.token, 'accept': 'image/*', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    } catch (error) {
      signal.throwIfAborted()
      const why = error instanceof Error ? error.message : String(error)
      if (requestNeverSent(error)) throw new ImageRequestError(`Cannot reach WASD Engine at ${this.options.apiOrigin}: ${why}`, undefined, { kind: 'unsent' })
      throw new ImageRequestError(`The connection to WASD Engine at ${this.options.apiOrigin} failed before it answered: ${why}. ${MAYBE_CHARGED}`, undefined, { kind: 'unanswered' })
    }
    if (!response.ok) {
      if (response.status === 401) await access.reject()
      throw await this.failure(response, signal)
    }
    const format = FORMATS[(response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '']
    let data: Buffer
    try {
      data = await readBounded(response, MAX_IMAGE_BYTES, signal)
    } catch (error) {
      // The API charges an image when it answers with it, so the caller learns that this one was paid for, also when
      // the signal stopped its download.
      const why = signal.aborted ? 'the download was stopped' : error instanceof Error ? error.message : String(error)
      throw new ImageRequestError(`The image was made, but its download broke off: ${why}`, response.status, { kind: 'lost' })
    }
    const width = dimension(response, 'x-image-width')
    const height = dimension(response, 'x-image-height')
    if (format === undefined || data.byteLength === 0 || width === undefined || height === undefined) {
      throw new ImageRequestError(`WASD Engine answered without an image file. ${MAYBE_CHARGED}`, response.status, { kind: 'unanswered' })
    }
    return { data, format, width, height }
  }

  private async failure(response: Response, signal: AbortSignal): Promise<ImageRequestError> {
    let message: string | undefined
    try {
      const parsed = ErrorJson.safeParse(JSON.parse((await readBounded(response, MAX_ERROR_BYTES, signal)).toString('utf8')))
      if (parsed.success) message = parsed.data.error.message
    } catch (error) {
      signal.throwIfAborted()
      // A body that is not the API's error JSON: the status alone explains the failure.
      if (!(error instanceof SyntaxError || error instanceof ImageRequestError)) throw error
    }
    const status = response.status
    const details: ImageFailureDetails = { retryAfterSeconds: retryAfterSeconds(response), apiMessage: message }
    switch (status) {
      case 401:
        return new ImageRequestError('The WASD Engine sign-in has expired. Ask the user to sign in to WASD Engine again, then try again.', status, details)
      case 402:
        return new ImageRequestError(`${message ?? 'Usage limit reached.'} Pass this on to the user, then try again once they have upgraded their WASD Engine plan or turned on auto recharge.`, status, details)
      case 403:
        return new ImageRequestError(message ?? 'WASD Engine refused the signed-in account.', status, details)
      case 429:
        return new ImageRequestError('Image generation is busy. Wait a few seconds, then try again.', status, details)
      default:
        // The API's own messages for its failures already say when to try again.
        if (message === undefined) return new ImageRequestError(`WASD Engine could not make this image (HTTP ${status}). Try again later.`, status, details)
        if (status >= 500) return new ImageRequestError(`WASD Engine could not make this image (HTTP ${status}): ${message}`, status, details)
        return new ImageRequestError(`Nano Banana could not make this image: ${message}`, status, {
          ...details,
          ...status === 422 && message.startsWith(NO_IMAGE_REFUSAL) ? { kind: 'no-image' } : {},
        })
    }
  }
}
