/**
 * The native extensions that desktop builds of games with voice chat load: `addons/wasd_native/`, which
 * `wasdengine/voice-extensions/` builds and packages, holding TwoVoip for voice chat and webrtc-native for player-hosted
 * lobbies. The multiplayer setup copies the folder into a game from a local folder that holds it, or from the pinned
 * archive, which it downloads once per digest into the plugin's data folder and checks against that digest.
 * @module @deepseek-ai/dsh-wasd-plugins/src/native-extensions
 */
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { cp, lstat, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { writeWhole } from './state.ts'

/** The folder of the native extensions in a game. */
export const NATIVE_DIR = 'addons/wasd_native'

/** The extension files in {@link NATIVE_DIR}, which Godot loads. */
export const NATIVE_EXTENSIONS = ['twovoip.gdextension', 'webrtc.gdextension'] as const

/** Where the native extensions come from. */
export interface NativeExtensionsSource {
  /** A folder holding `addons/wasd_native/`, as `package.py` writes it; it wins over the archive. Empty for none. */
  readonly path: string
  /** Download address of the pinned archive. Empty for none. */
  readonly archiveUrl: string
  /** The archive's SHA-256, lowercase hexadecimal. */
  readonly sha256: string
}

/** A native extensions archive that cannot be used. */
export class NativeExtensionsError extends Error {
  override name = 'NativeExtensionsError'
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    // A missing path is no folder.
    return false
  }
}

/** Whether a folder holds the native extensions: `addons/wasd_native/` with both extension files. */
async function holdsExtensions(folder: string): Promise<boolean> {
  for (const file of NATIVE_EXTENSIONS) {
    try {
      if (!(await stat(join(folder, NATIVE_DIR, file))).isFile()) return false
    } catch {
      // A missing file is a folder without the extensions.
      return false
    }
  }
  return true
}

/**
 * The folder that holds `addons/wasd_native/` of the configured native extensions: the local folder, or the pinned
 * archive, downloaded into `<cacheDir>/<sha256>/` the first time and checked against its digest before it is unpacked.
 * @param source - the configured folder and archive.
 * @param cacheDir - absolute folder of the downloaded archives.
 * @param fetchUrl - HTTP client.
 * @param unpack - unpacks a ZIP file into an empty folder.
 * @param signal - cancellation.
 * @returns the folder, or undefined when neither a folder nor an archive is configured.
 * @throws {NativeExtensionsError} when the folder lacks the extensions, the download fails, or its digest differs.
 */
export async function nativeExtensionsFolder(
  source: NativeExtensionsSource,
  cacheDir: string,
  fetchUrl: typeof fetch,
  unpack: (archive: string, folder: string, signal: AbortSignal) => Promise<void>,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (source.path !== '') {
    if (!await holdsExtensions(source.path)) throw new NativeExtensionsError(`${source.path} holds no ${NATIVE_DIR} with ${NATIVE_EXTENSIONS.join(' and ')}`)
    return source.path
  }
  if (source.archiveUrl === '' || source.sha256 === '') return undefined
  const folder = join(cacheDir, source.sha256)
  if (await holdsExtensions(folder)) return folder
  await mkdir(cacheDir, { recursive: true })
  const id = randomUUID()
  const archive = join(cacheDir, `.download-${id}.zip`)
  const unpacked = join(cacheDir, `.unpack-${id}`)
  try {
    const response = await fetchUrl(source.archiveUrl, { signal })
    if (!response.ok || response.body === null) {
      await response.body?.cancel()
      throw new NativeExtensionsError(`the native extensions archive did not download (HTTP ${String(response.status)})`)
    }
    const hash = createHash('sha256')
    const digest = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk)
        done(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>), digest, createWriteStream(archive, { flags: 'wx' }), { signal })
    const got = hash.digest('hex')
    if (got !== source.sha256) throw new NativeExtensionsError(`the native extensions archive has SHA-256 ${got}, not the pinned ${source.sha256}`)
    await mkdir(unpacked)
    await unpack(archive, unpacked, signal)
    if (!await holdsExtensions(unpacked)) throw new NativeExtensionsError(`the native extensions archive holds no ${NATIVE_DIR}`)
    try {
      await rename(unpacked, folder)
    } catch (error) {
      // Another setup unpacked the same archive meanwhile; its folder serves both.
      if (!await holdsExtensions(folder)) throw error
    }
    return folder
  } finally {
    await rm(archive, { force: true })
    await rm(unpacked, { recursive: true, force: true })
  }
}

/**
 * Put the native extensions into a project: `addons/wasd_native/` replaces the project's copy, which only WASD Engine
 * writes, and `.godot/extension_list.cfg` names the extension files, as Godot's editor writes it when it finds them, so
 * that a run before the next import loads them too.
 * @param projectDir - absolute folder holding `project.godot`.
 * @param folder - a folder holding `addons/wasd_native/` ({@link nativeExtensionsFolder}).
 * @throws {NativeExtensionsError} when the project's `addons/wasd_native` is a link.
 */
export async function installNativeExtensions(projectDir: string, folder: string): Promise<void> {
  const target = join(projectDir, NATIVE_DIR)
  const existing = await lstat(target).catch(() => undefined)
  if (existing?.isSymbolicLink() === true) throw new NativeExtensionsError(`${NATIVE_DIR} in the project is a link, which the setup leaves as it is`)
  const incoming = join(projectDir, 'addons', `.wasd_native-${randomUUID()}`)
  const outgoing = `${incoming}-old`
  await mkdir(join(projectDir, 'addons'), { recursive: true })
  try {
    await cp(join(folder, NATIVE_DIR), incoming, { recursive: true })
    if (existing !== undefined) await rename(target, outgoing)
    await rename(incoming, target)
  } finally {
    await rm(incoming, { recursive: true, force: true })
    await rm(outgoing, { recursive: true, force: true })
  }
  const listFile = join(projectDir, '.godot', 'extension_list.cfg')
  if (!await isDirectory(join(projectDir, '.godot'))) return
  const listed = (await readFile(listFile, 'utf8').catch(() => '')).split(/\r?\n/u).filter(line => line.trim() !== '')
  const wanted = NATIVE_EXTENSIONS.map(file => `res://${NATIVE_DIR}/${file}`).filter(path => !listed.includes(path))
  if (wanted.length > 0) await writeWhole(listFile, `${[...listed, ...wanted].join('\n')}\n`)
}
