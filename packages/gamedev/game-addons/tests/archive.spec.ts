/**
 * Pinned archives in the cache, whose downloads callers share and continue, and unpacking one folder of an archive,
 * whose failures of the computer's files come as the file system reports them.
 */
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { WRONG_FILE_ADVICE } from '@deepseek-ai/dsh-game-mcp/kit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArchiveCache, readArchiveFile, unpackFolder, type ArchiveDownloads } from '../src/archive.ts'
import { GameAddonArchiveError, WrongArchiveError } from '../src/errors.ts'
import { CAMERA_ARCHIVE, fakeDownloads, OTHER_CAMERA_ARCHIVE, pin, scratch, URLS, zip, type Scratch } from './fixtures.ts'

let dir: Scratch | undefined

afterEach(async () => {
  await dir?.cleanup()
  dir = undefined
})

const signal = new AbortController().signal

/** The pin of the camera add-on's archive. */
const CAMERA = pin(URLS.camera, CAMERA_ARCHIVE, '')

/** The name under which an ended process left what it had of an archive; macOS, Linux, and Windows give no process a number this high. */
const leftPart = (sha256: string): string => `${sha256}.zip.${2 ** 30}.part`

/**
 * An archive server whose answers the test sends piece by piece, and that continues after the bytes a request names.
 * @param bytes - the archive.
 * @returns the downloads, the `range` header of each request, when a request was first cancelled, and the control of the
 *   latest answer.
 */
function slowServer(bytes: Uint8Array) {
  const ranges: (string | undefined)[] = []
  const cancelled = Promise.withResolvers<undefined>()
  let body: ReadableStreamDefaultController<Uint8Array> | undefined
  let sent = 0
  const host: ArchiveDownloads['host'] = {
    fetch: (_url, { headers, signal: ended }) => {
      ranges.push(headers.range)
      ended.addEventListener('abort', () => {
        body!.error(ended.reason)
        cancelled.resolve(undefined)
      }, { once: true })
      sent = Number(/^bytes=(\d+)-$/u.exec(headers.range ?? '')?.[1] ?? 0)
      const stream = new ReadableStream<Uint8Array>({ start(controller) { body = controller } })
      return Promise.resolve(new Response(stream, sent === 0
        ? { status: 200 }
        : { status: 206, headers: { 'content-range': `bytes ${sent}-${bytes.byteLength - 1}/${bytes.byteLength}` } }))
    },
    rename,
    wait: () => Promise.resolve(),
  }
  return {
    host,
    ranges,
    cancelled: cancelled.promise,
    /** Send the archive up to a byte; the last byte ends the answer. */
    send(until: number): void {
      body!.enqueue(bytes.slice(sent, until))
      sent = until
      if (until === bytes.byteLength) body!.close()
    },
  }
}

describe('ArchiveCache', () => {
  /** A cache folder of its own for the test. */
  async function cacheFolder(): Promise<string> {
    dir = await scratch('archive')
    return join(dir.root, 'archives')
  }

  it('downloads a pinned archive once, under its SHA-256, and tells how much arrived', async () => {
    const cacheDir = await cacheFolder()
    const downloads = fakeDownloads()
    const cache = new ArchiveCache({ cacheDir, host: downloads })
    expect(await cache.holds(CAMERA)).toBe(false)
    const arrived: number[] = []
    const path = await cache.get(CAMERA, signal, (receivedBytes) => { arrived.push(receivedBytes) })
    expect(path).toBe(join(cacheDir, `${CAMERA.sha256}.zip`))
    expect(new Uint8Array(await readFile(path))).toEqual(CAMERA_ARCHIVE)
    expect([arrived[0], arrived.at(-1)]).toEqual([0, CAMERA.bytes])
    expect(await cache.holds(CAMERA)).toBe(true)
    expect(await cache.get(CAMERA, signal)).toBe(path)
    expect(downloads.requests).toEqual([URLS.camera])
    expect(await readdir(cacheDir)).toEqual([`${CAMERA.sha256}.zip`])
    await cache.remove(CAMERA)
    expect(await cache.holds(CAMERA)).toBe(false)
    // Nothing is left to delete.
    await cache.remove(CAMERA)
    expect(await readdir(cacheDir)).toEqual([])
  })

  it('downloads an archive again whose cached file another program changed', async () => {
    const cacheDir = await cacheFolder()
    const downloads = fakeDownloads()
    const cache = new ArchiveCache({ cacheDir, host: downloads })
    const path = await cache.get(CAMERA, signal)
    const changed = CAMERA_ARCHIVE.slice()
    changed[10] = (changed[10] ?? 0) ^ 0xff
    await writeFile(path, changed)
    expect(await cache.holds(CAMERA)).toBe(true)
    expect(new Uint8Array(await readFile(await cache.get(CAMERA, signal)))).toEqual(CAMERA_ARCHIVE)
    expect(downloads.requests).toEqual([URLS.camera, URLS.camera])
  })

  it('shares one download between its callers, which goes on for the ones that still wait', async () => {
    const server = slowServer(CAMERA_ARCHIVE)
    const cache = new ArchiveCache({ cacheDir: await cacheFolder(), host: server.host })
    const leaving = new AbortController()
    const left = cache.get(CAMERA, leaving.signal)
    await vi.waitFor(() => { expect(server.ranges).toHaveLength(1) })
    server.send(100)
    const arrived: number[] = []
    const stays = cache.get(CAMERA, signal, (receivedBytes) => { arrived.push(receivedBytes) })
    await vi.waitFor(() => { expect(arrived).toContain(100) })
    leaving.abort(new Error('The Session ended.'))
    await expect(left).rejects.toThrow('The Session ended.')
    server.send(CAMERA.bytes)
    expect(new Uint8Array(await readFile(await stays))).toEqual(CAMERA_ARCHIVE)
    expect(arrived.at(-1)).toBe(CAMERA.bytes)
    expect(server.ranges).toEqual([undefined])
  })

  it('stops a download that nobody waits for any more, and continues it for the next caller', async () => {
    const server = slowServer(CAMERA_ARCHIVE)
    const cacheDir = await cacheFolder()
    const cache = new ArchiveCache({ cacheDir, host: server.host })
    const leaving = new AbortController()
    const left = cache.get(CAMERA, leaving.signal)
    await vi.waitFor(() => { expect(server.ranges).toHaveLength(1) })
    server.send(100)
    const part = join(cacheDir, `${CAMERA.sha256}.zip.${process.pid}.part`)
    await vi.waitFor(async () => { expect((await stat(part)).size).toBe(100) })
    leaving.abort(new Error('The Session ended.'))
    await server.cancelled
    // This caller comes while the stopped download still lets go of its file.
    const next = cache.get(CAMERA, signal)
    await expect(left).rejects.toThrow('The Session ended.')
    await vi.waitFor(() => { expect(server.ranges).toEqual([undefined, 'bytes=100-']) })
    server.send(CAMERA.bytes)
    expect(new Uint8Array(await readFile(await next))).toEqual(CAMERA_ARCHIVE)
    expect(await readdir(cacheDir)).toEqual([`${CAMERA.sha256}.zip`])
    const ended = new AbortController()
    ended.abort(new Error('The Session ended.'))
    await expect(cache.get(CAMERA, ended.signal)).rejects.toThrow('The Session ended.')
  })

  it('deletes what earlier runs of the app left of archives that the catalog does not have any more', async () => {
    const cacheDir = await cacheFolder()
    const cache = new ArchiveCache({ cacheDir, host: fakeDownloads() })
    // Without a cache folder there is nothing to delete.
    await cache.removeAbandoned([CAMERA])
    await mkdir(cacheDir)
    const old = 'a'.repeat(64)
    for (const name of [leftPart(CAMERA.sha256), leftPart(old), `${old}.zip`]) await writeFile(join(cacheDir, name), 'part')
    await cache.removeAbandoned([CAMERA])
    expect((await readdir(cacheDir)).sort()).toEqual([leftPart(CAMERA.sha256), `${old}.zip`].sort())
  })

  it('refuses an archive whose digest, size, or response differs from the pin, and keeps nothing of a wrong one', async () => {
    const cacheDir = await cacheFolder()
    const tampered = CAMERA_ARCHIVE.slice()
    tampered[10] = (tampered[10] ?? 0) ^ 0xff
    /** The refusal of an archive that a server answers with other bytes. */
    const refusal = (host: ArchiveDownloads['host'], archive = CAMERA) => new ArchiveCache({ cacheDir, host }).get(archive, signal)
      .then(() => { throw new Error('The archive was accepted.') }, (error: unknown) => error as GameAddonArchiveError)
    const serving = (bytes: Uint8Array) => fakeDownloads({ [URLS.camera]: bytes })
    for (const [host, archive, message] of [
      [serving(tampered), CAMERA, `The archive from ${URLS.camera} does not have the SHA-256 that it must have. ${WRONG_FILE_ADVICE}`],
      [serving(CAMERA_ARCHIVE), { ...CAMERA, bytes: 100 }, `The archive from ${URLS.camera} is larger than the 100 bytes it must have. ${WRONG_FILE_ADVICE}`],
    ] as const) {
      const error = await refusal(host, archive)
      expect(error).toBeInstanceOf(WrongArchiveError)
      expect(error).toMatchObject({ name: 'GameAddonArchiveError', code: 'GAME_ADDON_ARCHIVE_CORRUPT', message })
    }
    const offline = new Error('offline')
    for (const [host, message, cause] of [
      [fakeDownloads({}), `Downloading the archive from ${URLS.camera} failed with HTTP 404.`, undefined],
      [{ ...fakeDownloads(), fetch: () => Promise.reject(offline) }, `Cannot reach the archive at ${URLS.camera}: offline`, offline],
    ] as const) {
      const error = await refusal(host)
      expect(error).toMatchObject({ name: 'GameAddonArchiveError', code: 'GAME_ADDON_DOWNLOAD_FAILED', message })
      expect(error.cause).toBe(cause)
    }
    expect(await readdir(cacheDir)).toEqual([])
  })

  it('asks a server that had another file no more, until the user wants to try again', async () => {
    const archives: Record<string, Uint8Array> = { [URLS.camera]: OTHER_CAMERA_ARCHIVE, [URLS.otherCamera]: OTHER_CAMERA_ARCHIVE }
    const downloads = fakeDownloads(archives)
    const cache = new ArchiveCache({ cacheDir: await cacheFolder(), host: downloads })
    const refusal = await cache.get(CAMERA, signal).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(WrongArchiveError)
    const asked = downloads.requests.length
    await expect(cache.get(CAMERA, signal)).rejects.toBe(refusal)
    // Another archive comes from its server as before.
    await cache.get(pin(URLS.otherCamera, OTHER_CAMERA_ARCHIVE, ''), signal)
    expect(downloads.requests.slice(asked)).toEqual([URLS.otherCamera])
    archives[URLS.camera] = CAMERA_ARCHIVE
    cache.askAgain(CAMERA)
    expect(new Uint8Array(await readFile(await cache.get(CAMERA, signal)))).toEqual(CAMERA_ARCHIVE)
  })

  it('uses an archive that another copy of the app brought after its server had another file', async () => {
    const cacheDir = await cacheFolder()
    const downloads = fakeDownloads({ [URLS.camera]: OTHER_CAMERA_ARCHIVE })
    const cache = new ArchiveCache({ cacheDir, host: downloads })
    await expect(cache.get(CAMERA, signal)).rejects.toThrow(WrongArchiveError)
    const asked = downloads.requests.length
    const path = join(cacheDir, `${CAMERA.sha256}.zip`)
    await writeFile(path, CAMERA_ARCHIVE)
    expect(await cache.get(CAMERA, signal)).toBe(path)
    expect(downloads.requests).toHaveLength(asked)
  })

  it('reports a cache path that the file system refuses', async () => {
    const cacheDir = await cacheFolder()
    const cache = new ArchiveCache({ cacheDir: `${cacheDir}\0`, host: fakeDownloads() })
    await expect(cache.holds(CAMERA)).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' })
  })
})

describe('unpackFolder', () => {
  it('writes the files below the root, without macOS metadata, and reads single files', async () => {
    dir = await scratch('unpack')
    const archivePath = join(dir.root, 'a.zip')
    await writeFile(archivePath, CAMERA_ARCHIVE)
    const target = join(dir.root, 'out')
    expect(await unpackFolder(archivePath, 'camera-1.2.0/addons/test_camera', target, signal)).toEqual(['manager.gd', 'nodes/rig.gd', 'plugin.cfg', 'plugin.gd'])
    expect(await readFile(join(target, 'nodes', 'rig.gd'), 'utf8')).toBe('class_name TestRig\nextends Node3D\n')
    expect(new TextDecoder().decode(await readArchiveFile(archivePath, 'camera-1.2.0/LICENSE'))).toContain('Test Author')
    await expect(readArchiveFile(archivePath, 'nope')).rejects.toThrow(/no file nope/u)
    await expect(readArchiveFile(archivePath, 'nope')).rejects.toMatchObject({ name: 'GameAddonArchiveError', code: 'GAME_ADDON_CATALOG_INVALID' })
    const whole = join(dir.root, 'whole')
    expect(await unpackFolder(archivePath, '', whole, signal)).toContain('camera-1.2.0/README.md')
    expect(await readdir(whole)).toEqual(['camera-1.2.0'])
  })

  it('refuses entries that leave the folder, an empty root, a damaged archive, and an existing destination', async () => {
    dir = await scratch('unpack')
    const evil = join(dir.root, 'evil.zip')
    await writeFile(evil, zip({ 'root/../../escape.txt': 'x' }))
    await expect(unpackFolder(evil, 'root', join(dir.root, 'e1'), signal)).rejects.toThrow(/would leave the add-on folder/u)
    await expect(unpackFolder(evil, 'root', join(dir.root, 'e1'), signal)).rejects.toMatchObject({ name: 'GameAddonArchiveError', code: 'GAME_ADDON_ARCHIVE_CORRUPT' })
    const archivePath = join(dir.root, 'a.zip')
    await writeFile(archivePath, CAMERA_ARCHIVE)
    await expect(unpackFolder(archivePath, 'missing', join(dir.root, 'e2'), signal)).rejects.toThrow(/no files under missing/u)
    await expect(unpackFolder(archivePath, 'missing', join(dir.root, 'e2'), signal)).rejects.toMatchObject({ name: 'GameAddonArchiveError', code: 'GAME_ADDON_CATALOG_INVALID' })
    const damaged = join(dir.root, 'damaged.zip')
    await writeFile(damaged, 'not a zip')
    await expect(unpackFolder(damaged, '', join(dir.root, 'e3'), signal)).rejects.toThrow(GameAddonArchiveError)
    await expect(unpackFolder(damaged, '', join(dir.root, 'e3'), signal)).rejects.toMatchObject({ name: 'GameAddonArchiveError', code: 'GAME_ADDON_ARCHIVE_CORRUPT' })
    await expect(unpackFolder(archivePath, 'camera-1.2.0', dir.root, signal)).rejects.toThrow(/EEXIST/u)
  })

  it('passes a failure of the computer\'s files through as the file system reports it, never as a damaged archive', async () => {
    dir = await scratch('unpack')
    const archivePath = join(dir.root, 'a.zip')
    await writeFile(archivePath, CAMERA_ARCHIVE)
    /** The failure of a call that must fail. */
    const failure = (call: Promise<unknown>): Promise<unknown> => call.then(() => { throw new Error('The call succeeded.') }, (error: unknown) => error)
    // A file stands where the destination's folder belongs, so the destination cannot be made.
    const blocker = join(dir.root, 'file')
    await writeFile(blocker, 'not a folder')
    const unmade = await failure(unpackFolder(archivePath, 'camera-1.2.0/addons/test_camera', join(blocker, 'out'), signal))
    expect(unmade).not.toBeInstanceOf(GameAddonArchiveError)
    expect(unmade).toMatchObject({ syscall: 'mkdir' })
    // A folder stands where the archive belongs, so it cannot be read.
    const root = dir.root
    for (const read of [() => unpackFolder(root, '', join(root, 'e1'), signal), () => readArchiveFile(root, 'x')]) {
      const unread = await failure(read())
      expect(unread).not.toBeInstanceOf(GameAddonArchiveError)
      expect(unread).toMatchObject({ syscall: expect.any(String) as string })
    }
  })

  it.skipIf(process.platform === 'win32')('passes a file that the file system cannot create through as it reports it', async () => {
    dir = await scratch('unpack')
    const archivePath = join(dir.root, 'long.zip')
    // A name longer than the 255 bytes that macOS and Linux allow.
    await writeFile(archivePath, zip({ [`root/${'a'.repeat(300)}.gd`]: 'extends Node\n' }))
    const unwritten = await unpackFolder(archivePath, 'root', join(dir.root, 'out'), signal).then(() => undefined, (error: unknown) => error)
    expect(unwritten).not.toBeInstanceOf(GameAddonArchiveError)
    expect(unwritten).toMatchObject({ code: 'ENAMETOOLONG', syscall: 'open' })
  })
})
