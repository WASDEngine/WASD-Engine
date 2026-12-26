/**
 * WASD Engine prefers its own Unreal Engine with MetaHuman Creator, even on computers with Epic's engine and a
 * compiler. An explicit engine folder or the absence of a managed build selects an external engine, for which
 * WASD Engine compiles its plugin in its own data folder.
 * @module @deepseek-ai/dsh-unreal/src/installation
 */
import { cp, mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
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

/** How far Unreal Engine is usable. */
export type UnrealStatus =
  /** WASD Engine does not run Unreal on this kind of computer. */
  | { readonly state: 'unsupported' }
  /** The user must install the engine or the compilers that it needs. */
  | { readonly state: 'missing'; readonly needs: 'engine' | DeveloperTools['need'] }
  /**
   * The user must accept Epic's license, {@link EPIC_TERMS}, before WASD Engine uses its own build, and in this run of the
   * Host before WASD Engine downloads one; `bytes` is the download's size once WASD Engine read the manifest, and
   * `installed` says that the build is there and lacks nothing, or only WASD Engine's plugin.
   */
  | { readonly state: 'missing'; readonly needs: 'agreement'; readonly bytes?: number; readonly installed?: true }
  /** Epic's launcher installs the engine, or WASD Engine compiles its plugin. */
  | { readonly state: 'installing'; readonly phase: 'external' | 'preparing' }
  /** WASD Engine downloads or unpacks its own build. */
  | { readonly state: 'installing' } & OwnBuildProgress
  /** Both are there, and WASD Engine's plugin is not compiled for this build of the engine yet. */
  | { readonly state: 'uncompiled'; readonly engine: UnrealEngine }
  /**
   * The user accepted Epic's license in this run of the Host, or earlier for a build that lacks only WASD Engine's plugin,
   * and what is missing is not downloaded yet.
   */
  | { readonly state: 'downloadable' }
  | { readonly state: 'ready' } & ReadyUnreal
  /**
   * Compiling the plugin failed, or a download, or the look at the installation, such as on a full disk. With `wrongFile`,
   * the own build's server has another file than the pinned one, which only an installation that the user asks for and the
   * next start of the app download again.
   */
  | { readonly state: 'failed'; readonly message: string; readonly wrongFile?: true }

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

/** The file in the data folder that records the user's acceptance of Epic's license. */
const AGREEMENT_FILE = 'agreement.json'

/** Change this ID when the export obligations shown in game-engines change independently of Epic's license. */
const EXPORT_NOTICE = 'unreal-exports-v1'
const Agreement = z.object({ version: z.literal(EPIC_TERMS.version), exportNotice: z.literal(EXPORT_NOTICE), acceptedAt: z.iso.datetime() })

/** The installation of Unreal Engine as this computer has it. */
export class UnrealInstallation {
  private readonly watchers = new Set<() => void>()
  /** Ends the compilation and the watch for the engine when the plugin stops. */
  private readonly lifetime = new AbortController()
  private status: UnrealStatus = { state: 'missing', needs: 'engine' }
  /** The running compilation, which reports its own status. */
  private building: Promise<void> | undefined
  /**
   * Why the last compilation or download failed, and the work that failed, as {@link workOf} names it, until the next
   * attempt: the same work would fail again.
   */
  private failure: { readonly status: Extract<UnrealStatus, { readonly state: 'failed' }>; readonly work: string | undefined } | undefined
  /** Whether the watch for an engine or compilers runs. */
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
   * @returns what the last look found.
   */
  latest(): UnrealStatus {
    return this.status
  }

  /**
   * Look at the installation. Compilers count as the last look found them, missing ones for `checkIntervalMs`, without
   * another look, since views can come several times a second, as while the set-up shows other tools that download.
   * @returns how far Unreal is usable now.
   */
  async view(): Promise<UnrealStatus> {
    const found = await this.look(true)
    this.publish(found)
    this.watchForUser()
    const { ownBuild } = this.options
    if (found.state === 'missing' && found.needs === 'agreement' && found.bytes === undefined && ownBuild !== undefined) this.sizeDownload(ownBuild)
    this.completeBuild()
    return this.status
  }

  /**
   * Look for the engine that games are made with, whether or not the plugin for it is compiled yet.
   * @returns the engine, also while its plugin compiles, or undefined when none is usable.
   */
  async engine(): Promise<UnrealEngine | undefined> {
    const found = await this.look(true)
    return found.state === 'ready' || found.state === 'uncompiled' ? found.engine : undefined
  }

  /**
   * Compile the plugin or download the own build, or join the running work. An engine or compilers that the user must
   * install first stay `missing`. After a wrong file, only the user's wish starts another download.
   * @param signal - ends this wait; the compilation goes on.
   * @param again - whether the user asks for this installation.
   * @returns the status once the compilation settled.
   */
  async install(signal: AbortSignal, again: boolean = false): Promise<UnrealStatus> {
    const found = await this.look(false)
    const { ownBuild } = this.options
    if (this.building === undefined) {
      const hopeless = this.failure?.status.wrongFile === true && !again
      if (found.state === 'uncompiled') {
        this.building = this.settle(workOf(found), async () => { await this.compile(found.engine) })
        this.set({ state: 'installing', phase: 'preparing' })
      } else if (found.state === 'downloadable' && ownBuild !== undefined && !hopeless) {
        this.building = this.settle(workOf(found), async () => { await this.download(ownBuild) })
        this.set({ state: 'installing', phase: 'downloading' })
      } else this.publish(found)
    }
    this.watchForUser()
    await untilAborted(this.building ?? Promise.resolve(), signal)
    this.completeBuild()
    return this.status
  }

  /**
   * Record the user's acceptance of Epic's license for the build and exported games, then install as {@link install} does.
   * Downloading the build requires the user to press the button in this run of the Host. No agent can do this.
   * @param version - the version of the license that the user read.
   * @param signal - ends this wait; the installation goes on.
   * @returns the status once the installation settled.
   * @throws {UnrealError} `UNREAL_ARGUMENT` for another version than {@link EPIC_TERMS}, and `UNREAL_UNAVAILABLE` on a
   *   computer for which WASD Engine makes no build of its own.
   */
  async accept(version: string, signal: AbortSignal): Promise<UnrealStatus> {
    if (this.options.ownBuild === undefined) throw new UnrealError('WASD Engine has no build of Unreal Engine of its own for this computer.', UNREAL_ERROR.unavailable)
    if (version !== EPIC_TERMS.version) {
      throw new UnrealError(`WASD Engine asks to accept the version of Epic's license of ${EPIC_TERMS.version}, not ${version}. Read it again.`, UNREAL_ERROR.argument)
    }
    const record = { version, exportNotice: EXPORT_NOTICE, acceptedAt: new Date().toISOString() }
    await writeFileAtomic(join(this.options.dataRoot, AGREEMENT_FILE), `${JSON.stringify(record)}\n`, { mode: 0o644 })
    this.pressed = true
    return await this.install(signal, true)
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
   * End the compilation or the downloads and the watch for the engine, and tell the watchers of no change that follows.
   * @returns once the compilation or the downloads deleted what they left, which an app that quits at once would keep.
   */
  async dispose(): Promise<void> {
    this.watchers.clear()
    this.lifetime.abort(new Error('The Unreal plugin stopped.'))
    await Promise.allSettled([this.building, this.completing, ...this.targets.values()])
  }

  private set(status: UnrealStatus): void {
    const before = JSON.stringify(this.status)
    this.status = status
    if (JSON.stringify(status) !== before) for (const watcher of [...this.watchers]) watcher()
  }

  /**
   * Publish what a look found, unless a compilation or a download runs, which publishes how it goes itself. Why the last
   * one failed stays until the next, while a look finds the same work to do or cannot look; once it finds other work,
   * such as a plugin update after another Host installed the engine, or none, the failure goes.
   */
  private publish(found: UnrealStatus): void {
    if (this.building !== undefined) return
    const work = workOf(found)
    if (found.state !== 'failed' && this.failure?.work !== work) this.failure = undefined
    this.set(work === undefined ? found : this.failure?.status ?? found)
  }

  /**
   * Look at the installation; what keeps it from looking, such as a full disk, is a status too. With `reuse`, compilers
   * count as the last look found them, missing ones for `checkIntervalMs`, without asking the system again.
   */
  private async look(reuse: boolean): Promise<UnrealStatus> {
    try {
      return await this.find(reuse)
    } catch (error) {
      return { state: 'failed', message: `WASD Engine could not look for Unreal Engine: ${(error as Error).message}` }
    }
  }

  /**
   * An explicit engine folder opts out of managed installation. Otherwise check the managed build before looking
   * for Epic's engine or compilers. Pending consent and download errors keep the same choice on the next attempt.
   */
  private async find(reuse: boolean): Promise<UnrealStatus> {
    const { platform, search, ownBuild } = this.options
    if (platform === undefined) return { state: 'unsupported' }
    const own = ownBuild === undefined || search.root !== '' ? undefined : await ownBuild.find(await this.sourceDigits())
    switch (own?.state) {
      case 'installed': return await this.accepted() ? { state: 'ready', engine: own.engine, plugin: own.plugin } : { state: 'missing', needs: 'agreement', installed: true }
      case 'downloadable':
        // The build downloads only once the user accepted the license in this run; the plugin alone, for a build that is
        // there, once the user accepted it at all, as for an update of WASD Engine.
        if (own.pluginOnly === true ? await this.accepted() : this.pressed) return { state: 'downloadable' }
        return { state: 'missing', needs: 'agreement', ...own.bytes === undefined ? {} : { bytes: own.bytes }, ...own.pluginOnly === true ? { installed: true } : {} }
      case 'failed': return { state: 'failed', message: own.message }
      case 'unavailable':
      case undefined:
        break
      /* v8 ignore next -- closed OwnBuildFound union exhaustiveness guard */
      default: return assertNever(own, 'OwnBuildFound')
    }
    const found = await findEngine(search, platform)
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
   * Read the own build's manifest in the background, so that the view tells the download's size. One read runs at a
   * time, none follows one that succeeded, and one that failed is followed by the first view `checkIntervalMs` later.
   */
  private sizeDownload(ownBuild: OwnBuildSource): void {
    if (this.sized || Date.now() - this.unsized < this.options.checkIntervalMs) return
    this.sized = true
    ownBuild.readManifest(this.lifetime.signal).then(async () => { await this.view() }, (_unread: unknown) => {
      // Without the manifest the view tells no size until a later read succeeds, such as once the network is back.
      this.sized = false
      this.unsized = Date.now()
    }).catch((_watcherFailed: unknown) => {
      // Only a watcher that threw fails the view, which then told the size to the watchers before it.
    })
  }

  /**
   * Download the add-ons that WASD Engine's own build lacks, once it is ready, for a user who builds games with Unreal: an
   * earlier version of WASD Engine installed the build without them. The user accepted Epic's license by then, and the
   * build stays usable meanwhile.
   */
  private completeBuild(): void {
    const { status, options: { ownBuild, wanted } } = this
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

  /** Look again and again while the user installs the engine or the compilers, and compile the plugin once both are there. */
  private watchForUser(): void {
    if (this.watching || !this.waitsForUser()) return
    this.watching = true
    const { signal } = this.lifetime
    const watch = async (): Promise<void> => {
      while (this.waitsForUser()) {
        await delay(this.options.checkIntervalMs, undefined, { signal })
        this.publish(await this.look(false))
      }
      this.watching = false
      // What another call installs, or could not install, is not tried again.
      if (this.options.wanted() && this.building === undefined && this.failure === undefined) await this.install(signal)
    }
    watch().catch((_stopped: unknown) => {
      // Only the plugin's end rejects the watch; every other failure is a status.
    })
  }

  private waitsForUser(): boolean {
    const { status } = this
    const installs = status.state === 'missing' ? status.needs !== 'agreement' : status.state === 'installing' && status.phase === 'external'
    return installs && this.options.wanted()
  }

  /** Compile the plugin or download the own build, and publish how it went; a failure becomes the status. */
  private async settle(name: string | undefined, work: () => Promise<void>): Promise<void> {
    this.failure = undefined
    try {
      await work()
    } catch (error) {
      const { message } = error as Error
      this.failure = { status: { state: 'failed', message, ...error instanceof WrongBuildError ? { wrongFile: true } : {} }, work: name }
    }
    const status = this.failure?.status ?? await this.look(false)
    this.building = undefined
    this.set(status)
  }

  /** Download the own build, and publish its progress once per percent. */
  private async download(ownBuild: OwnBuildSource): Promise<void> {
    let shown = ''
    await ownBuild.install(await this.sourceDigits(), (progress) => {
      const { phase, receivedBytes = 0, totalBytes = 0 } = progress
      const step = `${phase}:${totalBytes === 0 ? 0 : Math.floor(receivedBytes / totalBytes * 100)}`
      if (step === shown) return
      shown = step
      this.set({ state: 'installing', ...progress })
    }, this.lifetime.signal, this.pressed)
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

/**
 * Name the work that a status asks of WASD Engine: compiling the plugin for one engine, or downloading WASD Engine's own
 * build.
 * @param status - what a look found.
 * @returns the work's name, or undefined for a status that asks none.
 */
function workOf(status: UnrealStatus): string | undefined {
  if (status.state === 'uncompiled') return `compile ${status.engine.root} ${status.engine.build}`
  return status.state === 'downloadable' ? 'download' : undefined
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
            + 'Only the user can accept it.'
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
