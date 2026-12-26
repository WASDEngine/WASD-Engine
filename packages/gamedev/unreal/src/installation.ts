/**
 * Which Unreal Engine runs games and the editor, and how far its installation is. WASD Engine's own build, which includes
 * MetaHuman Creator, runs them once it is installed and the user accepted Epic's license for it. Until then, also while it
 * downloads, an engine from Epic Games runs them where the user installed one with its compilers, for which WASD Engine
 * compiles its plugin in its own data folder. An explicit engine folder leaves the own build out.
 * @module @deepseek-ai/dsh-unreal/src/installation
 */
import { cp, mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type { UnrealExportNotice } from '@deepseek-ai/dsh-game-engines/types'
import { isUnused, markUsed, MOVE_LOCK_WAIT_MS, nodeDownloadHost, removeOldDownloads } from '@deepseek-ai/dsh-game-mcp/kit'
import type { GameExportPlatform } from '@deepseek-ai/dsh-godot'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { buildToolFailure, runBuildTool } from './build-tools.ts'
import { runCommand, untilAborted, type CommandHost } from './command.ts'
import { INSTALL_HELP, type DeveloperTools, type FoundTools, type RunProgram } from './developer-tools.ts'
import { findEngine, type EngineSearch, type UnrealEngine } from './engine.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, moveFolder, parseJson, removeUnneeded } from './files.ts'
import { EPIC_TERMS, PLUGIN_FILE, pluginSourceDigits, WrongBuildError, type OwnBuildInstaller, type OwnBuildProgress } from './own-build.ts'
import type { UnrealPlatform } from './platform.ts'
import type { OwnTarget } from './targets.ts'

/** An Unreal Engine that is ready to run games and the editor. */
export interface ReadyUnreal {
  /** The engine. */
  readonly engine: UnrealEngine
  /** The `.uplugin` file of WASD Engine's plugin, compiled for this build of the engine. */
  readonly plugin: string
}

/**
 * Compiling the plugin failed, or a download, or the look at the installation, such as on a full disk. With `wrongFile`,
 * the own build's server has another file than the pinned one, which only an installation that the user asks for and the
 * next start of the app download again.
 */
interface FailedUnreal {
  readonly state: 'failed'
  readonly message: string
  readonly wrongFile?: true
}

/** How far WASD Engine's own build is while it is not ready. */
export type OwnBuildStatus =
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
  /** WASD Engine downloads or unpacks it. */
  | { readonly state: 'installing' } & OwnBuildProgress
  | FailedUnreal

/** Why there is no engine from Epic Games that could run games. */
type MissingEngine =
  /** WASD Engine does not run Unreal on this kind of computer. */
  | { readonly state: 'unsupported' }
  /** The user must install the engine or the compilers that it needs. */
  | { readonly state: 'missing'; readonly needs: 'engine' | DeveloperTools['need'] }

/** How far an engine is that is installed, or that Epic's launcher installs. */
type InstalledEngine =
  /** Epic's launcher installs the engine, or an update of it. */
  | { readonly state: 'installing'; readonly phase: 'external' }
  /** WASD Engine's plugin is not compiled for this build of the engine yet. */
  | { readonly state: 'uncompiled'; readonly engine: UnrealEngine }
  /** WASD Engine compiles its plugin. */
  | { readonly state: 'installing'; readonly phase: 'preparing' }
  | { readonly state: 'ready' } & ReadyUnreal
  | FailedUnreal

/**
 * How far Unreal Engine is usable: how far the engine is that runs games, or what is missing for one. Beside an engine from
 * Epic Games, `ownBuild` says how far WASD Engine's own build is, which takes that one's place once it is ready; it is
 * absent where none is published for this computer and with an explicit engine folder.
 */
export type UnrealStatus =
  | (MissingEngine | OwnBuildStatus) & { readonly ownBuild?: undefined }
  | InstalledEngine & { readonly ownBuild?: OwnBuildStatus }

/** The own build as a look finds it while it is not ready. */
type OwnFound = Exclude<OwnBuildStatus, { readonly state: 'installing' }>

/** The own build once it is ready. */
type OwnReady = Extract<InstalledEngine, { readonly state: 'ready' }>

/** What a look finds. It looks for no engine from Epic Games once the own build is there for use. */
type Found =
  | { readonly own: OwnFound | OwnReady; readonly external?: undefined }
  | { readonly own?: OwnFound | undefined; readonly external: MissingEngine | Exclude<InstalledEngine, { readonly phase: 'preparing' }> }

/** Work of one kind, of which one piece runs at a time. */
interface Work<Progress> {
  /** The piece that runs: how it goes, and its end, which never rejects. */
  running: { progress: Progress; readonly ended: Promise<void> } | undefined
  /** Why the last piece failed, and which one it was, until the next one starts: the same piece would fail again. */
  failure: { readonly status: FailedUnreal; readonly piece: string | undefined } | undefined
}

/** What an installation needs from its plugin. */
export interface InstallationOptions {
  /** Unreal on this kind of computer; undefined where WASD Engine does not run it. */
  readonly platform: UnrealPlatform | undefined
  /** Which engine to look for. */
  readonly search: EngineSearch
  /** The folder that holds the compiled plugin. */
  readonly dataRoot: string
  /** Copies the plugin's source out of the app, to a folder whose parent is named by its content. */
  readonly source: () => Promise<string>
  /** Runs the developer tools. */
  readonly commands: CommandHost
  /** Deadline of compiling the plugin, and of a download of Apple's Metal compiler, in milliseconds. */
  readonly buildTimeoutMs: number
  /**
   * Milliseconds between two looks for an engine or compilers that the user installs, and from a failed read of the own
   * build's manifest to the next read.
   */
  readonly checkIntervalMs: number
  /** Whether the user builds games with Unreal, so that WASD Engine watches for the engine. */
  readonly wanted: () => boolean
  /** WASD Engine's own build, where this kind of computer has one; undefined elsewhere. */
  readonly ownBuild: OwnBuildSource | undefined
}

/** What the installation uses of WASD Engine's own build. */
export type OwnBuildSource = Pick<OwnBuildInstaller, 'find' | 'readManifest' | 'install' | 'targetUnavailable' | 'missingTargets' | 'installTarget'>

/** Why Unreal cannot run while the plugin compiles. */
const PREPARING = 'WASD Engine is still preparing its plugin for Unreal Engine; try again in a minute.'

/** Why Unreal cannot run during each phase of an installation. */
const INSTALLING = {
  external: 'The Epic Games Launcher is still installing Unreal Engine {version}; try again once it has finished.',
  preparing: PREPARING,
  downloading: 'WASD Engine is still downloading Unreal Engine; try again in a few minutes.',
  extracting: 'WASD Engine is still unpacking Unreal Engine; try again in a minute.',
} as const

/** The piece of work that downloads the plugin of a newer WASD Engine for an own build that is there. */
const PLUGIN_ALONE = 'plugin'

/** What follows the failure of that download, for which every game waits, also where an engine from Epic Games is there. */
const PLUGIN_ADVICE = ' WASD Engine\'s build of Unreal Engine runs no games until this download of its plugin succeeds. '
  + 'Until then, engineRoot in the settings of the unreal plugin can name an engine from Epic Games.'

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
  /** Ends the compilation, the downloads, and the watch for the user when the plugin stops. */
  private readonly lifetime = new AbortController()
  /** What the last look found. */
  private found: Found = { external: { state: 'missing', needs: 'engine' } }
  /** How many looks began. */
  private looks = 0
  /** Which look, counted from 1, {@link found} is from: one that began before it and ends after it does not count. */
  private foundBy = 0
  /** Compiling WASD Engine's plugin for an engine from Epic Games. */
  private readonly compilation: Work<{ readonly state: 'installing'; readonly phase: 'preparing' }> = { running: undefined, failure: undefined }
  /** Downloading the own build, or only WASD Engine's plugin for it. */
  private readonly download: Work<{ readonly state: 'installing' } & OwnBuildProgress> = { running: undefined, failure: undefined }
  /** The status that the watchers know, as JSON. */
  private told = JSON.stringify(this.latest())
  /** Whether the watch for what the user installs or accepts runs. */
  private watching = false
  /** The compilers, once found. */
  private compilers: FoundTools | undefined
  /** When a look last asked the system for the compilers and found none, in milliseconds since 1970. */
  private missedCompilers = Number.NEGATIVE_INFINITY
  /**
   * Whether the user accepted the current version of Epic's license in this run of the Host, which alone lets WASD Engine
   * download its own build: an agent could write the record in the data folder too.
   */
  private pressed = false
  /** Whether the user accepted the current version of Epic's license, once a look read the record that they did. */
  private agreed = false
  /** Whether a look for the size of the own build's download runs or succeeded. */
  private sized = false
  /** When a look for the size of the own build's download last failed, in milliseconds since 1970. */
  private unsized = Number.NEGATIVE_INFINITY
  /** The copy of the plugin's source that the digits that name it were computed for, and the digits. */
  private digits: readonly [source: string, digits: string] | undefined
  /** The downloads that run of what the own build packages games for other systems with. */
  private readonly targets = new Map<GameExportPlatform, Promise<OwnTarget>>()
  /** The download of the add-ons that an installed own build lacks, which starts once in a run of the Host. */
  private completing: Promise<void> | undefined

  /** @param options - the computer, the folders, and the limits. */
  constructor(private readonly options: InstallationOptions) {}

  /**
   * The status without a new look.
   * @returns what the last look found, with the work that runs or failed since.
   */
  latest(): UnrealStatus {
    const { own, external } = this.found
    // A build that is in place runs games, also while this Host's download of it still ends or another Host installed it.
    if (external === undefined) return own.state === 'ready' ? own : withWork(own, this.download)
    const engine = withWork(external, this.compilation)
    if (own === undefined) return engine
    const ownBuild = withWork(own, this.download)
    switch (engine.state) {
      case 'unsupported':
      case 'missing':
        return ownBuild
      // The offer of the own build alone hides no work of Epic's launcher, such as an update of the engine that ran games.
      case 'installing': return engine.phase === 'external' && ownBuild.state !== 'missing' ? ownBuild : { ...engine, ownBuild }
      case 'failed': {
        // Without a compiled plugin the engine runs no games, so the own build counts once it is on its way.
        const comes = ownBuild.state === 'installing' || ownBuild.state === 'downloadable'
        return comes || external.state === 'failed' ? ownBuild : { ...engine, ownBuild }
      }
      case 'uncompiled':
      case 'ready':
        return { ...engine, ownBuild }
      /* v8 ignore next -- closed InstalledEngine union exhaustiveness guard */
      default: return assertNever(engine, 'InstalledEngine')
    }
  }

  /**
   * Look at the installation. Compilers count as the last look found them, missing ones for `checkIntervalMs`, without
   * another look, since views can come several times a second, as while the set-up shows other tools that download.
   * @returns how far Unreal is usable now.
   */
  async view(): Promise<UnrealStatus> {
    await this.look(true)
    this.tell()
    this.watchForUser()
    const { found: { own }, options: { ownBuild } } = this
    if (own?.state === 'missing' && own.bytes === undefined && ownBuild !== undefined) this.sizeDownload(ownBuild)
    this.completeBuild()
    return this.latest()
  }

  /**
   * Look for the engine that games are made with, whether or not the plugin for it is compiled yet.
   * @returns the engine, also while its plugin compiles, or undefined when none is usable.
   */
  async engine(): Promise<UnrealEngine | undefined> {
    await this.look(true)
    const { own, external } = this.found
    const found = external === undefined ? own : external
    return found.state === 'ready' || found.state === 'uncompiled' ? found.engine : undefined
  }

  /**
   * Compile the plugin for an engine from Epic Games, download the own build that the user accepted, or join the work that
   * runs, and wait for what Unreal needs to run games. That is never the download while an engine from Epic Games can run
   * them. An engine or compilers that the user must install first stay `missing`. After a failed download, only the user's
   * wish starts another one, unless Unreal cannot run without it and the server had the right file.
   * @param signal - ends this wait; the work goes on.
   * @param again - whether the user asks for this installation. Where the own build is offered beside an engine from Epic
   *   Games, they ask for that engine's, and {@link installOwnBuild} is for the other.
   * @returns the status once that work settled.
   */
  async install(signal: AbortSignal, again: boolean = false): Promise<UnrealStatus> {
    await this.look(false)
    const { found: { own, external }, options: { ownBuild }, download: { failure } } = this
    const { state, ownBuild: beside } = this.latest()
    const downloads = failure === undefined || (again && beside === undefined) || (failure.status.wrongFile !== true && state === 'failed')
    if (external?.state === 'uncompiled') this.startCompilation(external)
    if (own?.state === 'downloadable' && ownBuild !== undefined && downloads) this.startDownload(own, ownBuild)
    this.tell()
    this.watchForUser()
    signal.throwIfAborted()
    for (let ended = this.awaited(); ended !== undefined; ended = this.awaited()) await untilAborted(ended, signal)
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
   *   {@link EXPORT_NOTICE}, and `UNREAL_UNAVAILABLE` on a computer for which WASD Engine makes no build of its own.
   */
  async accept(version: string, notice: string | undefined, signal: AbortSignal): Promise<UnrealStatus> {
    const { ownBuild, dataRoot } = this.options
    if (ownBuild === undefined) throw new UnrealError('WASD Engine has no build of Unreal Engine of its own for this computer.', UNREAL_ERROR.unavailable)
    if (version !== EPIC_TERMS.version) {
      throw new UnrealError(`WASD Engine asks to accept the version of Epic's license of ${EPIC_TERMS.version}, not ${version}. Read it again.`, UNREAL_ERROR.argument)
    }
    if (notice !== EXPORT_NOTICE) {
      throw new UnrealError('WASD Engine\'s notice about exported games changed since this page opened. Reload the page and read it again.', UNREAL_ERROR.argument)
    }
    const record = { version, exportNotice: notice, acceptedAt: new Date().toISOString() }
    await writeFileAtomic(join(dataRoot, AGREEMENT_FILE), `${JSON.stringify(record)}\n`, { mode: 0o644 })
    this.pressed = true
    return await this.installOwnBuild(signal)
  }

  /**
   * Download the own build as the user asks, such as again after that failed beside an engine from Epic Games. One whose
   * license the user has yet to accept stays `missing`.
   * @param signal - ends this wait; the download goes on.
   * @returns the status once the download settled.
   */
  async installOwnBuild(signal: AbortSignal): Promise<UnrealStatus> {
    await this.look(false)
    const { found: { own }, options: { ownBuild } } = this
    if (own?.state === 'downloadable' && ownBuild !== undefined) this.startDownload(own, ownBuild)
    this.tell()
    this.watchForUser()
    await untilAborted(this.download.running?.ended ?? Promise.resolve(), signal)
    this.completeBuild()
    return this.latest()
  }

  /**
   * The engine and the plugin for a run. A plugin that is not compiled yet is compiled first, and the plugin's folder is
   * marked as used, which keeps other Hosts from deleting it for a day.
   * @param signal - ends this wait; the compilation goes on.
   * @returns both.
   * @throws {UnrealError} `UNREAL_UNAVAILABLE` whose message says what is missing.
   */
  async require(signal: AbortSignal): Promise<ReadyUnreal> {
    const status = await this.install(signal)
    if (status.state !== 'ready') throw new UnrealError(statusMessage(status, this.options.search.version), UNREAL_ERROR.unavailable)
    await markUsed(dirname(status.plugin))
    // WASD Engine's own build too, which another copy of the app deletes once it updated it and no copy used it for a day.
    if (status.engine.own !== undefined) await markUsed(status.engine.root)
    return status
  }

  /**
   * Tell why WASD Engine's own build, which is ready, cannot package games for another system than the computer's, even
   * after a download.
   * @param platform - the system.
   * @param signal - ends this wait; what the build reads for the answer, such as its manifest, serves other calls too.
   * @returns the reason, or undefined when the build can.
   */
  async targetUnavailable(platform: GameExportPlatform, signal: AbortSignal): Promise<string | undefined> {
    const { ownBuild } = this.options
    return ownBuild === undefined ? undefined : await untilAborted(ownBuild.targetUnavailable(platform, this.lifetime.signal), signal)
  }

  /**
   * Get what WASD Engine's own build, which is ready, packages games for another system with. It downloads when the build
   * lacks it, and calls for the same system share a download.
   * @param platform - the system.
   * @param signal - ends this wait; the download goes on.
   * @returns the add-on.
   * @throws {UnrealError} `UNREAL_UNAVAILABLE` when there is none for the system, or the download failed.
   */
  async requireTarget(platform: GameExportPlatform, signal: AbortSignal): Promise<OwnTarget> {
    const { ownBuild } = this.options
    /* v8 ignore next -- only the own build has add-ons, and then this is there */
    if (ownBuild === undefined) throw new UnrealError('WASD Engine has no build of Unreal Engine of its own for this computer.', UNREAL_ERROR.unavailable)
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
   * End the compilation, the downloads, and the watch for the user, and tell the watchers of no change that follows.
   * @returns once the compilation and the downloads deleted what they left, which an app that quits at once would keep.
   */
  async dispose(): Promise<void> {
    this.watchers.clear()
    this.lifetime.abort(new Error('The Unreal plugin stopped.'))
    await Promise.allSettled([this.compilation.running?.ended, this.download.running?.ended, this.completing, ...this.targets.values()])
  }

  /** Tell the watchers when the status is another one than they know. */
  private tell(): void {
    const status = JSON.stringify(this.latest())
    if (status === this.told) return
    this.told = status
    for (const watcher of [...this.watchers]) watcher()
  }

  /**
   * Look at the installation, and keep what is there unless a look that began later ended first. With `reuse`, compilers
   * count as the last look found them, missing ones for `checkIntervalMs`, without asking the system again. Why the last
   * compilation or download failed stays while a look finds the same piece of work to do, or cannot look; once it finds
   * another piece, such as the plugin alone after another Host installed the own build, or none, the failure goes.
   */
  private async look(reuse: boolean): Promise<void> {
    this.looks += 1
    const turn = this.looks
    const found = await this.find(reuse)
    if (turn < this.foundBy) return
    this.foundBy = turn
    this.found = found
    for (const [work, engine] of [[this.compilation, found.external], [this.download, found.own]] as const) {
      if (engine?.state !== 'failed' && work.failure?.piece !== pieceOf(engine)) work.failure = undefined
    }
  }

  /**
   * An explicit engine folder leaves the own build out. An engine from Epic Games does not count once the own build is there
   * and the user accepted its license, also while the build lacks only the plugin of a newer WASD Engine, a small download.
   */
  private async find(reuse: boolean): Promise<Found> {
    const { platform, search, ownBuild } = this.options
    if (platform === undefined) return { external: { state: 'unsupported' } }
    const own = ownBuild === undefined || search.root !== '' ? undefined : await orFailure(() => this.findOwn(ownBuild))
    if (own?.state === 'ready' || (own?.state === 'downloadable' && own.pluginOnly === true)) return { own }
    return { own, external: await orFailure(() => this.findExternal(platform, reuse)) }
  }

  /** Look for the own build; undefined where none is published for this computer. */
  private async findOwn(ownBuild: OwnBuildSource): Promise<OwnFound | OwnReady | undefined> {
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
      case 'unavailable': return undefined
      /* v8 ignore next -- closed OwnBuildFound union exhaustiveness guard */
      default: return assertNever(own, 'OwnBuildFound')
    }
  }

  /** Look for an engine from Epic Games, its compilers, and the plugin compiled for it. */
  private async findExternal(platform: UnrealPlatform, reuse: boolean): Promise<NonNullable<Found['external']>> {
    const found = await findEngine(this.options.search, platform)
    if (found === undefined) return { state: 'missing', needs: 'engine' }
    if (found === 'installing') return { state: 'installing', phase: 'external' }
    const developerTools = await this.findCompilers(platform.developerTools, reuse)
    if (developerTools === undefined) return { state: 'missing', needs: platform.developerTools.need }
    const engine = { ...found.engine, platform: { ...platform, developerTools } }
    const plugin = join(await this.pluginFolder(engine), PLUGIN_FILE)
    return await exists(plugin, 'file') ? { state: 'ready', engine, plugin } : { state: 'uncompiled', engine }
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
   * Read the own build's manifest in the background, so that the view tells the download's size, or no longer tells of a
   * build that is not made for this computer. One read runs at a time, none follows one that succeeded, and one that failed
   * is followed by the first view `checkIntervalMs` later.
   */
  private sizeDownload(ownBuild: OwnBuildSource): void {
    if (this.sized || Date.now() - this.unsized < this.options.checkIntervalMs) return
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
   * Download the add-ons that WASD Engine's own build lacks, once it is ready, for a user who builds games with Unreal: an
   * earlier version of WASD Engine installed the build without them. The user accepted Epic's license by then, and the
   * build stays usable meanwhile.
   */
  private completeBuild(): void {
    const { ownBuild, wanted } = this.options
    const status = this.latest()
    if (this.completing !== undefined || ownBuild === undefined || status.state !== 'ready' || status.engine.own === undefined || !wanted()) return
    const { signal } = this.lifetime
    this.completing = ownBuild.missingTargets(signal).then(async (platforms) => {
      await Promise.allSettled(platforms.map(platform => this.requireTarget(platform, signal)))
    }).catch((_failed: unknown) => {
      // An export that needs an add-on downloads it then, or says why it cannot. The next run of the Host tries again too.
    })
  }

  /** The 16 digits that name the plugin's C++ code, as WASD Engine's own build names the plugin compiled from it. */
  private async sourceDigits(): Promise<string> {
    const source = await this.options.source()
    if (this.digits?.[0] !== source) this.digits = [source, await pluginSourceDigits(source)]
    return this.digits[1]
  }

  /** Where the plugin compiled for an engine goes: a change of the engine or of the plugin's C++ code compiles it again. */
  private async pluginFolder(engine: UnrealEngine): Promise<string> {
    return join(this.options.dataRoot, 'plugin', `${engine.build}-${await this.sourceDigits()}`)
  }

  /**
   * The compilers, if they are there. With `reuse`, what a look found last will do, since asking the system takes a
   * program: compilers while their folder is there, and none for `checkIntervalMs`. Without it, the system is asked again,
   * except about compilers that the user does not select and whose folder is still there.
   */
  private async findCompilers(tools: DeveloperTools, reuse: boolean): Promise<DeveloperTools | undefined> {
    const last = this.compilers
    if (last !== undefined && (reuse || !tools.selectable) && await exists(last.folder, 'folder')) return last.tools
    if (reuse && Date.now() - this.missedCompilers < this.options.checkIntervalMs) return undefined
    const found = await tools.find(this.run)
    this.compilers = found
    if (found === undefined) this.missedCompilers = Date.now()
    return found?.tools
  }

  private readonly run: RunProgram = async (argv, timeoutMs, env = {}) =>
    await runCommand(this.options.commands, { argv, cwd: homedir(), env, timeoutMs, signal: this.lifetime.signal })

  /**
   * Look again and again while Unreal waits for the user, who may install an engine and its compilers also where WASD Engine
   * asks them to accept Epic's license for its own build, and compile the plugin once both are there.
   */
  private watchForUser(): void {
    if (this.watching || !this.waitsForUser()) return
    this.watching = true
    const { signal } = this.lifetime
    const watch = async (): Promise<void> => {
      while (this.waitsForUser()) {
        await delay(this.options.checkIntervalMs, undefined, { signal })
        await this.look(false)
        this.tell()
      }
      this.watching = false
      // What another call installs, or could not install, is not tried again. The own build's download is none of the
      // engine's from Epic Games, whose plugin compiles beside it.
      const comes = isIdle(this.download) || this.found.external?.state === 'uncompiled'
      if (this.options.wanted() && isIdle(this.compilation) && comes) await this.install(signal)
    }
    watch().catch((_stopped: unknown) => {
      // Only the plugin's end rejects the watch; every other failure is a status.
    })
  }

  /** Whether an engine from Epic Games or its compilers may still come, also while the own build downloads or failed to. */
  private waitsForUser(): boolean {
    const { external } = this.found
    return (external?.state === 'missing' || external?.state === 'installing') && this.options.wanted()
  }

  /** The end of the work without which no game can run, or undefined while nothing of that kind runs. */
  private awaited(): Promise<void> | undefined {
    const status = this.latest()
    if (status.state !== 'installing') return undefined
    switch (status.phase) {
      case 'external': return undefined
      case 'preparing': return this.compilation.running?.ended
      case 'downloading':
      case 'extracting':
        return this.download.running?.ended
      /* v8 ignore next -- closed UnrealStatus phase union exhaustiveness guard */
      default: return assertNever(status, 'UnrealStatus.phase')
    }
  }

  /** Do a piece of work unless one of its kind runs, which {@link settle} then ends. The caller tells the watchers that it runs. */
  private start<Progress>(
    work: Work<Progress>, piece: string | undefined, progress: Progress, run: (report: (progress: Progress) => void) => Promise<void>,
  ): void {
    if (work.running !== undefined) return
    const { promise: ended, resolve } = Promise.withResolvers<void>()
    const running = { progress, ended }
    work.running = running
    work.failure = undefined
    const report = (next: Progress): void => {
      running.progress = next
      this.tell()
    }
    this.settle(work, piece, run(report)).catch((_watcherFailed: unknown) => {
      // Only a watcher that threw fails it, once the work and the status settled.
    }).finally(resolve)
  }

  /** Wait for a piece of work, and publish what a look finds after it, or why it failed. */
  private async settle<Progress>(work: Work<Progress>, piece: string | undefined, ended: Promise<void>): Promise<void> {
    let failure: Work<Progress>['failure']
    try {
      await ended
    } catch (error) {
      const message = `${(error as Error).message}${piece === PLUGIN_ALONE ? PLUGIN_ADVICE : ''}`
      failure = { status: { state: 'failed', message, ...error instanceof WrongBuildError ? { wrongFile: true } : {} }, piece }
    }
    if (failure === undefined) await this.look(false)
    work.running = undefined
    work.failure = failure
    this.tell()
  }

  private startCompilation(found: Extract<Found['external'], { readonly state: 'uncompiled' }>): void {
    this.start(this.compilation, pieceOf(found), { state: 'installing', phase: 'preparing' }, async () => { await this.compile(found.engine) })
  }

  /** Download the own build, or its plugin alone, with a status for each percent. */
  private startDownload(found: Extract<Found['own'], { readonly state: 'downloadable' }>, ownBuild: OwnBuildSource): void {
    this.start(this.download, pieceOf(found), { state: 'installing', phase: 'downloading' }, async (report) => {
      let shown = ''
      await ownBuild.install(await this.sourceDigits(), (progress) => {
        const { phase, receivedBytes = 0, totalBytes = 0 } = progress
        const step = `${phase}:${totalBytes === 0 ? 0 : Math.floor(receivedBytes / totalBytes * 100)}`
        if (step === shown) return
        shown = step
        report({ state: 'installing', ...progress })
      }, this.lifetime.signal, this.pressed)
    })
  }

  private async compile(engine: UnrealEngine): Promise<void> {
    const { commands, dataRoot, buildTimeoutMs: timeoutMs } = this.options
    const { platform } = engine
    await platform.developerTools.prepare(this.run, timeoutMs)
    const source = await this.options.source()
    const root = join(dataRoot, 'plugin')
    await mkdir(root, { recursive: true })
    // These are plugins for earlier engines and sources, which each run marks as used, and what compilations that were cut off left.
    await removeOldDownloads(nodeDownloadHost, root, async name => await isUnused(join(root, name)))
    const work = await mkdtemp(join(root, '.build-'))
    try {
      // The build tool writes beside the source, so it gets a copy of its own.
      await cp(source, join(work, 'source'), { recursive: true })
      const result = await runBuildTool(commands, engine, {
        tool: 'AutomationTool',
        args: [
          'BuildPlugin', `-Plugin=${join(work, 'source', PLUGIN_FILE)}`, `-Package=${join(work, 'out')}`,
          `-HostPlatforms=${platform.name}`, '-NoTargetPlatforms', ...platform.pluginOptions, '-unattended', '-utf8output', '-nop4', '-WaitForUATMutex',
        ],
        cwd: homedir(),
        logs: join(work, 'logs'),
        timeoutMs,
        signal: this.lifetime.signal,
      })
      if (result.timedOut) throw new Error(`Compiling WASD Engine's plugin for Unreal Engine took longer than ${Math.round(timeoutMs / 60_000)} minutes.`)
      if (result.exitCode !== 0) throw new Error(`WASD Engine's plugin for Unreal Engine ${engine.version} did not compile:\n${buildToolFailure(engine, result)}`)
      const folder = await this.pluginFolder(engine)
      await removeUnneeded(join(work, 'out', 'Intermediate'))
      await withFileLock(folder, async () => {
        // Another Host that compiled the same meanwhile may run it already.
        if (await exists(join(folder, PLUGIN_FILE), 'file')) return
        await removeUnneeded(folder)
        await moveFolder(join(work, 'out'), folder)
      }, { signal: this.lifetime.signal, waitMs: MOVE_LOCK_WAIT_MS })
    } finally {
      await removeUnneeded(work)
    }
  }
}

/** Do one part of a look; what keeps WASD Engine from looking, such as a full disk, is a status too. */
async function orFailure<T>(look: () => Promise<T>): Promise<T | FailedUnreal> {
  try {
    return await look()
  } catch (error) {
    return { state: 'failed', message: `WASD Engine could not look for Unreal Engine: ${(error as Error).message}` }
  }
}

/** What a look found, or how the work for it goes that runs, or why that work failed. A look that failed says why itself. */
function withWork<F extends { readonly state: string }, Progress>(
  found: F, { running, failure }: Work<Progress>,
): F | Progress | FailedUnreal {
  if (running !== undefined) return running.progress
  return found.state === 'failed' ? found : failure?.status ?? found
}

/** Whether no work of a kind runs, and none failed since a look found something to do. */
function isIdle(work: Work<unknown>): boolean {
  return work.running === undefined && work.failure === undefined
}

/**
 * Name the piece of work that a look asks of WASD Engine: compiling the plugin for one engine, or downloading the own build
 * or its plugin alone.
 * @param found - what the look found of an engine.
 * @returns the piece's name, or undefined where there is nothing to do.
 */
function pieceOf(found: Found['own'] | Found['external']): string | undefined {
  if (found?.state === 'uncompiled') return `compile ${found.engine.root} ${found.engine.build}`
  if (found?.state === 'downloadable') return found.pluginOnly === true ? PLUGIN_ALONE : 'build'
  return undefined
}

/**
 * Say in a sentence why Unreal Engine cannot run now and what the user can do.
 * @param status - a status other than `ready`.
 * @param version - the release WASD Engine uses, `major.minor`.
 * @returns the message.
 */
export function statusMessage(status: Exclude<UnrealStatus, { readonly state: 'ready' }>, version: string): string {
  switch (status.state) {
    case 'unsupported':
      return 'WASD Engine runs Unreal Engine on Macs with Apple silicon and macOS 14 or later, and on Windows PCs with an Intel or AMD processor.'
    case 'installing': return INSTALLING[status.phase].replace('{version}', version)
    case 'uncompiled': return PREPARING
    case 'downloadable': return 'WASD Engine is about to download Unreal Engine; try again in a few minutes.'
    case 'missing':
      switch (status.needs) {
        case 'engine': return `Unreal Engine ${version} is not installed. The user installs it with the Epic Games Launcher from https://www.unrealengine.com/download.`
        case 'agreement':
          return 'Before WASD Engine installs Unreal Engine, the user accepts Epic\'s license for it in Settings › General, under Game engines. '
            + `Only the user can accept it. Instead, the user can install Unreal Engine ${version} from Epic Games with Xcode on a Mac or Visual Studio on Windows, `
            + 'which WASD Engine then uses; engineRoot in the settings of the unreal plugin names an engine that it does not find.'
        case 'xcode':
        case 'visualStudio':
          return INSTALL_HELP[status.needs]
        /* v8 ignore next -- closed UnrealStatus needs union exhaustiveness guard */
        default: return assertNever(status, 'UnrealStatus.needs')
      }
    case 'failed': return status.message
    /* v8 ignore next -- closed UnrealStatus union exhaustiveness guard */
    default: return assertNever(status, 'UnrealStatus')
  }
}
