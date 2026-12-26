/**
 * WASD Engine's own build of Unreal Engine: the parts of Epic's engine that Blueprint games need to be made, played,
 * and packaged, a game program compiled once for them, the answers to Unreal's questions about Xcode on macOS, and
 * WASD Engine's plugin compiled for the build, so that the user installs neither Unreal Engine nor a compiler. WASD
 * Engine downloads it into its data folder once the user picked Unreal Engine and accepted Epic's license; a source
 * checkout may hold a build made with `--install`. Add-ons, which let the build package games for other systems than
 * its own, download together with it, and by themselves for a build that is there without them.
 * `wasdengine/unreal/BUILD.md` describes the build's folder and manifest.
 * @module @deepseek-ai/dsh-unreal/src/own-build
 */
import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, readdir, readFile, stat, statfs } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import {
  downloadFile, downloadManifest, isDownloadUrl, isOlderVersion, isUnused, MOVE_LOCK_WAIT_MS, removeOldDownloads, renameHeld,
  WRONG_FILE_ADVICE, type CheckedRequest, type DownloadHost,
} from '@deepseek-ai/dsh-game-mcp/kit'
import type { GameExportPlatform } from '@deepseek-ai/dsh-godot'
import { z } from 'zod'
import { buildFailure, runCommand, type CommandHost } from './command.ts'
import { creatorDataFolder, creatorStatus } from './creator.ts'
import type { UnrealEngine } from './engine.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, isNodeErrno, listFolder, parseJson, removeUnneeded } from './files.ts'
import type { OwnBuildPlatform, UnrealPlatform } from './platform.ts'
import { GAME_TARGETS, readOwnTarget, targetFile, type OwnTarget } from './targets.ts'

/** The license that the user accepts before WASD Engine downloads its own build: Epic's agreement of December 10, 2026. */
export const EPIC_TERMS = { version: '2026-12-10', url: 'https://www.unrealengine.com/en-US/eula/unreal' } as const

/** The file of WASD Engine's plugin in its compiled folder. */
export const PLUGIN_FILE = 'WasdEngine.uplugin'

/** A build names the folder of WASD Engine's plugin compiled from one source by this and the source's 16 digits. */
const PLUGIN_FOLDER = 'WasdEngine-'

/**
 * Names that packaging leaves out of any package, as npm and electron-builder do, and so out of the app's copy of the
 * plugin: those that start with `.`, such as `.DS_Store`, and `CVS`, `npm-debug.log`, and `*.orig`.
 * `wasdengine/unreal/runtime.py` leaves out the same.
 */
const UNSHIPPED_NAME = /^(?:\..*|CVS|npm-debug\.log|.*\.orig)$/su

/**
 * Compute the 16 digits that name the source of WASD Engine's plugin, as `wasdengine/unreal/runtime.py` does for the
 * plugin of a published build: the first hexadecimal digits of the SHA-256 over the path, size, and bytes of each file
 * that the app ships, the `.uplugin` files at the top and the files under `Source`, without the names that packaging
 * leaves out. A source checkout's folder may hold more, such as `.DS_Store` files, which change nothing.
 * @param folder - the plugin's source.
 * @returns the digits.
 */
export async function pluginSourceDigits(folder: string): Promise<string> {
  const hash = createHash('sha256')
  const walk = async (inner: string): Promise<void> => {
    for (const name of (await readdir(join(folder, ...inner.split('/')))).sort()) {
      if (UNSHIPPED_NAME.test(name)) continue
      const path = inner === '' ? name : `${inner}/${name}`
      const full = join(folder, ...path.split('/'))
      if ((await stat(full)).isDirectory()) {
        if (inner !== '' || name === 'Source') await walk(path)
      } else if (inner !== '' || name.endsWith('.uplugin')) {
        const bytes = await readFile(full)
        hash.update(`${path}\0${String(bytes.length)}\0`).update(bytes)
      }
    }
  }
  await walk('')
  return hash.digest('hex').slice(0, 16)
}

/** The file that describes a build, at the top of its folder. */
const RUNTIME_FILE = 'runtime.json'

/** The version of the build's files that `wasdengine/runtime_archive.py` writes. */
const FORMAT = 1

/** Free space that an installation leaves beyond the build and its downloads, for the logs and shaders that Unreal writes. */
const SPARE_BYTES = 2_000_000_000

/** Archives that unpack at once. */
const UNPACKING = 4

/** Bytes in the gigabyte that messages name sizes in. */
const GIGABYTE = 1e9

const Download = z.object({
  url: z.string().refine(isDownloadUrl, 'must be an https URL'),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
})

/** The manifest of the build's downloads, which `wasdengine/unreal/runtime.py package` writes. */
const Manifest = z.object({
  format: z.literal(FORMAT),
  version: z.string(),
  unreal: z.string(),
  artifacts: z.record(z.string(), z.object({
    build: z.string(),
    files: z.number().int().positive(),
    bytes: z.number().int().positive(),
    creatorDataSha256: z.string().regex(/^[0-9a-f]{64}$/u),
    parts: z.array(Download).min(1),
    plugin: Download.extend({ source: z.string().regex(/^[0-9a-f]{16}$/u) }),
    /** The add-ons for packaging games for other systems, by the name of the system. */
    targets: z.record(z.string(), z.object({
      id: z.string().regex(/^[0-9a-f]{16}$/u),
      files: z.number().int().positive(),
      bytes: z.number().int().positive(),
      parts: z.array(Download).min(1),
    })).default({}),
  })),
})

type Artifact = z.infer<typeof Manifest>['artifacts'][string]
type DownloadEntry = z.infer<typeof Download>

/** The build's `runtime.json`, which `wasdengine/unreal/runtime.py stage` writes. */
const Runtime = z.object({
  format: z.literal(FORMAT),
  version: z.string(),
  unreal: z.string(),
  build: z.string(),
  platform: z.string(),
  arch: z.string(),
  plugins: z.array(z.string()),
  runtimePlugins: z.array(z.string()),
  gamePlugins: z.array(z.string()),
  shaderPlugins: z.array(z.string()),
})

/** The error of a build whose server has another file than the pinned one: another download would bring that file again. */
export class WrongBuildError extends UnrealError {
  /**
   * @param message - how the server's file differs from the pin.
   * @param options - the failure that caused it.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(`${message} ${WRONG_FILE_ADVICE}`, UNREAL_ERROR.unavailable, options)
  }
}

/** Where the build comes from, and what it must be. */
export interface OwnBuildOptions {
  /** Unreal on this computer. */
  readonly platform: UnrealPlatform
  /** How the build runs on this computer. */
  readonly own: OwnBuildPlatform
  /** The build's version, such as `5.9.0-wasd.2`, which names its folder. */
  readonly version: string
  /** The manifest of the build's downloads; empty while none is published. */
  readonly manifestUrl: string
  /** SHA-256 of the manifest in lowercase hex; empty takes any manifest. */
  readonly manifestSha256: string
  /** Absolute folder of the downloaded builds. */
  readonly root: string
  /** Absolute folder of a build that a source checkout holds, used before a download; undefined for none. */
  readonly local: string | undefined
  /** Network, renames, and waits. */
  readonly download: DownloadHost
  /**
   * Unpack an archive.
   * @param archive - absolute archive.
   * @param folder - absolute folder that exists and receives the files.
   * @param signal - cancellation.
   */
  readonly unpack: (archive: string, folder: string, signal: AbortSignal) => Promise<void>
  /**
   * Find the bytes free on a folder's disk.
   * @param folder - absolute folder that exists.
   * @param signal - cancellation.
   * @returns the bytes that the user may still write.
   */
  readonly freeBytes: (folder: string, signal: AbortSignal) => Promise<number>
}

/** What a look at the build found. */
export type OwnBuildFound =
  /** The build and WASD Engine's plugin for it. */
  | { readonly state: 'installed'; readonly engine: UnrealEngine; readonly plugin: string }
  /**
   * What is missing can be downloaded; `bytes` is the download's size once the manifest was read, and `pluginOnly` says
   * that the build is there and lacks only the plugin.
   */
  | { readonly state: 'downloadable'; readonly bytes?: number; readonly pluginOnly?: true }
  /** A source checkout's build lacks the plugin compiled from this source. */
  | { readonly state: 'failed'; readonly message: string }
  /** No build is published, or none for this computer, which only the manifest tells once it was read. */
  | { readonly state: 'unavailable' }

/** What a look at the add-on for packaging games for another system found. */
type TargetFound =
  /** It is there. */
  | { readonly state: 'installed'; readonly target: OwnTarget }
  /** It, or its newer version, can be downloaded into the build's folder. */
  | { readonly state: 'downloadable'; readonly folder: string; readonly build: string; readonly entry: Artifact['targets'][string] }
  /** It is not there, and why no download brings it. */
  | { readonly state: 'unavailable'; readonly reason: string }
  /** It is not there, and why nothing tells whether a download brings it, such as without a connection. */
  | { readonly state: 'unknown'; readonly reason: string }

/** How far an installation is. */
export interface OwnBuildProgress {
  /** What it does. */
  readonly phase: 'downloading' | 'extracting'
  /** Bytes received, while it downloads. */
  readonly receivedBytes?: number
  /** Bytes of all downloads, while it downloads. */
  readonly totalBytes?: number
}

/**
 * Say which engine runs a game: the name that an installed engine reports, and for WASD Engine's own build that it is
 * a fork of Unreal Engine, which Epic's license asks for where a tool tells the version.
 * @param engine - the engine.
 * @param reported - the name and version that the game reported.
 * @returns the name with its version.
 */
export function runEngineName(engine: UnrealEngine, reported: string): string {
  if (engine.own === undefined) return reported
  return `Unreal Engine ${engine.version} in WASD Engine's own build, a fork of Unreal Engine maintained independently of Epic Games`
}

/**
 * The system's own `tar` reads gzip archives on Windows and xz on macOS. Use the destination as cwd and pass only
 * a relative archive name because Windows' tar can misread a Unicode profile folder on the command line.
 * @param commands - runs the process.
 * @param tar - absolute path of `tar`.
 * @param timeoutMs - deadline of one archive, in milliseconds.
 * @returns the unpack operation of {@link OwnBuildOptions}.
 */
export function systemTar(commands: CommandHost, tar: string, timeoutMs: number): OwnBuildOptions['unpack'] {
  return async (archive, folder, signal) => {
    const name = relative(folder, archive).split(sep).join('/')
    const result = await runCommand(commands, { argv: [tar, '-xf', name], cwd: folder, timeoutMs, signal })
    if (result.exitCode !== 0 || result.timedOut) {
      throw new UnrealError(`Unpacking Unreal Engine failed: ${buildFailure(result)}`, UNREAL_ERROR.unavailable)
    }
  }
}

/**
 * The JXA program that prints the bytes that a folder's volume has for a file that the user asked for, as Finder counts
 * them: what is free and what macOS deletes to make room, such as caches and the local copies of files that iCloud keeps.
 */
const IMPORTANT_CAPACITY = `function run([path]) {
  ObjC.import('Foundation')
  const key = $.NSURLVolumeAvailableCapacityForImportantUsageKey
  const values = $.NSURL.fileURLWithPath(path).resourceValuesForKeysError($.NSArray.arrayWithObject(key), $())
  const value = values.isNil() ? values : values.objectForKey(key)
  return value.isNil() ? '' : ObjC.unwrap(value.stringValue)
}`

/**
 * The free space of a Host process: the disk's free bytes as `statfs` reports them, or more where macOS's `osascript`
 * reads that macOS frees space to make room for a download, which `statfs` leaves out.
 * @param commands - runs `osascript`.
 * @param osascript - absolute path of macOS's `osascript`, absent on Windows.
 * @param timeoutMs - deadline of the reading, in milliseconds.
 * @returns the freeBytes operation of {@link OwnBuildOptions}.
 */
export function systemFreeBytes(commands: CommandHost, osascript: string | undefined, timeoutMs: number): OwnBuildOptions['freeBytes'] {
  return async (folder, signal) => {
    signal.throwIfAborted()
    const { bavail, bsize } = await statfs(folder)
    if (osascript === undefined) return bavail * bsize
    const result = await runCommand(commands, { argv: [osascript, '-l', 'JavaScript', '-e', IMPORTANT_CAPACITY, folder], cwd: folder, timeoutMs, signal })
    const capacity = result.exitCode === 0 && !result.timedOut ? Number(result.stdout.trim()) : 0
    // A reading that failed counts for nothing; one that says less than what is free does not take the free bytes away.
    return Math.max(bavail * bsize, Number.isSafeInteger(capacity) ? capacity : 0)
  }
}

/** Say a size in whole gigabytes, rounded up. */
function gigabytes(bytes: number): number {
  return Math.ceil(bytes / GIGABYTE)
}

/** The file that holds a finished download, named by its content, so a later attempt finds it. */
function downloaded(root: string, sha256: string): string {
  return join(root, `.part-${sha256}`)
}

/**
 * Give an installation a name of its own, `held`, for a finished download that it unpacks, so that another Host, whose
 * installation ends by deleting the names that the downloads share, takes nothing from it. A download was checked
 * against its SHA-256 before it got its shared name; one of another size downloads again, which replaces it.
 * @returns whether the download is there.
 */
async function hold(path: string, held: string, bytes: number): Promise<boolean> {
  try {
    await link(path, held)
  } catch (error) {
    // Not downloaded yet, or deleted by another Host meanwhile.
    if (isNodeErrno(error, 'ENOENT')) return false
    throw error
  }
  if ((await stat(held)).size === bytes) return true
  await removeUnneeded(held)
  return false
}

/** Unpack archives into one folder, a few at once; a failure stops the others before it is thrown. */
async function unpackAll(unpack: OwnBuildOptions['unpack'], archives: readonly string[], folder: string, signal: AbortSignal): Promise<void> {
  const stop = new AbortController()
  const ended = AbortSignal.any([signal, stop.signal])
  const queue = [...archives]
  const worker = async (): Promise<void> => {
    for (let archive = queue.shift(); archive !== undefined; archive = queue.shift()) {
      try {
        await unpack(archive, folder, ended)
      } catch (error) {
        stop.abort(error)
        throw error
      }
    }
  }
  await Promise.allSettled(Array.from({ length: Math.min(UNPACKING, queue.length) }, worker))
  if (stop.signal.aborted) throw stop.signal.reason
}

/**
 * The archives already cover the contents by SHA-256. Check the unpacked inventory against runtime.py once before
 * publishing the folder, so a missing file or a mixed set of parts cannot pass as a working Creator installation.
 */
async function checkCreatorData(engine: UnrealEngine, expected: string, signal: AbortSignal): Promise<void> {
  if (await creatorStatus(engine) !== 'included') {
    throw new WrongBuildError('The downloaded Unreal build lacks MetaHuman Creator, its game plugins or Core Data.')
  }
  const data = creatorDataFolder(engine.root)
  const files = (await readdir(data, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name !== '.DS_Store')
    .map(entry => relative(data, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort()
  const hash = createHash('sha256')
  for (const name of files) {
    signal.throwIfAborted()
    const { size } = await stat(join(data, name))
    hash.update(`${name}\0${size}\n`)
  }
  if (hash.digest('hex') !== expected) throw new WrongBuildError('The unpacked MetaHuman Creator Core Data differs from its manifest.')
}

/** The add-ons that the manifest lists for a build, with their systems. */
function listedTargets(artifact: Artifact): [GameExportPlatform, Artifact['targets'][string]][] {
  return Object.values(GAME_TARGETS).flatMap(({ platform }) => {
    const target = artifact.targets[platform]
    return target === undefined ? [] : [[platform, target]]
  })
}

/** Read an unpacked add-on, which must be the one with the manifest's id, for the same build of the engine. */
async function checkTarget(staging: string, platform: GameExportPlatform, build: string, id: string): Promise<OwnTarget> {
  const target = await readOwnTarget(staging, platform, build)
  if (target?.id !== id) throw new WrongBuildError(`The unpacked add-on for ${GAME_TARGETS[platform].title} does not match its manifest.`)
  return target
}

// Both configurations of a Blueprint game and the precompiled plugin must run without a Windows toolchain.
async function checkBinaries(folder: string, names: readonly string[]): Promise<void> {
  for (const name of names) {
    const file = join(folder, name)
    if (!await exists(file, 'file') || (await stat(file)).size === 0) {
      throw new WrongBuildError(`The downloaded build of Unreal Engine lacks ${name}.`)
    }
  }
}

/** WASD Engine's own build of Unreal Engine on this computer. */
export class OwnBuildInstaller {
  /** The manifest once read; a failed read leaves it for the next one. */
  private manifest: Promise<z.infer<typeof Manifest>> | undefined
  /** The artifact of this computer once the manifest was read, and null when the manifest lists none. */
  private artifact: Artifact | null | undefined

  /** @param options - where the build comes from, and what it must be. */
  constructor(private readonly options: OwnBuildOptions) {}

  /**
   * Look for the build and for the plugin compiled from a source.
   * @param source - the 16 digits that name the plugin's source.
   * @returns what is there.
   * @throws {UnrealError} `UNREAL_UNAVAILABLE` for a build folder whose `runtime.json` is not a build's of this computer.
   */
  async find(source: string): Promise<OwnBuildFound> {
    const { local, root, version, manifestUrl } = this.options
    const plugin = (folder: string): string => join(folder, `${PLUGIN_FOLDER}${source}`, PLUGIN_FILE)
    if (local !== undefined && await exists(join(local, RUNTIME_FILE), 'file')) {
      const engine = await this.read(local)
      if (await exists(plugin(local), 'file')) return { state: 'installed', engine, plugin: plugin(local) }
      const rebuild = this.options.own.key === 'win32-x64' ? 'py -3 -I -B wasdengine/unreal/build_windows.py' : 'wasdengine/unreal/build.sh'
      return {
        state: 'failed',
        message: `The Unreal Engine build in ${local} holds no WASD Engine plugin compiled from this source. Run ${rebuild} --out <folder> --plugin-only --install packages/gamedev/unreal/runtime.`,
      }
    }
    const folder = join(root, version)
    const hasBuild = await exists(join(folder, RUNTIME_FILE), 'file')
    if (hasBuild) {
      const engine = await this.read(folder)
      if (await exists(plugin(folder), 'file')) return { state: 'installed', engine, plugin: plugin(folder) }
    }
    const { artifact } = this
    if (manifestUrl === '' || artifact === null) return { state: 'unavailable' }
    const only = hasBuild ? { pluginOnly: true } as const : {}
    if (artifact === undefined) return { state: 'downloadable', ...only }
    const parts = hasBuild ? [] : [...artifact.parts, ...listedTargets(artifact).flatMap(([, target]) => target.parts)]
    return { state: 'downloadable', ...only, bytes: parts.reduce((sum, part) => sum + part.bytes, artifact.plugin.bytes) }
  }

  /**
   * Read the manifest, so that later looks tell the download's size.
   * @param signal - cancellation.
   * @returns once it was read.
   * @throws the errors of {@link install} about the manifest.
   */
  async readManifest(signal: AbortSignal): Promise<void> {
    await this.load(signal)
  }

  /**
   * Download and install what is missing of the build and of the plugin compiled from a source. The build comes with its
   * add-ons; one that is there gets those that it lacks from {@link installTarget}. Downloads that finished
   * stay for the next attempt after a failure; a successful installation deletes them, older builds, and the plugins of
   * other versions of WASD Engine that no Host used for a day. It unpacks names of its own for the downloads, which the
   * installation of another Host that ends meanwhile cannot delete.
   * @param source - the 16 digits that name the plugin's source.
   * @param progress - told how the installation goes.
   * @param signal - cancellation.
   * @param build - whether the user accepted Epic's license for a download of the build itself; without it, only the plugin
   *   of a build that is there downloads.
   * @throws {UnrealError} `UNREAL_UNAVAILABLE` when the manifest is damaged, lists no build for this computer, another
   *   version, or a plugin from another source, when the disk lacks space, when a download or an archive fails, and
   *   without `build` when the build is not there.
   */
  async install(source: string, progress: (progress: OwnBuildProgress) => void, signal: AbortSignal, build = true): Promise<void> {
    const { root, version, download, unpack } = this.options
    const artifact = await this.load(signal)
    if (artifact.plugin.source !== source) {
      throw new UnrealError(`The published build of Unreal Engine ${version} holds WASD Engine's plugin of another version of WASD Engine. Update WASD Engine.`, UNREAL_ERROR.unavailable)
    }
    await mkdir(root, { recursive: true })
    const folder = join(root, version)
    const pluginFolder = `${PLUGIN_FOLDER}${source}`
    const hasBuild = await exists(join(folder, RUNTIME_FILE), 'file')
    if (!hasBuild && !build) {
      throw unavailable('Unreal Engine is no longer installed. Before WASD Engine installs it again, the user accepts Epic\'s license for it in Settings › General, under Game engines.')
    }
    const checkBuild = (engine: UnrealEngine): void => {
      if (engine.own?.release !== version) {
        throw new WrongBuildError(`The downloaded build of Unreal Engine is version ${engine.own?.release}, not ${version}.`)
      }
      if (engine.build !== artifact.build) throw new WrongBuildError('The unpacked Unreal Engine does not match the build in its manifest.')
    }
    if (hasBuild) checkBuild(await this.read(folder))
    const targets = hasBuild ? [] : listedTargets(artifact)
    const parts = hasBuild ? [] : [...artifact.parts, ...targets.flatMap(([, target]) => target.parts)]
    const unpackedBytes = hasBuild ? 0 : targets.reduce((sum, [, target]) => sum + target.bytes, artifact.bytes)
    await this.unpackDownloads([...parts, artifact.plugin], unpackedBytes, progress, signal, async (archive, staging) => {
      await mkdir(join(staging, pluginFolder), { recursive: true })
      await unpack(archive(artifact.plugin), join(staging, pluginFolder), signal)
      const windows = this.options.own.key === 'win32-x64'
      const modules = ['WasdEngine', 'WasdEngineStart', 'WasdMetaHumanSignIn']
      await checkBinaries(join(staging, pluginFolder), [
        PLUGIN_FILE, ...modules.map(name => windows ? `Binaries/Win64/UnrealEditor-${name}.dll` : `Binaries/Mac/libUnrealEditor-${name}.dylib`),
      ])
      if (!hasBuild) {
        await unpackAll(unpack, parts.map(archive), staging, signal)
        const unpacked = await this.read(staging)
        checkBuild(unpacked)
        if (windows) {
          await checkBinaries(join(staging, 'Engine/Binaries/Win64'), [
            'UnrealEditor-Cmd.exe', 'UnrealGame.exe', 'UnrealGame-Win64-Shipping.exe',
          ])
        }
        await checkCreatorData(unpacked, artifact.creatorDataSha256, signal)
        for (const [platform, { id }] of targets) await checkTarget(staging, platform, artifact.build, id)
      }
      signal.throwIfAborted()
      await withFileLock(folder, async () => {
        if (!hasBuild && !await exists(join(folder, RUNTIME_FILE), 'file')) {
          await removeUnneeded(folder)
          await renameHeld(download, staging, folder, signal)
        } else {
          // The build that was there, or that another Host installed meanwhile, stays; the plugin of this source joins it.
          checkBuild(await this.read(folder))
          await removeUnneeded(join(folder, pluginFolder))
          await renameHeld(download, join(staging, pluginFolder), join(folder, pluginFolder), signal)
        }
      }, { signal, waitMs: MOVE_LOCK_WAIT_MS })
    })
    // Another copy of the app may run the plugin of its version, which each run marks as used.
    for (const { name } of await listFolder(folder)) {
      const other = join(folder, name)
      if (name.startsWith(PLUGIN_FOLDER) && name !== pluginFolder && await isUnused(other)) await removeUnneeded(other)
    }
    // Installations that run meanwhile unpack names of their own for these downloads. A newer build stays for another copy
    // of the app, and an older one until no copy of the app used it for a day, since each run marks its build as used.
    await removeOldDownloads(download, root, async name => name.startsWith('.part-')
      || (!name.startsWith('.') && isOlderVersion(name, version) && await isUnused(join(root, name))))
  }

  /**
   * Tell why the installed build cannot package games for another system, even after a download.
   * @param platform - the system.
   * @param signal - cancellation.
   * @returns the reason, or undefined when the build can, perhaps after {@link installTarget} downloads its add-on, and
   *   when only that can tell, such as without a connection.
   */
  async targetUnavailable(platform: GameExportPlatform, signal: AbortSignal): Promise<string | undefined> {
    const found = await this.findTarget(platform, signal)
    return found.state === 'unavailable' ? found.reason : undefined
  }

  /**
   * Name the systems whose add-ons the installed build lacks and a download brings, such as for a build that an earlier
   * version of WASD Engine installed. It reads the manifest only when the build lacks one.
   * @param signal - cancellation.
   * @returns the systems; none for the build of a source checkout, and without a connection.
   */
  async missingTargets(signal: AbortSignal): Promise<GameExportPlatform[]> {
    const { platform: computer, root, version } = this.options
    const missing: GameExportPlatform[] = []
    for (const { platform, name } of Object.values(GAME_TARGETS)) {
      // Only a Mac packages games for Macs.
      if (platform === 'macos' || name === computer.name || await exists(join(root, version, targetFile(platform)), 'file')) continue
      if ((await this.findTarget(platform, signal)).state === 'downloadable') missing.push(platform)
    }
    return missing
  }

  /**
   * Download and install the add-on with which the installed build packages games for another system, unless this version's
   * add-on is there. Its files join those of the build one by one, and the file that describes it comes last, so an
   * installation that was cut off starts again.
   * @param platform - the system.
   * @param signal - cancellation.
   * @returns the add-on.
   * @throws {UnrealError} `UNREAL_UNAVAILABLE` without the build, when there is no add-on for the system, when the disk
   *   lacks space, and when a download, the manifest's among them, or an archive fails.
   */
  async installTarget(platform: GameExportPlatform, signal: AbortSignal): Promise<OwnTarget> {
    const { root, download, unpack } = this.options
    const found = await this.findTarget(platform, signal)
    if (found.state === 'unavailable' || found.state === 'unknown') throw unavailable(found.reason)
    if (found.state === 'installed') return found.target
    const { folder, build, entry } = found
    const target = await this.unpackDownloads(entry.parts, entry.bytes, () => {}, signal, async (archive, staging) => {
      await mkdir(staging)
      await unpackAll(unpack, entry.parts.map(archive), staging, signal)
      const staged = await checkTarget(staging, platform, build, entry.id)
      signal.throwIfAborted()
      return await withFileLock(folder, async () => {
        const current = await readOwnTarget(folder, platform, build)
        // Another Host may have installed it meanwhile.
        if (current?.id === entry.id) return current
        await removeUnneeded(join(folder, targetFile(platform)))
        for (const file of current?.files ?? []) await removeUnneeded(join(folder, ...file.split('/')))
        for (const file of [...staged.files, targetFile(platform)]) {
          const place = join(folder, ...file.split('/'))
          await mkdir(dirname(place), { recursive: true })
          await renameHeld(download, join(staging, ...file.split('/')), place, signal)
        }
        return staged
      }, { signal, waitMs: MOVE_LOCK_WAIT_MS })
    })
    for (const { sha256 } of entry.parts) await removeUnneeded(downloaded(root, sha256))
    return target
  }

  /** Look for the add-on for a system: in the build's folder, and then in the manifest. */
  private async findTarget(platform: GameExportPlatform, signal: AbortSignal): Promise<TargetFound> {
    const { local, root, version } = this.options
    const { title } = GAME_TARGETS[platform]
    const checkout = local !== undefined && await exists(join(local, RUNTIME_FILE), 'file')
    const folder = checkout ? local : join(root, version)
    if (!await exists(join(folder, RUNTIME_FILE), 'file')) return { state: 'unavailable', reason: 'Unreal Engine is not installed.' }
    const { build } = await this.read(folder)
    const target = await readOwnTarget(folder, platform, build)
    if (checkout) {
      return target === undefined
        ? { state: 'unavailable', reason: `The Unreal Engine build in ${folder} has no add-on that packages games for ${title}; wasdengine/unreal/BUILD.md says how to make one.` }
        : { state: 'installed', target }
    }
    let entry: Artifact['targets'][string] | undefined
    try {
      entry = (await this.load(signal)).targets[platform]
    } catch (error) {
      signal.throwIfAborted()
      // Without a connection, an add-on that another version of WASD Engine installed for the same build will do.
      if (target !== undefined) return { state: 'installed', target }
      return { state: 'unknown', reason: `WASD Engine could not look for what packages games for ${title}: ${(error as Error).message}` }
    }
    if (target !== undefined && (entry === undefined || entry.id === target.id)) return { state: 'installed', target }
    if (entry === undefined) return { state: 'unavailable', reason: `WASD Engine's own build of Unreal Engine cannot package games for ${title} on this computer yet.` }
    return { state: 'downloadable', folder, build, entry }
  }

  /**
   * Download files, and hand them over with the path of a folder that is not there yet, which `use` makes to unpack them
   * into. Afterwards that folder goes, and the finished downloads stay for the next attempt under names that Hosts share.
   * @param files - the downloads.
   * @param unpackedBytes - bytes of what they unpack to.
   * @param progress - told how it goes.
   * @param signal - cancellation.
   * @param use - unpacks the archives, whose paths it asks for, and moves what they held to its place.
   * @returns what `use` returned.
   */
  private async unpackDownloads<T>(
    files: readonly DownloadEntry[], unpackedBytes: number, progress: (progress: OwnBuildProgress) => void, signal: AbortSignal,
    use: (archive: (file: DownloadEntry) => string, staging: string) => Promise<T>,
  ): Promise<T> {
    const { root } = this.options
    // The installation's own names of its downloads, and the folder that it unpacks them into.
    const held = join(root, `.download-${ownName()}`)
    const heldFile = (file: DownloadEntry): string => join(held, file.sha256)
    const staging = join(root, `.staging-${ownName()}`)
    // What an installation that was cut off left, such as when the app ended while it unpacked, takes no space from this one.
    await removeCutOff(root)
    await mkdir(held)
    try {
      const missing: DownloadEntry[] = []
      for (const file of files) {
        if (!await hold(downloaded(root, file.sha256), heldFile(file), file.bytes)) missing.push(file)
      }
      const total = missing.reduce((sum, file) => sum + file.bytes, 0)
      await this.checkSpace(total + unpackedBytes, signal)
      let done = 0
      progress({ phase: 'downloading', receivedBytes: 0, totalBytes: total })
      for (const file of missing) {
        await this.fetch(file, heldFile(file), (bytes) => { progress({ phase: 'downloading', receivedBytes: done + bytes, totalBytes: total }) }, signal)
        done += file.bytes
      }
      progress({ phase: 'extracting' })
      return await use(heldFile, staging)
    } finally {
      await removeUnneeded(staging)
      await removeUnneeded(held)
    }
  }

  /** Read the manifest once, and the artifact of this computer from it. */
  private async load(signal: AbortSignal): Promise<Artifact> {
    const { manifestUrl, manifestSha256, version, own, download } = this.options
    this.manifest ??= (async () => {
      const value = await downloadManifest(download, {
        what: 'the manifest of Unreal Engine', url: manifestUrl, sha256: manifestSha256, failed: unavailable, damaged: wrongFile,
      }, signal)
      const parsed = Manifest.safeParse(value)
      if (!parsed.success) throw unavailable(`The manifest of Unreal Engine at ${manifestUrl} is damaged: ${z.prettifyError(parsed.error)}`)
      return parsed.data
    })()
    try {
      const manifest = await this.manifest
      const artifact = manifest.artifacts[own.key]
      if (manifest.version !== version) throw unavailable(`The manifest of Unreal Engine at ${manifestUrl} lists version ${manifest.version}, not ${version}.`)
      this.artifact = artifact ?? null
      if (artifact === undefined) throw unavailable(`WASD Engine's build of Unreal Engine ${version} is not made for this computer yet.`)
      return artifact
    } catch (error) {
      // The next attempt reads the manifest again, such as once the network is back.
      this.manifest = undefined
      throw error
    }
  }

  /** Download one file under the name of its content, and under `held`, the installation's own name for it. */
  private async fetch(file: DownloadEntry, held: string, received: (bytes: number) => void, signal: AbortSignal): Promise<void> {
    const { root, download } = this.options
    const partial = join(root, `.download-${ownName()}`)
    const request: CheckedRequest & { readonly bytes: number } = {
      what: 'Unreal Engine', url: file.url, sha256: file.sha256, bytes: file.bytes, failed: unavailable, damaged: wrongFile,
    }
    try {
      await downloadFile(download, request, partial, signal, received)
      await link(partial, held)
      await renameHeld(download, partial, downloaded(root, file.sha256), signal)
    } finally {
      await removeUnneeded(partial)
    }
  }

  private async checkSpace(needed: number, signal: AbortSignal): Promise<void> {
    const { root, freeBytes: free } = this.options
    const have = await free(root, signal)
    if (have >= needed + SPARE_BYTES) return
    throw unavailable(`Installing Unreal Engine needs ${gigabytes(needed + SPARE_BYTES)} GB free on the disk of ${root}, which has ${gigabytes(have)} GB free. `
      + 'Free up space, then try again.')
  }

  /** Read the description of a build's folder. */
  private async read(folder: string): Promise<UnrealEngine> {
    const path = join(folder, RUNTIME_FILE)
    const parsed = Runtime.safeParse(parseJson(await readFile(path, 'utf8')))
    const { platform, own } = this.options
    if (!parsed.success || `${parsed.data.platform}-${parsed.data.arch}` !== own.key) {
      throw unavailable(`${path} does not describe a build of Unreal Engine for this computer. Delete ${folder}, and WASD Engine installs the build again.`)
    }
    const { version, unreal, build, plugins, runtimePlugins, gamePlugins, shaderPlugins } = parsed.data
    const standIn = (name: string): string => join(folder, 'XcodeStandIn', `${name}.app`, 'Contents', 'Developer')
    return {
      platform,
      root: folder,
      version: unreal,
      build,
      own: {
        release: version,
        plugins: new Set(plugins),
        runtimePlugins: new Set(runtimePlugins),
        gamePlugins: new Set(gamePlugins),
        shaderPlugins,
        ...own.key === 'darwin-arm64' ? { developerDirs: { Libraries: standIn('Libraries'), Source: standIn('Source') } } : {},
      },
    }
  }
}

/** A name of an installation's own for a download or a folder, which tells the process that installs. */
function ownName(): string {
  return `pid${process.pid}-${randomUUID()}`
}

/** Delete the downloads and the folders of installations whose process ended before they did. */
async function removeCutOff(root: string): Promise<void> {
  for (const { name } of await listFolder(root)) {
    const pid = /^\.(?:download|staging)-pid(\d+)-/u.exec(name)?.[1]
    if (pid !== undefined && !isRunning(Number(pid))) await removeUnneeded(join(root, name))
  }
}

/** Whether a process runs with this id, also one of another user. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !isNodeErrno(error, 'ESRCH')
  }
}

/** The error of a build that cannot be installed now. */
function unavailable(message: string, options?: ErrorOptions): UnrealError {
  return new UnrealError(message, UNREAL_ERROR.unavailable, options)
}

/** The error of a manifest or a download that differs from its pin. */
function wrongFile(message: string, options?: ErrorOptions): UnrealError {
  return new WrongBuildError(message, options)
}
