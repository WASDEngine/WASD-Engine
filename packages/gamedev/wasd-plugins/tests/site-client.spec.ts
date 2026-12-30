/**
 * The site client's requests: a failure to reach the site names the reasons that `fetch` wraps, and a file body is read
 * from its open handle with its length declared, sent again when it breaks off before the whole file was read, and
 * looked up on the site, not sent again, when its answer is lost after that. An upload that a load balancer answers in
 * the site's place is sent once more unless the site has it, and one that the site refuses for now is sent again after
 * the wait that it asks for. File uploads go to a local server through Node's own `fetch`.
 */
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, truncate, utimes, writeFile } from 'node:fs/promises'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { SiteClient, type SiteFile } from '../src/site-client.ts'

vi.mock('node:timers/promises', { spy: true })

const FAILURES = { error: (message: string) => new Error(message), again: 'try again' }
/** Larger than the socket buffers of a loopback connection, so that a server's pause holds the upload back. */
const SIZE = 24 * 1024 * 1024 + 123

/** What the site says of an upload while another one of the account runs. */
const BUSY = 'Another upload from this account is still running. Wait for it to finish, then try again.'

/** The pauses, in milliseconds, before the looks for a file of less than 480 MiB. */
const LOOKS = [0, 5_000, 10_000, 15_000, 30_000, 60_000, 60_000]

/**
 * What the local server does with each request: answer once it has the whole body; answer two seconds after that;
 * change the file's time once the first bytes arrive, then answer; close the connection after the first MiB; close it,
 * unanswered, once it has the whole body; answer like a load balancer whose server went away, after the first MiB
 * or once it has the whole body, or like the site itself when its storage fails; or refuse the upload after the first
 * MiB like the site, while another upload of the account runs or once the account reached a limit for the day.
 */
type Plan = 'answer' | 'late' | 'touch' | 'cut' | 'drop' | 'gateway-early' | 'gateway' | 'site-502' | 'busy' | 'daily'

/** One request the local server got. */
interface Seen {
  readonly length: string | undefined
  received: number
}

let root: string
let file: string
let server: Server | undefined

beforeEach(async () => {
  vi.mocked(pause).mockClear()
  root = await mkdtemp(join(tmpdir(), 'wasd-site-client-'))
  file = join(root, 'build.zip')
  await writeFile(file, randomBytes(SIZE))
})

afterEach(async () => {
  const open = server
  server = undefined
  if (open !== undefined) {
    open.closeAllConnections()
    await new Promise<void>((resolve) => { open.close(() => { resolve() }) })
  }
  await rm(root, { recursive: true, force: true })
})

/**
 * Answer as a load balancer does when the server behind it went away.
 * @param response - the answer to write.
 */
function badGateway(response: ServerResponse): void {
  response.writeHead(502, { 'content-type': 'text/html' }).end('<html><h1>502 Bad Gateway</h1></html>')
}

/**
 * Refuse an upload as the site does while the account may not send one.
 * @param response - the answer to write.
 * @param message - why.
 * @param retryAfter - the seconds after which the site asks for the next try; undefined when it asks for none.
 */
function refuse(response: ServerResponse, message: string, retryAfter?: number): void {
  const headers = { 'content-type': 'application/json', ...retryAfter === undefined ? {} : { 'retry-after': String(retryAfter) } }
  response.writeHead(429, headers).end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message } }))
}

/**
 * Start the local server.
 * @param plans - what it does with each request in turn; the last plan serves the rest.
 * @returns its origin and the requests it got.
 */
async function serve(plans: readonly Plan[]): Promise<{ readonly origin: string; readonly seen: Seen[] }> {
  const seen: Seen[] = []
  const listening = createServer((request, response) => {
    const plan = plans[Math.min(seen.length, plans.length - 1)]
    const record: Seen = { length: request.headers['content-length'], received: 0 }
    seen.push(record)
    let touched = false
    request.on('data', (chunk: Buffer) => {
      record.received += chunk.byteLength
      if (plan === 'touch' && !touched) {
        touched = true
        request.pause()
        const later = new Date(Date.now() + 60_000)
        void utimes(file, later, later).then(() => request.resume())
      }
      if (plan === 'cut' && record.received >= 1024 * 1024) request.socket.destroy()
      if (record.received < 1024 * 1024 || response.headersSent) return
      if (plan === 'gateway-early') {
        request.pause()
        badGateway(response)
      }
      if (plan === 'busy') refuse(response, BUSY, 30)
      if (plan === 'daily') refuse(response, 'That is enough for today.')
    })
    request.on('end', () => {
      const answer = () => response.writeHead(201, { 'content-type': 'application/json' })
        .end(JSON.stringify({ received: record.received }))
      if (plan === 'drop') request.socket.destroy()
      else if (plan === 'gateway') badGateway(response)
      else if (plan === 'site-502') {
        const error = { type: 'error', error: { type: 'api_error', message: 'Storing the build failed. Try again.' } }
        response.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify(error))
      } else if (plan === 'late') setTimeout(answer, 2_000)
      else answer()
    })
  })
  server = listening
  await new Promise<void>(resolve => listening.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${String((listening.address() as AddressInfo).port)}`, seen }
}

/**
 * A client of the local server.
 * @param origin - the server's origin.
 * @param retryMs - milliseconds before each new attempt of an upload.
 * @param signal - cancellation of its calls.
 * @returns the client.
 */
function client(origin: string, retryMs: readonly number[], signal = new AbortController().signal): SiteClient {
  return new SiteClient({ origin, token: 'token' }, fetch, signal, FAILURES, retryMs)
}

/**
 * Upload the test's file as a release.
 * @param site - the client.
 * @param stored - reads what the site stored of the upload.
 * @returns the response.
 */
function upload(site: SiteClient, stored?: SiteFile['stored']): Promise<Response> {
  const body = { file, type: 'application/zip', ...stored === undefined ? {} : { stored } }
  return site.call('POST', '/api/v1/games/g/releases', body)
}

/**
 * What a call that fails says.
 * @param call - the call.
 * @returns the message of the error it rejects with.
 */
async function failureOf(call: Promise<unknown>): Promise<string> {
  const outcome = await call.catch((thrown: unknown) => thrown)
  return outcome instanceof Error ? outcome.message : 'it did not fail'
}

/** Skip the client's pauses for the rest of the test. */
function skipPauses(): void {
  vi.mocked(pause).mockResolvedValue(undefined)
  onTestFinished(() => { vi.mocked(pause).mockReset() })
}

/** The pauses the client made so far in this test, in milliseconds. */
function pauses(): (number | undefined)[] {
  return vi.mocked(pause).mock.calls.map(([ms]) => ms)
}

describe('SiteClient', () => {
  it('names the reasons that fetch wraps when the site cannot be reached', async () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9'), { code: 'ECONNREFUSED' })
    const site = new SiteClient({ origin: 'https://site.example', token: '' }, () => Promise.reject(new TypeError('fetch failed', { cause: refused })), new AbortController().signal, FAILURES)
    await expect(site.call('GET', '/api/v1/games')).rejects.toThrow(/^Cannot reach WASD Engine at https:\/\/site\.example: fetch failed: connect ECONNREFUSED 127\.0\.0\.1:9$/u)
    const reset = new TypeError('fetch failed', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) })
    const broken = new SiteClient({ origin: 'https://site.example', token: '' }, () => Promise.reject(reset), new AbortController().signal, FAILURES)
    await expect(broken.call('GET', '/api/v1/games')).rejects.toThrow(/: fetch failed: other side closed \(UND_ERR_SOCKET\)$/u)
  })

  it('reads an answer that is not JSON as an unexpected one, and an answer that breaks off as a site it cannot reach', async () => {
    const site = client('https://site.example', [])
    const read = (from: SiteClient, body: BodyInit) => from.json(new Response(body), z.object({ ok: z.boolean() }), 'read the game')
    expect(await read(site, '{"ok":true}')).toEqual({ ok: true })
    const unexpected = 'WASD Engine answered in an unexpected way while trying to read the game.'
    await expect(read(site, '{"ok":1}')).rejects.toThrow(unexpected)
    // As a network's sign-in page answers in the site's place.
    await expect(read(site, '<html>Sign in to this network</html>')).rejects.toThrow(unexpected)
    const breaking = (error: Error) => new ReadableStream({ pull: (controller) => { controller.error(error) } })
    const cut = new TypeError('terminated', { cause: new Error('other side closed') })
    await expect(read(site, breaking(cut)))
      .rejects.toThrow(/^Cannot reach WASD Engine at https:\/\/site\.example: terminated: other side closed$/u)
    const stop = new AbortController()
    stop.abort(new Error('the window closed'))
    const closing = client('https://site.example', [], stop.signal)
    await expect(read(closing, breaking(new Error('the window closed')))).rejects.toThrow(/^the window closed$/u)
  })

  it('sends a file from its open handle with its length, also when the file\'s time changes during the upload', async () => {
    const { origin, seen } = await serve(['touch'])
    const response = await client(origin, []).call('POST', '/api/v1/games/g/releases', { file, type: 'application/zip' })
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ received: SIZE })
    expect(seen).toEqual([{ length: String(SIZE), received: SIZE }])
  })

  it('sends an upload again that broke off before the whole file was read', async () => {
    const { origin, seen } = await serve(['cut', 'answer'])
    const response = await client(origin, [0]).call('POST', '/api/v1/games/g/releases', { file, type: 'application/zip' })
    expect(response.status).toBe(201)
    expect(seen).toHaveLength(2)
    expect(seen[1]).toEqual({ length: String(SIZE), received: SIZE })
  })

  it('says how many times the upload broke off when every attempt does', async () => {
    const { origin, seen } = await serve(['cut'])
    await expect(client(origin, [0, 0]).call('POST', '/api/v1/games/g/releases', { file, type: 'application/zip' })).rejects.toThrow(
      /^Cannot reach WASD Engine at http:\S+: fetch failed: .+\. The upload broke off before the whole file was sent, 3 times\.$/u,
    )
    expect(seen).toHaveLength(3)
  })

  it('does not send again an upload whose whole file was read, and says the site may have stored it', async () => {
    const { origin, seen } = await serve(['drop', 'answer'])
    await expect(client(origin, [0, 0]).call('POST', '/api/v1/games/g/releases', { file, type: 'application/zip' })).rejects.toThrow(
      /: fetch failed: .+\. The whole file was sent before the connection broke, so WASD Engine may have stored it\.$/u,
    )
    expect(seen).toHaveLength(1)
  })

  it('does not say that a small file was sent when no connection opened', async () => {
    const { origin, seen } = await serve(['answer'])
    server?.close()
    server = undefined
    await writeFile(file, 'small')
    const stored = vi.fn(() => Promise.resolve({ received: 5 }))
    await expect(upload(client(origin, [0, 0]), stored)).rejects.toThrow(
      /: fetch failed: connect ECONNREFUSED \S+\. The upload broke off before the whole file was sent, 3 times\.$/u,
    )
    expect(stored).not.toHaveBeenCalled()
    expect(seen).toEqual([])
  })

  it('waits past the time limits of the process\'s dispatcher for the answer to a file upload, and sends it through that dispatcher', async () => {
    const { origin, seen } = await serve(['late'])
    const previous = getGlobalDispatcher()
    const impatient = new Agent({ headersTimeout: 300, bodyTimeout: 300 })
    const sent: (string | undefined)[] = []
    setGlobalDispatcher(impatient.compose(dispatch => (options, handler) => {
      sent.push(options.path)
      return dispatch(options, handler)
    }))
    onTestFinished(async () => {
      setGlobalDispatcher(previous)
      await impatient.close()
    })
    const [other, response] = await Promise.all([
      client(origin, []).call('POST', '/api/v1/games', { data: '{}', type: 'application/json' })
        .catch((thrown: unknown) => thrown),
      upload(client(origin, [])),
    ])
    // undici checks its limits about every half second, so a request with a limit of 300 ms ends within a second.
    expect(other).toMatchObject({ message: expect.stringContaining('(UND_ERR_HEADERS_TIMEOUT)') as string })
    expect(await response.json()).toEqual({ received: SIZE })
    expect(sent.toSorted()).toEqual(['/api/v1/games', '/api/v1/games/g/releases'])
    expect(seen).toHaveLength(2)
  }, 20_000)

  it('stops sending an upload again once its signal aborts', async () => {
    const { origin, seen } = await serve(['cut'])
    const controller = new AbortController()
    const call = client(origin, [60_000], controller.signal).call('POST', '/api/v1/games/g/releases', { file, type: 'application/zip' })
    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    controller.abort()
    await expect(call).rejects.toMatchObject({ name: 'AbortError' })
    expect(seen).toHaveLength(1)
  })
})

describe('an upload whose answer was lost', () => {
  it('answers with what the site stored, once a look finds it, and sends the file once', async () => {
    skipPauses()
    const { origin, seen } = await serve(['drop'])
    const found = { release: { version: 4 } }
    const stored = vi.fn<NonNullable<SiteFile['stored']>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('The site is starting.'))
      .mockResolvedValue(found)
    const response = await upload(client(origin, [0, 0]), stored)
    expect(response.ok).toBe(true)
    expect(await response.json()).toEqual(found)
    expect(stored.mock.calls.map(([, bytes]) => bytes)).toEqual([SIZE, SIZE, SIZE])
    expect(pauses()).toEqual(LOOKS.slice(0, 3))
    expect(seen).toHaveLength(1)
  })

  it('fails when the site has not stored it after minutes of looks, says so, and does not send it again', async () => {
    skipPauses()
    const { origin, seen } = await serve(['drop', 'answer'])
    const stored = vi.fn(() => Promise.resolve(undefined))
    const message = await failureOf(upload(client(origin, [0, 0]), stored))
    expect(message)
      .toContain(`The connection to WASD Engine at ${origin} broke after the whole file was sent: fetch failed: `)
    expect(message).toContain('. WASD Engine had still not stored it minutes later, but may do so yet: look at the game\'s page before you try again.')
    expect(pauses()).toEqual(LOOKS)
    expect(stored).toHaveBeenCalledTimes(LOOKS.length)
    expect(seen).toHaveLength(1)
  })

  it('looks for a large file a minute longer per 480 MiB, which the site takes longer to store', async () => {
    skipPauses()
    // A sparse file, whose bytes take no room on the disk.
    await truncate(file, 2 * 480 * 1024 * 1024)
    const losing: typeof fetch = async (_input, init) => {
      for await (const _chunk of init?.body as ReadableStream<Uint8Array>) { /* Reads it all, as a site does. */ }
      throw new TypeError('fetch failed', { cause: new Error('other side closed') })
    }
    const { signal } = new AbortController()
    const site = new SiteClient({ origin: 'https://site.example', token: '' }, losing, signal, FAILURES)
    await expect(upload(site, () => Promise.resolve(undefined))).rejects.toThrow('had still not stored it')
    expect(pauses()).toEqual([...LOOKS, 60_000, 60_000])
  })

  it('says that the site may have stored it when the last look got no answer, which ends a look after half a minute', async () => {
    skipPauses()
    const { origin, seen } = await serve(['drop'])
    const silent = createServer(() => { /* Never answers. */ })
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve))
    onTestFinished(async () => {
      silent.closeAllConnections()
      await new Promise(resolve => silent.close(resolve))
    })
    const quiet = `http://127.0.0.1:${String((silent.address() as AddressInfo).port)}`
    const limits: number[] = []
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const limited = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      limits.push(ms)
      return timeout(20)
    })
    onTestFinished(() => { limited.mockRestore() })
    let looks = 0
    const site = new SiteClient({ origin, token: 'token' }, (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      return fetch(url.pathname === '/look' ? new URL('/look', quiet) : url, init)
    }, new AbortController().signal, FAILURES)
    const message = await failureOf(upload(site, async (own) => {
      looks++
      if (looks < LOOKS.length) return undefined
      await own.call('GET', '/look')
      return { never: true }
    }))
    expect(message).toContain(`Cannot reach WASD Engine at ${origin}: fetch failed: `)
    expect(message)
      .toContain('. The whole file was sent before the connection broke, so WASD Engine may have stored it.')
    expect(limits).toEqual(LOOKS.map(() => 30_000))
    expect(looks).toBe(LOOKS.length)
    expect(seen).toHaveLength(1)
  })

  it('stops looking once its signal aborts', async () => {
    const { origin, seen } = await serve(['drop'])
    const controller = new AbortController()
    const stored = vi.fn(() => Promise.resolve(undefined))
    const call = upload(client(origin, [0], controller.signal), stored)
    await vi.waitFor(() => { expect(pauses()).toEqual(LOOKS.slice(0, 2)) })
    controller.abort()
    await expect(call).rejects.toMatchObject({ name: 'AbortError' })
    expect(stored).toHaveBeenCalledTimes(1)
    expect(seen).toHaveLength(1)
  })
})

describe('an upload that a load balancer answers in the site\'s place', () => {
  it('is sent once more when the site has not stored it', async () => {
    skipPauses()
    const { origin, seen } = await serve(['gateway', 'answer'])
    const stored = vi.fn(() => Promise.resolve(undefined))
    const response = await upload(client(origin, [7, 9]), stored)
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ received: SIZE })
    expect(pauses()).toEqual([...LOOKS, 7])
    expect(seen.map(request => request.received)).toEqual([SIZE, SIZE])
  })

  it('is sent once more without a look when the answer came before the whole file was read', async () => {
    skipPauses()
    const { origin, seen } = await serve(['gateway-early', 'answer'])
    const stored = vi.fn(() => Promise.resolve(undefined))
    const response = await upload(client(origin, [7, 9]), stored)
    expect(response.status).toBe(201)
    expect(stored).not.toHaveBeenCalled()
    expect(pauses()).toEqual([7])
    expect(seen).toHaveLength(2)
  })

  it('is not sent again when a look finds it', async () => {
    skipPauses()
    const { origin, seen } = await serve(['gateway', 'answer'])
    const response = await upload(client(origin, [0]), () => Promise.resolve({ release: { version: 4 } }))
    expect(await response.json()).toEqual({ release: { version: 4 } })
    expect(seen).toHaveLength(1)
  })

  it('is not sent again when the site cannot say whether it stored it', async () => {
    skipPauses()
    const { origin, seen } = await serve(['gateway', 'answer'])
    expect(await failureOf(upload(client(origin, [0]), () => Promise.reject(new Error('The site is starting.')))))
      .toBe(`Cannot reach WASD Engine at ${origin}: a server on the way answered HTTP 502. The whole file was sent before the connection broke, so WASD Engine may have stored it.`)
    expect(seen).toHaveLength(1)
  })

  it('is sent no third time, and may still be stored when the whole file went out and the site had not stored it by the last look', async () => {
    skipPauses()
    const { origin, seen } = await serve(['gateway'])
    expect(await failureOf(upload(client(origin, [7, 9]), () => Promise.resolve(undefined))))
      .toBe(`The connection to WASD Engine at ${origin} broke after the whole file was sent: a server on the way answered HTTP 502. WASD Engine had still not stored it minutes later, but may do so yet: look at the game's page before you try again.`)
    expect(pauses()).toEqual([...LOOKS, 7, ...LOOKS])
    expect(seen).toHaveLength(2)
  })

  it('is sent no third time without a look for it', async () => {
    skipPauses()
    const { origin, seen } = await serve(['gateway'])
    const site = client(origin, [0, 0, 0])
    // Without a lookup, as for a file that replaces the one before it.
    const response = await upload(site)
    expect(response.status).toBe(502)
    expect((await site.failure(response, 'store the preview image')).message)
      .toBe('WASD Engine could not store the preview image (HTTP 502). Try again later.')
    expect(seen).toHaveLength(2)
  })
})

describe('an upload that the site refuses for now', () => {
  it('is sent again after each wait that the site asks for, as while the site still keeps the upload before it, whose connection broke', async () => {
    skipPauses()
    const { origin, seen } = await serve(['cut', 'busy', 'busy', 'answer'])
    const response = await upload(client(origin, [7, 9]))
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ received: SIZE })
    expect(pauses()).toEqual([7, 30_000, 30_000])
    expect(seen).toHaveLength(4)
  })

  it('waits two minutes in all for its turn, then fails with the site\'s reason', async () => {
    skipPauses()
    const { origin, seen } = await serve(['busy'])
    const site = client(origin, [])
    const response = await upload(site)
    expect((await site.failure(response, 'store the release')).message).toBe(`WASD Engine could not store the release: ${BUSY}`)
    expect(pauses()).toEqual([30_000, 30_000, 30_000, 30_000])
    expect(seen).toHaveLength(5)
  })

  it('fails at once when the site asks for no wait, as past a limit for the day', async () => {
    skipPauses()
    const { origin, seen } = await serve(['daily', 'answer'])
    expect((await upload(client(origin, []))).status).toBe(429)
    expect(pauses()).toEqual([])
    expect(seen).toHaveLength(1)
  })

  it('is not sent a third time when the upload that still runs may be the attempt before it, which went out whole', async () => {
    skipPauses()
    const { origin, seen } = await serve(['gateway', 'busy', 'answer'])
    expect(await failureOf(upload(client(origin, [7]), () => Promise.resolve(undefined))))
      .toContain('answered HTTP 502. WASD Engine had still not stored it minutes later, but may do so yet: look at the game\'s page')
    expect(pauses()).toEqual([...LOOKS, 7])
    expect(seen).toHaveLength(2)
  })

  it('is sent a third time when it replaces what the attempt before it may store', async () => {
    skipPauses()
    const { origin, seen } = await serve(['gateway', 'busy', 'answer'])
    expect((await upload(client(origin, [7]))).status).toBe(201)
    expect(pauses()).toEqual([7, 30_000])
    expect(seen).toHaveLength(3)
  })

  it('ends its wait once its signal aborts', async () => {
    const { origin, seen } = await serve(['busy', 'answer'])
    const controller = new AbortController()
    const call = upload(client(origin, [], controller.signal))
    await vi.waitFor(() => { expect(pauses()).toEqual([30_000]) })
    controller.abort()
    await expect(call).rejects.toMatchObject({ name: 'AbortError' })
    expect(seen).toHaveLength(1)
  })
})

describe('the errors of failed answers', () => {
  it('hold the site\'s own reason for a failure of its own, which is no lost upload', async () => {
    const { origin, seen } = await serve(['site-502', 'answer'])
    const site = client(origin, [0])
    const stored = vi.fn(() => Promise.resolve(undefined))
    const response = await upload(site, stored)
    expect((await site.failure(response, 'store the release')).message)
      .toBe('WASD Engine could not store the release: Storing the build failed. Try again.')
    expect(stored).not.toHaveBeenCalled()
    expect(seen).toHaveLength(1)
  })

  it('hold no text of a server on the way that failed, but that of one that refused', async () => {
    const site = client('https://site.example', [])
    const failure = async (status: number, body: string) =>
      (await site.failure(new Response(body, { status }), 'store the release')).message
    const busy = 'The service is busy storing other uploads. Try again in a minute.'
    expect(await failure(503, JSON.stringify({ type: 'error', error: { type: 'api_error', message: busy } })))
      .toBe(`WASD Engine could not store the release: ${busy}`)
    const general = (status: number) =>
      `WASD Engine could not store the release (HTTP ${String(status)}). Try again later.`
    expect(await failure(503, JSON.stringify({ error: { message: 'upstream connect error' } }))).toBe(general(503))
    expect(await failure(504, '<html><h1>504 Gateway Time-out</h1></html>')).toBe(general(504))
    expect(await failure(413, JSON.stringify({ error: { message: 'A download may be at most 1024 MB.' } })))
      .toBe('WASD Engine could not store the release: A download may be at most 1024 MB.')
  })
})
