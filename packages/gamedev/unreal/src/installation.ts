/**
 * How far Unreal Engine is usable on this computer, and what WASD Engine itself installs for it. The user installs
 * Unreal Engine from Epic Games and the compilers of the computer's system, Xcode or Visual Studio; once both are there,
 * WASD Engine compiles its own plugin for that build of the engine into its data folder, so nothing changes in the
 * engine or in the user's projects.
 * @module @deepseek-ai/dsh-unreal/src/installation
 */
import { cp, mkdir, mkdtemp } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { buildToolFailure, runBuildTool } from './build-tools.ts'
import { runCommand, untilAborted, type CommandHost, type CommandResult } from './command.ts'
import { INSTALL_HELP, type DeveloperTools } from './developer-tools.ts'
import { findEngine, type EngineSearch, type UnrealEngine } from './engine.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, listFolder, moveFolder, removeUnneeded } from './files.ts'
import type { UnrealPlatform } from './platform.ts'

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
  /** Epic's launcher installs the engine, or WASD Engine compiles its plugin. */
  | { readonly state: 'installing'; readonly phase: 'external' | 'preparing' }
  /** Both are there, and WASD Engine's plugin is not compiled for this build of the engine yet. */
  | { readonly state: 'uncompiled'; readonly engine: UnrealEngine }
  | { readonly state: 'ready' } & ReadyUnreal
  /** Compiling the plugin failed, or the look at the installation, such as on a full disk. */
  | { readonly state: 'failed'; readonly message: string }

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
  /** Milliseconds between two looks for an engine or compilers that the user installs. */
  readonly checkIntervalMs: number
  /** Whether the user builds games with Unreal, so that WASD Engine watches for the engine. */
  readonly wanted: () => boolean
}

/** The plugin's module, which names the source folder, the compiled folder's `.uplugin`, and the library. */
const PLUGIN_FILE = 'WasdEngine.uplugin'

/** Why Unreal cannot run while the plugin compiles. */
const PREPARING = 'WASD Engine is still preparing its plugin for Unreal Engine; try again in a minute.'

/** The installation of Unreal Engine as this computer has it. */
export class UnrealInstallation {
  private readonly watchers = new Set<() => void>()
  /** Ends the compilation and the watch for the engine when the plugin stops. */
  private readonly lifetime = new AbortController()
  private status: UnrealStatus = { state: 'missing', needs: 'engine' }
  /** The running compilation, which reports its own status. */
  private building: Promise<void> | undefined
  /** Why the last compilation failed, until the next one: the same source and engine would fail again. */
  private failure: UnrealStatus | undefined
  /** Whether the watch for an engine or compilers runs. */
  private watching = false
  /** The folder of the compilers, once found. */
  private compilers: string | undefined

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
   * Look at the installation.
   * @returns how far Unreal is usable now.
   */
  async view(): Promise<UnrealStatus> {
    const found = await this.look()
    if (this.building === undefined) this.set(found.state === 'uncompiled' ? this.failure ?? found : found)
    this.watchForUser()
    return this.status
  }

  /**
   * Compile the plugin, or join the running compilation. An engine or compilers that the user must install first stay
   * `missing`.
   * @param signal - ends this wait; the compilation goes on.
   * @returns the status once the compilation settled.
   */
  async install(signal: AbortSignal): Promise<UnrealStatus> {
    const found = await this.look()
    if (this.building === undefined) {
      if (found.state === 'uncompiled') {
        this.building = this.build(found.engine)
        this.set({ state: 'installing', phase: 'preparing' })
      } else this.set(found)
    }
    this.watchForUser()
    await untilAborted(this.building ?? Promise.resolve(), signal)
    return this.status
  }

  /**
   * The engine and the plugin for a run. A plugin that is not compiled yet is compiled first.
   * @param signal - ends this wait; the compilation goes on.
   * @returns both.
   * @throws {UnrealError} `UNREAL_UNAVAILABLE` whose message says what is missing.
   */
  async require(signal: AbortSignal): Promise<ReadyUnreal> {
    const status = await this.install(signal)
    if (status.state === 'ready') return status
    throw new UnrealError(statusMessage(status, this.options.search.version), UNREAL_ERROR.unavailable)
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

  /** End the compilation and the watch for the engine, and tell the watchers of no change that follows. */
  dispose(): void {
    this.watchers.clear()
    this.lifetime.abort(new Error('The Unreal plugin stopped.'))
  }

  private set(status: UnrealStatus): void {
    const before = JSON.stringify(this.status)
    this.status = status
    if (JSON.stringify(status) !== before) for (const watcher of [...this.watchers]) watcher()
  }

  /** Look at the installation; what keeps it from looking, such as a full disk, is a status too. */
  private async look(): Promise<UnrealStatus> {
    try {
      return await this.find()
    } catch (error) {
      return { state: 'failed', message: `WASD Engine could not look for Unreal Engine: ${(error as Error).message}` }
    }
  }

  private async find(): Promise<UnrealStatus> {
    const { platform, search } = this.options
    if (platform === undefined) return { state: 'unsupported' }
    const found = await findEngine(search, platform)
    if (found === undefined) return { state: 'missing', needs: 'engine' }
    if (found === 'installing') return { state: 'installing', phase: 'external' }
    if (!await this.hasCompilers(platform.developerTools)) return { state: 'missing', needs: platform.developerTools.need }
    const { engine } = found
    const plugin = join(this.pluginFolder(engine, await this.options.source()), PLUGIN_FILE)
    return await exists(plugin, 'file') ? { state: 'ready', engine, plugin } : { state: 'uncompiled', engine }
  }

  /** Where the plugin compiled for an engine goes: an update of either compiles it again. */
  private pluginFolder(engine: UnrealEngine, source: string): string {
    return join(this.options.dataRoot, 'plugin', `${engine.build}-${basename(dirname(source))}`)
  }

  /** Whether the compilers are there; the folder found last is asked first, since asking the system takes a program. */
  private async hasCompilers(tools: DeveloperTools): Promise<boolean> {
    if (this.compilers === undefined || !await exists(this.compilers, 'folder')) this.compilers = await tools.find(this.run)
    return this.compilers !== undefined
  }

  private readonly run = async (argv: readonly string[], timeoutMs: number): Promise<CommandResult> =>
    await runCommand(this.options.commands, { argv, cwd: homedir(), timeoutMs, signal: this.lifetime.signal })

  /** Look again and again while the user installs the engine or the compilers, and compile the plugin once both are there. */
  private watchForUser(): void {
    if (this.watching || !this.waitsForUser()) return
    this.watching = true
    const { signal } = this.lifetime
    const watch = async (): Promise<void> => {
      while (this.waitsForUser()) {
        await delay(this.options.checkIntervalMs, undefined, { signal })
        this.set(await this.look())
      }
      this.watching = false
      if (this.options.wanted()) await this.install(signal)
    }
    watch().catch((_stopped: unknown) => {
      // Only the plugin's end rejects the watch; every other failure is a status.
    })
  }

  private waitsForUser(): boolean {
    const { status } = this
    return (status.state === 'missing' || (status.state === 'installing' && status.phase === 'external')) && this.options.wanted()
  }

  /** Compile the plugin and publish how it went; a failure becomes the status. */
  private async build(engine: UnrealEngine): Promise<void> {
    this.failure = undefined
    try {
      await this.compile(engine)
    } catch (error) {
      this.failure = { state: 'failed', message: (error as Error).message }
    }
    const status = this.failure ?? await this.look()
    this.building = undefined
    this.set(status)
  }

  private async compile(engine: UnrealEngine): Promise<void> {
    const { commands, dataRoot, buildTimeoutMs: timeoutMs } = this.options
    const { platform } = engine
    await platform.developerTools.prepare(this.run, timeoutMs)
    const source = await this.options.source()
    const root = join(dataRoot, 'plugin')
    await mkdir(root, { recursive: true })
    const work = await mkdtemp(join(root, '.build-'))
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
    const folder = this.pluginFolder(engine, source)
    await removeUnneeded(join(work, 'out', 'Intermediate'))
    await removeUnneeded(folder)
    await moveFolder(join(work, 'out'), folder)
    // What is left are the compiler's own files and plugins for earlier engines and sources.
    for (const { name } of await listFolder(root)) {
      if (name !== basename(folder)) await removeUnneeded(join(root, name))
    }
  }
}

/**
 * Say in a sentence why Unreal Engine cannot run now and what the user can do.
 * @param status - a status other than `ready`.
 * @param version - the release WASD Engine uses, `major.minor`.
 * @returns the message.
 */
export function statusMessage(status: Exclude<UnrealStatus, { readonly state: 'ready' }>, version: string): string {
  switch (status.state) {
    case 'unsupported': return 'WASD Engine runs Unreal Engine on Macs with Apple silicon and on Windows PCs with an Intel or AMD processor.'
    case 'installing':
      if (status.phase === 'external') return `The Epic Games Launcher is still installing Unreal Engine ${version}; try again once it has finished.`
      return PREPARING
    case 'uncompiled': return PREPARING
    case 'missing':
      return status.needs === 'engine'
        ? `Unreal Engine ${version} is not installed. The user installs it with the Epic Games Launcher from https://www.unrealengine.com/download.`
        : INSTALL_HELP[status.needs]
    case 'failed': return status.message
  }
}
