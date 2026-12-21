/**
 * Downloads of pinned archives, which may be hundreds of megabytes from a slow server: what arrived stays in a `.part`
 * file beside the archive, and the next requests, also those of a later start of the app, ask only for the rest. Each
 * process writes a part of its own, whose name ends with the process's number, and takes over what an ended one left.
 * @module @deepseek-ai/dsh-game-addons/src/download
 */
import { createHash } from 'node:crypto'
import { createReadStream, type Stats } from 'node:fs'
import { open, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fetchFailureText, type DownloadHost } from '@deepseek-ai/dsh-game-mcp/kit'
import { GameAddonArchiveError } from './errors.ts'
import type { GameAddonArchive } from './types.ts'

/** Where a pinned archive is, and what it must be. */
export type ArchivePin = Pick<GameAddonArchive, 'url' | 'sha256' | 'bytes'>

/** Longest wait for a server's answer, or for its next bytes, before the request fails as stalled. */
export const STALL_MS = 120_000

/** Milliseconds before a download that broke off goes on. */
const RETRY_MS = 1000

/** Requests in a row without a new byte that end a download. */
const FRUITLESS_REQUESTS = 2

/** Longest time in which a running download writes nothing: it waits for an answer, or before a request, or reads its part. */
const QUIET_MS = STALL_MS + 30_000

/** The status of a server whose file ends before the requested rest. */
const RANGE_NOT_SATISFIABLE = 416

/** The statuses, besides the 5xx ones, of a server that may answer the next request: it timed out, or is too busy. */
const BUSY_STATUSES: ReadonlySet<number> = new Set([408, 429])

/** The network, the renames, and the waits in this process. */
export const nodeDownloadHost: DownloadHost = {
  fetch: (url, init) => fetch(url, init),
  rename,
  // Only its signal ends this wait early, whose reason it then rejects with.
  wait: (milliseconds, signal) => delay(milliseconds, undefined, { signal }).catch(() => { signal.throwIfAborted() }),
}

/** A failure that the next request may not meet: the network's, or that of a server that is busy or broken. */
class PassingFailure extends GameAddonArchiveError {
  /**
   * @param message - what failed.
   * @param options - the failure's cause.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'GAME_ADDON_DOWNLOAD_FAILED', options)
  }
}

/** A part that cannot become the archive, so that the download has to start over. */
class UnusablePart extends GameAddonArchiveError {}

/** Whether a failure says that nothing is at a path. */
function isMissing(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * What is at a path.
 * @param path - absolute path.
 * @returns its file system entry, or undefined where nothing is.
 */
export async function statOf(path: string): Promise<Stats | undefined> {
  try {
    return await stat(path)
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

/** The SHA-256 of a file, or undefined where none is. */
async function digestOf(path: string): Promise<string | undefined> {
  const hash = createHash('sha256')
  try {
    for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) hash.update(chunk)
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
  return hash.digest('hex')
}

/** Delete a part that nothing needs any more, as far as the system lets it. */
async function removePart(path: string): Promise<void> {
  try {
    // Windows refuses to delete a file for a moment after its last write.
    await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  } catch (error) {
    // EBUSY or EPERM from a file that another program holds: what stays wastes space and breaks nothing.
    void error
  }
}

/** Whether a process of that number runs. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: another user's process has the number.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/** A part whose process does not go on with it. */
interface LeftPart {
  /** File name of the archive that it belongs to. */
  readonly archive: string
  readonly path: string
  readonly size: number
}

/**
 * The parts in a folder that other processes left: their process ended, or wrote nothing for longer than a running
 * download does, as when another program has its number by now.
 */
async function leftParts(folder: string): Promise<LeftPart[]> {
  const left: LeftPart[] = []
  for (const name of await readdir(folder)) {
    const [, archive, pid] = /^(.+)\.(\d+)\.part$/u.exec(name) ?? []
    if (archive === undefined || Number(pid) === process.pid) continue
    const path = join(folder, name)
    const found = await statOf(path)
    // Nothing is there once its process completed the archive, or another one took the part over.
    if (found === undefined || (isRunning(Number(pid)) && Date.now() - found.mtimeMs <= QUIET_MS)) continue
    left.push({ archive, path, size: found.size })
  }
  return left
}

/**
 * Delete what ended processes left of downloads whose archives nothing needs any more, as far as the system lets it.
 * @param folder - the absolute folder of the archives; a missing one is fine.
 * @param needed - the file names of the archives that a later download may bring.
 */
export async function removeLeftParts(folder: string, needed: ReadonlySet<string>): Promise<void> {
  let left
  try {
    left = await leftParts(folder)
  } catch (error) {
    // ENOENT before the first download; a folder that cannot be read fails the next download, which says why.
    void error
    return
  }
  for (const { archive, path } of left) {
    if (!needed.has(archive)) await removePart(path)
  }
}

/** Codes with which Windows refuses to rename a file while another program, such as a virus scanner, reads it. */
const HELD_CODES: ReadonlySet<string | undefined> = new Set(['EPERM', 'EACCES', 'EBUSY'])

/** Milliseconds between the tries of a refused rename, and how many there are: 10 s in all. */
const RENAME_WAIT_MS = 250
const RENAME_TRIES = 41

/** Rename a file, and again for 10 s while the system refuses it because another program holds the file. */
async function renameHeld(host: DownloadHost, from: string, to: string, signal: AbortSignal): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      await host.rename(from, to)
      return
    } catch (error) {
      if (tries === RENAME_TRIES || !HELD_CODES.has((error as NodeJS.ErrnoException).code)) throw error
    }
    await host.wait(RENAME_WAIT_MS, signal)
  }
}

/** The size of a file, or 0 where none is. */
async function sizeOf(path: string): Promise<number> {
  return (await statOf(path))?.size ?? 0
}

/** Give this process the longest part of an archive that another one left, unless its own is as long, and delete the others. */
async function takeOverPart(host: DownloadHost, target: string, part: string, signal: AbortSignal): Promise<void> {
  const left = (await leftParts(dirname(target))).filter(({ archive }) => archive === basename(target))
  left.sort((one, other) => other.size - one.size)
  const [longest] = left
  if (longest !== undefined && longest.size > await sizeOf(part)) {
    left.shift()
    try {
      await renameHeld(host, longest.path, part, signal)
    } catch (error) {
      signal.throwIfAborted()
      // Another process took it over first, or holds it: this download goes on with what it has itself.
      void error
    }
  }
  for (const { path } of left) await removePart(path)
}

/**
 * Where the bytes of a successful answer start, and the size of the server's file where the answer states it: a part's
 * Content-Range, or a whole file's Content-Length, which counts the bytes that arrive only in an answer that the server
 * did not compress.
 */
function placement(response: Response): { readonly first: number; readonly total: number | undefined } {
  if (response.status !== 206) {
    const encoded = (response.headers.get('content-encoding') ?? 'identity').trim().toLowerCase() !== 'identity'
    const length = encoded ? undefined : /^\d+$/u.exec(response.headers.get('content-length') ?? '')?.[0]
    return { first: 0, total: length === undefined ? undefined : Number(length) }
  }
  const [, first, total] = /^bytes (\d+)-(?:\d+\/(\d+))?/u.exec(response.headers.get('content-range') ?? '') ?? []
  return { first: first === undefined ? Number.NaN : Number(first), total: total === undefined ? undefined : Number(total) }
}

/**
 * Ask a server for an archive from one of its bytes on.
 * @param host - HTTP client.
 * @param url - the archive's URL.
 * @param from - the first byte that is missing.
 * @param signal - ends the request.
 * @returns the answer's bytes, the byte that they start with, which is 0 from a server that sends no parts of files,
 *   and the size of the server's file where the answer states it.
 */
async function requestFrom(
  host: DownloadHost, url: string, from: number, signal: AbortSignal,
): Promise<{ readonly body: AsyncIterable<Uint8Array>; readonly first: number; readonly total: number | undefined }> {
  // The archive as it is, so that its length and parts count the bytes that arrive, which the HTTP client would decode.
  const headers = { 'user-agent': 'WASD Engine', 'accept-encoding': 'identity', ...from === 0 ? {} : { range: `bytes=${from}-` } }
  const response = await host.fetch(url, { headers, signal }).catch((error: unknown) => {
    throw new PassingFailure(`Cannot reach the archive at ${url}: ${fetchFailureText(error)}`, { cause: error })
  })
  const { status, body } = response
  if (!response.ok || body === null) {
    const message = `Downloading the archive from ${url} failed with HTTP ${status}.`
    if (status === RANGE_NOT_SATISFIABLE) throw new UnusablePart(message, 'GAME_ADDON_DOWNLOAD_FAILED')
    if (status >= 500 || BUSY_STATUSES.has(status)) throw new PassingFailure(message)
    throw new GameAddonArchiveError(message, 'GAME_ADDON_DOWNLOAD_FAILED')
  }
  const { first, total } = placement(response)
  // Such bytes belong nowhere, which says nothing about those that the part has.
  if (Number.isNaN(first)) throw new PassingFailure(`Downloading the archive from ${url} failed: the server sent a part without saying where it starts.`)
  if (first !== 0 && first !== from) {
    throw new UnusablePart(`Downloading the archive from ${url} failed: the server sent another part than the one after byte ${from}.`, 'GAME_ADDON_DOWNLOAD_FAILED')
  }
  return { body, first, total }
}

/** The bytes of an answer as they arrive. */
async function* arriving(url: string, body: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  try {
    yield* body
  } catch (error) {
    throw new PassingFailure(`Downloading the archive from ${url} broke off: ${fetchFailureText(error)}`, { cause: error })
  }
}

/**
 * Request once what a part lacks, and write it behind the bytes that the part has, or over them when the server sends
 * everything. An answer may end before the archive does, as one that the connection's close delimits or that a server
 * limits: its bytes stay, and the next request asks for the rest, unless the answer states that the server's file has
 * another size than the pin.
 */
async function requestRest(
  host: DownloadHost, archive: ArchivePin, part: string, kept: number, signal: AbortSignal, received: (receivedBytes: number) => void,
): Promise<void> {
  const { url, bytes } = archive
  const request = new AbortController()
  const timer = setTimeout(() => {
    request.abort(new PassingFailure(`Downloading the archive from ${url} stalled: nothing arrived for ${STALL_MS / 1000} s.`))
  }, STALL_MS)
  const ended = AbortSignal.any([signal, request.signal])
  try {
    const { body, first, total } = await requestFrom(host, url, kept, ended)
    const file = await open(part, first === 0 ? 'w' : 'a', 0o600)
    try {
      let size = first
      received(size)
      for await (const chunk of arriving(url, body)) {
        timer.refresh()
        size += chunk.byteLength
        if (size > bytes) throw new UnusablePart(`The archive from ${url} is larger than the ${bytes} bytes it must have.`, 'GAME_ADDON_ARCHIVE_CORRUPT')
        await file.appendFile(chunk)
        received(size)
      }
      if (size < bytes && total !== undefined && total !== bytes) {
        throw new UnusablePart(`The archive from ${url} has ${size} bytes instead of ${bytes}.`, 'GAME_ADDON_ARCHIVE_CORRUPT')
      }
      if (size < bytes) throw new PassingFailure(`Downloading the archive from ${url} ended after ${size} of its ${bytes} bytes.`)
    } finally {
      await file.close()
    }
  } catch (error) {
    // What a signal ended reports only that it was aborted; the signal's reason says why.
    const failure: unknown = ended.aborted ? ended.reason : error
    // Nobody reads the rest of the answer.
    request.abort()
    throw failure
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Download an archive unless it is there. Requests that bring new bytes may be many; the download fails once two in a
 * row brought none, or when the server refuses, and what arrived stays for the next one. A part that several requests
 * brought and that turns out to be no part of the archive is deleted, and the download then starts over once.
 * Processes that download the same archive at the same time each write a part of their own; within a process, the caller
 * runs one download per archive.
 * @param host - HTTP client, waits, and renames.
 * @param archive - the catalog's pin.
 * @param target - absolute path of the archive, in a folder that exists; only the complete, checked file takes it.
 * @param signal - cancellation, whose reason the call then rejects with.
 * @param received - told the bytes that the file has so far, those of earlier downloads included.
 * @returns once the archive is in its place.
 * @throws {GameAddonArchiveError} when a request fails or the archive's size or SHA-256 differs from the pin.
 */
export async function downloadArchive(
  host: DownloadHost, archive: ArchivePin, target: string, signal: AbortSignal, received: (receivedBytes: number) => void,
): Promise<void> {
  const { url, sha256, bytes } = archive
  if (await digestOf(target) === sha256) {
    received(bytes)
    return
  }
  const part = `${target}.${process.pid}.part`
  await takeOverPart(host, target, part, signal)
  // The most bytes that the part had since the download last started from the first one.
  let furthest = 0
  let fruitless = 0
  let restarted = false
  for (;;) {
    const kept = await sizeOf(part)
    furthest = Math.max(furthest, kept)
    try {
      if (kept < bytes) await requestRest(host, archive, part, kept, signal, received)
      else received(bytes)
      if (await digestOf(part) !== sha256) throw new UnusablePart(`The archive from ${url} does not have the SHA-256 that it must have.`, 'GAME_ADDON_ARCHIVE_CORRUPT')
      break
    } catch (error) {
      if (error instanceof PassingFailure) {
        fruitless = await sizeOf(part) > furthest ? 0 : fruitless + 1
        if (fruitless === FRUITLESS_REQUESTS) throw error
        await host.wait(RETRY_MS, signal)
      } else if (error instanceof UnusablePart) {
        await removePart(part)
        // What one answer brought whole will be the same again.
        if (restarted || kept === 0) throw error
        restarted = true
        furthest = 0
      } else {
        throw error
      }
    }
  }
  await renameHeld(host, part, target, signal)
}
