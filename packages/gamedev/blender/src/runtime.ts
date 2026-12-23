/**
 * WASD Engine's bpy runtime, a Python with the bpy module, which the Host plugin downloads on the computers its release
 * has a build for, so that the tools need neither uv nor an installed Blender. The download runs once at a time: it
 * starts when the app sets up its tools, or when an agent's first call needs it, and every call waits for it. What
 * arrived of a download that broke off stays in `<dataRoot>/downloads`, and the next one goes on from there; once the
 * release has another file than the pinned one, only the user's Try again and the next start download it again. The
 * server finds the installed runtime with `findOwnBpy`. Copies of the app share the data folder, so each one marks the
 * runtime of its version as used while it runs ({@link keepRuntimeUsed}), and an installation deletes only the older
 * runtimes that no Host used within a day.
 */
import { join } from 'node:path'
import { installedRuntimeDirectory, installRuntimeArchive } from '@deepseek-ai/dsh-app-mcp'
import {
  downloadKept, downloadManifest, isDownloadUrl, isOlderVersion, isUnused, keepMarkedUsed, removeAbandonedParts, removeOldDownloads,
  removeUnneeded, WRONG_FILE_ADVICE, type DownloadHost,
} from '@deepseek-ai/dsh-game-mcp/kit'
import { Installation, type InstallationProgress } from '@deepseek-ai/dsh-game-tool-setup/installation'
import { z } from 'zod'
import { BlenderSetupError, bpyRuntimeKind, findBlender, findOwnBpy, findUv, installFailure, type BlenderSetupHost } from './environment.ts'
import type { BlenderServerOptions } from './types.ts'

/** Which bpy runtime the plugin downloads, and where it goes. */
export interface BpyRuntimeSettings extends Pick<BlenderServerOptions, 'dataRoot' | 'backend' | 'bpyVersion' | 'runtimeVersion'> {
  /** Release manifest of the runtime. */
  readonly runtimeManifestUrl: string
  /** SHA-256 that the manifest must have; empty accepts any manifest. */
  readonly runtimeManifestSha256: string
  /** The `<platform>-<arch>` names of the computers that the release has a build for. */
  readonly runtimePlatforms: readonly string[]
}

/** Effects of the runtime's installation, which tests replace. */
export interface BpyRuntimeHosts {
  readonly setup: BlenderSetupHost
  readonly downloads: DownloadHost
}

/** The manifest of a runtime's release, as `wasdengine/blender/runtime.py` writes it. */
const RuntimeManifest = z.object({
  format: z.literal(1),
  version: z.string(),
  bpy: z.string(),
  artifacts: z.record(z.string(), z.object({
    url: z.string(),
    bytes: z.int().positive(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  })),
})

/** The error of a runtime that could not be downloaded or installed. */
function installError(message: string, options?: ErrorOptions): BlenderSetupError {
  return Object.assign(new BlenderSetupError('BPY_INSTALL_FAILED', message), options)
}

/** The error of a runtime or manifest whose server has another file than the pinned one. */
class WrongRuntimeError extends BlenderSetupError {
  /** @param message - how the server's file differs from the pin. */
  constructor(message: string) {
    super('BPY_INSTALL_FAILED', `${message} ${WRONG_FILE_ADVICE}`)
  }
}

/** How a download of the runtime reports its failures. */
const FAILURES = {
  failed: installError,
  damaged: (message: string, options?: ErrorOptions): Error => Object.assign(new WrongRuntimeError(message), options),
}

/**
 * Mark the downloaded runtime of this configuration as used, now and every hour until the signal aborts, so that an
 * installation of another copy of the app that shares the data folder keeps it while this Host may run tools on it.
 * @param settings - which runtime, and where it goes.
 * @param platform - this computer's operating system, which selects the path syntax.
 * @param signal - ends the marks.
 * @returns once the first mark is set.
 */
export async function keepRuntimeUsed(
  settings: Pick<BpyRuntimeSettings, 'dataRoot' | 'runtimeVersion'>, platform: NodeJS.Platform, signal: AbortSignal,
): Promise<void> {
  const directory = installedRuntimeDirectory(settings.dataRoot, settings.runtimeVersion, platform)
  await keepMarkedUsed(() => directory, signal)
}

/** Read the release's archive for this computer from its manifest. */
async function releaseArchive(
  settings: BpyRuntimeSettings, downloads: DownloadHost, platform: string, signal: AbortSignal,
): Promise<{ readonly url: string; readonly bytes: number; readonly sha256: string }> {
  const { runtimeManifestUrl: url, runtimeVersion, bpyVersion } = settings
  const request = { what: 'the manifest of the Blender runtime', url, sha256: settings.runtimeManifestSha256, ...FAILURES }
  const parsed = RuntimeManifest.safeParse(await downloadManifest(downloads, request, signal))
  if (!parsed.success) throw installError(`The manifest of the Blender runtime ${url} is not a format 1 manifest: ${z.prettifyError(parsed.error)}`)
  const { version, bpy, artifacts } = parsed.data
  if (version !== runtimeVersion || bpy !== bpyVersion) {
    throw installError(`The manifest of the Blender runtime ${url} describes ${version} with bpy ${bpy}, not ${runtimeVersion} with bpy ${bpyVersion}.`)
  }
  const artifact = artifacts[platform]
  if (artifact === undefined) throw installError(`The Blender runtime ${version} has no build for ${platform}.`)
  const archive = new URL(artifact.url, url).href
  if (!isDownloadUrl(archive)) throw installError(`The manifest of the Blender runtime names the archive ${archive}, which is not an https URL.`)
  return { ...artifact, url: archive }
}

/** Download and install the runtime, then delete what it replaces. */
async function installRuntime(
  settings: BpyRuntimeSettings, hosts: BpyRuntimeHosts, platform: string, progress: InstallationProgress, signal: AbortSignal,
): Promise<void> {
  const { dataRoot, runtimeVersion } = settings
  const { setup, downloads } = hosts
  const folder = join(dataRoot, 'downloads')
  await setup.makeDirectory(folder)
  const release = await releaseArchive(settings, downloads, platform, signal)
  const archive = join(folder, `${release.sha256}.tar.gz`)
  await downloadKept(downloads, { what: 'the Blender runtime', ...release, ...FAILURES }, archive, signal, (received) => {
    progress.downloading(received, release.bytes)
  })
  progress.installing()
  await installRuntimeArchive(archive, bpyRuntimeKind(runtimeVersion), dataRoot, setup, signal, {
    invalid: (file, reason) => installError(`The Blender runtime in ${file} cannot be installed: ${reason}`),
    moveFailed: (directory, cause) => installFailure(directory, 'Blender runtime', cause),
  })
  await removeUnneeded(archive)
  await removeAbandonedParts(folder, () => false)
  // A newer runtime stays, which another copy of the app may use, and so do an older one and a `.partial-` or `.stale-`
  // folder that a Host used within a day, which another Host may still be unpacking into or moving aside.
  const runtimes = join(dataRoot, 'runtime')
  await removeOldDownloads(downloads, runtimes, async name => name !== runtimeVersion
    && (isOlderVersion(name, runtimeVersion) || /\.(?:partial|stale)-/u.test(name))
    && await isUnused(join(runtimes, name)))
}

/**
 * The bpy runtime of this configuration on this computer, and its installation. It is `unsupported`, so that calls use
 * uv or an installed Blender, for the `app` backend, for another bpy version than the runtime's, and on a computer that
 * the release has no build for.
 * @param settings - which runtime, and where it goes.
 * @param bundledRoot - the package's `runtime` folder, from `shippedRuntimeRoot`, whose runtime needs no download.
 * @param hosts - file-system, process, and network effects.
 * @returns the installation, which the caller disposes.
 */
export function bpyRuntime(settings: BpyRuntimeSettings, bundledRoot: string, hosts: BpyRuntimeHosts): Installation {
  const { setup } = hosts
  const platform = `${setup.platform}-${setup.arch}`
  const offered = settings.backend !== 'app' && settings.runtimePlatforms.includes(platform)
    && settings.runtimeVersion.startsWith(`${settings.bpyVersion}-`)
  return new Installation({
    async look() {
      if (!offered) return 'unsupported'
      return await findOwnBpy(settings, bundledRoot, setup) === undefined ? 'missing' : 'ready'
    },
    async install(progress, signal) { await installRuntime(settings, hosts, platform, progress, signal) },
    isWrongFile: error => error instanceof WrongRuntimeError,
  })
}

/**
 * Wait until the server can run Blender for a tool call: until the runtime is installed, or until its installation
 * failed while uv or an installed Blender can run the tools instead.
 * @param runtime - the runtime's installation, which this starts when it is missing, unless its server had a wrong file.
 * @param options - the backend and the paths of uv and Blender.
 * @param setup - environment and file checks.
 * @param signal - the call's cancellation.
 * @returns once the server can run the call.
 * @throws {BlenderSetupError} `BPY_INSTALL_FAILED` with the failure when nothing else can run the tools.
 */
export async function waitForBlender(
  runtime: Installation, options: Pick<BlenderServerOptions, 'backend' | 'uvPath' | 'blenderPath'>, setup: BlenderSetupHost, signal: AbortSignal,
): Promise<void> {
  const view = await runtime.install(signal)
  if (view.state !== 'failed') return
  if (await findUv(options, setup) !== undefined) return
  if (options.backend === 'auto' && await findBlender(options, setup) !== undefined) return
  throw new BlenderSetupError('BPY_INSTALL_FAILED', view.wrongFile === true
    ? `Blender is not installed. ${view.message}`
    : `Blender is not installed yet. ${view.message} Call the tool again to go on with the download, which keeps what arrived.`)
}
