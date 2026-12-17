/**
 * How far Unreal Engine is usable on this computer, and what WASD Engine itself installs for it. The user installs
 * Unreal Engine from Epic Games and Xcode from Apple; once both are there, WASD Engine compiles its own plugin for that
 * build of the engine into its data folder, so nothing changes in the engine or in the user's projects.
 * @module @deepseek-ai/dsh-unreal/src/installation
 */
import { cp, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runCommand, untilAborted, type CommandHost, type CommandResult } from './command.ts'
import { findEngine, type EngineSearch, type UnrealEngine } from './engine.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, listFolder } from './files.ts'
import { clip } from './report.ts'

/** An Unreal Engine that is ready to run games and the editor. */
export interface ReadyUnreal {
  /** The engine. */
  readonly engine: UnrealEngine
  /** The `.uplugin` file of WASD Engine's plugin, compiled for this build of the engine. */
  readonly plugin: string
}

/** How far Unreal Engine is usable. */
export type UnrealStatus =
  /** WASD Engine runs Unreal only on Macs with Apple silicon. */
  | { readonly state: 'unsupported' }
  /** The user must install the engine or Xcode. */
  | { readonly state: 'missing'; readonly needs: 'engine' | 'xcode' }
  /** Epic's launcher installs the engine, or WASD Engine compiles its plugin. */
  | { readonly state: 'installing'; readonly phase: 'external' | 'preparing' }
  /** Both are there, and WASD Engine's plugin is not compiled for this build of the engine yet. */
  | { readonly state: 'uncompiled'; readonly engine: UnrealEngine }
  | { readonly state: 'ready' } & ReadyUnreal
  /** Compiling the plugin failed, or the look at the installation, such as on a full disk. */
  | { readonly state: 'failed'; readonly message: string }

/** What an installation needs from its plugin. */
export interface InstallationOptions {
  /** The computer's `process.platform` and `process.arch`. */
  readonly platform: string
  readonly arch: string
  /** Where to look for the engine. */
  readonly search: EngineSearch
  /** The folder that holds the compiled plugin. */
  readonly dataRoot: string
  /** Copies the plugin's source out of the app, to a folder whose parent is named by its content. */
  readonly source: () => Promise<string>
  /** Runs the developer tools. */
  readonly commands: CommandHost
  /** Deadline of compiling the plugin, and of a download of Apple's Metal compiler, in milliseconds. */
  readonly buildTimeoutMs: number
  /** Milliseconds between two looks for an engine or an Xcode that the user installs. */
  readonly checkIntervalMs: number
  /** Whether the user builds games with Unreal, so that WASD Engine watches for the engine. */
  readonly wanted: () => boolean
}

/** The plugin's module, which names the source folder, the compiled folder's `.uplugin`, and the library. */
const PLUGIN_FILE = 'WasdEngine.uplugin'

/** Deadline of the commands that only look at the developer tools, in milliseconds. */
const LOOK_TIMEOUT_MS = 60_000

/** Most lines of a failed command that its message quotes, and most characters of each. */
const FAILURE_LINES = 6
const FAILURE_CHARS = 500

/**
 * Unreal's tools print `File.cpp(12): error: …`, `File.cpp:12:3: error: …`, and `ERROR: …`; Apple's linker `ld: …` and
 * `duplicate symbol …`.
 */
const ERROR_LINE = /(?:^|[\s:)])error(?: [A-Z]+\d+)?:|^ld: |^duplicate symbol /iu

/** The linker's line for a function or variable that has no definition; the next line names the code that uses it. */
const UNDEFINED_LINE = /^".+", referenced from:$/u

/** Why Unreal cannot run while the plugin compiles. */
const PREPARING = 'WASD Engine is still preparing its plugin for Unreal Engine; try again in a minute.'

/**
 * Say why a build stopped, from its output: the first errors that the compiler, the linker, or the build tool printed,
 * or its last lines when it named none.
 * @param result - the command's result.
 * @returns the lines.
 */
export function buildFailure(result: CommandResult): string {
  const lines = `${result.stdout}\n${result.stderr}`.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '')
  const errors = [...new Set(lines.flatMap((line, index) => {
    if (UNDEFINED_LINE.test(line)) return [['undefined symbol', line, ...lines.slice(index + 1, index + 2)].join(' ')]
    return ERROR_LINE.test(line) ? [line] : []
  }))]
  return (errors.length > 0 ? errors.slice(0, FAILURE_LINES) : lines.slice(-FAILURE_LINES)).map(line => clip(line, FAILURE_CHARS)).join('\n')
}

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
  /** Whether the watch for an engine or an Xcode runs. */
  private watching = false
  /** The folder of the tools of the Xcode that Apple's tools use, once found. */
  private xcode: string | undefined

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
   * Compile the plugin, or join the running compilation. An engine or an Xcode that the user must install first stays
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
    const { platform, arch, search } = this.options
    if (platform !== 'darwin' || arch !== 'arm64') return { state: 'unsupported' }
    const found = await findEngine(search)
    if (found === undefined) return { state: 'missing', needs: 'engine' }
    if (found === 'installing') return { state: 'installing', phase: 'external' }
    if (!await this.hasXcode()) return { state: 'missing', needs: 'xcode' }
    const { engine } = found
    const plugin = join(this.pluginFolder(engine, await this.options.source()), PLUGIN_FILE)
    return await exists(plugin, 'file') ? { state: 'ready', engine, plugin } : { state: 'uncompiled', engine }
  }

  /** Where the plugin compiled for an engine goes: an update of either compiles it again. */
  private pluginFolder(engine: UnrealEngine, source: string): string {
    return join(this.options.dataRoot, 'plugin', `${engine.build}-${basename(dirname(source))}`)
  }

  /** Whether Apple's tools come from an Xcode: its command line tools alone cannot compile Unreal's code. */
  private async hasXcode(): Promise<boolean> {
    if (this.xcode === undefined || !await exists(this.xcode, 'folder')) {
      const { stdout } = await this.run(['/usr/bin/xcode-select', '-p'], LOOK_TIMEOUT_MS)
      const folder = stdout.trim()
      this.xcode = folder.includes('.app/') && await exists(folder, 'folder') ? folder : undefined
    }
    return this.xcode !== undefined
  }

  private async run(argv: readonly string[], timeoutMs: number, env: Readonly<Record<string, string>> = {}): Promise<CommandResult> {
    return await runCommand(this.options.commands, { argv, cwd: '/', env, timeoutMs, signal: this.lifetime.signal })
  }

  /** Look again and again while the user installs the engine or Xcode, and compile the plugin once both are there. */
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
    const { dataRoot, buildTimeoutMs } = this.options
    await this.requireMetalCompiler()
    const source = await this.options.source()
    const root = join(dataRoot, 'plugin')
    await mkdir(root, { recursive: true })
    const work = await mkdtemp(join(root, '.build-'))
    // The build tool writes beside the source, so it gets a copy of its own.
    await cp(source, join(work, 'source'), { recursive: true })
    const result = await this.run([
      join(engine.root, 'Engine', 'Build', 'BatchFiles', 'RunUAT.sh'), 'BuildPlugin',
      `-Plugin=${join(work, 'source', PLUGIN_FILE)}`, `-Package=${join(work, 'out')}`,
      '-HostPlatforms=Mac', '-NoTargetPlatforms', '-architecture_Mac=arm64', '-unattended', '-utf8output', '-nop4', '-WaitForUATMutex',
    ], buildTimeoutMs, automationEnv(engine, join(work, 'logs')))
    if (result.timedOut) throw new Error(`Compiling WASD Engine's plugin for Unreal Engine took longer than ${Math.round(buildTimeoutMs / 60_000)} minutes.`)
    if (result.exitCode !== 0) throw new Error(`WASD Engine's plugin for Unreal Engine ${engine.version} did not compile:\n${buildFailure(result)}`)
    const folder = this.pluginFolder(engine, source)
    await rm(join(work, 'out', 'Intermediate'), { recursive: true, force: true })
    await rm(folder, { recursive: true, force: true })
    await rename(join(work, 'out'), folder)
    // What is left are the compiler's own files and plugins for earlier engines and sources.
    for (const entry of await listFolder(root)) {
      if (entry.name !== basename(folder)) await rm(join(root, entry.name), { recursive: true, force: true })
    }
  }

  /** Make sure that Apple's Metal compiler is there, which Unreal compiles shaders with and newer Xcodes download apart. */
  private async requireMetalCompiler(): Promise<void> {
    const works = async (): Promise<boolean> => (await this.run(['/usr/bin/xcrun', '--sdk', 'macosx', 'metal', '--version'], LOOK_TIMEOUT_MS)).exitCode === 0
    if (await works()) return
    const download = await this.run(['/usr/bin/xcodebuild', '-downloadComponent', 'MetalToolchain'], this.options.buildTimeoutMs)
    if (await works()) return
    throw new Error('Unreal Engine needs Apple\'s Metal compiler, which Xcode could not download. Open Xcode once to accept its license, then run '
      + `"xcodebuild -downloadComponent MetalToolchain" in Terminal.\n${buildFailure(download)}`)
  }
}

/**
 * The environment of Unreal's build tools, whose own files go to a folder of WASD Engine's.
 * @param engine - the engine.
 * @param logs - folder for the tools' logs.
 * @returns the environment entries.
 */
export function automationEnv(engine: UnrealEngine, logs: string): Readonly<Record<string, string>> {
  return { uebp_LOCAL_ROOT: engine.root, uebp_LogFolder: logs, uebp_FinalLogFolder: logs }
}

/**
 * Say in a sentence why Unreal Engine cannot run now and what the user can do.
 * @param status - a status other than `ready`.
 * @param version - the release WASD Engine uses, `major.minor`.
 * @returns the message.
 */
export function statusMessage(status: Exclude<UnrealStatus, { readonly state: 'ready' }>, version: string): string {
  switch (status.state) {
    case 'unsupported': return 'WASD Engine runs Unreal Engine only on Macs with Apple silicon.'
    case 'installing':
      if (status.phase === 'external') return `The Epic Games Launcher is still installing Unreal Engine ${version}; try again once it has finished.`
      return PREPARING
    case 'uncompiled': return PREPARING
    case 'missing':
      return status.needs === 'xcode'
        ? 'Unreal Engine needs Xcode, which the user installs from the App Store and opens once.'
        : `Unreal Engine ${version} is not installed. The user installs it with the Epic Games Launcher from https://www.unrealengine.com/download.`
    case 'failed': return status.message
  }
}
