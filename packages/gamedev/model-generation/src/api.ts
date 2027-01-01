/**
 * The WASD Engine API's 3D model routes, which make textured models of images and price them against the signed-in
 * account: `POST /v1/3d/generate` starts a task, `GET /v1/3d/tasks/<id>` says how far it is and, once its model is
 * finished, links to the file, and `DELETE /v1/3d/tasks/<id>` cancels it, which costs nothing. Each request sends the
 * account's token in `x-dsh-auth-token` and never follows redirects; the file's link needs no token and gets none. A
 * failure is a {@link ModelGenerationError} whose message says what the agent or the user can do: the API's own words
 * where it gave any, since they say whether and when to ask again.
 * @module @deepseek-ai/dsh-model-generation/src/api
 */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import { fetchFailureText, isDownloadUrl, readBounded, requestNeverSent, type GatewayAccess } from '@deepseek-ai/dsh-game-mcp/kit'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { MODEL3D_ERROR, ModelGenerationError, type Model3dErrorCode } from './errors.ts'
import type { FinishedTask, ModelFile, ModelTask, ModelTaskId, SentImage } from './types.ts'

/** Largest model file the client reads; one of the most triangles, with its textures, stays well below it. */
export const MAX_MODEL_BYTES = 256 * 1024 * 1024

/** Largest answer the client reads from a route: a task or an error. */
const MAX_ANSWER_BYTES = 1024 * 1024

/** Longest wait for the answer to a start, with the upload of its image. */
const START_LIMIT_MS = 300_000

/** Longest wait for the answer to a look at a task or to its cancellation. */
const LOOK_LIMIT_MS = 30_000

/** The code of the time limit on the wait for an answer. */
const ANSWER_TIMEOUT = 'MODEL3D_ANSWER_TIMEOUT'

/** What follows the failure of a start that may have reached the API, whose task then runs without anyone knowing its id. */
const MAYBE_STARTED = 'The model may be in the making all the same, and is charged once it is finished.'

/** An id of a task, which goes into the path of a request. */
const TASK_ID = /^[A-Za-z0-9-]{1,64}$/u

const ErrorJson = z.object({ type: z.literal('error'), error: z.object({ message: z.string().min(1) }) })

const TASK_FIELDS = {
  task_id: z.string().regex(TASK_ID),
  model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u),
}

const TaskJson = z.discriminatedUnion('status', [
  z.object({ ...TASK_FIELDS, status: z.literal('queued') }),
  z.object({ ...TASK_FIELDS, status: z.literal('running'), progress: z.number().int().min(0).max(100) }),
  z.object({
    ...TASK_FIELDS,
    status: z.literal('success'),
    file: z.object({
      url: z.string().refine(isDownloadUrl),
      bytes: z.number().int().min(1).max(MAX_MODEL_BYTES),
      sha256: z.string().regex(/^[0-9a-f]{64}$/u),
    }),
  }),
  z.object({ ...TASK_FIELDS, status: z.literal('failed'), error: z.string() }),
])

/** What the client needs from its plugin. */
export interface ModelApiOptions {
  /** Origin of the WASD Engine API, such as `https://api.wasdengine.com`. */
  readonly apiOrigin: string
  /**
   * The signed-in account's credential for a request URL.
   * @param url - the request URL.
   * @returns the credential, or undefined while signed out.
   */
  readonly access: (url: string) => Promise<GatewayAccess | undefined>
  /** HTTP client. */
  readonly fetch: typeof fetch
}

/** One 3D model, as the tool asks for it. */
export interface ModelRequest {
  readonly image: SentImage
  /** Most triangles. */
  readonly faces: number
  /** Height in meters; undefined makes the longest side 1 m. */
  readonly height: number | undefined
}

/**
 * The id of a task that a call names.
 * @param value - the call's argument.
 * @returns the id, or undefined when no task can have it.
 */
export function modelTaskId(value: string): ModelTaskId | undefined {
  const id = value.trim()
  return TASK_ID.test(id) ? brandString<ModelTaskId>(id) : undefined
}

/** The JSON value of an answer's body, or undefined for any other body, such as a proxy's page. */
function jsonOf(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text)
    return value
  } catch (_notJson) {
    // The caller words what it means that the API's JSON is missing.
    return undefined
  }
}

/** The task that an answer describes. */
function taskOf(text: string): ModelTask {
  const parsed = TaskJson.safeParse(jsonOf(text))
  if (!parsed.success) throw new ModelGenerationError('WASD Engine answered about the 3D model in an unexpected way.', MODEL3D_ERROR.request)
  const { data } = parsed
  const task = { id: brandString<ModelTaskId>(data.task_id), model: data.model }
  switch (data.status) {
    case 'queued':
      return { ...task, status: 'queued' }
    case 'running':
      return { ...task, status: 'running', progress: data.progress }
    case 'success':
      return { ...task, status: 'success', file: data.file }
    case 'failed':
      return { ...task, status: 'failed', reason: data.error }
  }
}

/** The code of an answer with an error status. */
function statusCode(status: number): Model3dErrorCode {
  if (status === 401 || status === 403) return MODEL3D_ERROR.account
  if (status === 402) return MODEL3D_ERROR.usageLimit
  if (status === 429) return MODEL3D_ERROR.busy
  return status >= 500 ? MODEL3D_ERROR.unavailable : MODEL3D_ERROR.request
}

/**
 * The failure of an answer with an error status, in the API's own words when its body has any.
 * @param status - the HTTP status.
 * @param text - the body.
 * @param starting - whether the request was to start a model.
 */
function refusal(status: number, text: string, starting: boolean): ModelGenerationError {
  const message = ErrorJson.safeParse(jsonOf(text)).data?.error.message
  const code = statusCode(status)
  switch (status) {
    case 401:
      return new ModelGenerationError('The WASD Engine sign-in has expired. Ask the user to sign in to WASD Engine again, then try again.', code)
    case 402:
      return new ModelGenerationError(`${message ?? 'Usage limit reached.'} Pass this on to the user, then try again once they have more AI usage.`, code)
    default:
      if (message !== undefined) return new ModelGenerationError(message, code)
      // Without the API's own words, a server on the way answered, which may have passed the request on.
      return new ModelGenerationError(`WASD Engine did not take the request (HTTP ${String(status)}). Try again later.`
        + (starting && status >= 500 ? ` ${MAYBE_STARTED}` : ''), code)
  }
}

/** The WASD Engine 3D model API as the tool calls it. */
export class ModelApi {
  /** @param options - API origin, credential, and HTTP client. */
  constructor(private readonly options: ModelApiOptions) {}

  /**
   * Start the task that makes one model, which the account pays for once the model is finished.
   * @param request - the image, the most triangles, and the height.
   * @param signal - cancellation; a request that the API already took leaves a task behind.
   * @returns the task.
   * @throws ModelGenerationError when the app is signed out, the API does not answer or refuses the request; the signal's
   * reason when it aborts before the answer.
   */
  async start(request: ModelRequest, signal: AbortSignal): Promise<ModelTask> {
    const { image, faces, height } = request
    return await this.ask('POST', '/v1/3d/generate', START_LIMIT_MS, signal, JSON.stringify({
      image: { mime_type: image.mimeType, data: image.data.toString('base64') },
      faces,
      ...height === undefined ? {} : { height },
    }))
  }

  /**
   * Look how far a task of the account is.
   * @param id - the task.
   * @param signal - cancellation.
   * @returns the task; the link of a finished one is made anew by each look.
   * @throws as {@link start} does.
   */
  async look(id: ModelTaskId, signal: AbortSignal): Promise<ModelTask> {
    return await this.ask('GET', `/v1/3d/tasks/${id}`, LOOK_LIMIT_MS, signal)
  }

  /**
   * Cancel a task of the account, which costs nothing unless its model was finished before.
   * @param id - the task.
   * @param signal - ends the wait for the answer.
   * @throws as {@link start} does.
   */
  async cancel(id: ModelTaskId, signal: AbortSignal): Promise<void> {
    await this.ask('DELETE', `/v1/3d/tasks/${id}`, LOOK_LIMIT_MS, signal)
  }

  /**
   * Download a finished model, checked against the size and SHA-256 that the API gave.
   * @param task - the finished task.
   * @param signal - cancellation.
   * @returns the file's bytes.
   * @throws ModelGenerationError with code `MODEL3D_UNAVAILABLE` when they do not arrive whole; the signal's reason when
   * it aborts.
   */
  async download(task: FinishedTask, signal: AbortSignal): Promise<Buffer> {
    const { file } = task
    const failed = (message: string): ModelGenerationError => new ModelGenerationError(message, MODEL3D_ERROR.unavailable)
    let data: Buffer
    try {
      const response = await this.options.fetch(file.url, { redirect: 'error', signal })
      if (!response.ok) {
        await response.body?.cancel()
        throw failed(`The download of the 3D model failed with HTTP ${String(response.status)}.`)
      }
      data = await readBounded(response, file.bytes, signal, failed)
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof ModelGenerationError) throw error
      throw failed(`The download of the 3D model broke off: ${fetchFailureText(error)}.`)
    }
    if (!isWhole(data, file)) throw failed('The download of the 3D model brought other bytes than WASD Engine made.')
    return data
  }

  /**
   * Send one request about a task.
   * @returns the task that the answer describes.
   */
  private async ask(method: 'POST' | 'GET' | 'DELETE', path: string, limitMs: number, signal: AbortSignal, body?: string): Promise<ModelTask> {
    const { apiOrigin } = this.options
    const url = new URL(path, apiOrigin).href
    const access = await this.options.access(url)
    if (access === undefined) {
      throw new ModelGenerationError('WASD Engine is signed out, and 3D models are made through the signed-in account. '
        + 'Ask the user to sign in to WASD Engine, then try again.', MODEL3D_ERROR.account)
    }
    const starting = method === 'POST'
    using answer = deadline(signal, limitMs, ANSWER_TIMEOUT)
    let response: Response
    let text: string
    try {
      response = await this.options.fetch(url, {
        method,
        redirect: 'error',
        signal: answer.signal,
        headers: { 'x-dsh-auth-token': access.token, 'accept': 'application/json', ...body === undefined ? {} : { 'content-type': 'application/json' } },
        ...body === undefined ? {} : { body },
      })
      const tooLarge = (message: string): Error => new ModelGenerationError(message, MODEL3D_ERROR.request)
      text = (await readBounded(response, MAX_ANSWER_BYTES, answer.signal, tooLarge)).toString('utf8')
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof ModelGenerationError) throw error
      const late = timeoutOf(answer.signal, ANSWER_TIMEOUT) !== undefined
      if (!late && requestNeverSent(error)) {
        throw new ModelGenerationError(`Cannot reach WASD Engine at ${apiOrigin}: ${fetchFailureText(error)}.`, MODEL3D_ERROR.unavailable)
      }
      const why = late ? `did not answer within ${String(limitMs / 1000)} s` : `broke off before it answered: ${fetchFailureText(error)}`
      throw new ModelGenerationError(`WASD Engine at ${apiOrigin} ${why}.${starting ? ` ${MAYBE_STARTED}` : ''}`, MODEL3D_ERROR.unavailable)
    }
    if (response.ok) return taskOf(text)
    if (response.status === 401) await access.reject()
    throw refusal(response.status, text, starting)
  }
}

/** Whether a download has the size and SHA-256 that the API gave. */
function isWhole(data: Buffer, file: ModelFile): boolean {
  return data.byteLength === file.bytes && createHash('sha256').update(data).digest('hex') === file.sha256
}
