/**
 * The audio API client reads a response within a bound and names a larger one, whether or not it states its length,
 * says that audio whose download broke off was made, keeps what a refusal says for a set of sounds, and tells the set
 * runner what each failure means.
 */
import { describe, expect, it } from 'vitest'
import { AudioApi, AudioRequestError, classifyFailure, MAX_AUDIO_BYTES } from '../src/api.ts'

/** A body that never ends, a mebibyte at a time, and states no length. */
function endless(): ReadableStream<Uint8Array> {
  return new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)) } })
}

describe('AudioApi', () => {
  it('names an answer larger than it reads that states no length, instead of failing on the stream it reads', async () => {
    const api = new AudioApi({
      apiOrigin: 'https://api.example',
      access: async () => ({ token: 'token', reject: async () => {} }),
      fetch: async () => new Response(endless(), { status: 200, headers: { 'content-type': 'audio/mpeg' } }),
    })
    const call = api.generate('sound-effects', { text: 'boom' }, new AbortController().signal)
    await expect(call).rejects.toBeInstanceOf(AudioRequestError)
    await expect(call).rejects.toThrow(`WASD Engine answered with more than the ${String(MAX_AUDIO_BYTES)} bytes this tool reads.`)
    await expect(call).rejects.toMatchObject({ kind: 'lost', status: 200 })
  })

  it('says that audio whose download broke off after the API answered was made, and so charged', async () => {
    const broken = (): Response => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1000))
        controller.error(new TypeError('terminated'))
      },
    }), { status: 200, headers: { 'content-type': 'audio/wav', 'x-audio-duration-ms': '1000' } })
    const lost = await failureOf(broken)
    expect(lost).toMatchObject({ kind: 'lost', status: 200, message: 'The audio was made, but its download broke off. Make it again.' })
    // Cancelling the call ends the download with the call's own reason.
    const stopped = new AbortController()
    const cancelled: unknown = await answering(() => new Response(new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(1000))
        stopped.abort(new Error('the turn was cancelled'))
      },
    }), { status: 200 })).generate('sound-effects', {}, stopped.signal).catch((thrown: unknown) => thrown)
    expect(cancelled).toEqual(new Error('the turn was cancelled'))
  })
})

/** A client whose every request gets this answer. */
function answering(response: () => Response): AudioApi {
  return new AudioApi({ apiOrigin: 'https://api.example', access: async () => ({ token: 'token', reject: async () => {} }), fetch: async () => response() })
}

/** What a sound effect request throws for an answer. */
async function failureOf(response: () => Response): Promise<AudioRequestError> {
  const error: unknown = await answering(response).generate('sound-effects', { prompt: 'boom' }, new AbortController().signal).catch((thrown: unknown) => thrown)
  if (!(error instanceof AudioRequestError)) throw new Error(`expected an AudioRequestError, got ${String(error)}`)
  return error
}

/** An answer of the API's error JSON with a status, its message, and headers. */
function refusal(status: number, message: string, headers: Record<string, string> = {}): () => Response {
  return () => new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message } }), { status, headers: { 'content-type': 'application/json', ...headers } })
}

describe('AudioRequestError for a set of sounds', () => {
  it('keeps the seconds a busy answer asks to wait, in the delay-seconds form only', async () => {
    expect(await failureOf(refusal(429, 'Busy.', { 'retry-after': '7' }))).toMatchObject({ status: 429, kind: 'status', retryAfterSeconds: 7 })
    expect((await failureOf(refusal(429, 'Busy.', { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' }))).retryAfterSeconds).toBeUndefined()
    expect((await failureOf(refusal(429, 'Busy.'))).retryAfterSeconds).toBeUndefined()
  })

  it('keeps the API\'s own message, and names what a request met', async () => {
    const limit = await failureOf(refusal(402, 'Usage limit reached: the AI usage of this month is used up.'))
    expect(limit).toMatchObject({ status: 402, apiMessage: 'Usage limit reached: the AI usage of this month is used up.' })
    expect(limit.message).toBe('Usage limit reached: the AI usage of this month is used up. Pass this on to the user, then try again once they have upgraded their WASD Engine plan or turned on auto recharge.')
    expect(await failureOf(() => new Response('', { status: 200, headers: { 'x-audio-duration-ms': '1000' } }))).toMatchObject({ kind: 'no-audio' })
    const unreachable: unknown = await new AudioApi({
      apiOrigin: 'https://api.example', access: async () => ({ token: 'token', reject: async () => {} }), fetch: () => Promise.reject(new TypeError('fetch failed')),
    }).generate('sound-effects', {}, new AbortController().signal).catch((thrown: unknown) => thrown)
    expect(unreachable).toMatchObject({ kind: 'unreachable', status: undefined })
    const signedOut: unknown = await new AudioApi({ apiOrigin: 'https://api.example', access: async () => undefined, fetch: () => Promise.reject(new Error('unused')) })
      .generate('sound-effects', {}, new AbortController().signal).catch((thrown: unknown) => thrown)
    expect(signedOut).toMatchObject({ kind: 'signed-out' })
  })
})

describe('classifyFailure', () => {
  it.each([
    ['a busy answer, after its retry-after', new AudioRequestError('busy', 429, { retryAfterSeconds: 3 }), { kind: 'busy', retryAfterSeconds: 3 }],
    ['a service that is down, once more and then the set stops', new AudioRequestError('down', 503), { kind: 'retry_then_stop', afterMs: 5000 }],
    ['a bad gateway, once more', new AudioRequestError('bad gateway', 502), { kind: 'retry', afterMs: 2000, times: 1 }],
    ['a gateway timeout, once more', new AudioRequestError('gateway timeout', 504), { kind: 'retry', afterMs: 2000, times: 1 }],
    ['no answer at all, once more', new AudioRequestError('unreachable'), { kind: 'retry', afterMs: 2000, times: 1 }],
    ['a signed-out app, as a stop', new AudioRequestError('signed out', undefined, { kind: 'signed-out' }), { kind: 'stop' }],
    ['an expired sign-in, as a stop', new AudioRequestError('expired', 401), { kind: 'stop' }],
    ['the usage limit, as a stop', new AudioRequestError('limit', 402), { kind: 'stop' }],
    ['a refused account, as a stop', new AudioRequestError('refused', 403), { kind: 'stop' }],
    ['a refused prompt, for its item alone', new AudioRequestError('refused', 422), { kind: 'fail' }],
    ['a bad request, for its item alone', new AudioRequestError('bad', 400), { kind: 'fail' }],
    ['an answer without audio, for its item alone', new AudioRequestError('empty', 200, { kind: 'no-audio' }), { kind: 'fail' }],
    ['a sound past its own time limit, for its item alone', new AudioRequestError('late', undefined, { kind: 'timeout' }), { kind: 'fail' }],
    ['a download that broke off, for its item alone, since the API charged it', new AudioRequestError('lost', 200, { kind: 'lost' }), { kind: 'fail' }],
    ['a failure on this computer, for its item alone', new Error('disk full'), { kind: 'fail' }],
  ])('reads %s', (_case, error, failure) => {
    expect(classifyFailure(error)).toEqual(failure)
  })
})
