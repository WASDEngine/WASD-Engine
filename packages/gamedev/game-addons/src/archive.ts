/**
 * Add-on archives: each pinned zip is downloaded once into `<dataRoot>/archives/<sha256>.zip`, by one download that its
 * callers share (`download.ts`). Unpacking reads the archive's central directory and streams one folder's files into a
 * new folder, so memory stays bounded however large the archive is; entry names with absolute paths, `..` segments, or
 * backslashes stop it, and macOS metadata entries are skipped. A failure of the computer's files while unpacking, such
 * as a full disk or a folder without permission, comes as Node reports it, never as a damaged archive.
 * @module @deepseek-ai/dsh-game-addons/src/archive
 */
import { createWriteStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { open as openZip, type Entry, type ZipFile } from 'yauzl'
import type { DownloadHost } from '@deepseek-ai/dsh-game-mcp/kit'
import { digestOf, downloadArchive, removeLeftParts, statOf, type ArchivePin } from './download.ts'
import { GameAddonArchiveError, WrongArchiveError } from './errors.ts'

/** Archive entries that are never installed: macOS resource forks and Finder metadata. */
function isMetadata(name: string): boolean {
  return name.split('/').some(segment => segment === '__MACOSX' || segment === '.DS_Store')
}

/** Where archives are kept, and how they are downloaded. */
export interface ArchiveDownloads {
  /** Absolute folder of the archive cache. */
  readonly cacheDir: string
  /** HTTP client, waits, and renames. */
  readonly host: DownloadHost
}

/** The name of an archive in the cache. */
function fileName({ sha256 }: ArchivePin): string {
  return `${sha256}.zip`
}

/** One download of an archive, which its callers share; it stops once none of them waits for it any more. */
class SharedDownload {
  /** Settles once the download let go of its files, with the reason when it failed. */
  readonly ended: Promise<{ readonly error: unknown } | undefined>
  private readonly stop = new AbortController()
  private readonly listeners = new Set<(receivedBytes: number) => void>()
  private receivedBytes = 0
  private waiting = 0

  /** @param run - downloads the archive until the signal aborts, telling the bytes that arrived. */
  constructor(run: (signal: AbortSignal, received: (receivedBytes: number) => void) => Promise<void>) {
    this.ended = run(this.stop.signal, (receivedBytes) => {
      this.receivedBytes = receivedBytes
      for (const listener of this.listeners) listener(receivedBytes)
    }).then(() => undefined, (error: unknown) => ({ error }))
  }

  /** Whether its last caller left, so that nobody can join it any more. */
  get stopped(): boolean {
    return this.stop.signal.aborted
  }

  /**
   * Wait for the download.
   * @param signal - ends this wait.
   * @param received - told the bytes that arrived.
   * @throws what the download failed with, and the signal's reason.
   */
  async join(signal: AbortSignal, received: (receivedBytes: number) => void): Promise<void> {
    this.waiting += 1
    this.listeners.add(received)
    received(this.receivedBytes)
    const left = Promise.withResolvers<never>()
    const leave = (): void => { left.reject(signal.reason) }
    signal.addEventListener('abort', leave, { once: true })
    try {
      const failure = await Promise.race([this.ended, left.promise])
      if (failure !== undefined) throw failure.error
    } finally {
      signal.removeEventListener('abort', leave)
      this.listeners.delete(received)
      this.waiting -= 1
      if (this.waiting === 0) {
        this.stop.abort(new Error('Nobody waits for the archive any more.'))
        await this.ended
      }
    }
  }
}

/** The pinned archives on this computer, and their downloads. */
export class ArchiveCache {
  /** The downloads that run, by SHA-256. */
  private readonly running = new Map<string, SharedDownload>()
  /** What told of an archive that its server has another file, by the SHA-256 of the archive's pin. */
  private readonly wrong = new Map<string, WrongArchiveError>()

  /** @param downloads - the cache folder, and how archives are downloaded. */
  constructor(private readonly downloads: ArchiveDownloads) {}

  /**
   * Whether an archive is in the cache, judged by its size; {@link get} checks its bytes before anyone reads it.
   * @param archive - the catalog's pin.
   * @returns true for a file of the pinned size.
   */
  async holds(archive: ArchivePin): Promise<boolean> {
    return (await statOf(this.file(archive)))?.size === archive.bytes
  }

  /**
   * An archive as a checked file: the cached one, whose bytes are checked each time, so that one which another program
   * changed is never unpacked, or a download, which callers that need the same archive share. Once its server had another
   * file, every further call fails at once with that reason, without a request, until {@link askAgain}.
   * @param archive - the catalog's pin.
   * @param signal - ends this wait; the download goes on while another caller waits for it.
   * @param received - told the bytes that arrived, those of earlier downloads included.
   * @returns its absolute path.
   * @throws {WrongArchiveError} when the server's file has another size or SHA-256 than the pin.
   * @throws {GameAddonArchiveError} when a request fails.
   */
  async get(archive: ArchivePin, signal: AbortSignal, received: (receivedBytes: number) => void = () => {}): Promise<string> {
    for (;;) {
      signal.throwIfAborted()
      const wrong = this.wrong.get(archive.sha256)
      // Another copy of the app may have brought the archive since.
      if (wrong !== undefined && await digestOf(this.file(archive)) !== archive.sha256) throw wrong
      const download = this.running.get(archive.sha256) ?? this.begin(archive)
      if (!download.stopped) {
        await download.join(signal, received)
        return this.file(archive)
      }
      // Two downloads of one file cannot run at the same time.
      await download.ended
    }
  }

  /**
   * Let the next {@link get} ask the server of an archive again that had another file, as when the user wants to try again.
   * @param archive - the catalog's pin.
   */
  askAgain(archive: ArchivePin): void {
    this.wrong.delete(archive.sha256)
  }

  /**
   * Delete an archive that nothing needs any more.
   * @param archive - the catalog's pin.
   */
  async remove(archive: ArchivePin): Promise<void> {
    await rm(this.file(archive), { force: true })
  }

  /**
   * Delete what earlier runs of the app left of downloads that nothing goes on with any more.
   * @param needed - the archives that a later download may bring.
   */
  async removeAbandoned(needed: readonly ArchivePin[]): Promise<void> {
    await removeLeftParts(this.downloads.cacheDir, new Set(needed.map(fileName)))
  }

  private file(archive: ArchivePin): string {
    return join(this.downloads.cacheDir, fileName(archive))
  }

  private begin(archive: ArchivePin): SharedDownload {
    const { cacheDir, host } = this.downloads
    const download = new SharedDownload(async (signal, received) => {
      await mkdir(cacheDir, { recursive: true })
      await downloadArchive(host, archive, this.file(archive), signal, received)
    })
    this.running.set(archive.sha256, download)
    void download.ended.then((failure) => {
      this.running.delete(archive.sha256)
      if (failure?.error instanceof WrongArchiveError) this.wrong.set(archive.sha256, failure.error)
    })
    return download
  }
}

/** A path inside an archive as a safe relative path, or undefined for one that would leave its folder. */
function safeRelative(name: string): string | undefined {
  if (name.startsWith('/') || name.includes('\\') || /^[A-Za-z]:/u.test(name)) return undefined
  const segments = name.split('/').filter(segment => segment !== '')
  if (segments.some(segment => segment === '.' || segment === '..')) return undefined
  return segments.join('/')
}

// yauzl's own checks of entry names, which stop the whole archive.
const UNSAFE_NAME = /^(?:invalid relative path|absolute path|invalid characters in fileName): (.*)$/su

/**
 * Whether a failure is one of the computer's, such as `ENOSPC` or `EACCES` from a file system call, which names the
 * call: the zip reader's own failures and those of decompression name none.
 */
function isSystemError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && typeof (error as NodeJS.ErrnoException).syscall === 'string'
}

/**
 * The failure of reading or unpacking an archive as a caller gets it: a failure of the computer's, an archive error,
 * and a cancellation as they are, and any other failure of the zip reader as a damaged archive.
 */
function readerError(archivePath: string, error: unknown): Error {
  if (error instanceof GameAddonArchiveError || (error instanceof Error && error.name === 'AbortError') || isSystemError(error)) return error
  const message = error instanceof Error ? error.message : String(error)
  const unsafe = UNSAFE_NAME.exec(message)
  if (unsafe !== null) return new GameAddonArchiveError(`The archive entry ${unsafe[1] as string} would leave the add-on folder; nothing was installed.`, 'GAME_ADDON_ARCHIVE_CORRUPT', { cause: error })
  return new GameAddonArchiveError(`${archivePath} is not a readable zip archive: ${message}`, 'GAME_ADDON_ARCHIVE_CORRUPT', { cause: error })
}

/** Open an archive for reading its entries one at a time. */
function openArchive(archivePath: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    openZip(archivePath, { lazyEntries: true, autoClose: false, decodeStrings: true, validateEntrySizes: true }, (error, zipfile) => {
      if (error === null) resolve(zipfile)
      else reject(readerError(archivePath, error))
    })
  })
}

/** The archive's entries in central directory order. */
async function* entries(zipfile: ZipFile): AsyncGenerator<Entry> {
  for (;;) {
    const entry = await new Promise<Entry | undefined>((resolve, reject) => {
      const settle = (): void => {
        zipfile.off('entry', onEntry)
        zipfile.off('end', onEnd)
        zipfile.off('error', onError)
      }
      const onEntry = (next: Entry): void => { settle(); resolve(next) }
      const onEnd = (): void => { settle(); resolve(undefined) }
      const onError = (error: Error): void => { settle(); reject(error) }
      zipfile.on('entry', onEntry)
      zipfile.on('end', onEnd)
      zipfile.on('error', onError)
      zipfile.readEntry()
    })
    if (entry === undefined) return
    yield entry
  }
}

/** A stream of one entry's uncompressed bytes. */
function entryStream(zipfile: ZipFile, entry: Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (error, stream) => {
      if (error === null) resolve(stream)
      else reject(error)
    })
  })
}

/** Files and folders below an unpacked root that stay out of the written folder, as paths with `/` separators. */
export interface UnpackOmissions {
  /** Paths that the archive must have and that are not written; each names a file or a whole folder. */
  readonly exclude?: readonly string[]
  /** Paths that are not written when the archive has them. */
  readonly skip?: readonly string[]
}

/** Whether a path is `at` or lies below the folder `at`. */
function under(path: string, at: string): boolean {
  return path === at || path.startsWith(`${at}/`)
}

/**
 * Unpack the files below one folder of an archive into a new folder, one file at a time.
 * @param archivePath - absolute path of a checked archive.
 * @param root - folder inside the archive, with `/` separators; empty for the whole archive.
 * @param destination - absolute folder that must not exist yet; created with the files.
 * @param signal - cancellation between and during files.
 * @param omit - files and folders below the root to leave out.
 * @returns the written paths relative to `destination`, with `/` separators, sorted.
 * @throws {GameAddonArchiveError} for a damaged archive, an entry that would leave the folder, a root without files, or
 *   an `exclude` path that the archive does not have, which means the list no longer fits the archive.
 * @throws the file system's own error, with its `code` and `syscall`, when the computer fails to read the archive or to
 *   write a file, such as `ENOSPC`, `EACCES`, or `EEXIST` for a `destination` that exists.
 */
export async function unpackFolder(
  archivePath: string, root: string, destination: string, signal: AbortSignal, omit: UnpackOmissions = {},
): Promise<string[]> {
  const zipfile = await openArchive(archivePath)
  try {
    const prefix = root === '' ? '' : `${root}/`
    const where = root === '' ? 'its root' : root
    const selected: { readonly entry: Entry; readonly relative: string }[] = []
    const excluded = new Set<string>()
    for await (const entry of entries(zipfile)) {
      const name = entry.fileName
      if (name.endsWith('/') || isMetadata(name) || !name.startsWith(prefix)) continue
      const relative = safeRelative(name.slice(prefix.length))
      if (relative === undefined || relative === '') throw new GameAddonArchiveError(`The archive entry ${name} would leave the add-on folder; nothing was installed.`, 'GAME_ADDON_ARCHIVE_CORRUPT')
      const left = omit.exclude?.find(path => under(relative, path))
      if (left !== undefined) {
        excluded.add(left)
        continue
      }
      if (omit.skip?.some(path => under(relative, path)) === true) continue
      selected.push({ entry, relative })
    }
    const unmatched = (omit.exclude ?? []).filter(path => !excluded.has(path))
    if (unmatched.length > 0) throw new GameAddonArchiveError(`The archive has nothing at ${unmatched.join(', ')} under ${where}, which its catalog entry leaves out; the entry no longer fits the archive.`, 'GAME_ADDON_CATALOG_INVALID')
    if (selected.length === 0) throw new GameAddonArchiveError(`The archive has no files under ${where}.`, 'GAME_ADDON_CATALOG_INVALID')
    await mkdir(destination, { recursive: false })
    for (const { entry, relative } of selected) {
      signal.throwIfAborted()
      const target = join(destination, ...relative.split('/'))
      await mkdir(dirname(target), { recursive: true })
      await pipeline(await entryStream(zipfile, entry), createWriteStream(target, { flags: 'wx' }), { signal })
    }
    return selected.map(item => item.relative).sort()
  } catch (error) {
    throw readerError(archivePath, error)
  } finally {
    zipfile.close()
  }
}

/**
 * Read one file of an archive.
 * @param archivePath - absolute path of a checked archive.
 * @param name - entry path inside the archive, with `/` separators.
 * @returns the file's bytes.
 * @throws {GameAddonArchiveError} when the archive has no such file or cannot be read.
 */
export async function readArchiveFile(archivePath: string, name: string): Promise<Uint8Array> {
  const zipfile = await openArchive(archivePath)
  try {
    for await (const entry of entries(zipfile)) {
      if (entry.fileName !== name) continue
      const chunks: Buffer[] = []
      for await (const chunk of await entryStream(zipfile, entry)) chunks.push(chunk as Buffer)
      return new Uint8Array(Buffer.concat(chunks))
    }
  } catch (error) {
    throw readerError(archivePath, error)
  } finally {
    zipfile.close()
  }
  throw new GameAddonArchiveError(`The archive has no file ${name}.`, 'GAME_ADDON_CATALOG_INVALID')
}
