/**
 * How far WASD Engine's own build of Unreal Engine is on this computer, the only Unreal Engine that it runs. The build,
 * which includes MetaHuman Creator, downloads once the user accepted Epic's license for it, and stays in WASD Engine's data
 * folder; a newer WASD Engine downloads only its own plugin for a build that is there. An engine that the user installed from
 * Epic Games is neither looked for nor used.
 * @module @deepseek-ai/dsh-unreal/src/installation
 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { UnrealExportNotice } from '@deepseek-ai/dsh-game-engines/types'
import { markUsed } from '@deepseek-ai/dsh-game-mcp/kit'
import type { GameExportPlatform } from '@deepseek-ai/dsh-godot'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { untilAborted } from './command.ts'
import type { UnrealEngine } from './engine.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { parseJson } from './files.ts'
import { EPIC_TERMS, pluginSourceDigits, WrongBuildError, type OwnBuildInstaller, type OwnBuildProgress } from './own-build.ts'
import type { OwnTarget } from './targets.ts'

/** An Unreal Engine that is ready to run games and the editor. */
export interface ReadyUnreal {
  /** The engine. */
  readonly engine: UnrealEngine
  /** The `.uplugin` file of WASD Engine's plugin, compiled for this build of the engine. */
  readonly plugin: string
}

/**
 * A download failed, or the look at the installation, such as on a full disk. With `wrongFile`, the build's server has
 * another file than the pinned one, which only an installation that the user asks for and the next start of the app
 * download again.
 */
interface FailedUnreal {
  readonly state: 'failed'
  readonly message: string
  readonly wrongFile?: true
}

/** What a look at the installation finds. */
type Found =
  /**
   * WASD Engine has no build of Unreal Engine for this computer, or with `off` its settings turn off the download of what is
   * missing of the build.
   */
  | { readonly state: 'unsupported'; readonly off?: true }
  /**
   * The user must accept Epic's license, {@link EPIC_TERMS}, before WASD Engine uses the build, and in this run of the
   * Host before WASD Engine downloads one; `bytes` is the download's size once WASD Engine read the manifest, and
   * `installed` says that the build is there and lacks nothing, or only WASD Engine's plugin.
   */
  | { readonly state: 'missing'; readonly needs: 'agreement'; readonly bytes?: number; readonly installed?: true }
  /**
   * The user accepted Epic's license in this run of the Host, or earlier for a build that lacks only WASD Engine's plugin,
   * as `pluginOnly` says, and what is missing is not downloaded yet.
   */
  | { readonly state: 'downloadable'; readonly pluginOnly?: true }
  | { readonly state: 'ready' } & ReadyUnreal
  | FailedUnreal

/** How far Unreal Engine is usable: what the last look found, or how the download goes that WASD Engine runs. */
export type UnrealStatus = Found | { readonly state: 'installing' } & OwnBuildProgress

/** What a download brings: the build with everything, or only WASD Engine's plugin for a build that is there. */
type Piece = 'build' | 'plugin'

/** What an installation needs from its plugin. */
export interface InstallationOptions {
  /** The folder that holds the record of the user's acceptance. */
  readonly dataRoot: string
  /** The absolute folder of the source of WASD Engine's plugin, whose content names the compiled plugin that belongs to it. */
  readonly pluginSource: string
  /**
   * Milliseconds from a failed read of the build's manifest to the next read, and between two looks for a missing build while
   * somebody follows the view.
   */
  readonly checkIntervalMs: number
  /** Whether the user builds games with Unreal, so that WASD Engine completes a build that lacks add-ons. */
  readonly wanted: () => boolean
  /** WASD Engine's own build, where this kind of computer has one; undefined elsewhere. */
  readonly ownBuild: OwnBuildSource | undefined
}

/** What the installation uses of WASD Engine's own build. */
export type OwnBuildSource = Pick<OwnBuildInstaller, 'find' | 'readManifest' | 'install' | 'targetUnavailable' | 'missingTargets' | 'installTarget'>

/** Why Unreal cannot run on a computer that no build is made for. */
const NO_BUILD = 'WASD Engine has no build of Unreal Engine for this computer. Its builds run on Macs with Apple silicon and macOS 14 or later, and on '
  + 'Windows PCs with an Intel or AMD processor.'

/** Why Unreal cannot run where the settings turn downloads off. */
const DOWNLOADS_OFF = 'WASD Engine\'s settings turn off the download of its build of Unreal Engine: ownBuildManifestUrl is empty. The build, or the plugin of this '
  + 'version of WASD Engine for it, is not installed.'

/** Why Unreal cannot run during each phase of a download. */
const INSTALLING = {
  downloading: 'WASD Engine is still downloading Unreal Engine; try again in a few minutes.',
  extracting: 'WASD Engine is still unpacking Unreal Engine; try again in a minute.',
} as const satisfies Record<OwnBuildProgress['phase'], string>

/** What follows the failure of a download of the plugin alone, for which every game waits. */
const PLUGIN_ADVICE = ' WASD Engine\'s build of Unreal Engine runs no games until this download of its plugin succeeds.'

/** The file in the data folder that records the user's acceptance of Epic's license. */
const AGREEMENT_FILE = 'agreement.json'

/**
 * The notice about exported games that the user accepts together with Epic's license. The window shows it from the texts of
 * game-engines, and names the one that it showed.
 */
export const EXPORT_NOTICE: UnrealExportNotice = 'unreal-exports-v1'
const Agreement = z.object({ version: z.literal(EPIC_TERMS.version), exportNotice: z.literal(EXPORT_NOTICE), acceptedAt: z.iso.datetime() })

/** The installation of Unreal Engine as this computer has it. */
export class UnrealInstallation {
  private readonly watchers = new Set<() => void>()
  /** Ends the downloads when the plugin stops. */
  private readonly lifetime = new AbortController()
  /** What the last look found. */
  private found: Found = { state: 'missing', needs: 'agreement' }
  /** How many looks began. */
  private looks = 0
  /** Which look, counted from 1, {@link found} is from: one that began before it and ends after it does not count. */
  private foundBy = 0
  /** The download that runs: how it goes, and its end, which never rejects. */
  private download: { progress: OwnBuildProgress; readonly ended: Promise<void> } | undefined
  /** Why the last download failed, and what it was to bring, until the next one starts: the same one would fail again. */
  private failure: { readonly status: FailedUnreal; readonly piece: Piece } | undefined
  /** The status that the watchers know, as JSON. */
  private told = JSON.stringify(this.latest())
  /**
   * Whether the user accepted the current version of Epic's license in this run of the Host, which alone lets WASD Engine
   * download its own build: an agent could write the record in the data folder too.
   */
  private pressed = false
  /** Whether the user accepted the current version of Epic's license, once a look read the record that they did. */
  private agreed = false
  /** Whether a look for the size of the build's download runs or succeeded. */
  private sized = false
  /** When a look for the size of the build's download last failed, in milliseconds since 1970. */
  private unsized = Number.NEGATIVE_INFINITY
  /** The 16 digits that name the plugin's source, once asked for; a failed read leaves them for the next look. */
  private digits: Promise<string> | undefined
  /** The downloads that run of what the build packages games for other systems with. */
  private readonly targets = new Map<GameExportPlatform, Promise<OwnTarget>>()
  /** The download of the add-ons that an installed build lacks, which starts once in a run of the Host. */
  private completing: Promise<void> | undefined
  /** What {@link follow} runs, until it ends; none of it rejects. */
  private readonly following = new Set<Promise<void>>()

  /** @param options - the build, the folders, and the interval. */
  constructor(private readonly options: InstallationOptions) {}

  /**
   * The status without a new look.
   * @returns what the last look found, with the download that runs or failed since.
   */
  latest(): UnrealStatus {
    const { found, download, failure } = this
    // A build that is in place runs games, also while this Host's download of it still ends or another Host installed it.
    if (found.state === 'ready') return found
    if (download !== undefined) return { state: 'installing', ...download.progress }
    // A look that failed says why itself.
    return found.state === 'failed' ? found : failure?.status ?? found
  }

  /**
   * Look at the installation. The first view that asks for the user's acceptance reads the size of the download.
   * @returns how far Unreal is usable now.
   */
  async view(): Promise<UnrealStatus> {
    await this.look()
    this.tell()
    const { found } = this
    if (found.state === 'missing' && found.bytes === undefined) this.sizeDownload()
    this.completeBuild()
    return this.latest()
  }

  /**
   * Look for the engine that games are made with, without a wait for one that is still to install.
   * @returns the engine, or undefined while none is ready.
   */
  async engine(): Promise<UnrealEngine | undefined> {
    await this.look()
    return this.found.state === 'ready' ? this.found.engine : undefined
  }

  /**
   * Download what is missing of the build that the user accepted, or join the download that runs, and wait until it
   * settles. A build whose license the user has yet to accept stays `missing`. A download that failed starts again, but one
   * whose server had another file than the pinned one only at the user's wish.
   * @param signal - ends this wait; the download goes on.
   * @param again - whether the user asks for this installation.
   * @returns the status once the download settled.
   */
  async install(signal: AbortSignal, again: boolean = false): Promise<UnrealStatus> {
    await this.look()
    const { found, failure } = this
    if (found.state === 'downloadable' && (again || failure?.status.wrongFile !== true)) this.startDownload(found.pluginOnly === true ? 'plugin' : 'build')
    this.tell()
    signal.throwIfAborted()
    while (this.download !== undefined && this.found.state !== 'ready') await untilAborted(this.download.ended, signal)
    this.completeBuild()
    return this.latest()
  }

  /**
   * Record the user's acceptance of Epic's license for the build and of the notice about exported games, and download the
   * build. That requires the user to press the button in this run of the Host. No agent can do this.
   * @param version - the version of the license that the user read.
   * @param notice - the notice about exported games that the user read with it; undefined from a window that names none.
   * @param signal - ends this wait; the download goes on.
   * @returns the status once the download settled.
   * @throws {UnrealError} `UNREAL_ARGUMENT` for another version than {@link EPIC_TERMS} and another notice than
   *   {@link EXPORT_NOTICE}, and `UNREAL_UNAVAILABLE` on a computer for which WASD Engine makes no build.
   */
  async accept(version: string, notice: string | undefined, signal: AbortSignal): Promise<UnrealStatus> {
    const { ownBuild, dataRoot } = this.options
    if (ownBuild === undefined) throw new UnrealError(NO_BUILD, UNREAL_ERROR.unavailable)
    if (version !== EPIC_TERMS.version) {
      throw new UnrealError(`WASD Engine asks to accept the version of Epic's license of ${EPIC_TERMS.version}, not ${version}. Read it again.`, UNREAL_ERROR.argument)
    }
    if (notice !== EXPORT_NOTICE) {
      throw new UnrealError('WASD Engine\'s notice about exported games changed since this page opened. Reload the page and read it again.', UNREAL_ERROR.argument)
    }
    const record = { version, exportNotice: notice, acceptedAt: new Date().toISOString() }
    await writeFileAtomic(join(dataRoot, AGREEMENT_FILE), `${JSON.stringify(record)}\n`, { mode: 0o644 })
    this.pressed = true
    return await this.install(signal, true)
  }

  /**
   * The engine and the plugin for a run. What is missing of a build that the user accepted downloads first, and the
   * plugin's and the build's folders are marked as used, which keeps other Hosts from deleting them for a day.
   * @param signal - ends this wait; the download goes on.
   * @returns both.
   * @throws {UnrealError} `UNREAL_UNAVAILABLE` whose message says what is missing.
   */
  async require(signal: AbortSignal): Promise<ReadyUnreal> {
    const status = await this.install(signal)
    if (status.state !== 'ready') throw new UnrealError(statusMessage(status), UNREAL_ERROR.unavailable)
    // Another copy of the app deletes the plugin of another version, and an older build, once no copy used it for a day.
    await markUsed(dirname(status.plugin))
    await markUsed(status.engine.root)
    return status
  }

  /**
   * Tell why the build, which is ready, cannot package games for another system than the computer's, even after a download.
   * @param platform - the system.
   * @param signal - ends this wait; what the build reads for the answer, such as its manifest, serves other calls too.
   * @returns the reason, or undefined when the build can.
   */
  async targetUnavailable(platform: GameExportPlatform, signal: AbortSignal): Promise<string | undefined> {
    const { ownBuild } = this.options
    return ownBuild === undefined ? NO_BUILD : await untilAborted(ownBuild.targetUnavailable(platform, this.lifetime.signal), signal)
  }

  /**
   * Get what the build, which is ready, packages games for another system with. It downloads when the build lacks it, and
   * calls for the same system share a download.
   * @param platform - the system.
   * @param signal - ends this wait; the download goes on.
   * @returns the add-on.
   * @throws {UnrealError} `UNREAL_UNAVAILABLE` when there is none for the system, or the download failed.
   */
  async requireTarget(platform: GameExportPlatform, signal: AbortSignal): Promise<OwnTarget> {
    const { ownBuild } = this.options
    if (ownBuild === undefined) throw new UnrealError(NO_BUILD, UNREAL_ERROR.unavailable)
    let installing = this.targets.get(platform)
    if (installing === undefined) {
      installing = ownBuild.installTarget(platform, this.lifetime.signal).finally(() => { this.targets.delete(platform) })
      this.targets.set(platform, installing)
    }
    return await untilAborted(installing, signal)
  }

  /**
   * Observe changes of the status.
   * @param listener - called after each change.
   * @returns the unsubscriber.
   */
  watch(listener: () => void): () => void {
    this.watchers.add(listener)
    return () => { this.watchers.delete(listener) }
  }

  /**
   * Look again and again for a build that is missing while the user builds games with Unreal, since another copy of WASD
   * Engine with the same data folder may install it. The watchers hear once it is there.
   * @param signal - ends the looks, once nobody follows the view any more.
   */
  follow(signal: AbortSignal): void {
    const following: Promise<void> = this.lookAgain(AbortSignal.any([signal, this.lifetime.signal])).catch((_ended: unknown) => {
      // The signal ends the wait for the next look. A look fails only through a watcher that threw.
    }).finally(() => { this.following.delete(following) })
    this.following.add(following)
  }

  /**
   * End the downloads, and tell the watchers of no change that follows.
   * @returns once the downloads deleted what they left, which an app that quits at once would keep.
   */
  async dispose(): Promise<void> {
    this.watchers.clear()
    this.lifetime.abort(new Error('The Unreal plugin stopped.'))
    await Promise.allSettled([this.download?.ended, this.completing, ...this.targets.values(), ...this.following])
  }

  /** Tell the watchers when the status is another one than they know. */
  private tell(): void {
    const status = JSON.stringify(this.latest())
    if (status === this.told) return
    this.told = status
    for (const watcher of [...this.watchers]) watcher()
  }

  private async lookAgain(signal: AbortSignal): Promise<void> {
    const { checkIntervalMs, wanted } = this.options
    for (;;) {
      await delay(checkIntervalMs, undefined, { signal })
      if (this.found.state === 'ready' || !wanted()) continue
      await this.look()
      this.tell()
    }
  }

  /**
   * Look at the installation, and keep what is there unless a look that began later ended first. Why the last download
   * failed stays while a look finds the same one to do, or cannot look; once it finds another, such as the plugin alone after
   * another Host installed the build, or none, the failure goes.
   */
  private async look(): Promise<void> {
    this.looks += 1
    const turn = this.looks
    const found = await this.find()
    if (turn < this.foundBy) return
    this.foundBy = turn
    this.found = found
    if (found.state !== 'failed' && this.failure?.piece !== pieceOf(found)) this.failure = undefined
  }

  /** Look for the build; what keeps WASD Engine from looking, such as a damaged build, is a status too. */
  private async find(): Promise<Found> {
    const { ownBuild } = this.options
    if (ownBuild === undefined) return { state: 'unsupported' }
    try {
      return await this.findBuild(ownBuild)
    } catch (error) {
      return { state: 'failed', message: `WASD Engine could not look for Unreal Engine: ${(error as Error).message}` }
    }
  }

  private async findBuild(ownBuild: OwnBuildSource): Promise<Found> {
    const own = await ownBuild.find(await this.sourceDigits())
    switch (own.state) {
      case 'installed': return await this.accepted() ? { state: 'ready', engine: own.engine, plugin: own.plugin } : { state: 'missing', needs: 'agreement', installed: true }
      case 'downloadable': {
        const { bytes, pluginOnly } = own
        // The build downloads only once the user accepted the license in this run; the plugin alone, for a build that is
        // there, once the user accepted it at all, as for an update of WASD Engine.
        if (pluginOnly === true ? await this.accepted() : this.pressed) return { state: 'downloadable', ...pluginOnly === true ? { pluginOnly } : {} }
        return { state: 'missing', needs: 'agreement', ...bytes === undefined ? {} : { bytes }, ...pluginOnly === true ? { installed: true } : {} }
      }
      case 'failed': return { state: 'failed', message: own.message }
      case 'off': return { state: 'unsupported', off: true }
      case 'unavailable': return { state: 'unsupported' }
      /* v8 ignore next -- closed OwnBuildFound union exhaustiveness guard */
      default: return assertNever(own, 'OwnBuildFound')
    }
  }

  /**
   * A previous acceptance lets an installed build run only if the user saw the current license and export notice.
   * Read again while the record is missing, incomplete or outdated. Another Host may record the user's acceptance.
   */
  private async accepted(): Promise<boolean> {
    this.agreed ||= this.pressed || await readFile(join(this.options.dataRoot, AGREEMENT_FILE), 'utf8').then(
      text => Agreement.safeParse(parseJson(text)).success,
      (_unread: unknown) => false,
    )
    return this.agreed
  }

  /**
   * Read the build's manifest in the background, so that the view tells the download's size, or no longer tells of a build
   * that is not made for this computer. One read runs at a time, none follows one that succeeded, and one that failed is
   * followed by the first view `checkIntervalMs` later.
   */
  private sizeDownload(): void {
    const { ownBuild, checkIntervalMs } = this.options
    if (ownBuild === undefined || this.sized || Date.now() - this.unsized < checkIntervalMs) return
    this.sized = true
    const { signal } = this.lifetime
    ownBuild.readManifest(signal).catch((_unread: unknown) => {
      // Without the manifest the view tells no size until a later read succeeds, such as once the network is back.
      this.sized = false
      this.unsized = Date.now()
    }).then(async () => {
      if (!signal.aborted) await this.view()
    }).catch((_watcherFailed: unknown) => {
      // Only a watcher that threw fails the view, which then told the watchers before it.
    })
  }

  /**
   * Download the add-ons that the build lacks, once it is ready, for a user who builds games with Unreal: an earlier version
   * of WASD Engine installed the build without them. The user accepted Epic's license by then, and the build stays usable
   * meanwhile.
   */
  private completeBuild(): void {
    const { ownBuild, wanted } = this.options
    if (this.completing !== undefined || ownBuild === undefined || this.found.state !== 'ready' || !wanted()) return
    const { signal } = this.lifetime
    this.completing = ownBuild.missingTargets(signal).then(async (platforms) => {
      await Promise.allSettled(platforms.map(platform => this.requireTarget(platform, signal)))
    }).catch((_failed: unknown) => {
      // An export that needs an add-on downloads it then, or says why it cannot. The next run of the Host tries again too.
    })
  }

  /** The 16 digits that name the plugin's source, as the build names the plugin compiled from it. */
  private async sourceDigits(): Promise<string> {
    this.digits ??= pluginSourceDigits(this.options.pluginSource).catch((error: unknown) => {
      this.digits = undefined
      throw error
    })
    return await this.digits
  }

  /**
   * Download the build or its plugin alone, unless a download runs, with a status for each percent. The caller tells the
   * watchers that it runs.
   */
  private startDownload(piece: Piece): void {
    const { ownBuild } = this.options
    if (this.download !== undefined || ownBuild === undefined) return
    const { promise: ended, resolve } = Promise.withResolvers<void>()
    const progress: OwnBuildProgress = { phase: 'downloading' }
    const download = { progress, ended }
    this.download = download
    this.failure = undefined
    let shown = ''
    const show = (now: OwnBuildProgress): void => {
      const { phase, receivedBytes = 0, totalBytes = 0 } = now
      const step = `${phase}:${totalBytes === 0 ? 0 : Math.floor(receivedBytes / totalBytes * 100)}`
      if (step === shown) return
      shown = step
      download.progress = now
      this.tell()
    }
    const installed = this.sourceDigits().then(digits => ownBuild.install(digits, show, this.lifetime.signal, this.pressed))
    this.settle(piece, installed).catch((_watcherFailed: unknown) => {
      // Only a watcher that threw fails it, once the download and the status settled.
    }).finally(resolve)
  }

  /** Wait for a download, and publish what a look finds after it, or why it failed. */
  private async settle(piece: Piece, installed: Promise<void>): Promise<void> {
    let failure: UnrealInstallation['failure']
    try {
      await installed
    } catch (error) {
      const message = `${(error as Error).message}${piece === 'plugin' ? PLUGIN_ADVICE : ''}`
      failure = { status: { state: 'failed', message, ...error instanceof WrongBuildError ? { wrongFile: true } : {} }, piece }
    }
    if (failure === undefined) await this.look()
    this.download = undefined
    this.failure = failure
    this.tell()
  }
}

/** What a download would bring of what a look found; undefined where there is nothing to download. */
function pieceOf(found: Found): Piece | undefined {
  if (found.state !== 'downloadable') return undefined
  return found.pluginOnly === true ? 'plugin' : 'build'
}

/**
 * Say in a sentence why Unreal Engine cannot run now and what the user can do.
 * @param status - a status other than `ready`.
 * @returns the message.
 */
export function statusMessage(status: Exclude<UnrealStatus, { readonly state: 'ready' }>): string {
  switch (status.state) {
    case 'unsupported': return status.off === true ? DOWNLOADS_OFF : NO_BUILD
    case 'missing':
      return 'Before WASD Engine runs Unreal Engine, the user accepts Epic\'s license for WASD Engine\'s own build of it in Settings › General, under Game '
        + 'engines. Only the user can accept it. WASD Engine runs no other Unreal Engine, also none that the user installed from Epic Games.'
    case 'downloadable': return 'WASD Engine is about to download Unreal Engine; try again in a few minutes.'
    case 'installing': return INSTALLING[status.phase]
    case 'failed': return status.message
    /* v8 ignore next -- closed UnrealStatus union exhaustiveness guard */
    default: return assertNever(status, 'UnrealStatus')
  }
}
