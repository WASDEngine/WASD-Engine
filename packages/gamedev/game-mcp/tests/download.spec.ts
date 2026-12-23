/**
 * A download runs once more after a failure that may pass, reports others at once, and never hangs; a file and a
 * manifest must be what their SHA-256 says; a large file continues after the part that arrived earlier; a held file is
 * renamed later; what earlier installs left is deleted.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  download, DOWNLOAD_STALL_MS, downloadFile, downloadKept, downloadManifest, isDownloadUrl, isOlderVersion, isUnused,
  keepMarkedUsed, markUsed, nodeDownloadHost, removeAbandonedParts, removeOldDownloads, removeUnneeded, renameHeld,
  type DownloadHost, type Transfer,
} from '../src/download.ts'

class FetchError extends Error {}
class DamageError extends Error {}

const URL_ = 'https://example.test/file.zip'
const request = {
  what: 'the file', url: URL_, headers: { range: 'bytes=0-9' },
  failed: (message: string, options?: ErrorOptions) => new FetchError(message, options),
}
const live = new AbortController().signal
const read = ({ chunks }: Transfer): Promise<string> => text(chunks)

afterEach(() => { vi.useRealTimers() })

async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-download-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  return folder
}

/** The number of a process that ended. */
async function endedProcess(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await once(child, 'exit')
  return child.pid!
}

const sha256 = (data: string): string => createHash('sha256').update(data).digest('hex')
const checked = (data: string): typeof request & { sha256: string; damaged: (message: string, options?: ErrorOptions) => Error } => ({
  ...request, sha256: sha256(data), damaged: (message, options) => new DamageError(message, options),
})

/** A host whose requests get `answers` in order, with the requests and waits it saw. */
function host(...answers: readonly (DownloadHost['fetch'])[]): DownloadHost & { readonly seen: { headers: unknown }[]; readonly waits: number[] } {
  const seen: { headers: unknown }[] = []
  const waits: number[] = []
  return {
    seen,
    waits,
    fetch: async (url, init) => {
      expect(url).toBe(URL_)
      seen.push({ headers: init.headers })
      const answer = answers[seen.length - 1]
      if (answer === undefined) throw new Error('unexpected request')
      return await answer(url, init)
    },
    rename: () => Promise.reject(new Error('unexpected rename')),
    wait: (milliseconds, signal) => {
      signal.throwIfAborted()
      waits.push(milliseconds)
      return Promise.resolve()
    },
  }
}

/** An answer with the whole of `body`, which does not state its length, as one that the connection's close delimits. */
const answer = (body: BodyInit | null, status = 200): DownloadHost['fetch'] => () => Promise.resolve(new Response(body, { status }))
/** An answer that states its headers alone, whose bytes nobody may read. */
const unread = (headers: Readonly<Record<string, string>>): DownloadHost['fetch'] => () => Promise.resolve(new Response(
  new ReadableStream<Uint8Array>({ pull() { throw new Error('someone read the answer') } }, { highWaterMark: 0 }), { headers },
))
/** The sign-in page of a network, as an answer to any request, and what a download says of it. */
const page = (headers: Readonly<Record<string, string>> = {}): DownloadHost['fetch'] => unread({ 'content-type': 'text/html; charset=utf-8', ...headers })
const PAGE_FAILURE = `A web page arrived in place of the file, such as the sign-in page of a network: ${URL_}`
const unreachable: DownloadHost['fetch'] = () => Promise.reject(new TypeError('fetch failed', {
  cause: Object.assign(new Error('getaddrinfo ENOTFOUND example.test'), { code: 'ENOTFOUND' }),
}))
/** Answers with one chunk, and the connection then breaks. */
const breaking: DownloadHost['fetch'] = () => {
  let sent = false
  return Promise.resolve(new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) controller.error(new TypeError('terminated', { cause: new Error('other side closed') }))
      else controller.enqueue(Buffer.from('par'))
      sent = true
    },
  })))
}
/** Never answers, until the request ends. */
const silent: DownloadHost['fetch'] = (_url, { signal }) => new Promise((_resolve, reject) => {
  signal.addEventListener('abort', () => { reject(new DOMException('This operation was aborted', 'AbortError')) })
})
/** Answers, sends one chunk, and then nothing until the request ends. */
const stalling: DownloadHost['fetch'] = (_url, { signal }) => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
  start(controller) {
    controller.enqueue(Buffer.from('par'))
    signal.addEventListener('abort', () => { controller.error(new DOMException('This operation was aborted', 'AbortError')) })
  },
})))

describe('download', () => {
  it('passes the answer, its bytes, and the request headers', async () => {
    const server = host(answer('whole', 206))
    expect(await download(server, request, live, async transfer => `${transfer.response.status} ${await read(transfer)}`)).toBe('206 whole')
    // The file as it is: the HTTP client decodes a compressed answer, whose bytes then differ from its length.
    expect(server.seen).toEqual([{ headers: { 'accept-encoding': 'identity', range: 'bytes=0-9' } }])
    expect(server.waits).toEqual([])
    const plain = host(answer('whole'))
    expect(await download(plain, { what: 'the file', url: URL_, failed: request.failed }, live, read)).toBe('whole')
    expect(plain.seen).toEqual([{ headers: { 'accept-encoding': 'identity' } }])
  })

  it.each<[string, DownloadHost['fetch']]>([
    ['the server cannot be reached', unreachable],
    ['the connection breaks off', breaking],
    ['the server is broken', answer('oops', 503)],
    ['the server timed out', answer(null, 408)],
    ['the server asks to slow down', answer('busy', 429)],
  ])('starts again from the first byte when %s', async (_case, first) => {
    const server = host(first, answer('whole'))
    expect(await download(server, request, live, read)).toBe('whole')
    expect(server.waits).toEqual([1000])
  })

  it.each<[string, DownloadHost['fetch'], string]>([
    ['an unreachable server', unreachable, `Cannot reach the file at ${URL_}: fetch failed: getaddrinfo ENOTFOUND example.test`],
    ['a broken connection', breaking, `Downloading the file from ${URL_} broke off: terminated: other side closed`],
    ['a broken server', answer(null, 500), `Downloading the file from ${URL_} failed with HTTP 500.`],
  ])('reports %s after the second attempt', async (_case, failing, message) => {
    const server = host(failing, failing)
    const failure = await download(server, request, live, read).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(FetchError)
    expect((failure as FetchError).message).toBe(message)
    expect(server.seen).toHaveLength(2)
  })

  it('reports at once what another request would meet again, and what the receiver throws', async () => {
    const missing = host(answer('not here', 404))
    await expect(download(missing, request, live, read)).rejects.toThrow(`Downloading the file from ${URL_} failed with HTTP 404.`)
    const empty = host(answer(null))
    await expect(download(empty, request, live, read)).rejects.toThrow('failed with HTTP 200')
    const full = host(answer('whole'))
    await expect(download(full, request, live, () => Promise.reject(new Error('no space left')))).rejects.toThrow('no space left')
    expect([missing, empty, full].map(server => server.seen.length)).toEqual([1, 1, 1])
  })

  it('lets go of the connection of an answer that its receiver refuses', async () => {
    let connection: AbortSignal | undefined
    const server = host((_url, { signal }) => {
      connection = signal
      return Promise.resolve(new Response('whole'))
    })
    await expect(download(server, request, live, () => Promise.reject(new Error('not this file')))).rejects.toThrow('not this file')
    expect(connection?.aborted).toBe(true)
  })

  it.each<[string, DownloadHost['fetch']]>([
    ['never answers', silent],
    ['stops sending', stalling],
  ])('ends an attempt whose server %s, and says so after the second', async (_case, quiet) => {
    vi.useFakeTimers()
    const server = host(quiet, quiet)
    const outcome = download(server, request, live, read).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(DOWNLOAD_STALL_MS - 1)
    expect(server.seen).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(server.seen).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(DOWNLOAD_STALL_MS)
    expect(await outcome).toEqual(new FetchError(`Downloading the file from ${URL_} stalled: nothing arrived for 120 s.`))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('lets a slow download that keeps receiving take longer than the limit', async () => {
    vi.useFakeTimers()
    const slow: DownloadHost['fetch'] = () => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        await new Promise(resolve => setTimeout(resolve, DOWNLOAD_STALL_MS - 1))
        controller.enqueue(Buffer.from('.'))
        if (++sent === 4) controller.close()
      },
    })))
    let sent = 0
    const outcome = download(host(slow), request, live, read)
    await vi.advanceTimersByTimeAsync(4 * DOWNLOAD_STALL_MS)
    expect(await outcome).toBe('....')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects with the reason of a cancellation, without another attempt', async () => {
    for (const quiet of [silent, stalling]) {
      const controller = new AbortController()
      const server = host(quiet)
      const outcome = download(server, request, controller.signal, read)
      controller.abort(new Error('the user left'))
      await expect(outcome).rejects.toThrow('the user left')
      expect(server.seen).toHaveLength(1)
    }
    const controller = new AbortController()
    const server = host((url, init) => {
      queueMicrotask(() => { controller.abort(new Error('left meanwhile')) })
      return unreachable(url, init)
    })
    await expect(download(server, request, controller.signal, read)).rejects.toThrow('left meanwhile')
    expect(server.waits).toEqual([])
  })
})

describe('renameHeld', () => {
  /** A host that refuses the first renames with `codes`, in order. */
  function refusing(...codes: readonly string[]): DownloadHost & { readonly renames: string[]; readonly waits: number[] } {
    const renames: string[] = []
    const waits: number[] = []
    return {
      ...host(),
      renames,
      waits,
      rename: (from, to) => {
        renames.push(`${from} ${to}`)
        const code = codes[renames.length - 1]
        return code === undefined ? Promise.resolve() : Promise.reject(Object.assign(new Error(`refused: ${code}`), { code }))
      },
      wait: (milliseconds) => {
        waits.push(milliseconds)
        return Promise.resolve()
      },
    }
  }

  it('renames again while another program holds a file', async () => {
    const free = refusing()
    await renameHeld(free, '/a', '/b', live)
    expect(free.renames).toEqual(['/a /b'])
    const held = refusing('EPERM', 'EACCES', 'EBUSY')
    await renameHeld(held, '/a', '/b', live)
    expect(held.renames).toEqual(['/a /b', '/a /b', '/a /b', '/a /b'])
    expect(held.waits).toEqual([100, 200, 400])
  })

  it('reports any other failure at once, and a file that stays held after about 10 s', async () => {
    const missing = refusing('ENOENT')
    await expect(renameHeld(missing, '/a', '/b', live)).rejects.toThrow('refused: ENOENT')
    expect(missing.waits).toEqual([])
    const held = refusing(...Array.from({ length: 9 }, () => 'EBUSY'))
    await expect(renameHeld(held, '/a', '/b', live)).rejects.toThrow('refused: EBUSY')
    expect(held.waits.reduce((sum, wait) => sum + wait)).toBe(10_000)
  })
})

describe('downloadManifest', () => {
  it('parses the pinned manifest, and any manifest without a pin', async () => {
    const manifest = '{"format":1}'
    expect(await downloadManifest(host(answer(manifest)), checked(manifest), live)).toEqual({ format: 1 })
    expect(await downloadManifest(host(answer(manifest)), { ...checked(''), sha256: '' }, live)).toEqual({ format: 1 })
  })

  it('refuses a manifest of more than a megabyte without reading the rest', async () => {
    const pulls = { count: 0 }
    const endless = (): Promise<Response> => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls.count += 1
        controller.enqueue(new Uint8Array(256 * 1024).fill(0x20))
      },
    }, { highWaterMark: 0 })))
    await expect(downloadManifest(host(endless), { ...checked(''), sha256: '' }, live))
      .rejects.toThrow(new DamageError(`The file ${URL_} is larger than the 1048576 bytes that a manifest may have.`))
    expect(pulls.count).toBeLessThan(8)
    const whole = ' '.repeat(1024 * 1024 - 2)
    expect(await downloadManifest(host(answer(`${whole}{}`)), { ...checked(''), sha256: '' }, live)).toEqual({})
  })

  it('refuses another manifest than the pinned one, and one that is no JSON', async () => {
    const other = downloadManifest(host(answer('{}')), checked('{"format":1}'), live)
    await expect(other).rejects.toThrow(new DamageError(`The file ${URL_} has SHA-256 ${sha256('{}')}, not the pinned ${sha256('{"format":1}')}.`))
    const failure = await downloadManifest(host(answer('{')), checked('{'), live).catch((error: unknown) => error)
    expect(failure).toEqual(new DamageError(`The file ${URL_} is not JSON.`))
    expect((failure as DamageError).cause).toBeInstanceOf(SyntaxError)
  })

  it('reports a web page in place of the manifest as a failure of the network, not of the manifest', async () => {
    const html = (body: string): DownloadHost['fetch'] => () => Promise.resolve(new Response(body, { headers: { 'content-type': 'text/html' } }))
    const cases = [
      downloadManifest(host(html('<html>')), checked('{"format":1}'), live),
      downloadManifest(host(html('<html>')), { ...checked(''), sha256: '' }, live),
      downloadManifest(host(html(' '.repeat(1024 * 1024 + 1))), checked('{"format":1}'), live),
    ]
    for (const outcome of cases) await expect(outcome).rejects.toThrow(new FetchError(PAGE_FAILURE))
    // The pinned manifest is what its SHA-256 says, whatever the server calls it.
    await expect(downloadManifest(host(html('{"format":1}')), checked('{"format":1}'), live)).resolves.toEqual({ format: 1 })
  })
})

describe('downloadFile', () => {
  it('saves the file and tells how much arrived, from 0 again for a second attempt', async () => {
    const target = join(await temporaryFolder(), 'file')
    const received: number[] = []
    const server = host(breaking, answer('whole'))
    await downloadFile(server, { ...checked('whole'), bytes: 5 }, target, live, (bytes) => { received.push(bytes) })
    expect(await readFile(target, 'utf8')).toBe('whole')
    expect(received).toEqual([0, 3, 0, 5])
  })

  it.each([
    ['is larger', 'whole', 4, 'whole', `The file from ${URL_} is larger than the 4 bytes it must have.`],
    ['has other bytes', 'whale', 5, 'whole', `The file from ${URL_} does not have the SHA-256 that it must have.`],
  ])('refuses a file that %s than declared, without another attempt', async (_case, sent, bytes, declared, message) => {
    const server = host(answer(sent))
    const target = join(await temporaryFolder(), 'file')
    await expect(downloadFile(server, { ...checked(declared), bytes }, target, live, () => {})).rejects.toThrow(new DamageError(message))
    expect(server.seen).toHaveLength(1)
  })

  it.each([
    ['whole', [' ', 'whole'], undefined],
    ['at another byte', ['who', 'whol'], new FetchError(`Downloading the file from ${URL_} ended after 4 of its 5 bytes.`)],
    ['before the first byte again', ['', ''], new FetchError(`Downloading the file from ${URL_} ended after 0 of its 5 bytes.`)],
    ['at the same byte', ['who', 'who'], new DamageError(`The file from ${URL_} has 3 bytes instead of 5.`)],
  ])('asks once more after an answer that ended early and did not state its size, when the next one ends %s', async (_where, answers, outcome) => {
    const server = host(...answers.map(body => answer(body)))
    const target = join(await temporaryFolder(), 'file')
    const failure = await downloadFile(server, { ...checked('whole'), bytes: 5 }, target, live, () => {}).catch((error: unknown) => error)
    expect(failure).toEqual(outcome)
    expect(server.seen).toHaveLength(2)
  })

  it('refuses an answer that states another size before it reads it, and asks once more after a web page', async () => {
    const folder = await temporaryFolder()
    const other = downloadFile(host(unread({ 'content-length': '6' })), { ...checked('whole'), bytes: 5 }, join(folder, 'file'), live, () => {})
    await expect(other).rejects.toThrow(new DamageError(`The file from ${URL_} has 6 bytes instead of 5.`))
    const signIn = downloadFile(host(page(), page()), { ...checked('whole'), bytes: 5 }, join(folder, 'file'), live, () => {})
    await expect(signIn).rejects.toThrow(new FetchError(PAGE_FAILURE))
    expect(await readdir(folder)).toEqual([])
    await downloadFile(host(page(), answer('whole')), { ...checked('whole'), bytes: 5 }, join(folder, 'file'), live, () => {})
    expect(await readFile(join(folder, 'file'), 'utf8')).toBe('whole')
  })
})

describe('downloadKept', () => {
  const WHOLE = 'whole file'

  /** The rest of a file, as a server that can send parts answers a request for it. */
  const rest = (from: number, data = WHOLE): DownloadHost['fetch'] => () => Promise.resolve(new Response(data.slice(from), {
    status: 206, headers: { 'content-range': `bytes ${from}-${data.length - 1}/${data.length}` },
  }))
  /** The bytes of the file from one position to another, as a server that limits the size of its answers sends them. */
  const capped = (from: number, to: number): DownloadHost['fetch'] => () => Promise.resolve(new Response(WHOLE.slice(from, to), {
    status: 206, headers: { 'content-range': `bytes ${from}-${to - 1}/${WHOLE.length}` },
  }))
  /** The whole of a file that has `data`, as a server that states the file's length answers. */
  const stated = (data: string): DownloadHost['fetch'] => () => Promise.resolve(new Response(data, {
    headers: { 'content-length': String(data.length) },
  }))
  /** Sends `data`, and the connection breaks once the file holds it; with a position, as the part of the file from there. */
  const cut = (data: string, from?: number): DownloadHost['fetch'] => () => {
    let sent = false
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (data !== '' && !sent) {
          sent = true
          controller.enqueue(Buffer.from(data))
          return
        }
        await new Promise(resolve => setTimeout(resolve, 30))
        controller.error(new TypeError('terminated', { cause: new Error('other side closed') }))
      },
    })
    return Promise.resolve(new Response(body, from === undefined ? {} : { status: 206, headers: { 'content-range': `bytes ${from}-9/10` } }))
  }

  /** The name of the part that a process keeps of the file; this process by default. */
  const part = (pid = process.pid): string => `file.${String(pid)}.part`

  /** A folder for the download, with what an earlier call kept. */
  async function target(kept?: string): Promise<{ readonly folder: string; readonly file: string }> {
    const folder = await temporaryFolder()
    if (kept !== undefined) await writeFile(join(folder, part()), kept)
    return { folder, file: join(folder, 'file') }
  }

  /** What a download came to, what it told of its progress, and what it asked the server for. */
  interface Fetched {
    readonly outcome: unknown
    readonly received: number[]
    readonly ranges: unknown[]
    readonly waits: number[]
  }

  /** Download {@link WHOLE} with answers in order. */
  async function fetched(file: string, answers: readonly DownloadHost['fetch'][], signal = live): Promise<Fetched> {
    const server = host(...answers)
    const request = { ...checked(WHOLE), headers: {}, bytes: WHOLE.length }
    const received: number[] = []
    const outcome = await downloadKept({ ...server, rename }, request, file, signal, (bytes) => { received.push(bytes) })
      .catch((error: unknown) => error)
    return { outcome, received, ranges: server.seen.map(({ headers }) => (headers as { range?: string }).range), waits: server.waits }
  }

  it('goes on after an answer that the server compressed and that ended before the file, whose length counts other bytes', async () => {
    const { file } = await target()
    const compressed: DownloadHost['fetch'] = () => Promise.resolve(new Response('whole', {
      headers: { 'content-encoding': 'gzip', 'content-length': '3' },
    }))
    expect(await fetched(file, [compressed, rest(5)])).toEqual({ outcome: undefined, received: [0, 5, 5, 10], ranges: [undefined, 'bytes=5-'], waits: [1000] })
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  it('saves the file under its name once it is complete', async () => {
    const { folder, file } = await target()
    expect(await fetched(file, [answer(WHOLE)])).toEqual({ outcome: undefined, received: [0, 10], ranges: [undefined], waits: [] })
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
    expect(await readdir(folder)).toEqual(['file'])
  })

  it('continues after what an earlier call kept, and needs no request for a file that had arrived whole', async () => {
    const some = await target('whole')
    expect(await fetched(some.file, [rest(5)])).toEqual({ outcome: undefined, received: [5, 10], ranges: ['bytes=5-'], waits: [] })
    expect(await readFile(some.file, 'utf8')).toBe(WHOLE)
    const all = await target(WHOLE)
    expect(await fetched(all.file, [])).toEqual({ outcome: undefined, received: [10], ranges: [], waits: [] })
    expect(await readdir(all.folder)).toEqual(['file'])
  })

  it('needs no request for a file that is there, and replaces another one', async () => {
    const { folder, file } = await target('whole')
    await writeFile(file, WHOLE)
    expect(await fetched(file, [])).toEqual({ outcome: undefined, received: [10], ranges: [], waits: [] })
    await writeFile(file, 'whale file')
    expect(await fetched(file, [rest(5)])).toMatchObject({ outcome: undefined, ranges: ['bytes=5-'] })
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
    expect(await readdir(folder)).toEqual(['file'])
  })

  it('continues the longest part that an ended process left, and leaves a running one its own', async () => {
    const { folder, file } = await target('w')
    const ended = await endedProcess()
    await writeFile(join(folder, part(ended)), 'whole f')
    // The process that runs these tests' workers is alive, and its part is fresh; the other file's part is another download's.
    await writeFile(join(folder, part(process.ppid)), 'whole fil')
    await writeFile(join(folder, `file2.${String(ended)}.part`), 'whole fil')
    expect(await fetched(file, [rest(7)])).toMatchObject({ outcome: undefined, ranges: ['bytes=7-'] })
    expect((await readdir(folder)).sort()).toEqual(['file', part(process.ppid), `file2.${String(ended)}.part`].sort())
    // A part that nobody wrote to for longer than a download waits belongs to a process whose number another program has now.
    await rm(file)
    const old = new Date(Date.now() - DOWNLOAD_STALL_MS - 60_000)
    await utimes(join(folder, part(process.ppid)), old, old)
    expect(await fetched(file, [rest(9)])).toMatchObject({ outcome: undefined, ranges: ['bytes=9-'] })
    expect((await readdir(folder)).sort()).toEqual(['file', `file2.${String(ended)}.part`].sort())
  })

  it('keeps the part of an earlier call from another process, from its first request to the end of its longest wait', async () => {
    const { folder, file } = await target('whole')
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
    await utimes(join(folder, part()), yesterday, yesterday)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    /** Wait until the last moment before a stall; reading the folder lets what a timer started reach the disk. */
    const wait = async (): Promise<void> => {
      for (let second = 1; second < DOWNLOAD_STALL_MS / 1000; second++) {
        vi.advanceTimersByTime(1000)
        await readdir(folder)
      }
      vi.advanceTimersByTime(999)
    }
    /** What downloads of the same file ask for in another live process, the one that runs these tests' workers. */
    const others: unknown[] = []
    const elsewhere = async (): Promise<void> => {
      const pid = vi.spyOn(process, 'pid', 'get').mockReturnValue(process.ppid)
      const { outcome, ranges } = await fetched(file, [answer(WHOLE)])
      pid.mockRestore()
      others.push({ outcome, ranges })
      await rm(file)
    }
    /** Answers at the last moment, and calls `arrive` at the last moment of the wait for the first bytes. */
    const late = async (arrive: (body: ReadableStreamDefaultController<Uint8Array>) => Promise<void> | void): Promise<Response> => {
      await wait()
      return new Response(new ReadableStream<Uint8Array>({
        async pull(body) {
          await wait()
          await arrive(body)
        },
      }, { highWaterMark: 0 }), { status: 206, headers: { 'content-range': 'bytes 5-9/10' } })
    }
    const own = await fetched(file, [
      async () => {
        await elsewhere()
        return await late((body) => {
          vi.advanceTimersByTime(1)
          body.error(new DOMException('This operation was aborted', 'AbortError'))
        })
      },
      () => late(async (body) => {
        await elsewhere()
        body.enqueue(Buffer.from(' file'))
        body.close()
      }),
    ])
    expect(others).toEqual([{ outcome: undefined, ranges: [undefined] }, { outcome: undefined, ranges: [undefined] }])
    expect(own).toMatchObject({ outcome: undefined, ranges: ['bytes=5-', 'bytes=5-'] })
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
    expect(await readdir(folder)).toEqual(['file'])
  })

  it('starts over when another process took its part while it waited, as after the computer slept', async () => {
    const { folder, file } = await target('whole')
    const taken: DownloadHost['fetch'] = async (url, init) => {
      await rename(join(folder, part()), join(folder, part(process.ppid)))
      return await rest(5)(url, init)
    }
    expect(await fetched(file, [taken, answer(WHOLE)])).toMatchObject({ outcome: undefined, ranges: ['bytes=5-', undefined] })
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  it('goes on with its own part when it cannot take over a longer one', async () => {
    const { folder, file } = await target('whole')
    await writeFile(join(folder, part(await endedProcess())), 'whole f')
    const server = host(rest(5))
    const taken = async (from: string, to: string): Promise<void> => {
      if (!from.endsWith(part())) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
      await rename(from, to)
    }
    await downloadKept({ ...server, rename: taken }, { ...checked(WHOLE), bytes: WHOLE.length }, file, live, () => {})
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  // Windows makes links only for users with a right to.
  it.skipIf(process.platform === 'win32')('passes over a part that is gone when it looks at it', async () => {
    const { folder, file } = await target('whole')
    // A link to nothing: the folder lists it, as it lists a part that another process takes over right after.
    await symlink(join(folder, 'gone'), join(folder, part(await endedProcess())))
    expect(await fetched(file, [rest(5)])).toMatchObject({ outcome: undefined, ranges: ['bytes=5-'] })
  })

  it('goes on for as long as broken connections bring new bytes', async () => {
    const { file } = await target()
    const answers = [cut('wh'), cut('', 2), cut('ole', 2), unreachable, cut(' f', 5), rest(7)]
    const { outcome, ranges, waits } = await fetched(file, answers)
    expect(outcome).toBeUndefined()
    expect(ranges).toEqual([undefined, 'bytes=2-', 'bytes=2-', 'bytes=5-', 'bytes=5-', 'bytes=7-'])
    expect(waits).toEqual([1000, 1000, 1000, 1000, 1000])
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  it('reports a failure after two attempts in a row without a new byte, and keeps what arrived', async () => {
    const { folder, file } = await target()
    const { outcome, ranges } = await fetched(file, [cut('whole'), unreachable, cut('', 5)])
    expect(outcome).toEqual(new FetchError(`Downloading the file from ${URL_} broke off: terminated: other side closed`))
    expect(ranges).toEqual([undefined, 'bytes=5-', 'bytes=5-'])
    expect(await readdir(folder)).toEqual([part()])
    expect(await readFile(`${file}.${String(process.pid)}.part`, 'utf8')).toBe('whole')
  })

  it.each<[string, readonly [DownloadHost['fetch'], DownloadHost['fetch']], string]>([
    ['answers that end early', [capped(5, 5), capped(5, 5)], `Downloading the file from ${URL_} ended after 5 of its 10 bytes.`],
    [
      'parts that do not say where they start', [answer(' file', 206), answer(' file', 206)],
      `Downloading the file from ${URL_} failed: the server sent a part without saying where it starts.`,
    ],
    ['the pages of a network that asks for a sign-in', [page({ 'content-length': '4550' }), page()], PAGE_FAILURE],
  ])('reports %s after two attempts in a row without a new byte, and keeps what arrived', async (_case, failing, message) => {
    const { folder, file } = await target()
    const { outcome, ranges, waits } = await fetched(file, [cut('whole'), ...failing])
    expect(outcome).toEqual(new FetchError(message))
    expect(ranges).toEqual([undefined, 'bytes=5-', 'bytes=5-'])
    expect(waits).toEqual([1000, 1000])
    expect(await readdir(folder)).toEqual([part()])
    expect(await readFile(join(folder, part()), 'utf8')).toBe('whole')
  })

  it('goes on after what arrived once a network that asked for a sign-in lets the file through', async () => {
    const { file } = await target('whole')
    expect(await fetched(file, [page(), rest(5)])).toEqual({
      outcome: undefined, received: [5, 10], ranges: ['bytes=5-', 'bytes=5-'], waits: [1000],
    })
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  it('takes an answer that states the size of the file, whatever the server calls it', async () => {
    const { file } = await target()
    const named: DownloadHost['fetch'] = () => Promise.resolve(new Response(WHOLE, { headers: { 'content-type': 'text/html', 'content-length': '10' } }))
    expect((await fetched(file, [named])).outcome).toBeUndefined()
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  it('refuses a whole file that states another size before it reads it, and leaves alone what arrived', async () => {
    for (const kept of [undefined, 'whole']) {
      const { folder, file } = await target(kept)
      const { outcome, received, waits } = await fetched(file, [unread({ 'content-length': '12' })])
      expect(outcome).toEqual(new DamageError(`The file from ${URL_} has 12 bytes instead of 10.`))
      expect([received, waits]).toEqual([[], []])
      expect(await readdir(folder)).toEqual(kept === undefined ? [] : [part()])
    }
  })

  it('refuses a file that ends at the same byte in two whole answers, neither of which states its size', async () => {
    const wrong = new DamageError(`The file from ${URL_} has 5 bytes instead of 10.`)
    // A server that cannot send parts, and one that has nothing after that byte.
    for (const answers of [[answer('whole'), answer('whole')], [answer('whole'), answer(null, 416), answer('whole')]]) {
      const { folder, file } = await target()
      const { outcome, ranges } = await fetched(file, answers)
      expect(outcome).toEqual(wrong)
      expect(ranges).toHaveLength(answers.length)
      expect(await readdir(folder)).toEqual([])
    }
  })

  it('takes answers that end at different bytes, or before the first, for broken connections', async () => {
    for (const [answers, bytes] of [[['whole f', 'whole', 'who'], 3], [['', ''], 0]] as const) {
      const { file } = await target()
      const { outcome } = await fetched(file, answers.map(data => answer(data)))
      expect(outcome).toEqual(new FetchError(`Downloading the file from ${URL_} ended after ${bytes} of its 10 bytes.`))
    }
  })

  it('keeps what answers that end early bring, and asks for the rest', async () => {
    const { folder, file } = await target()
    // A whole file whose answer does not state its length, and a part that the server limits.
    expect(await fetched(file, [answer('whole'), capped(5, 7), rest(7)])).toEqual({
      outcome: undefined, received: [0, 5, 5, 7, 7, 10], ranges: [undefined, 'bytes=5-', 'bytes=7-'], waits: [1000, 1000],
    })
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
    expect(await readdir(folder)).toEqual(['file'])
  })

  it('keeps its part when a part that the server sends does not say where it starts, and asks again', async () => {
    const { file } = await target('whole')
    expect(await fetched(file, [answer(' file', 206), rest(5)])).toEqual({
      outcome: undefined, received: [5, 10], ranges: ['bytes=5-', 'bytes=5-'], waits: [1000],
    })
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  it('reports at once what another request would meet again, and keeps what arrived', async () => {
    const { file } = await target('whole')
    const { outcome, ranges } = await fetched(file, [answer('gone', 404)])
    expect(outcome).toEqual(new FetchError(`Downloading the file from ${URL_} failed with HTTP 404.`))
    expect(ranges).toEqual(['bytes=5-'])
    expect(await readFile(`${file}.${String(process.pid)}.part`, 'utf8')).toBe('whole')
  })

  it('takes the whole file from a server that cannot send parts, which must get further than before', async () => {
    const { file } = await target('who')
    expect(await fetched(file, [answer(WHOLE)])).toEqual({ outcome: undefined, received: [0, 10], ranges: ['bytes=3-'], waits: [] })
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
    const stuck = await target('whole')
    const { outcome, ranges } = await fetched(stuck.file, [cut('who'), cut('whole')])
    expect(outcome).toBeInstanceOf(FetchError)
    expect(ranges).toEqual(['bytes=5-', 'bytes=3-'])
  })

  it.each<[string, string, readonly DownloadHost['fetch'][], readonly (string | undefined)[]]>([
    ['with other bytes', 'WHOLE', [rest(5)], ['bytes=5-', undefined]],
    ['longer than the file', 'whole file and more', [], [undefined]],
    ['that the server does not continue', 'whole', [answer(null, 416)], ['bytes=5-', undefined]],
    ['that the server continues elsewhere', 'whole', [rest(4)], ['bytes=5-', undefined]],
    ['whose rest ends a shorter file', 'whole', [rest(5, 'whole fi')], ['bytes=5-', undefined]],
    ['whose rest is too long', 'whole', [rest(5, 'whole file and more')], ['bytes=5-', undefined]],
  ])('starts over once from the first byte after a kept part %s', async (_case, kept, first, ranges) => {
    const repaired = await target(kept)
    const good = await fetched(repaired.file, [...first, answer(WHOLE)])
    expect(good.outcome).toBeUndefined()
    expect(good.ranges).toEqual(ranges)
    expect(await readdir(repaired.folder)).toEqual(['file'])
    const damaged = await target(kept)
    const bad = await fetched(damaged.file, [...first, answer('whale file')])
    expect(bad.outcome).toEqual(new DamageError(`The file from ${URL_} does not have the SHA-256 that it must have.`))
    expect(await readdir(damaged.folder)).toEqual([])
  })

  it.each<[string, DownloadHost['fetch'], string]>([
    ['is larger', answer('whole file and more'), `The file from ${URL_} is larger than the 10 bytes it must have.`],
    ['states that it is smaller', stated('whole'), `The file from ${URL_} has 5 bytes instead of 10.`],
    ['has other bytes', answer('whale file'), `The file from ${URL_} does not have the SHA-256 that it must have.`],
  ])('refuses a file that one answer brought and that %s than declared, and keeps nothing of it', async (_case, sent, message) => {
    const { folder, file } = await target()
    const { outcome, ranges } = await fetched(file, [sent])
    expect(outcome).toEqual(new DamageError(message))
    expect(ranges).toEqual([undefined])
    expect(await readdir(folder)).toEqual([])
  })

  it('rejects with the reason of a cancellation, and keeps what arrived', async () => {
    const { file } = await target()
    const controller = new AbortController()
    const server = host(stalling)
    const outcome = downloadKept(server, { ...checked(WHOLE), bytes: WHOLE.length }, file, controller.signal, (bytes) => {
      // The chunk reaches the file before the cancellation does.
      if (bytes > 0) setTimeout(() => { controller.abort(new Error('the app stopped')) }, 50)
    })
    await expect(outcome).rejects.toThrow('the app stopped')
    expect(await readFile(`${file}.${String(process.pid)}.part`, 'utf8')).toBe('par')
  })

  it('reports a part that it cannot read', async () => {
    const { file } = await target()
    await mkdir(`${file}.${String(process.pid)}.part`)
    expect((await fetched(file, [])).outcome).toMatchObject({ code: 'EISDIR' })
  })
})

describe('removeAbandonedParts', () => {
  it('deletes the parts of ended processes whose file nothing needs, and nothing else', async () => {
    const folder = await temporaryFolder()
    const ended = String(await endedProcess())
    const names = [`old.zip.${ended}.part`, `new.zip.${ended}.part`, `old.zip.${String(process.pid)}.part`, `old.zip.${String(process.ppid)}.part`, 'old.zip']
    for (const name of names) await writeFile(join(folder, name), 'x')
    await removeAbandonedParts(folder, name => name === 'new.zip')
    expect((await readdir(folder)).sort()).toEqual(names.slice(1).sort())
  })

  it('finds nothing to delete before the first download made the folder', async () => {
    await expect(removeAbandonedParts(join(await temporaryFolder(), 'downloads'), () => false)).resolves.toBeUndefined()
  })
})

describe('isDownloadUrl', () => {
  it('takes https, and http from this computer alone', () => {
    for (const url of ['https://example.test/a', 'http://127.0.0.1:8080/a', 'http://localhost/a', 'http://[::1]/a']) expect(isDownloadUrl(url)).toBe(true)
    for (const url of ['http://example.test/a', 'ftp://127.0.0.1/a', 'file:///a', 'manifest.json', '']) expect(isDownloadUrl(url)).toBe(false)
  })
})

describe('isOlderVersion', () => {
  it('compares the numbers of versions as numbers', () => {
    expect(isOlderVersion('4.8-wasd.9', '4.8-wasd.10')).toBe(true)
    expect(isOlderVersion('4.8-wasd.10', '4.9-wasd.1')).toBe(true)
    expect(isOlderVersion('4.8-wasd.10', '4.8-wasd.9')).toBe(false)
    expect(isOlderVersion('4.8-wasd.9', '4.8-wasd.9')).toBe(false)
  })
})

describe('removeOldDownloads', () => {
  it('deletes what nothing needs and what a cut-off install left a day ago, and keeps the rest', async () => {
    const root = await temporaryFolder()
    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000)
    for (const name of ['.download-old', '.download-new', '.staging-old', '.staging-new', '.older-old', '1.0', '1.1', '1.2', '1.3']) {
      await mkdir(join(root, name))
      await writeFile(join(root, name, 'file'), '')
      if (name.endsWith('-old')) await utimes(join(root, name), yesterday, yesterday)
    }
    const server = {
      ...host(),
      rename: async (from: string, to: string): Promise<void> => {
        // Windows refuses to rename the folder of a program that runs.
        if (from.endsWith('1.1')) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
        await rename(from, to)
      },
    }
    await removeOldDownloads(server, root, (name) => {
      if (name === '1.3') throw new Error('deleted meanwhile')
      return Promise.resolve(name !== '1.2')
    })
    expect((await readdir(root)).sort()).toEqual(['.download-new', '.staging-new', '1.1', '1.2', '1.3'])
  })
})

describe('markUsed and isUnused', () => {
  it('marks a folder as used, which no Host then counts as unused for a day', async () => {
    const folder = await temporaryFolder()
    const plugin = join(folder, 'plugin')
    await mkdir(plugin)
    const before = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await utimes(plugin, before, before)
    expect(await isUnused(plugin)).toBe(true)
    await markUsed(plugin)
    expect(await isUnused(plugin)).toBe(false)
    // Another Host deleted it meanwhile.
    await markUsed(join(folder, 'gone'))
    expect(await isUnused(join(folder, 'gone'))).toBe(false)
    await expect(isUnused(`/${'x'.repeat(5000)}`)).rejects.toMatchObject({ code: 'ENAMETOOLONG' })
  })

  it('keeps a folder marked as used every hour until the signal aborts, and marks none for an aborted signal', async () => {
    const folder = await temporaryFolder()
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000)
    const recent = async (): Promise<boolean> => !await isUnused(folder)
    await utimes(folder, twoDaysAgo, twoDaysAgo)
    await keepMarkedUsed(() => folder, AbortSignal.abort())
    expect(await recent()).toBe(false)
    const stop = new AbortController()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await keepMarkedUsed(() => folder, stop.signal)
    expect(await recent()).toBe(true)
    await utimes(folder, twoDaysAgo, twoDaysAgo)
    vi.advanceTimersByTime(60 * 60 * 1000)
    await vi.waitFor(async () => { expect(await recent()).toBe(true) })
    stop.abort()
    await utimes(folder, twoDaysAgo, twoDaysAgo)
    vi.advanceTimersByTime(2 * 60 * 60 * 1000)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(await recent()).toBe(false)
  })
})

describe('nodeDownloadHost', () => {
  it('waits, and rejects with the reason of a cancellation', async () => {
    await nodeDownloadHost.wait(1, live)
    const controller = new AbortController()
    const waiting = nodeDownloadHost.wait(60_000, controller.signal)
    controller.abort(new Error('the user left'))
    await expect(waiting).rejects.toThrow('the user left')
  })

  it('requests a URL of this process', async () => {
    expect(await (await nodeDownloadHost.fetch('data:text/plain,hello', { headers: {}, signal: live })).text()).toBe('hello')
  })
})

describe('removeUnneeded', () => {
  it('deletes files and folders, and lets one that it cannot delete be', async () => {
    const root = await temporaryFolder()
    await mkdir(join(root, 'folder', 'inner'), { recursive: true })
    await writeFile(join(root, 'folder', 'inner', 'file'), '')
    await writeFile(join(root, 'file'), '')
    await removeUnneeded(join(root, 'folder'))
    await removeUnneeded(join(root, 'file'))
    await removeUnneeded(join(root, 'missing'))
    expect(await readdir(root)).toEqual([])
    // No file system has a path with a NUL character, so this fails on every platform.
    await removeUnneeded(join(root, 'bad\0name'))
  })
})
