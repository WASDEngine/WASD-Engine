/**
 * Downloads of pinned archives: what arrived stays for the next request and for later starts of the app, a server that
 * is busy or broken is asked again, and only the pinned bytes take the archive's name.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DownloadHost } from '@deepseek-ai/dsh-game-mcp/kit'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { downloadArchive, nodeDownloadHost, removeLeftParts, STALL_MS, statOf } from '../src/download.ts'
import { GameAddonArchiveError, WrongArchiveError } from '../src/errors.ts'

const WHOLE = 'whole file'
const ARCHIVE = { url: 'https://example.test/a.zip', sha256: createHash('sha256').update(WHOLE).digest('hex'), bytes: WHOLE.length }
const live = new AbortController().signal

afterEach(() => { vi.useRealTimers() })

type Answer = DownloadHost['fetch']

/** An answer with the whole of `body`, which does not state its length, as one that the connection's close delimits. */
const answer = (body: string | null, status = 200): Answer => () => Promise.resolve(new Response(body, { status }))
/** The rest of a file, as a server that can send parts answers a request for it. */
const rest = (from: number, data = WHOLE): Answer => () => Promise.resolve(new Response(data.slice(from), {
  status: 206, headers: { 'content-range': `bytes ${from}-${data.length - 1}/${data.length}` },
}))
/** The bytes of the archive from one position to another, as a server that limits the size of its answers sends them. */
const capped = (from: number, to: number): Answer => () => Promise.resolve(new Response(WHOLE.slice(from, to), {
  status: 206, headers: { 'content-range': `bytes ${from}-${to - 1}/${WHOLE.length}` },
}))
/** An answer that states its headers alone, whose bytes nobody may read. */
const unread = (headers: Readonly<Record<string, string>>): Answer => () => Promise.resolve(new Response(
  new ReadableStream<Uint8Array>({ pull() { throw new Error('someone read the answer') } }, { highWaterMark: 0 }), { headers },
))
/** The sign-in page of a network, as an answer to any request, and what a download says of it. */
const page = (headers: Readonly<Record<string, string>> = {}): Answer => unread({ 'content-type': 'text/html; charset=utf-8', ...headers })
const PAGE_FAILURE = `A web page arrived in place of the archive, such as the sign-in page of a network: ${ARCHIVE.url}`
const unreachable: Answer = () => Promise.reject(new TypeError('fetch failed', {
  cause: Object.assign(new Error('getaddrinfo ENOTFOUND example.test'), { code: 'ENOTFOUND' }),
}))
/** Sends `data`, and the connection then breaks; with a position, as the part of the file from there. */
const cut = (data: string, from?: number): Answer => () => {
  let sent = data === ''
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) controller.error(new TypeError('terminated', { cause: new Error('other side closed') }))
      else controller.enqueue(Buffer.from(data))
      sent = true
    },
  })
  return Promise.resolve(new Response(body, from === undefined ? {} : { status: 206, headers: { 'content-range': `bytes ${from}-9/10` } }))
}
/** Never answers, until the request ends. */
const silent: Answer = (_url, { signal }) => new Promise((_resolve, reject) => {
  signal.addEventListener('abort', () => { reject(new DOMException('This operation was aborted', 'AbortError')) })
})
/** Sends three bytes, and then nothing until the request ends. */
const stalling: Answer = (_url, { signal }) => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
  start(controller) {
    controller.enqueue(Buffer.from('who'))
    signal.addEventListener('abort', () => { controller.error(new DOMException('This operation was aborted', 'AbortError')) })
  },
})))

/** A server whose requests get `answers` in order, with the `range` header of each request and the waits before them. */
function server(...answers: readonly Answer[]): DownloadHost & { readonly ranges: (string | undefined)[]; readonly waits: number[] } {
  const ranges: (string | undefined)[] = []
  const waits: number[] = []
  return {
    ranges,
    waits,
    fetch: async (url, init) => {
      expect(url).toBe(ARCHIVE.url)
      expect(init.headers['user-agent']).toBe('WASD Engine')
      // The archive as it is: the HTTP client decodes a compressed answer, whose bytes then differ from its length.
      expect(init.headers['accept-encoding']).toBe('identity')
      ranges.push(init.headers.range)
      const next = answers[ranges.length - 1]
      if (next === undefined) throw new Error('unexpected request')
      return await next(url, init)
    },
    rename,
    wait: (milliseconds, signal) => {
      signal.throwIfAborted()
      waits.push(milliseconds)
      return Promise.resolve()
    },
  }
}

/** The number of a process that ended. */
async function endedProcess(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await once(child, 'exit')
  return child.pid!
}

/** The name of the part that a process keeps of the archive; this process by default. */
const part = (pid = process.pid): string => `a.zip.${String(pid)}.part`

/** A folder for the archive, with what an earlier download of this process kept. */
async function cache(kept?: string): Promise<{ readonly folder: string; readonly file: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'dsh-game-addons-download-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  if (kept !== undefined) await writeFile(join(folder, part()), kept)
  return { folder, file: join(folder, 'a.zip') }
}

/** The failure of a download, if any, and what it told of its progress. */
interface Fetched {
  readonly failure: unknown
  readonly received: number[]
}

/** Download the archive from a server. */
async function fetched(file: string, host: DownloadHost, signal = live): Promise<Fetched> {
  const received: number[] = []
  const failure = await downloadArchive(host, ARCHIVE, file, signal, (bytes) => { received.push(bytes) })
    .then(() => undefined, (error: unknown) => error)
  return { failure, received }
}

/** The failure of a download, as a tool result records it. */
const failed = (message: string): unknown => expect.objectContaining({ name: 'GameAddonArchiveError', code: 'GAME_ADDON_DOWNLOAD_FAILED', message })

/** Check that a download failed because its server has another file than the pinned one, with how it differs. */
function expectWrong(failure: unknown, difference: string): void {
  expect(failure).toBeInstanceOf(WrongArchiveError)
  expect(failure).toMatchObject({
    name: 'GameAddonArchiveError', code: 'GAME_ADDON_ARCHIVE_CORRUPT',
    message: `The archive from ${ARCHIVE.url} ${difference} The file on its server is not the one that this version of WASD Engine expects; an update of WASD Engine brings the right one.`,
  })
}

describe('downloadArchive', () => {
  it('gives the archive its name once it is complete', async () => {
    const { folder, file } = await cache()
    const host = server(answer(WHOLE))
    expect(await fetched(file, host)).toEqual({ failure: undefined, received: [0, 10] })
    expect(host.ranges).toEqual([undefined])
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
    expect(await readdir(folder)).toEqual(['a.zip'])
  })

  it('asks only for the rest of what an earlier download kept, and for nothing when that was everything', async () => {
    const some = await cache('whole')
    const host = server(rest(5))
    expect(await fetched(some.file, host)).toEqual({ failure: undefined, received: [5, 10] })
    expect(host.ranges).toEqual(['bytes=5-'])
    expect(await readFile(some.file, 'utf8')).toBe(WHOLE)
    const all = await cache(WHOLE)
    expect(await fetched(all.file, server())).toEqual({ failure: undefined, received: [10] })
    expect(await readdir(all.folder)).toEqual(['a.zip'])
  })

  it('needs no request for an archive that is there, and replaces another file', async () => {
    const { folder, file } = await cache('whole')
    await writeFile(file, WHOLE)
    expect(await fetched(file, server())).toEqual({ failure: undefined, received: [10] })
    await writeFile(file, 'whale file')
    expect((await fetched(file, server(rest(5)))).failure).toBeUndefined()
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
    expect(await readdir(folder)).toEqual(['a.zip'])
  })

  it('goes on with the longest part that an ended process left, and leaves a running one its own', async () => {
    const { folder, file } = await cache('w')
    const [first, second] = await Promise.all([endedProcess(), endedProcess()])
    await writeFile(join(folder, part(first)), 'whole f')
    await writeFile(join(folder, part(second)), 'who')
    // The process that runs these tests' workers is alive, and its part is fresh; the other archive's part is another download's.
    await writeFile(join(folder, part(process.ppid)), 'whole fil')
    await writeFile(join(folder, `b.zip.${String(first)}.part`), 'whole fil')
    const host = server(rest(7))
    expect((await fetched(file, host)).failure).toBeUndefined()
    expect(host.ranges).toEqual(['bytes=7-'])
    expect((await readdir(folder)).sort()).toEqual(['a.zip', part(process.ppid), `b.zip.${String(first)}.part`].sort())
    // A part that nobody wrote to for longer than a download waits belongs to a process whose number another program has now.
    await rm(file)
    const old = new Date(Date.now() - STALL_MS - 60_000)
    await utimes(join(folder, part(process.ppid)), old, old)
    const later = server(rest(9))
    expect((await fetched(file, later)).failure).toBeUndefined()
    expect(later.ranges).toEqual(['bytes=9-'])
    expect((await readdir(folder)).sort()).toEqual(['a.zip', `b.zip.${String(first)}.part`])
  })

  it('keeps the part of an earlier download from another process, from its first request on and while bytes come slowly', async () => {
    const { folder, file } = await cache('whole')
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
    await utimes(join(folder, part()), yesterday, yesterday)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    /** What downloads of the same archive ask for in another live process, the one that runs these tests' workers. */
    const others: unknown[] = []
    const elsewhere = async (): Promise<void> => {
      const host = server(answer(WHOLE))
      const pid = vi.spyOn(process, 'pid', 'get').mockReturnValue(process.ppid)
      const { failure } = await fetched(file, host)
      pid.mockRestore()
      others.push({ failure, ranges: host.ranges })
      await rm(file)
    }
    const left = [...Buffer.from(' file')]
    const slow: Answer = async () => {
      await elsewhere()
      return new Response(new ReadableStream<Uint8Array>({
        async pull(body) {
          // Until the last moment before a stall; reading the folder lets what a timer started reach the disk.
          for (let second = 1; second < STALL_MS / 1000; second++) {
            vi.advanceTimersByTime(1000)
            await readdir(folder)
          }
          vi.advanceTimersByTime(999)
          await elsewhere()
          body.enqueue(Uint8Array.of(left.shift()!))
          if (left.length === 0) body.close()
        },
      }, { highWaterMark: 0 }), { status: 206, headers: { 'content-range': 'bytes 5-9/10' } })
    }
    const host = server(slow)
    expect((await fetched(file, host)).failure).toBeUndefined()
    expect(host.ranges).toEqual(['bytes=5-'])
    expect(others).toEqual(Array.from({ length: 6 }, () => ({ failure: undefined, ranges: [undefined] })))
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
    expect(await readdir(folder)).toEqual(['a.zip'])
  })

  it('goes on with its own part when that is the longest, or when it cannot take over a longer one', async () => {
    const longest = await cache('whole f')
    await writeFile(join(longest.folder, part(await endedProcess())), 'whole')
    const host = server(rest(7))
    expect((await fetched(longest.file, host)).failure).toBeUndefined()
    expect(host.ranges).toEqual(['bytes=7-'])
    expect(await readdir(longest.folder)).toEqual(['a.zip'])
    const { folder, file } = await cache('whole')
    const other = part(await endedProcess())
    await writeFile(join(folder, other), 'whole f')
    const taking = server(rest(5))
    const taken = async (from: string, to: string): Promise<void> => {
      if (from.endsWith(other)) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
      await rename(from, to)
    }
    expect((await fetched(file, { ...taking, rename: taken })).failure).toBeUndefined()
    expect(taking.ranges).toEqual(['bytes=5-'])
  })

  it('goes on for as long as broken connections bring new bytes', async () => {
    const { file } = await cache()
    const host = server(cut('wh'), cut('', 2), cut('ole', 2), unreachable, cut(' f', 5), rest(7))
    expect((await fetched(file, host)).failure).toBeUndefined()
    expect(host.ranges).toEqual([undefined, 'bytes=2-', 'bytes=2-', 'bytes=5-', 'bytes=5-', 'bytes=7-'])
    expect(host.waits).toEqual([1000, 1000, 1000, 1000, 1000])
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  it.each<[string, Answer]>([
    ['cannot be reached', unreachable],
    ['is broken', answer('oops', 503)],
    ['timed out', answer(null, 408)],
    ['asks to slow down', answer('busy', 429)],
  ])('asks again a server that %s', async (_case, first) => {
    const { file } = await cache()
    const host = server(first, answer(WHOLE))
    expect((await fetched(file, host)).failure).toBeUndefined()
    expect(host.waits).toEqual([1000])
  })

  it.each<[string, Answer, string]>([
    ['an unreachable server', unreachable, `Cannot reach the archive at ${ARCHIVE.url}: fetch failed: getaddrinfo ENOTFOUND example.test`],
    ['a broken connection', cut('', 5), `Downloading the archive from ${ARCHIVE.url} broke off: terminated: other side closed`],
    ['a broken server', answer(null, 500), `Downloading the archive from ${ARCHIVE.url} failed with HTTP 500.`],
    ['an answer that ends early', capped(5, 5), `Downloading the archive from ${ARCHIVE.url} ended after 5 of its 10 bytes.`],
    [
      'a part that does not say where it starts', answer(' file', 206),
      `Downloading the archive from ${ARCHIVE.url} failed: the server sent a part without saying where it starts.`,
    ],
    ['the page of a network that asks for a sign-in', page(), PAGE_FAILURE],
    ['such a page that states its size', page({ 'content-length': '4550' }), PAGE_FAILURE],
  ])('reports %s after two requests in a row without a new byte, and keeps what arrived', async (_case, failing, message) => {
    const { folder, file } = await cache()
    const host = server(cut('whole'), failing, failing)
    const { failure } = await fetched(file, host)
    expect(failure).toBeInstanceOf(GameAddonArchiveError)
    expect(failure).toEqual(failed(message))
    expect(host.ranges).toEqual([undefined, 'bytes=5-', 'bytes=5-'])
    expect(await readdir(folder)).toEqual([part()])
    expect(await readFile(join(folder, part()), 'utf8')).toBe('whole')
  })

  it('goes on after what arrived once a network that asked for a sign-in lets the archive through', async () => {
    const { file } = await cache('whole')
    const host = server(page(), rest(5))
    expect(await fetched(file, host)).toEqual({ failure: undefined, received: [5, 10] })
    expect(host.ranges).toEqual(['bytes=5-', 'bytes=5-'])
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  it('takes an answer that states the size of the archive, whatever the server calls it', async () => {
    const { file } = await cache()
    const named: Answer = () => Promise.resolve(new Response(WHOLE, { headers: { 'content-type': 'text/html', 'content-length': '10' } }))
    expect((await fetched(file, server(named))).failure).toBeUndefined()
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  it('reports at once what another request would meet again, and keeps what arrived', async () => {
    const { folder, file } = await cache('whole')
    const missing = server(answer('gone', 404))
    expect((await fetched(file, missing)).failure).toEqual(failed(`Downloading the archive from ${ARCHIVE.url} failed with HTTP 404.`))
    const empty = server(answer(null))
    expect((await fetched(file, empty)).failure).toEqual(failed(`Downloading the archive from ${ARCHIVE.url} failed with HTTP 200.`))
    expect([...missing.ranges, ...empty.ranges]).toEqual(['bytes=5-', 'bytes=5-'])
    expect(await readFile(join(folder, part()), 'utf8')).toBe('whole')
  })

  it('keeps what answers that end early bring, and asks for the rest', async () => {
    const { folder, file } = await cache()
    // A whole file whose answer does not state its length, and a part that the server limits.
    const host = server(answer('whole'), capped(5, 7), rest(7))
    expect(await fetched(file, host)).toEqual({ failure: undefined, received: [0, 5, 5, 7, 7, 10] })
    expect(host.ranges).toEqual([undefined, 'bytes=5-', 'bytes=7-'])
    expect(host.waits).toEqual([1000, 1000])
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
    expect(await readdir(folder)).toEqual(['a.zip'])
  })

  it('keeps what an answer that the server compressed brings, whose length counts other bytes, and asks for the rest', async () => {
    const { file } = await cache()
    const compressed: Answer = () => Promise.resolve(new Response('whole', { headers: { 'content-encoding': 'gzip', 'content-length': '3' } }))
    const host = server(compressed, rest(5))
    expect(await fetched(file, host)).toEqual({ failure: undefined, received: [0, 5, 5, 10] })
    expect(host.ranges).toEqual([undefined, 'bytes=5-'])
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  it('keeps its part when a part that the server sends does not say where it starts, and asks again', async () => {
    const { file } = await cache('whole')
    const host = server(answer(' file', 206), rest(5))
    expect(await fetched(file, host)).toEqual({ failure: undefined, received: [5, 10] })
    expect(host.ranges).toEqual(['bytes=5-', 'bytes=5-'])
    expect(host.waits).toEqual([1000])
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
  })

  it('takes the whole archive from a server that cannot send parts, which must get further than before', async () => {
    const { file } = await cache('who')
    expect(await fetched(file, server(answer(WHOLE)))).toEqual({ failure: undefined, received: [0, 10] })
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
    const stuck = await cache('whole')
    const host = server(cut('who'), cut('whole'))
    expect((await fetched(stuck.file, host)).failure).toEqual(failed(`Downloading the archive from ${ARCHIVE.url} broke off: terminated: other side closed`))
    expect(host.ranges).toEqual(['bytes=5-', 'bytes=3-'])
  })

  it.each<[string, string, readonly Answer[], readonly (string | undefined)[]]>([
    ['with other bytes', 'WHOLE', [rest(5)], ['bytes=5-', undefined]],
    ['longer than the archive', 'whole file and more', [], [undefined]],
    ['that the server does not continue', 'whole', [answer(null, 416)], ['bytes=5-', undefined]],
    ['that the server continues elsewhere', 'whole', [rest(4)], ['bytes=5-', undefined]],
    ['whose rest ends a shorter file', 'whole', [rest(5, 'whole fi')], ['bytes=5-', undefined]],
    ['whose rest is too long', 'whole', [rest(5, 'whole file and more')], ['bytes=5-', undefined]],
  ])('starts over once from the first byte after a kept part %s', async (_case, kept, first, ranges) => {
    const repaired = await cache(kept)
    const good = server(...first, answer(WHOLE))
    expect((await fetched(repaired.file, good)).failure).toBeUndefined()
    expect(good.ranges).toEqual(ranges)
    expect(await readdir(repaired.folder)).toEqual(['a.zip'])
    const damaged = await cache(kept)
    const bad = await fetched(damaged.file, server(...first, answer('whale file')))
    expectWrong(bad.failure, 'does not have the SHA-256 that it must have.')
    expect(await readdir(damaged.folder)).toEqual([])
  })

  it('gives up an archive that several requests brought wrong twice', async () => {
    const { folder, file } = await cache('WHOLE')
    const host = server(rest(5), cut('whale'), rest(5))
    expectWrong((await fetched(file, host)).failure, 'does not have the SHA-256 that it must have.')
    expect(host.ranges).toEqual(['bytes=5-', undefined, 'bytes=5-'])
    expect(await readdir(folder)).toEqual([])
  })

  it.each<[string, Answer, string]>([
    ['is larger', answer('whole file and more'), 'is larger than the 10 bytes it must have.'],
    ['has other bytes', answer('whale file'), 'does not have the SHA-256 that it must have.'],
  ])('refuses an archive that one answer brought and that %s than pinned, and keeps nothing of it', async (_case, sent, difference) => {
    // A server that cannot send parts sends everything also to a request for the rest.
    for (const kept of [undefined, 'whole']) {
      const { folder, file } = await cache(kept)
      const host = server(sent)
      expectWrong((await fetched(file, host)).failure, difference)
      expect(host.ranges).toHaveLength(1)
      expect(await readdir(folder)).toEqual([])
    }
  })

  it('refuses a whole file that states another size before it reads it, and leaves alone what arrived', async () => {
    for (const kept of [undefined, 'whole']) {
      const { folder, file } = await cache(kept)
      const host = server(unread({ 'content-length': '12' }))
      const { failure, received } = await fetched(file, host)
      expectWrong(failure, 'has 12 bytes instead of 10.')
      expect([received, host.waits]).toEqual([[], []])
      expect(await readdir(folder)).toEqual(kept === undefined ? [] : [part()])
    }
  })

  it('refuses an archive that ends at the same byte in two whole answers, neither of which states its size', async () => {
    // A server that cannot send parts, and one that has nothing after that byte.
    for (const answers of [[answer('whole'), answer('whole')], [answer('whole'), answer(null, 416), answer('whole')]]) {
      const { folder, file } = await cache()
      const host = server(...answers)
      expectWrong((await fetched(file, host)).failure, 'has 5 bytes instead of 10.')
      expect(host.ranges).toHaveLength(answers.length)
      expect(await readdir(folder)).toEqual([])
    }
  })

  it('takes answers that end at different bytes, or before the first, for broken connections', async () => {
    for (const [answers, bytes] of [[['whole f', 'whole', 'who'], 3], [['', ''], 0]] as const) {
      const { file } = await cache()
      const { failure } = await fetched(file, server(...answers.map(body => answer(body))))
      expect(failure).toEqual(failed(`Downloading the archive from ${ARCHIVE.url} ended after ${bytes} of its 10 bytes.`))
    }
  })

  it('ends a request whose server never answers, and says so after the second', async () => {
    const { file } = await cache()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const host = server(silent, silent)
    const outcome = fetched(file, host)
    await vi.waitFor(() => { expect(host.ranges).toHaveLength(1) })
    await vi.advanceTimersByTimeAsync(STALL_MS)
    await vi.waitFor(() => { expect(host.ranges).toHaveLength(2) })
    await vi.advanceTimersByTimeAsync(STALL_MS)
    expect((await outcome).failure).toEqual(failed(`Downloading the archive from ${ARCHIVE.url} stalled: nothing arrived for 120 s.`))
  })

  it('lets a slow download that keeps receiving take longer than the limit', async () => {
    const { file } = await cache()
    let body: ReadableStreamDefaultController<Uint8Array> | undefined
    const slow: Answer = () => Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start(controller) { body = controller } })))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const received: number[] = []
    const host = server(slow)
    const outcome = downloadArchive(host, ARCHIVE, file, live, (bytes) => { received.push(bytes) })
    for (const [index, byte] of Buffer.from(WHOLE).entries()) {
      await vi.waitFor(() => { expect(received).toContain(index) })
      await vi.advanceTimersByTimeAsync(STALL_MS - 1)
      body!.enqueue(Uint8Array.of(byte))
    }
    body!.close()
    await outcome
    expect(await readFile(file, 'utf8')).toBe(WHOLE)
    expect(host.ranges).toHaveLength(1)
  })

  it('rejects with the reason of a cancellation, and keeps what arrived', async () => {
    const { folder, file } = await cache()
    const controller = new AbortController()
    const outcome = downloadArchive(server(stalling), ARCHIVE, file, controller.signal, (bytes) => {
      if (bytes > 0) controller.abort(new Error('the app stopped'))
    })
    await expect(outcome).rejects.toThrow('the app stopped')
    expect(await readFile(join(folder, part()), 'utf8')).toBe('who')
    const longer = part(await endedProcess())
    await writeFile(join(folder, longer), 'whole')
    const held = { ...server(), rename: () => Promise.reject(Object.assign(new Error('held'), { code: 'EBUSY' })) }
    await expect(downloadArchive(held, ARCHIVE, file, controller.signal, () => {})).rejects.toThrow('the app stopped')
    expect((await readdir(folder)).sort()).toEqual([part(), longer].sort())
  })

  it('reports a failure of the computer\'s files as the file system does', async () => {
    const { file, folder } = await cache()
    // A folder stands where the part belongs, and then also where the archive does.
    for (const path of [join(folder, part()), file]) {
      await mkdir(path)
      const { failure } = await fetched(file, server(answer(WHOLE)))
      expect(failure).not.toBeInstanceOf(GameAddonArchiveError)
      expect(failure).toMatchObject({ syscall: expect.any(String) as string })
    }
  })

  it('moves the archive into place again while another program holds it, for about 10 s', async () => {
    /** Refuses the first renames with `codes`, in order. */
    const refusing = (...codes: readonly string[]) => {
      let renames = 0
      const host = server(answer(WHOLE))
      const refused = async (from: string, to: string): Promise<void> => {
        const code = codes[renames]
        renames += 1
        if (code !== undefined) throw Object.assign(new Error(`refused: ${code}`), { code })
        await rename(from, to)
      }
      return { ...host, rename: refused }
    }
    const moved = await cache()
    const held = refusing('EPERM', 'EACCES', 'EBUSY')
    expect((await fetched(moved.file, held)).failure).toBeUndefined()
    expect(held.waits).toEqual([250, 250, 250])
    expect(await readdir(moved.folder)).toEqual(['a.zip'])
    const stays = await cache()
    const forever = refusing(...Array.from({ length: 41 }, () => 'EBUSY'))
    expect((await fetched(stays.file, forever)).failure).toMatchObject({ code: 'EBUSY' })
    expect(forever.waits.reduce((sum, wait) => sum + wait)).toBe(10_000)
    const full = refusing('ENOSPC')
    expect((await fetched(stays.file, full)).failure).toMatchObject({ code: 'ENOSPC' })
    expect(full.waits).toEqual([])
  })
})

describe('removeLeftParts', () => {
  it('deletes the parts of ended processes whose archive nothing needs, and nothing else', async () => {
    const { folder } = await cache()
    const ended = String(await endedProcess())
    const names = [`old.zip.${ended}.part`, `new.zip.${ended}.part`, `old.zip.${String(process.pid)}.part`, `old.zip.${String(process.ppid)}.part`, 'old.zip']
    for (const name of names) await writeFile(join(folder, name), 'x')
    await removeLeftParts(folder, new Set(['new.zip']))
    expect((await readdir(folder)).sort()).toEqual(names.slice(1).sort())
  })

  it('finds nothing to delete before the first download made the folder', async () => {
    const { folder } = await cache()
    await expect(removeLeftParts(join(folder, 'archives'), new Set())).resolves.toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')('lets a part be that it cannot delete', async () => {
    const { folder } = await cache()
    const name = `old.zip.${String(await endedProcess())}.part`
    await writeFile(join(folder, name), 'x')
    await chmod(folder, 0o500)
    onTestFinished(() => chmod(folder, 0o700))
    await expect(removeLeftParts(folder, new Set())).resolves.toBeUndefined()
    expect(await readdir(folder)).toEqual([name])
  })
})

describe('statOf', () => {
  it('finds nothing below a file, as below a missing folder', async () => {
    const { file } = await cache()
    expect(await statOf(join(file, 'x'))).toBeUndefined()
    await writeFile(file, WHOLE)
    expect(await statOf(join(file, 'x'))).toBeUndefined()
    expect((await statOf(file))?.size).toBe(10)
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
