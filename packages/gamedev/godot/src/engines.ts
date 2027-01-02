/**
 * Other engines whose games run in the Game tab beside Godot's, such as Unreal Engine. An engine's plugin registers on
 * `ctx.godot` how it finds its projects, starts its game, exports it, and how ready it is. Its game runs as a `GodotRun`
 * whose process speaks the harness protocol (`protocol.ts`), so the Game tab shows, plays, pauses, and stops it as it
 * does a Godot game, and the run limits count it.
 * @module @deepseek-ai/dsh-godot/src/engines
 */
import { relative, resolve, sep } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GameEngineId } from '@deepseek-ai/dsh-game-engines'
import { untilAborted } from './abort.ts'
import type { EngineOutputLine } from './output.ts'
import { GodotProjectError, resolveGodotProject, type GodotProject } from './project.ts'
import type {
  GameExportPlatform, GodotDesktopExport, GodotDesktopExportRequest, GodotRunRequest, GodotRuntimeKind, GodotRuntimeView,
  GodotWebExport, GodotWebExportRequest,
} from './types.ts'

/** The runtime kinds of the engines beside Godot. */
export type OtherEngineKind = Exclude<GodotRuntimeKind, 'libgodot'>

/** How a run starts another engine's game, in place of the Godot runtime. */
export interface GameEngineLaunch {
  /** The engine. */
  readonly kind: OtherEngineKind
  /** The engine's name in messages, such as `Unreal`. */
  readonly title: string
  /**
   * Name the build that started this game without resolving the engine again.
   * @param reported - version reported by the running game.
   * @returns the version to display, including any required attribution.
   */
  formatVersion?(reported: string): string
  /** The tool that starts its game, which messages tell the agent to call. */
  readonly runTool: string
  /** What game code calls to quit, which the message of a game that quit by itself names. */
  readonly quitCall: string
  /** Environment variables of the process, over the Host's; undefined removes one. */
  readonly env: Readonly<Record<string, string | undefined>>
  /**
   * Get the game ready to start, such as building its code; the run is `importing` meanwhile.
   * @param signal - cancellation; it ends every process this started.
   * @returns the messages to log, oldest first.
   * @throws {Error} whose message says why the game cannot start.
   */
  prepare(signal: AbortSignal): Promise<readonly EngineOutputLine[]>
  /**
   * The command that starts the game.
   * @param port - loopback port of the run's server, which the game's harness connects to.
   * @param token - token that the harness presents.
   * @returns the argv.
   */
  argv(port: number, token: string): readonly string[]
  /**
   * Read the process output that the harness did not send as log entries.
   * @param text - output text of one stream.
   * @param stream - the stream.
   * @returns the messages to log.
   */
  parseOutput(text: string, stream: 'stdout' | 'stderr'): readonly EngineOutputLine[]
  /**
   * Quote the part of the process output that says why a start failed or the game crashed, for the run's message.
   * @param text - the collected output of one stream.
   * @param lines - most lines to quote.
   * @returns the lines, or an empty string when the output has none.
   */
  failureOutput(text: string, lines: number): string
  /**
   * Find the project's files that changed, came, or went since {@link prepare} got the game ready, which it does not know.
   * @param signal - cancellation.
   * @returns the files relative to the project's folder, in name order.
   */
  changedFiles(signal: AbortSignal): Promise<readonly string[]>
}

/** A game that another engine's plugin resolved for a start. */
export interface GameEngineGame {
  /** The project: its folder, its name, and the map it opens by default. */
  readonly project: GodotProject
  /** The map to open instead of the project's own. */
  readonly scene?: string
  /** Size of the picture in pixels. */
  readonly size?: { readonly width: number; readonly height: number }
  /** How the game starts. */
  readonly launch: GameEngineLaunch
  /**
   * Frames per second and the largest width in pixels of the picture that a window gets which cannot show the game's
   * own; the plugin's configured `streamFps` and `streamMaxWidth` without it.
   */
  readonly stream?: { readonly fps: number; readonly maxWidth: number }
  /** Run slots that the game takes, as many as the Godot games that need as much memory as it does; 1 without it. */
  readonly runSlots?: number
  /** Deadline from launch to the harness handshake, in milliseconds. */
  readonly startTimeoutMs: number
  /** Grace between asking the game to quit and terminating it, in milliseconds. */
  readonly stopGraceMs: number
}

/** How ready an engine is, as the Game tab shows it. */
export interface EngineReadiness {
  /**
   * Resolve the current view.
   * @param signal - cancellation.
   * @returns the view.
   */
  view(signal: AbortSignal): Promise<GodotRuntimeView>
  /** @returns the latest view without resolving it again. */
  latest(): GodotRuntimeView
  /**
   * Observe changes of the view.
   * @param listener - called after each change.
   * @returns the unsubscriber.
   */
  watch(listener: () => void): () => void
}

/** A game project, whichever engine made it. */
export interface GameProject {
  /** The engine. */
  readonly engine: GameEngineId
  /** The absolute project folder. */
  readonly dir: string
  /** The project's name, when it has one. */
  readonly name?: string
}

/**
 * How another engine exports its games. The project folder of each request is the one that {@link GameEngineProvider.project}
 * found, and its output folder one that an export may empty, which holds neither the project nor the user's other files.
 */
export interface GameEngineExporter {
  /**
   * Tell why this computer cannot export a project for a platform, without a wait for an engine that is not ready.
   * @param projectDir - absolute project folder.
   * @param platform - the platform.
   * @param signal - cancellation.
   * @returns whole sentences that say why and what would change it, or undefined when it can export the project, or when
   *   only the export can tell.
   */
  unavailable(projectDir: string, platform: GameExportPlatform, signal: AbortSignal): Promise<string | undefined>
  /**
   * Export a project for browsers.
   * @param request - project folder and output folder.
   * @param signal - cancellation; it ends the export.
   * @returns the exported files.
   * @throws {HarnessError} with the code {@link EXPORT_UNAVAILABLE}, before anything is built, when this computer cannot
   *   export the project for browsers.
   * @throws {Error} whose message says what failed.
   */
  exportWeb(request: GodotWebExportRequest, signal: AbortSignal): Promise<GodotWebExport>
  /**
   * Export a project for one desktop platform, as one ZIP file named after the game.
   * @param request - project folder, platform, and output folder.
   * @param signal - cancellation; it ends the export.
   * @returns the ZIP file.
   * @throws {HarnessError} with the code {@link EXPORT_UNAVAILABLE}, before anything is built, when this computer cannot
   *   export the project for the platform.
   * @throws {Error} whose message says what failed.
   */
  exportDesktop(request: GodotDesktopExportRequest, signal: AbortSignal): Promise<GodotDesktopExport>
}

/** An engine whose games run in the Game tab, as its plugin registers it. */
export interface GameEngineProvider extends EngineReadiness {
  /** The engine; its views name it as their `kind` in every state. */
  readonly kind: OtherEngineKind
  /** What marks a folder as its project, for messages, such as `a .uproject file`. */
  readonly projectFile: string
  /** How it exports its games. */
  readonly exporter: GameEngineExporter
  /** @returns whether the user builds games with it, so that a folder without a project counts as this engine's. */
  offered(): boolean
  /**
   * Look for this engine's project.
   * @param path - absolute folder, or the project's own file.
   * @param signal - cancellation.
   * @returns the folder and the name of the project there, or of the nearest one below a folder, or undefined when there
   *   is none.
   */
  project(path: string, signal: AbortSignal): Promise<Omit<GameProject, 'engine'> | undefined>
  /**
   * Tell whether none of the engine's builds runs a project because of its C++ code, so that the Game tab does not ask the
   * user to install the engine for it. Absent for an engine that runs every project.
   * @param dir - the project's folder, as {@link project} found it.
   * @param signal - cancellation.
   * @returns whether it does; false also while the project's files cannot be read, which the start of its game reports.
   */
  refusesCode?(dir: string, signal: AbortSignal): Promise<boolean>
  /**
   * Look out for what no call of this Host changes, such as an installation by another Host, and tell the watchers of the
   * view. Called once for each stream that reports the engine for the folder of its Session.
   * @param signal - ends the lookout, once the stream ended.
   */
  follow?(signal: AbortSignal): void
  /**
   * Resolve the game that a request starts.
   * @param agent - the Session's live Agent.
   * @param request - project, map, picture size, and arguments.
   * @param signal - cancellation.
   * @returns the game.
   * @throws {Error} whose message says why the game cannot start.
   */
  open(agent: Agent, request: GodotRunRequest, signal: AbortSignal): Promise<GameEngineGame>
  /**
   * Install what is missing, or join the running installation.
   * @param signal - ends this wait; the installation continues.
   * @returns the view once the installation settled.
   */
  install(signal: AbortSignal): Promise<GodotRuntimeView>
}

/** The Session whose engine a follow stream reports. */
export interface FollowedSession {
  /**
   * Find the folder the Session works in, without resuming the Session.
   * @param signal - cancellation.
   * @returns the absolute folder, which may be gone, or undefined when the Session cannot be read.
   */
  folder(signal: AbortSignal): Promise<string | undefined>
  /** @returns the runtime of the Session's current or most recent game. */
  running(): GodotRuntimeKind | undefined
  /**
   * Observe changes of the Session's game.
   * @param listener - called after each change.
   * @returns the unsubscriber.
   */
  watch(listener: () => void): () => void
}

/** What the engines tell a follow stream. */
interface Follower {
  /** The readiness of an engine changed. */
  readiness(): void
  /** An engine came or went, or the user builds games with other engines than before. */
  engines(): void
}

/** The nearest project and the provider that owns it, absent for Godot. */
interface FoundProject {
  readonly project: GameProject
  readonly provider?: GameEngineProvider
}

function depth(root: string, dir: string): number {
  const path = relative(root, dir)
  if (path === '') return 0
  return path.split(sep).length
}

/** The registered engines beside Godot, and which engine a folder or a Session belongs to. */
export class GameEngines {
  private readonly providers = new Map<OtherEngineKind, GameEngineProvider>()
  private readonly followers = new Set<Follower>()

  /**
   * @param godot - Godot's own readiness.
   * @param offersGodot - tells whether the user builds games with Godot.
   * @param picked - reads the engine that the user picked for a project folder and builds games with, undefined without one.
   */
  constructor(
    private readonly godot: EngineReadiness,
    private readonly offersGodot: () => boolean,
    private readonly picked: (folder: string) => Promise<GameEngineId | undefined>,
  ) {}

  /**
   * Register an engine.
   * @param provider - the engine.
   * @returns the disposer that withdraws it.
   * @throws {Error} when a provider of the same engine is registered.
   */
  register(provider: GameEngineProvider): () => void {
    if (this.providers.has(provider.kind)) throw new Error(`Godot plugin: the engine ${provider.kind} is already registered.`)
    this.providers.set(provider.kind, provider)
    const unwatch = provider.watch(() => { for (const follower of [...this.followers]) follower.readiness() })
    this.changed()
    return () => {
      unwatch()
      this.providers.delete(provider.kind)
      this.changed()
    }
  }

  /**
   * Find a registered engine.
   * @param kind - the engine.
   * @returns its provider, or undefined for Godot and for an engine that no plugin registered.
   */
  find(kind: GodotRuntimeKind): GameEngineProvider | undefined {
    return kind === 'libgodot' ? undefined : this.providers.get(kind)
  }

  /**
   * Find the other engine whose project a request names. The nearest project wins, with Godot first on a tie.
   * @param workingDirectory - absolute folder that the requested one is relative to.
   * @param requested - project folder the request names.
   * @param signal - cancellation.
   * @returns the engine, or undefined when the project is Godot's or there is none.
   */
  async engineOf(workingDirectory: string, requested: string | undefined, signal: AbortSignal): Promise<GameEngineProvider | undefined> {
    return (await this.otherProject(workingDirectory, requested, signal))?.provider
  }

  /**
   * Find the project of another engine that a request names, as {@link engineOf} finds its engine.
   * @param workingDirectory - absolute folder that the requested one is relative to.
   * @param requested - project folder the request names.
   * @param signal - cancellation.
   * @returns the project's folder and its engine, or undefined when the project is Godot's or there is none.
   */
  async otherProject(
    workingDirectory: string, requested: string | undefined, signal: AbortSignal,
  ): Promise<{ readonly dir: string; readonly provider: GameEngineProvider } | undefined> {
    if (this.providers.size === 0) return undefined
    const found = await this.look(workingDirectory, requested, signal)
    if (found instanceof GodotProjectError || found.provider === undefined) return undefined
    return { dir: found.project.dir, provider: found.provider }
  }

  /**
   * Find the project that a request names, whichever engine made it. The nearest project wins, with Godot first on a tie.
   * @param workingDirectory - absolute folder that the requested one is relative to.
   * @param requested - project folder the request names; undefined finds the nearest one in the working directory.
   * @param signal - cancellation.
   * @returns the project.
   * @throws {GodotProjectError} when there is none, with a message that names what each engine's project holds.
   */
  async project(workingDirectory: string, requested: string | undefined, signal: AbortSignal): Promise<GameProject> {
    const found = await this.look(workingDirectory, requested, signal)
    if (!(found instanceof GodotProjectError)) return found.project
    const others = [...this.providers.values()].filter(provider => provider.offered()).map(provider => provider.projectFile)
    if (others.length === 0) throw found
    throw new GodotProjectError(
      `No game project in ${found.directory}: it holds neither project.godot nor ${others.join(' nor ')}. Pass the folder of the game's project, or create the project first.`,
      found.directory,
    )
  }

  /** The project that a request names, with its engine's plugin unless it is Godot's; the error of Godot's search when there is none. */
  private async look(
    workingDirectory: string, requested: string | undefined, signal: AbortSignal,
  ): Promise<FoundProject | GodotProjectError> {
    let found: FoundProject | GodotProjectError
    try {
      const { dir, name } = await resolveGodotProject(workingDirectory, requested, signal)
      found = { project: { engine: 'godot', dir, ...name === undefined ? {} : { name } } }
      if (requested !== undefined || dir === workingDirectory) return found
    } catch (error) {
      if (!(error instanceof GodotProjectError)) throw error
      found = error
    }
    const path = requested === undefined ? workingDirectory : resolve(workingDirectory, requested)
    for (const provider of this.providers.values()) {
      const project = await provider.project(path, signal)
      if (project === undefined) continue
      if (found instanceof GodotProjectError || depth(path, project.dir) < depth(path, found.project.dir)) {
        found = { project: { engine: provider.kind, ...project }, provider }
      }
    }
    return found
  }

  /** The project that a folder holds, with its engine's plugin unless it is Godot's, or undefined for none of a known engine. */
  private async held(folder: string, signal: AbortSignal): Promise<FoundProject | undefined> {
    const found = await this.look(folder, undefined, signal)
    return found instanceof GodotProjectError ? undefined : found
  }

  /** Whether every engine that the user builds games with beside Godot is ready. */
  private othersReady(): boolean {
    return [...this.providers.values()].every(provider => !provider.offered() || provider.latest().state === 'ready')
  }

  /** The other engine that the user builds games with instead of Godot. */
  private chosenInstead(): GameEngineProvider | undefined {
    return this.offersGodot() ? undefined : [...this.providers.values()].find(provider => provider.offered())
  }

  /**
   * The other engine that a folder without a project is for: the one the user picked for it, else the one they build
   * games with instead of Godot.
   */
  private async expected(folder: string | undefined): Promise<GameEngineProvider | undefined> {
    const picked = folder === undefined ? undefined : await this.picked(folder)
    if (picked === undefined) return this.chosenInstead()
    return picked === 'godot' ? undefined : this.providers.get(picked)
  }

  /**
   * The readiness that a Session's follow stream reports: the engine's whose game the Session runs or ran, else whose
   * project its folder holds, else, for a folder without a project, the engine's the user picked for it or builds games
   * with. Watching it looks at the folder, and again after the engines {@link changed}; a look may take seconds in a
   * folder with many folders below it. A `view` waits for the look only while an engine that the user builds games with
   * is not ready, because the Game tab names such an engine; it looks the same for every engine that is ready. While the
   * engine is not ready, the views say when none of its builds runs the project of the folder.
   * @param session - the followed Session.
   * @returns the readiness.
   */
  follow(session: FollowedSession): EngineReadiness {
    let found = this.chosenInstead()
    let refused = false
    let looked = Promise.resolve()
    const current = (): EngineReadiness => {
      const running = session.running()
      return (running === undefined ? found : this.find(running)) ?? this.godot
    }
    // Once a game of the engine ran, or can run, its messages say what the engine does not run.
    const shown = (view: GodotRuntimeView): GodotRuntimeView => (
      refused && view.state !== 'ready' && session.running() === undefined ? { ...view, cppCode: true } : view)
    const look = async (signal: AbortSignal): Promise<void> => {
      const folder = this.providers.size === 0 ? undefined : await session.folder(signal)
      const held = folder === undefined ? undefined : await this.held(folder, signal)
      found = held === undefined ? await this.expected(folder) : held.provider
      // The stream reads the latest view of the engine that it is told of.
      const { state } = await current().view(signal)
      refused = state !== 'ready' && held?.provider?.refusesCode !== undefined && await held.provider.refusesCode(held.project.dir, signal)
      signal.throwIfAborted()
    }
    return {
      view: async (signal) => {
        if (session.running() === undefined) {
          const view = await current().view(signal)
          if (view.state === 'ready' && this.othersReady()) return view
          await untilAborted(looked, signal)
        }
        return shown(await current().view(signal))
      },
      latest: () => shown(current().latest()),
      watch: (listener) => {
        let told = { engine: current(), refused }
        const tell = (): void => {
          const engine = current()
          if (engine === told.engine && refused === told.refused) return
          told = { engine, refused }
          listener()
        }
        const unwatchSession = session.watch(tell)
        const unwatchGodot = this.godot.watch(listener)
        const stop = new AbortController()
        const lookouts = new Set<GameEngineProvider>()
        const lookOut = (): void => {
          if (found === undefined || lookouts.has(found)) return
          lookouts.add(found)
          found.follow?.(stop.signal)
        }
        const follower: Follower = {
          readiness: listener,
          engines: () => {
            looked = looked.then(() => look(stop.signal)).then(tell).then(lookOut).catch((error: unknown) => {
              // The stream ended, or the folder cannot be read: the stream keeps the engine that it shows.
              void error
            })
          },
        }
        follower.engines()
        this.followers.add(follower)
        return () => {
          stop.abort()
          unwatchSession()
          unwatchGodot()
          this.followers.delete(follower)
        }
      },
    }
  }

  /**
   * Make the follow streams look again whose project their folder holds: an engine came or went, or the user's choice of
   * engines changed.
   */
  changed(): void {
    for (const follower of [...this.followers]) follower.engines()
  }
}
