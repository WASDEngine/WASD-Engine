/**
 * The client of the WASD Engine API's 3D routes, against answers that no working API gives: ones that it cannot read, too
 * large, or late, and connections that fail before or after a request was sent. A start that may have reached the API
 * says so, since its model is charged once it is finished.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelApi, modelTaskId, type ModelRequest } from '../src/api.ts'
import { ModelGenerationError } from '../src/errors.ts'
import type { FinishedTask, ModelTaskId } from '../src/types.ts'
import { taskId } from './fixtures.ts'

const ORIGIN = 'https://api.example'
const ID = modelTaskId(taskId(1)) as ModelTaskId
const REQUEST: ModelRequest = { image: { mimeType: 'image/png', data: Buffer.from('an image') }, faces: 30_000, height: undefined }
const MAYBE = 'The model may be in the making all the same, and is charged once it is finished.'
const UNEXPECTED = 'WASD Engine answered about the 3D model in an unexpected way.'

afterEach(() => { vi.useRealTimers() })

/** A client whose HTTP requests a function answers. */
function client(answer: typeof fetch): ModelApi {
  return new ModelApi({ apiOrigin: ORIGIN, access: () => Promise.resolve({ token: 'token', reject: () => Promise.resolve() }), fetch: answer })
}

function answering(body: unknown, status = 200): ModelApi {
  return client(() => Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })))
}

/** The failure of a request. */
async function failure(request: Promise<unknown>): Promise<{ readonly code: string; readonly message: string }> {
  try {
    await request
  } catch (error) {
    if (error instanceof ModelGenerationError) return { code: error.code, message: error.message }
    throw error
  }
  throw new Error('the request succeeded')
}

/** A client whose requests get no answer, and end with their signal as those of `fetch` do. */
function silent(): ModelApi {
  return client((_url, init) => new Promise((_resolve, reject) => {
    const given = init?.signal
    const end = (): void => { reject(given?.reason as Error) }
    if (given?.aborted === true) end()
    else given?.addEventListener('abort', end)
  }))
}

function signal(): AbortSignal {
  return new AbortController().signal
}

/** What `fetch` throws for a connection that failed with a code. */
function fetchFailed(code: string): TypeError {
  return new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })
}

const FINISHED = {
  task_id: taskId(1), model: 'kandinsky3d', status: 'success', progress: 100,
  file: { url: 'https://files.example/model.glb?signature=secret', bytes: 5, sha256: 'a'.repeat(64), expires_in: 3600 },
}

describe('ModelApi', () => {
  it('reads each state of a task', async () => {
    const task = { task_id: taskId(1), model: 'kandinsky3d' }
    expect(await answering({ ...task, status: 'queued', progress: 0 }).look(ID, signal())).toEqual({ id: ID, model: 'kandinsky3d', status: 'queued' })
    expect(await answering({ ...task, status: 'running', progress: 12 }).look(ID, signal())).toEqual({ id: ID, model: 'kandinsky3d', status: 'running', progress: 12 })
    expect(await answering({ ...task, status: 'failed', progress: 0, error: 'Cancelled.' }).look(ID, signal()))
      .toEqual({ id: ID, model: 'kandinsky3d', status: 'failed', reason: 'Cancelled.' })
    const { url, bytes, sha256 } = FINISHED.file
    expect(await answering(FINISHED).look(ID, signal())).toEqual({ id: ID, model: 'kandinsky3d', status: 'success', file: { url, bytes, sha256 } })
  })

  it('refuses an answer that is not about a task, or whose file is elsewhere than behind a safe link', async () => {
    const answers: unknown[] = [
      'a page', [], {}, { ...FINISHED, status: 'paused' }, { ...FINISHED, task_id: '../account' }, { ...FINISHED, model: '<b>' },
      { ...FINISHED, file: undefined }, { ...FINISHED, file: { ...FINISHED.file, url: 'http://files.example/model.glb' } },
      { ...FINISHED, file: { ...FINISHED.file, url: 'file:///etc/passwd' } }, { ...FINISHED, file: { ...FINISHED.file, bytes: 2 ** 30 } },
      { ...FINISHED, file: { ...FINISHED.file, sha256: 'none' } },
    ]
    for (const answer of answers) {
      expect(await failure(answering(answer).look(ID, signal())), JSON.stringify(answer)).toEqual({ code: 'MODEL3D_REQUEST', message: UNEXPECTED })
    }
    expect((await failure(answering('x'.repeat(2 * 1024 * 1024)).look(ID, signal()))).message).toMatch(/^WASD Engine answered with more than the 1048576 bytes/u)
  })

  it('tells a request that was never sent from a start that may have reached the API', async () => {
    const unsent = client(() => Promise.reject(fetchFailed('ECONNREFUSED')))
    expect(await failure(unsent.start(REQUEST, signal()))).toEqual({
      code: 'MODEL3D_UNAVAILABLE', message: 'Cannot reach WASD Engine at https://api.example: fetch failed: ECONNREFUSED.',
    })
    const broken = client(() => Promise.reject(fetchFailed('ECONNRESET')))
    expect(await failure(broken.start(REQUEST, signal()))).toEqual({
      code: 'MODEL3D_UNAVAILABLE', message: `WASD Engine at https://api.example broke off before it answered: fetch failed: ECONNRESET. ${MAYBE}`,
    })
    expect(await failure(broken.look(ID, signal()))).toEqual({
      code: 'MODEL3D_UNAVAILABLE', message: 'WASD Engine at https://api.example broke off before it answered: fetch failed: ECONNRESET.',
    })
  })

  it('waits 5 minutes for the answer to a start and 30 seconds for that to a look', async () => {
    vi.useFakeTimers()
    const start = failure(silent().start(REQUEST, signal()))
    const look = failure(silent().look(ID, signal()))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await look).toEqual({ code: 'MODEL3D_UNAVAILABLE', message: 'WASD Engine at https://api.example did not answer within 30 s.' })
    await vi.advanceTimersByTimeAsync(270_000)
    expect(await start).toEqual({ code: 'MODEL3D_UNAVAILABLE', message: `WASD Engine at https://api.example did not answer within 300 s. ${MAYBE}` })
  })

  it('ends with the caller\'s cancellation, while it waits for an answer and while a file arrives', async () => {
    const controller = new AbortController()
    const look = silent().look(ID, controller.signal)
    controller.abort(new Error('cancelled'))
    await expect(look).rejects.toThrow('cancelled')

    const other = new AbortController()
    const halfway = client((_url, init) => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new Uint8Array(2))
        const given = init?.signal
        given?.addEventListener('abort', () => { stream.error(given.reason) })
      },
    }))))
    const task = await answering(FINISHED).look(ID, signal()) as FinishedTask
    const download = halfway.download(task, other.signal)
    other.abort(new Error('cancelled too'))
    await expect(download).rejects.toThrow('cancelled too')
  })

  it('never names a file\'s link in a failure of its download', async () => {
    const task = await answering(FINISHED).look(ID, signal()) as FinishedTask
    const cases: Array<[typeof fetch, string]> = [
      [() => Promise.reject(fetchFailed('ECONNRESET')), 'The download of the 3D model broke off: fetch failed: ECONNRESET.'],
      [() => Promise.resolve(new Response('denied', { status: 403 })), 'The download of the 3D model failed with HTTP 403.'],
      [() => Promise.resolve(new Response('hello')), 'The download of the 3D model brought other bytes than WASD Engine made.'],
      [() => Promise.resolve(new Response('more than five bytes')), 'WASD Engine answered with more than the 5 bytes this tool reads.'],
    ]
    for (const [answer, message] of cases) {
      expect(await failure(client(answer).download(task, signal()))).toEqual({ code: 'MODEL3D_UNAVAILABLE', message })
    }
  })
})

describe('modelTaskId', () => {
  it('takes an id with spaces around it, and nothing that would change the address of a request', () => {
    expect(modelTaskId(` ${taskId(3)}\n`)).toBe(taskId(3))
    for (const value of ['', ' ', '../tasks', 'a/b', 'a?b', 'a#b', 'a'.repeat(65)]) expect(modelTaskId(value), value).toBeUndefined()
  })
})
