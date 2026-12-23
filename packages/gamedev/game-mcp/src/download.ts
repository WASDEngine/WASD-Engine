/**
 * What the downloads of game engines, of their export templates, and of the tools that the app sets up in the
 * background share: a request that runs once more after the network or the server failed it and fails when nothing
 * arrives for too long, files and manifests that are checked against their SHA-256, large files whose arrived part
 * stays for the next attempt, the rename and removal of files that Windows refuses for a moment because another
 * program, such as a virus scanner, reads them, and the removal of what earlier installs left.
 * @module @deepseek-ai/dsh-game-mcp/src/download
 */
import { createHash, randomUUID, type Hash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { fetchFailureText } from './run-set.ts'

/** Longest wait for a download's answer, or for its next bytes, before it fails as stalled. */
export const DOWNLOAD_STALL_MS = 120_000

/** Times a download runs before its failure counts. */
const ATTEMPTS = 2

/** Milliseconds before a failed download runs again. */
const RETRY_MS = 1000

/**
 * Request headers of every download: the bytes of the file as they are, so that the answer's Content-Length and
 * Content-Range count the bytes that arrive, which a compressed answer that the HTTP client decodes would not.
 */
const IDENTITY_HEADERS: Readonly<Record<string, string>> = { 'accept-encoding': 'identity' }

/** The most bytes that a manifest may have; those of the releases have a few kilobytes. */
const MANIFEST_MAX_BYTES = 1024 * 1024

/**
 * What the error of a file that differs from its pin says after how it differs: another attempt would bring the same
 * file again.
 */
export const WRONG_FILE_ADVICE = 'The file on its server is not the one that this version of WASD Engine expects; an update of WASD Engine brings the right one.'

/** Effects of the downloads, which tests replace. */
export interface DownloadHost {
  /**
   * Request one URL.
   * @param url - absolute URL.
   * @param init - request headers and cancellation.
   * @returns the response.
   */
  fetch(url: string, init: { readonly headers: Readonly<Record<string, string>>; readonly signal: AbortSignal }): Promise<Response>
  /**
   * Rename a file or folder, trying once.
   * @param from - its absolute path.
   * @param to - its new absolute path.
   */
  rename(from: string, to: string): Promise<void>
  /**
   * Wait before something that failed runs again.
   * @param milliseconds - the wait.
   * @param signal - cancellation.
   */
  wait(milliseconds: number, signal: AbortSignal): Promise<void>
}

/** The effects in this process. */
export const nodeDownloadHost: DownloadHost = {
  fetch: (url, init) => fetch(url, init),
  rename,
  // Only its signal ends this wait early, whose reason it then rejects with.
  wait: (milliseconds, signal) => delay(milliseconds, undefined, { signal }).catch(() => { signal.throwIfAborted() }),
}

/**
 * Whether WASD Engine downloads from a URL: HTTPS, or plain HTTP from this computer, where a test or a developer serves files.
 * @param url - the URL.
 * @returns true for an https URL or an http URL of a loopback host.
 */
export function isDownloadUrl(url: string): boolean {
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  if (parsed.protocol === 'https:') return true
  return parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
}

/** What to download, and the error of a failure. */
export interface DownloadRequest {
  /** What it downloads, as messages name it, such as `the Godot runtime`. */
  readonly what: string
  /** Absolute URL. */
  readonly url: string
  /** Request headers beside those of the HTTP client. */
  readonly headers?: Readonly<Record<string, string>>
  /**
   * Make the error of a download that the network or the server failed.
   * @param message - what failed.
   * @param options - the failure that caused it.
   * @returns the error.
   */
  failed(message: string, options?: ErrorOptions): Error
}

/** The answer to one attempt of a download. */
export interface Transfer {
  /** The answer, whose status is a success; its bytes come from `chunks`. */
  readonly response: Response
  /** The bytes as they arrive. */
  readonly chunks: AsyncIterable<Uint8Array>
  /** Aborts when the caller cancels, and when the download stalls. */
  readonly signal: AbortSignal
}

/** The bytes of an answer, reporting each arrival; a failed read rejects with what `broken` makes of it. */
async function* arriving(
  body: AsyncIterable<Uint8Array>, arrived: () => void, broken: (error: unknown) => Error,
): AsyncGenerator<Uint8Array> {
  try {
    for await (const chunk of body) {
      arrived()
      yield chunk
    }
  } catch (error) {
    throw broken(error)
  }
}

/** What one attempt came to: what `receive` returned, or why it failed. */
type Attempt<T> = { readonly value: T } | {
  readonly failure: unknown
  /** Whether another attempt may not meet the failure again. */
  readonly passing: boolean
  /** The status of an answer that was no success. */
  readonly status?: number
}

/**
 * Request a URL once, with the stall limit of {@link download}; `receive` throws what `interrupted` makes for a failure
 * of the answer that another attempt may not meet.
 */
async function attemptOnce<T>(
  host: DownloadHost, request: DownloadRequest, signal: AbortSignal,
  receive: (transfer: Transfer, interrupted: (message: string) => Error) => Promise<T>,
): Promise<Attempt<T>> {
  const { what, url } = request
  // The failures that another attempt may not meet.
  const passing = new Set<unknown>()
  const interrupted = (message: string, cause?: unknown): Error => {
    const error = request.failed(message, { cause })
    passing.add(error)
    return error
  }
  const stall = new AbortController()
  const stalled = (): void => {
    stall.abort(interrupted(`Downloading ${what} from ${url} stalled: nothing arrived for ${DOWNLOAD_STALL_MS / 1000} s.`))
  }
  let timer = setTimeout(stalled, DOWNLOAD_STALL_MS)
  const arrived = (): void => {
    clearTimeout(timer)
    timer = setTimeout(stalled, DOWNLOAD_STALL_MS)
  }
  const ended = AbortSignal.any([signal, stall.signal])
  let status: number | undefined
  try {
    const headers = { ...IDENTITY_HEADERS, ...request.headers }
    const response = await host.fetch(url, { headers, signal: ended }).catch((error: unknown) => {
      throw interrupted(`Cannot reach ${what} at ${url}: ${fetchFailureText(error)}`, error)
    })
    arrived()
    if (!response.ok || response.body === null) {
      status = response.status
      await response.body?.cancel()
      const message = `Downloading ${what} from ${url} failed with HTTP ${status}.`
      throw status >= 500 || status === 408 || status === 429 ? interrupted(message) : request.failed(message)
    }
    const chunks = arriving(response.body, arrived, error => interrupted(`Downloading ${what} from ${url} broke off: ${fetchFailureText(error)}`, error))
    return { value: await receive({ response, chunks, signal: ended }, interrupted) }
  } catch (error) {
    // What a signal ended reports only that it was aborted; the signal's reason says why.
    const failure: unknown = ended.aborted ? ended.reason : error
    // Nobody reads the rest of the answer, which may be hundreds of megabytes.
    stall.abort()
    return { failure, passing: passing.has(failure), ...status === undefined ? {} : { status } }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Download from a URL, and once more when the network or the server failed the first attempt: the connection failed or
 * broke off, the server answered that it is busy or broken, or nothing arrived for {@link DOWNLOAD_STALL_MS}. A slow
 * download that keeps receiving may take as long as it needs.
 * @param host - HTTP client and waits.
 * @param request - what to download.
 * @param signal - cancellation, whose reason the call then rejects with.
 * @param receive - consumes one attempt, which starts from the first byte; it throws what `interrupted` makes for an
 *   answer that another attempt may not meet.
 * @returns what `receive` returned.
 * @throws the request's error for a failure of the network or the server, and what `receive` throws.
 */
export async function download<T>(
  host: DownloadHost, request: DownloadRequest, signal: AbortSignal,
  receive: (transfer: Transfer, interrupted: (message: string) => Error) => Promise<T>,
): Promise<T> {
  for (let count = 1; ; count++) {
    const attempt = await attemptOnce(host, request, signal, receive)
    if ('value' in attempt) return attempt.value
    if (count === ATTEMPTS || !attempt.passing) throw attempt.failure
    await host.wait(RETRY_MS, signal)
  }
}

/** What a checked download names, at the start of a sentence. */
function sentenceStart(what: string): string {
  return `${what.charAt(0).toUpperCase()}${what.slice(1)}`
}

/** A download whose bytes are known by their SHA-256. */
export interface CheckedRequest extends DownloadRequest {
  /** The SHA-256 that its bytes must have, in lowercase hex. */
  readonly sha256: string
  /**
   * Make the error of a download that is not what it must be, because its server has another file: a further attempt
   * would bring the same again.
   * @param message - how it differs.
   * @param options - the failure that caused it.
   * @returns the error.
   */
  damaged(message: string, options?: ErrorOptions): Error
}

/**
 * Whether an answer calls itself a web page, which no file here is. A network that asks for a sign-in, or a proxy that
 * holds a download back, answers with one in place of any file, until the user has signed in or the proxy lets the
 * download through.
 */
function isWebPage({ headers }: Response): boolean {
  return /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/iu.test(headers.get('content-type') ?? '')
}

/** What the failure of a download says that brought a web page; the reason comes first, since the URL may be long. */
function pageInstead({ what, url }: DownloadRequest): string {
  return `A web page arrived in place of ${what}, such as the sign-in page of a network: ${url}`
}

/**
 * Download a manifest, the JSON file that lists the files of a release.
 * @param host - HTTP client and waits.
 * @param request - what to download; an empty SHA-256 accepts any manifest.
 * @param signal - cancellation, whose reason the call then rejects with.
 * @returns the parsed JSON, whose fields nothing checked yet.
 * @throws the request's errors: `failed` for the network or the server and for a web page in place of the manifest,
 *   `damaged` for another SHA-256, for no JSON, and for more than {@link MANIFEST_MAX_BYTES}.
 */
export async function downloadManifest(host: DownloadHost, request: CheckedRequest, signal: AbortSignal): Promise<unknown> {
  const { what, url, sha256 } = request
  const other = (response: Response, message: string, options?: ErrorOptions): Error => {
    return isWebPage(response) ? request.failed(pageInstead(request)) : request.damaged(`${sentenceStart(what)} ${url} ${message}`, options)
  }
  const { answer, bytes } = await download(host, request, signal, async ({ response, chunks }) => {
    const parts: Uint8Array[] = []
    let size = 0
    for await (const chunk of chunks) {
      size += chunk.length
      if (size > MANIFEST_MAX_BYTES) throw other(response, `is larger than the ${MANIFEST_MAX_BYTES} bytes that a manifest may have.`)
      parts.push(chunk)
    }
    return { answer: response, bytes: Buffer.concat(parts) }
  })
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (sha256 !== '' && actual !== sha256) throw other(answer, `has SHA-256 ${actual}, not the pinned ${sha256}.`)
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    throw other(answer, 'is not JSON.', { cause: error })
  }
}

/** A download whose size is known too. */
export type SizedRequest = CheckedRequest & {
  /** The bytes that the file must have. */
  readonly bytes: number
}

/** The part of a file that arrived, as it is on the disk. */
interface Arrived {
  /** SHA-256 of the part so far. */
  digest: Hash
  /** Bytes of the part. */
  size: number
}

/**
 * Write the bytes of one attempt to a file while checking that they stay within the declared size.
 * @param transfer - the attempt.
 * @param request - what to download, and its size.
 * @param file - absolute path of the file.
 * @param part - what the file holds already, after which the bytes go; it grows as they arrive.
 * @param received - told the bytes of the file so far.
 */
async function save(
  { chunks, signal }: Transfer, request: SizedRequest, file: string, part: Arrived, received: (bytes: number) => void,
): Promise<void> {
  const { what, url, bytes } = request
  received(part.size)
  const check = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      part.size += chunk.length
      if (part.size > bytes) {
        callback(request.damaged(`${sentenceStart(what)} from ${url} is larger than the ${bytes} bytes it must have.`))
        return
      }
      part.digest.update(chunk)
      received(part.size)
      callback(null, chunk)
    },
  })
  const flags = part.size === 0 ? 'w' : 'a'
  await pipeline(chunks, check, createWriteStream(file, { mode: 0o600, flags }), { signal })
}

/** What the error of a file says that has another size than the request asks for. */
function otherSize({ what, url, bytes }: SizedRequest, size: number): string {
  return `${sentenceStart(what)} from ${url} has ${size} bytes instead of ${bytes}.`
}

/** What the error of an answer says that ended before the file did. */
function endedEarly({ what, url, bytes }: SizedRequest, size: number): string {
  return `Downloading ${what} from ${url} ended after ${size} of its ${bytes} bytes.`
}

/** How a file that arrived differs from what the request asks for, or undefined when it does not. */
function difference(request: SizedRequest, { digest, size }: Arrived): string | undefined {
  if (size !== request.bytes) return otherSize(request, size)
  return digest.digest('hex') === request.sha256 ? undefined : `${sentenceStart(request.what)} from ${request.url} does not have the SHA-256 that it must have.`
}

/**
 * Where the bytes of an answer go in the file ({@link placement}). An answer that cannot bring the file is refused before
 * any byte of it is read: a web page ({@link isWebPage}), unless it states the file's size, and a whole file that states
 * another size.
 * @param request - what to download, and its size.
 * @param response - the answer.
 * @param interrupted - makes the error of a web page, which another attempt may not meet.
 * @returns where its bytes go.
 * @throws what `interrupted` makes, or the request's `damaged` for a whole file of another size.
 */
function admitted(request: SizedRequest, response: Response, interrupted: (message: string) => Error): Placement {
  const placed = placement(response)
  const { first, total } = placed
  if (isWebPage(response) && total !== request.bytes) throw interrupted(pageInstead(request))
  if (first === 0 && total !== undefined && total !== request.bytes) throw request.damaged(otherSize(request, total))
  return placed
}

/**
 * Download a file whose size and SHA-256 are known, as from a manifest; both are checked while it arrives, and an answer
 * that states another size is refused before. One that states no size and ends early counts as a connection that broke
 * off, and as another file once the next one ends at the same byte.
 * @param host - HTTP client and waits.
 * @param request - what to download, and its size.
 * @param destination - absolute path that receives the file. A second attempt writes over what the first one received.
 * @param signal - cancellation, whose reason the call then rejects with.
 * @param received - told the bytes that arrived so far, from 0 again for a second attempt.
 * @returns once the file is complete; after a failure, the caller deletes what arrived.
 * @throws the request's errors: `failed` for the network or the server and for a web page in place of the file,
 *   `damaged` for another size or SHA-256.
 */
export async function downloadFile(
  host: DownloadHost, request: SizedRequest, destination: string, signal: AbortSignal, received: (bytes: number) => void,
): Promise<void> {
  // Where the last answer ended, when it did not state its size.
  let ended: number | undefined
  await download(host, request, signal, async (transfer, interrupted) => {
    const { total } = admitted(request, transfer.response, interrupted)
    const part: Arrived = { digest: createHash('sha256'), size: 0 }
    await save(transfer, request, destination, part, received)
    const unsized = total === undefined && part.size > 0
    // Connections do not end at the same byte again: the server's file does.
    if (part.size < request.bytes && !(unsized && part.size === ended)) {
      ended = unsized ? part.size : undefined
      throw interrupted(endedEarly(request, part.size))
    }
    const damage = difference(request, part)
    if (damage !== undefined) throw request.damaged(damage)
  })
}

/** Name ending of a file that holds what arrived of a download by {@link downloadKept}. */
const PARTIAL_SUFFIX = '.part'

/** The file that holds what this process has of a download: the number in its name tells the process that writes it. */
function partOf(destination: string): string {
  return `${destination}.${process.pid}${PARTIAL_SUFFIX}`
}

/**
 * Interval at which a running download marks its part, so that other processes leave the part alone. Its writes do not
 * suffice: none come while it waits for the server, and Windows may show their time only once the file is closed.
 */
const PART_MARK_MS = 30_000

/**
 * Time without a mark after which a part counts as abandoned. A running download takes less from one mark to the next:
 * the interval, or as long as it reads the part, waits before another attempt, and renames the complete file.
 */
const SILENT_PART_MS = 5 * PART_MARK_MS

/**
 * Whether no other process continues the part of a download: the process that wrote it ended, or did not mark it for
 * {@link SILENT_PART_MS}, as when another program has its number by now.
 */
async function isAbandoned(path: string): Promise<boolean> {
  const pid = Number(/\.(\d+)\.part$/u.exec(path)?.[1])
  try {
    process.kill(pid, 0)
  } catch (error) {
    // EPERM: another user's process has the number, and the part's age decides.
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true
  }
  return Date.now() - (await stat(path)).mtimeMs > SILENT_PART_MS
}

/** The parts of one folder's downloads that no other process continues, those of this process left out, with their sizes. */
async function abandonedParts(folder: string): Promise<{ readonly name: string; readonly path: string; readonly size: number }[]> {
  const parts = []
  for (const name of await readdir(folder)) {
    if (!/\.\d+\.part$/u.test(name) || name.endsWith(`.${process.pid}${PARTIAL_SUFFIX}`)) continue
    const path = join(folder, name)
    try {
      if (await isAbandoned(path)) parts.push({ name, path, size: (await stat(path)).size })
    } catch (error) {
      // ENOENT: another process took it over, or completed the file, meanwhile.
      void error
    }
  }
  return parts
}

/** Give this process the longest part of a file that another process left, unless its own is longer. */
async function takeOverPart(host: DownloadHost, destination: string, signal: AbortSignal): Promise<void> {
  const prefix = `${basename(destination)}.`
  const left = (await abandonedParts(dirname(destination))).filter(({ name }) => name.startsWith(prefix))
  const longest = left.sort((one, other) => other.size - one.size)[0]
  const own = partOf(destination)
  if (longest === undefined || longest.size <= (await keptPart(own)).size) return
  try {
    await renameHeld(host, longest.path, own, signal)
  } catch (error) {
    signal.throwIfAborted()
    // Another process took it over first, or holds it: this download goes on with what it has itself.
    void error
  }
}

/** What earlier attempts kept of a file; a missing file is an empty part. */
async function keptPart(partial: string): Promise<Arrived> {
  const part: Arrived = { digest: createHash('sha256'), size: 0 }
  try {
    for await (const chunk of createReadStream(partial) as AsyncIterable<Buffer>) {
      part.digest.update(chunk)
      part.size += chunk.length
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return part
}

/** Where the bytes of an answer go in the file. */
interface Placement {
  /** The byte with which they start: 0 from a server that sends the whole file, NaN when a part does not say. */
  readonly first: number
  /** The size of the server's file, where the answer states it. */
  readonly total: number | undefined
}

/**
 * Where the bytes of an answer go in the file, from a part's Content-Range, or from a whole file's Content-Length, which
 * counts the bytes that arrive only in an answer that the server did not compress.
 */
function placement({ status, headers }: Response): Placement {
  if (status !== 206) {
    const encoded = (headers.get('content-encoding') ?? 'identity').trim().toLowerCase() !== 'identity'
    const length = encoded ? undefined : /^\d+$/u.exec(headers.get('content-length') ?? '')?.[0]
    return { first: 0, total: length === undefined ? undefined : Number(length) }
  }
  const [, first, total] = /^bytes (\d+)-(?:\d+\/(\d+))?/u.exec(headers.get('content-range') ?? '') ?? []
  return { first: first === undefined ? Number.NaN : Number(first), total: total === undefined ? undefined : Number(total) }
}

/** The status of a server whose file ends before the requested part. */
const RANGE_NOT_SATISFIABLE = 416

/**
 * Download a large file whose size and SHA-256 are known, unless it is there, so that a connection that
 * breaks off, a cancellation, or the end of the app loses nothing: what arrived stays in a `.part` file beside the
 * destination, and the next attempts of this call and later calls, also of another process, request only the rest.
 * An answer may end before the file does, as one that the connection's close delimits or that a server limits: its
 * bytes stay, and the next attempt asks for the rest. Attempts that bring new bytes may be many; the call fails once two
 * in a row brought none. A web page and a whole file that states another size are refused before anything of them is
 * read, and leave alone what arrived earlier. A part that cannot become the file is deleted, and the download then
 * starts over once from the first byte, unless one answer had brought the part whole. Processes that download the same
 * file at the same time each write a part of their own; within a process, the caller runs one call per destination.
 * @param host - HTTP client, waits, and renames.
 * @param request - what to download, and its size.
 * @param destination - absolute path of the file, in a folder that exists; only the complete, checked file takes it.
 * @param signal - cancellation, whose reason the call then rejects with.
 * @param received - told the bytes that the file has so far, those of earlier calls included.
 * @returns once the destination holds the file.
 * @throws the request's errors: `failed` for the network or the server and for a web page in place of the file,
 *   `damaged` for another size or SHA-256.
 */
export async function downloadKept(
  host: DownloadHost, request: SizedRequest, destination: string, signal: AbortSignal, received: (bytes: number) => void,
): Promise<void> {
  if (difference(request, await keptPart(destination)) === undefined) {
    received(request.bytes)
    return
  }
  await takeOverPart(host, destination, signal)
  const partial = partOf(destination)
  // The most bytes that the file had since its last start from the first byte.
  let furthest = 0
  // Attempts in a row that brought no new byte.
  let fruitless = 0
  let restarted = false
  // Where the last answer ended, when it sent the whole file from its first byte and did not state its size.
  let ended: number | undefined
  for (;;) {
    // At once, since the part of an earlier call, or one that this call took over, has an old time.
    await markUsed(partial)
    const part = await keptPart(partial)
    furthest = Math.max(furthest, part.size)
    // The bytes that the file had from earlier answers; none once an answer begins at the first byte.
    let kept = part.size
    let unusable: unknown
    if (part.size < request.bytes) {
      const rest = part.size === 0 ? request : { ...request, headers: { ...request.headers, range: `bytes=${part.size}-` } }
      const marks = setInterval(() => { void markUsed(partial) }, PART_MARK_MS)
      const attempt = await attemptOnce(host, rest, signal, async (transfer, interrupted) => {
        const { first, total } = admitted(request, transfer.response, interrupted)
        // Such bytes belong nowhere, which says nothing about those that the part has.
        if (Number.isNaN(first)) throw interrupted(`Downloading ${request.what} from ${request.url} failed: the server sent a part without saying where it starts.`)
        if (first === 0) {
          kept = 0
          part.digest = createHash('sha256')
          part.size = 0
        } else if (first !== part.size) {
          unusable = request.failed(`Downloading ${request.what} from ${request.url} failed: the server sent another part than the one after byte ${part.size}.`)
          throw unusable
        } else if (total !== undefined && total !== request.bytes) {
          unusable = request.damaged(otherSize(request, total))
          throw unusable
        }
        await save(transfer, request, partial, part, received)
        const unsized = first === 0 && total === undefined && part.size > 0
        if (unsized && part.size === ended) {
          // Connections do not end at the same byte again: the server's file does.
          unusable = request.damaged(otherSize(request, ended))
          throw unusable
        }
        ended = unsized ? part.size : undefined
        if (part.size < request.bytes) throw interrupted(endedEarly(request, part.size))
      }).finally(() => { clearInterval(marks) })
      if ('failure' in attempt) {
        if (attempt.status === RANGE_NOT_SATISFIABLE || part.size > request.bytes) unusable = attempt.failure
        if (unusable === undefined) {
          fruitless = part.size > furthest ? 0 : fruitless + 1
          if (!attempt.passing || fruitless === ATTEMPTS) throw attempt.failure
          furthest = Math.max(furthest, part.size)
          await host.wait(RETRY_MS, signal)
          continue
        }
      }
    } else {
      received(part.size)
    }
    if (unusable === undefined) {
      // What is on the disk decides: another process may have taken the part over, as after the computer slept.
      const damage = difference(request, await keptPart(partial))
      if (damage === undefined) {
        await renameHeld(host, partial, destination, signal)
        return
      }
      unusable = request.damaged(damage)
    }
    // Windows refuses to delete a file for a moment after its last write.
    await rm(partial, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    if (kept === 0 || restarted) throw unusable
    restarted = true
    furthest = 0
  }
}

/**
 * Delete the parts of files that nothing needs any more, which downloads by {@link downloadKept} left in a folder when
 * their process ended, as far as the system lets it.
 * @param folder - the absolute folder of the downloads; a missing one is fine.
 * @param needed - whether a file of a name is still wanted, so that a later download continues its part.
 */
export async function removeAbandonedParts(folder: string, needed: (name: string) => boolean): Promise<void> {
  let parts
  try {
    parts = await abandonedParts(folder)
  } catch (error) {
    // ENOENT before the first download; a folder that cannot be read fails the next download, which says why.
    void error
    return
  }
  for (const { name, path } of parts) {
    if (!needed(name.replace(/\.\d+\.part$/u, ''))) await removeUnneeded(path)
  }
}

/** The error codes with which Windows refuses to rename a file or folder while another program holds a file of it. */
const HELD_FILE_CODES: ReadonlySet<string | undefined> = new Set(['EPERM', 'EACCES', 'EBUSY'])

/** Milliseconds between the attempts of a refused rename: 10 s in all, shorter at first, since most holders let go within a second. */
const HELD_FILE_WAITS_MS = [100, 200, 400, 800, 1500, 2000, 2500, 2500] as const

/** Longest wait for another process that moves the same download into place, whose rename may take 10 s. */
export const MOVE_LOCK_WAIT_MS = 30_000

/**
 * Rename a downloaded file or folder, and again for about 10 s while the system refuses it because another program holds
 * a file of it, as a virus scanner on Windows holds files that were just written.
 * @param host - renames and waits.
 * @param from - its absolute path.
 * @param to - its new absolute path, where nothing is.
 * @param signal - cancellation of the waits.
 * @throws the rename's error: at once for any other failure, else that of the last attempt.
 */
export async function renameHeld(host: DownloadHost, from: string, to: string, signal: AbortSignal): Promise<void> {
  for (const milliseconds of HELD_FILE_WAITS_MS) {
    try {
      await host.rename(from, to)
      return
    } catch (error) {
      if (!HELD_FILE_CODES.has((error as NodeJS.ErrnoException).code)) throw error
    }
    await host.wait(milliseconds, signal)
  }
  await host.rename(from, to)
}

/**
 * Delete a file or folder that nothing needs any more, as far as the system lets it.
 * @param path - absolute path; a missing one is fine.
 * @returns once it is gone, or stays because another program holds a file of it.
 */
export async function removeUnneeded(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  } catch (error) {
    // EBUSY or EPERM from a held file, as under a virus scan: what stays wastes space and breaks nothing.
    void error
  }
}

/** Order of versions, whose numbers compare as numbers: `4.8-wasd.9`, `4.8-wasd.10`, `4.9-wasd.1`. */
const VERSION_ORDER = new Intl.Collator('en', { numeric: true })

/**
 * Whether a version of a download comes before another one.
 * @param version - the version, such as `4.8-wasd.9`.
 * @param than - the other one, such as `4.8-wasd.10`.
 * @returns true for an older version.
 */
export function isOlderVersion(version: string, than: string): boolean {
  return VERSION_ORDER.compare(version, than) < 0
}

/** Age from which the files of an install that another Host started belong to one that was cut off. */
const CUT_OFF_MS = 24 * 60 * 60 * 1000

/** Time after which a file or folder that no Host marked as used, nor changed, counts as unused by every Host. */
const UNUSED_MS = 24 * 60 * 60 * 1000

/** Interval of the marks of {@link keepMarkedUsed}, well within {@link UNUSED_MS}. */
const USE_MARK_MS = 60 * 60 * 1000

/**
 * Mark a folder as used by this Host, which keeps another Host from deleting it for a day: its time of change is now.
 * {@link downloadKept} marks its part so, which another Host then leaves alone while the download may go on.
 * @param folder - absolute folder, or the file of the part.
 * @returns once it is marked, or not, such as when it is not there yet or another Host deleted it meanwhile, which its
 *   next use then reports.
 */
export async function markUsed(folder: string): Promise<void> {
  const now = new Date()
  try {
    await utimes(folder, now, now)
  } catch (error) {
    // Missing or not ours to change: a sweep may then delete it sooner, after which its next use downloads it again.
    void error
  }
}

/**
 * Mark a folder as used now and every hour until the signal aborts, so that an install of another copy of the app that
 * shares the data folder keeps it while this Host may use it.
 * @param folder - the absolute folder, read for each mark.
 * @param signal - ends the marks.
 * @returns once the first mark is set.
 */
export async function keepMarkedUsed(folder: () => string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return
  const timer = setInterval(() => { void markUsed(folder()) }, USE_MARK_MS)
  timer.unref()
  signal.addEventListener('abort', () => { clearInterval(timer) }, { once: true })
  await markUsed(folder())
}

/**
 * Whether no Host used a file or folder for a day: neither marked it as used nor changed it.
 * @param path - absolute path.
 * @returns true for one unused for that long, and false for one that is gone, such as when another Host deleted it.
 * @throws the system's other errors.
 */
export async function isUnused(path: string): Promise<boolean> {
  try {
    return (await stat(path)).mtimeMs < Date.now() - UNUSED_MS
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/**
 * Delete what earlier installs left in the folder of the downloads, as far as the system lets it: the downloads that
 * nothing needs any more, and the files of an install that was cut off, as when the app was ended. Installs name these
 * `.download-…`, `.staging-…`, and `.older-…`.
 * @param host - renames.
 * @param root - the absolute folder of the downloads.
 * @param unneeded - whether nothing needs the download of a name in the folder any more.
 */
export async function removeOldDownloads(
  host: DownloadHost, root: string, unneeded: (name: string) => Promise<boolean>,
): Promise<void> {
  const cutOff = Date.now() - CUT_OFF_MS
  for (const name of await readdir(root)) {
    const path = join(root, name)
    try {
      if (/^\.(?:download|staging|older)-/u.test(name)) {
        if ((await stat(path)).mtimeMs < cutOff) await removeUnneeded(path)
      } else if (await unneeded(name)) {
        const older = join(root, `.older-${randomUUID()}`)
        // Windows refuses to rename a folder that a program runs from; elsewhere the program keeps its open files.
        await host.rename(path, older)
        await removeUnneeded(older)
      }
    } catch (error) {
      // In use, or deleted by another Host meanwhile: the next install looks at it again.
      void error
    }
  }
}
