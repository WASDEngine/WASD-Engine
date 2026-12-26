/**
 * The game engines that the user builds games with. The app ships none: the user picks Godot, Unreal Engine, or both in
 * the Desktop introduction and later in Settings, and each chosen engine installs then. Engine plugins register through
 * {@link GameEngines.provide} how their engine is installed, and ask {@link GameEngines.offers} whether agents get its
 * tools. The choice is the `engines` setting of this plugin's profile entry. A chosen engine that is missing installs
 * at once, and again at each start of the Host until it is there. The user also picks one of the engines for each new
 * game: the project keeps that pick ({@link GameEngines.projectEngine}), and an engine that the user builds no games
 * with yet joins the choice ({@link GameEngines.pickForProject}). The set-up of WASD Engine's tools, `toolSetup`, shows
 * how far the chosen engines are beside the other tools.
 * @module @deepseek-ai/dsh-game-engines
 */
import { isAbsolute } from 'node:path'
import type { Context, Volatile } from '@deepseek-ai/cordis'
// Type-only: the Loader's `loader/volatile-update` event and `fiber.entry`, the `workspace/game-project-created` event,
// and `ctx.settings`.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-api-workspace-controller'
import type {} from '@deepseek-ai/dsh-settings'
import type { ToolSetupCalls } from '@deepseek-ai/dsh-game-tool-setup'
import { stateChanges } from '@deepseek-ai/dsh-game-mcp/kit'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { readProjectEngine, writeProjectEngine } from './project-engine.ts'
import { engineOfFiles } from './project-files.ts'
import { engineSetup } from './setup.ts'
import type { GameEngineId, GameEnginesView, GameEngineView } from './types.ts'

export type * from './types.ts'

/** A saved choice: one engine, or `both`. */
export type GameEngineChoice = GameEngineId | 'both'

/** Plugin configuration. */
export interface Config {
  /**
   * The engines the user builds games with, which the window writes while the app runs; absent or null before the user
   * chose. Before a choice agents get the Godot tools, as in a Host whose user never sees the introduction, and nothing
   * installs by itself.
   */
  engines: Volatile<GameEngineChoice | null | undefined>
  /** Allow Epic to prepare stock MetaHumans on demand. Only Settings starts an interactive sign-in. */
  metaHumanCloud: Volatile<boolean>
}

/** The configuration as a profile writes it, before the Loader turns `engines` into a reference. */
type ConfigInput = { engines?: GameEngineChoice | null; metaHumanCloud?: boolean }

/** How an engine plugin installs its engine. */
export interface GameEngineProvider {
  /** The engine. */
  readonly id: GameEngineId
  /**
   * Look at the engine's installation. A rejection shows the engine as `failed` with the error's message.
   * @param signal - cancellation.
   * @returns how far the engine is usable now.
   */
  view(signal: AbortSignal): Promise<GameEngineView>
  /**
   * Install what WASD Engine installs by itself, or join the installation already running. An engine that its own
   * installer must install first stays `missing`, and one with {@link GameEngineView.wrongFile} `failed` unless `again`.
   * {@link GameEngineView.ownBuild} is not part of this, except where no other engine can run games.
   * @param signal - ends this wait; the installation continues.
   * @param again - whether the user asks for this installation.
   * @returns the view once the installation settled; a failed one is `failed`, not a rejection.
   */
  install(signal: AbortSignal, again?: boolean): Promise<GameEngineView>
  /**
   * Install WASD Engine's own build that {@link GameEngineView.ownBuild} shows beside the engine from its maker, as the user
   * asks, such as again after its download failed. Absent for an engine of which WASD Engine makes no build.
   * @param signal - ends this wait; the installation continues.
   * @returns the view once the installation settled.
   */
  installOwnBuild?(signal: AbortSignal): Promise<GameEngineView>
  /**
   * Observe changes of the view.
   * @param listener - called after each change.
   * @returns the unsubscriber.
   */
  watch(listener: () => void): () => void
  /**
   * Record that the user accepted the license of {@link GameEngineView.terms} or of {@link GameEngineView.ownBuild}, then
   * install what it is for. Absent for an engine without such a license.
   * @param version - the version of the license that the user read.
   * @param notice - the notice that the window showed with it, such as {@link UnrealExportNotice}; undefined from a window
   *   that names none.
   * @param signal - ends this wait; the installation continues.
   * @returns the view once the installation settled.
   * @throws {Error} for another version than the view's, such as after the license changed, and for another notice than the
   *   current one.
   */
  accept?(version: string, notice: string | undefined, signal: AbortSignal): Promise<GameEngineView>
  /**
   * Ask Epic to sign the user in, separately from any game or agent.
   * @param signal - cancellation when the user cancels or the provider stops.
   * @returns whether Epic confirmed sign-in.
   */
  connectMetaHuman?(signal: AbortSignal): Promise<boolean>
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * The user's choice of game engines changed.
     * @mode emit
     */
    'game-engines/changed'(): void
  }
  interface Context {
    /** The game engines the user builds games with, and their installation. */
    gameEngines: GameEngines
  }
}

/** Every engine, in display order. */
const ENGINE_IDS: readonly GameEngineId[] = ['godot', 'unreal']

/** The configuration field that holds the choice. */
const ENGINES_FIELD = 'engines'

/** The saved form of a choice, or undefined for a choice of no engine. */
function saved(engines: ReadonlySet<GameEngineId>): GameEngineChoice | undefined {
  if (engines.has('godot')) return engines.has('unreal') ? 'both' : 'godot'
  return engines.has('unreal') ? 'unreal' : undefined
}

/** Look at one engine; a provider that fails to tell shows as a failed installation, so the window still has the others. */
async function look(provider: GameEngineProvider, signal: AbortSignal): Promise<GameEngineView> {
  try {
    return await provider.view(signal)
  } catch (error) {
    signal.throwIfAborted()
    return { id: provider.id, state: 'failed', message: (error as Error).message }
  }
}

/** Host owner of the choice of game engines and of their installation. */
export default class GameEngines extends TypertRemoteService {
  static inject = ['typert']
  static Config: z<ConfigInput, Config> = z.object({
    engines: z.union(['godot', 'unreal', 'both', z.const(null)]).volatile(),
    metaHumanCloud: z.boolean().default(false).volatile(),
  })

  private readonly providers = new Map<GameEngineId, GameEngineProvider>()
  private readonly watchers = new Set<() => void>()
  /** Ends follow streams and waits for installations when the plugin stops. */
  private readonly lifetime = new AbortController()
  private signIn: { readonly stop: AbortController; readonly done: Promise<void> } | undefined
  private signInFailed = false
  /** Profile entry id whose `engines` a choice writes; undefined when the plugin runs without the Loader. */
  private readonly entryId: string | undefined

  /**
   * @param ctx - plugin context.
   * @param config - validated configuration.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'gameEngines', { namespace: 'gameEngines' })
    this.entryId = ctx.fiber.entry?.options.id
    ctx.effect(() => async () => {
      this.lifetime.abort(new Error('The game engines plugin stopped.'))
      await this.signIn?.done
    }, 'game-engines: lifetime')
    ctx.inject(['toolSetup'], (inner) => {
      for (const id of ENGINE_IDS) {
        const installation = engineSetup({
          view: async signal => await this.setupView(id, signal),
          install: async (signal, again) => await this.install(id, signal, again),
          watch: (listener) => {
            this.watchers.add(listener)
            return () => { this.watchers.delete(listener) }
          },
        })
        // The names of each engine's tools start with the engine. The character tool of the game add-ons imports a person with
        // the engine of the project, which is certain only for a user who builds games with one engine.
        const alone = (): boolean => ENGINE_IDS.every(other => this.offers(other) === (other === id))
        const calls = (): ToolSetupCalls[] => [{ prefix: `${id}_` }, ...alone() ? [{ prefix: 'game_create_human' }] : []]
        inner.effect(() => inner.toolSetup.provide({ id, installation, calls }), `game-engines: tool set-up of ${id}`)
      }
    })
    ctx.on('loader/volatile-update', (paths) => {
      if (!paths.some(path => path[0] === ENGINES_FIELD)) {
        if (paths.some(path => path[0] === 'metaHumanCloud')) this.changed()
        return
      }
      if (!this.offers('unreal')) this.signIn?.stop.abort()
      this.changed()
      ctx.emit('game-engines/changed')
      for (const provider of this.providers.values()) this.installChosen(provider)
    })
    ctx.on('workspace/game-project-created', async (path, picked) => {
      if (picked === undefined) return
      const engine = ENGINE_IDS.find(id => id === picked)
      if (engine === undefined) throw new Error(`WASD Engine builds no games with the game engine ${JSON.stringify(picked)}.`)
      try {
        await this.pickForProject(path, engine)
      } catch (error) {
        // The creation shows this to the user, who picked the engine moments ago.
        throw new Error(`The game engine picked for the project was not saved: ${(error as Error).message}`, { cause: error })
      }
    })
    ctx.on('game-mcp/project-engine', projectDir => this.projectEngine(projectDir))
  }

  /**
   * Register how an engine installs. A chosen engine that is missing starts to install at once.
   * @param provider - the engine's installation.
   * @returns the disposer that withdraws it.
   * @throws {Error} when a provider of the same engine is registered.
   */
  provide(provider: GameEngineProvider): () => void {
    if (this.providers.has(provider.id)) throw new Error(`Game engines plugin: ${provider.id} already has a provider.`)
    this.providers.set(provider.id, provider)
    const unwatch = provider.watch(() => { this.changed() })
    this.changed()
    this.installChosen(provider)
    return () => {
      if (provider.id === 'unreal') this.signIn?.stop.abort()
      unwatch()
      this.providers.delete(provider.id)
      this.changed()
    }
  }

  /**
   * The engines the user chose.
   * @returns them in display order, or undefined before a choice.
   */
  chosen(): readonly GameEngineId[] | undefined {
    const choice = this.config.engines.get()
    if (choice === null || choice === undefined) return undefined
    return choice === 'both' ? ENGINE_IDS : [choice]
  }

  /**
   * Whether agents get the engine's tools: the user chose it, or chose nothing yet and the engine is Godot.
   * @param id - the engine.
   * @returns whether its plugin offers its tools.
   */
  offers(id: GameEngineId): boolean {
    return this.chosen()?.includes(id) ?? id === 'godot'
  }

  /**
   * The engines that agents can use now. An engine that agents get no tools for is not looked at, so this never tells
   * that the user has one installed for something else.
   * @param signal - cancellation.
   * @returns the engines whose tools agents get and that are `ready`, in display order.
   */
  async usable(signal: AbortSignal): Promise<GameEngineId[]> {
    const offered = ENGINE_IDS.flatMap(id => this.offers(id) ? this.providers.get(id) ?? [] : [])
    const views = await Promise.all(offered.map(async provider => await look(provider, signal)))
    return views.filter(({ state }) => state === 'ready').map(({ id }) => id)
  }

  /**
   * Read the current choice before preparing a character.
   * @returns whether the owner allows Epic to prepare stock presets for Unreal.
   */
  usesMetaHumanCloud(): boolean {
    return this.offers('unreal') && this.config.metaHumanCloud.get()
  }

  /**
   * Start signing in for high-resolution stock MetaHumans, or cancel and turn off future requests.
   * @param enabled - the owner's choice in Settings.
   * @returns once sign-in starts or the opt-out is saved. The follow stream reports the sign-in result.
   * @throws {RemoteError} when Settings or the chosen Unreal provider is unavailable.
   */
  @Remote
  async setMetaHumanCloud(enabled: boolean): Promise<void> {
    const settings = this.ctx.get('settings')
    const entry = this.entryId
    if (settings === undefined || entry === undefined) {
      throw new RemoteError('game-engines/settings-unavailable', 'MetaHuman preferences require Settings and a profile entry.', {})
    }
    const save = async (): Promise<void> => {
      await settings.mutate(entry, [{ op: 'set', path: ['metaHumanCloud'], value: enabled }])
    }
    if (!enabled) {
      this.signIn?.stop.abort()
      await this.signIn?.done
      if (this.config.metaHumanCloud.get()) await save()
      this.signInFailed = false
      this.changed()
      return
    }
    const provider = this.providers.get('unreal')
    if (!this.offers('unreal') || provider?.connectMetaHuman === undefined) {
      throw new RemoteError('gateway/bad-request', 'Choose Unreal Engine before enabling MetaHuman services.', {})
    }
    if (this.signIn !== undefined || this.usesMetaHumanCloud()) return
    const stop = new AbortController()
    const signal = AbortSignal.any([stop.signal, this.lifetime.signal])
    this.signInFailed = false
    const done = provider.connectMetaHuman(signal).then(async (connected) => {
      if (signal.aborted) return
      if (connected) await save()
      else this.signInFailed = true
    }).catch(() => {
      // Never send authentication diagnostics to the window or the log.
      this.signInFailed = !signal.aborted
    }).finally(() => {
      this.signIn = undefined
      this.changed()
    })
    this.signIn = { stop, done }
    this.changed()
  }

  /**
   * Follow the choice and the engines for the window.
   * @param signal - stream cancellation.
   * @returns the current view, then the view after each change, until cancelled or the plugin is disposed.
   */
  @Remote({ mode: 'stream' })
  async* follow(signal: AbortSignal): AsyncIterable<GameEnginesView> {
    const ended = AbortSignal.any([signal, this.lifetime.signal])
    for await (const _change of stateChanges(this.watchers, ended)) yield await this.view(ended)
  }

  /**
   * Save the engines the user builds games with. Each one that is missing installs at once, and agents get the tools
   * of exactly these engines from their next step on.
   * @param engines - at least one engine.
   * @returns once the choice is saved.
   * @throws {RemoteError} `gateway/bad-request` for no engine, and `game-engines/settings-unavailable` when the Host
   *   runs no Settings service or the plugin has no profile entry.
   */
  @Remote
  async choose(engines: GameEngineId[]): Promise<void> {
    const choice = saved(new Set(engines))
    if (choice === undefined) throw new RemoteError('gateway/bad-request', 'Choose at least one game engine.', {})
    const settings = this.ctx.get('settings')
    if (settings === undefined || this.entryId === undefined) {
      throw new RemoteError('game-engines/settings-unavailable', 'The choice of game engines needs the Settings service and a profile entry.', {})
    }
    await settings.mutate(this.entryId, [{ op: 'set', path: [ENGINES_FIELD], value: choice }])
  }

  /**
   * Make a project's game with the engine that the user picked for it: the project keeps the pick, and the engine joins
   * the ones the user builds games with, so agents get its tools and it installs when it is missing.
   * @param projectDir - absolute folder of the project.
   * @param engine - the engine.
   * @returns once the pick is saved; the engine's view reports how the installation goes.
   * @throws {RemoteError} `gateway/bad-request` when `projectDir` is not an absolute path, and the codes of
   *   {@link choose} when the engine joins the choice, after which the project keeps its earlier pick.
   */
  @Remote
  async pickForProject(projectDir: string, engine: GameEngineId): Promise<void> {
    if (!isAbsolute(projectDir)) throw new RemoteError('gateway/bad-request', 'projectDir must be an absolute path.', {})
    // The project names its engine before the choice changes, so that what follows the change finds it.
    const undo = await writeProjectEngine(projectDir, engine)
    if (this.chosen()?.includes(engine) !== true) {
      try {
        // The saved choice installs the engine. Agents keep the tools they have, also before the user's first choice.
        await this.choose(ENGINE_IDS.filter(id => id === engine || this.offers(id)))
      } catch (error) {
        // An engine outside the choice neither installs nor gives agents its tools, so the project keeps its earlier pick.
        await undo().catch((undoError: unknown) => {
          this.ctx.logger.warn(`game-engines: ${projectDir} keeps the pick of ${engine}, which the choice could not take in: ${(undoError as Error).message}`)
        })
        throw error
      }
      return
    }
    const provider = this.providers.get(engine)
    if (provider !== undefined) this.installChosen(provider)
  }

  /**
   * The engine that the user picked for a project, which tells the engine of a game that has no files yet.
   * @param folder - absolute project folder, or the Git worktree of one of the project's Sessions.
   * @returns the engine, or undefined when the user picked none or stopped building games with it, so that agents have
   *   no tools for it.
   */
  async projectEngine(folder: string): Promise<GameEngineId | undefined> {
    const engine = await readProjectEngine(folder)
    return engine !== undefined && this.offers(engine) ? engine : undefined
  }

  /**
   * The engine that a project's game is made with.
   * @param folder - absolute project folder.
   * @param signal - cancellation, which rejects with its reason.
   * @returns the engine whose project file lies nearest in the folder, at most three folders down; for a game without
   *   one, {@link projectEngine}.
   */
  async madeWith(folder: string, signal: AbortSignal): Promise<GameEngineId | undefined> {
    return await engineOfFiles(folder, signal) ?? await this.projectEngine(folder)
  }

  /**
   * Install an engine as the user asks, or join its running installation, such as again after one failed.
   * @param id - the engine.
   * @param signal - ends this wait; the installation continues.
   * @returns the engine once the installation settled.
   * @throws {RemoteError} `gateway/bad-request` for an engine that no plugin provides.
   */
  @Remote
  async installEngine(id: GameEngineId, signal: AbortSignal): Promise<GameEngineView> {
    return await this.install(id, signal, true)
  }

  /**
   * Install WASD Engine's own build of an engine, which the window shows beside the one from its maker, as the user asks, such
   * as again after its download failed.
   * @param id - the engine.
   * @param signal - ends this wait; the installation continues.
   * @returns the engine once the installation settled.
   * @throws {RemoteError} `gateway/bad-request` for an engine of which WASD Engine makes no build.
   */
  @Remote
  async installOwnBuild(id: GameEngineId, signal: AbortSignal): Promise<GameEngineView> {
    const provider = this.providers.get(id)
    if (provider?.installOwnBuild === undefined) throw new RemoteError('gateway/bad-request', `WASD Engine makes no build of the game engine ${id}.`, {})
    return await provider.installOwnBuild(signal)
  }

  /**
   * Record that the user accepted the license of an engine that WASD Engine installs itself, and install the engine.
   * @param id - the engine.
   * @param version - the version of the license that the user read, from the engine's view.
   * @param notice - the notice that the window showed with the license; a window of an earlier version names none.
   * @param signal - ends this wait; the installation continues.
   * @returns the engine once the installation settled.
   * @throws {RemoteError} `gateway/bad-request` for an engine that no plugin provides, one without a license to
   *   accept, and another version or notice than the engine's current ones.
   */
  @Remote
  async acceptTerms(id: GameEngineId, version: string, notice: string | undefined, signal: AbortSignal): Promise<GameEngineView> {
    const provider = this.providers.get(id)
    if (provider?.accept === undefined) throw new RemoteError('gateway/bad-request', `The game engine ${id} has no license to accept.`, {})
    try {
      return await provider.accept(version, notice, signal)
    } catch (error) {
      signal.throwIfAborted()
      throw new RemoteError('gateway/bad-request', (error as Error).message, {})
    }
  }

  private async install(id: GameEngineId, signal: AbortSignal, again: boolean): Promise<GameEngineView> {
    const provider = this.providers.get(id)
    if (provider === undefined) throw new RemoteError('gateway/bad-request', `No plugin provides the game engine ${id}.`, {})
    return await provider.install(signal, again)
  }

  private async view(signal: AbortSignal): Promise<GameEnginesView> {
    const providers = ENGINE_IDS.flatMap(id => this.providers.get(id) ?? [])
    const engines = await Promise.all(providers.map(async (provider): Promise<GameEngineView> => {
      const view = await look(provider, signal)
      if (view.id !== 'unreal' || !provider.connectMetaHuman || view.state !== 'ready' || view.metaHumanCoreData !== 'included') return view
      if (this.signIn !== undefined) return { ...view, metaHumanCloud: 'connecting' }
      if (this.usesMetaHumanCloud()) return { ...view, metaHumanCloud: 'on' }
      return { ...view, metaHumanCloud: this.signInFailed ? 'failed' : 'off' }
    }))
    return { chosen: this.chosen() ?? null, engines }
  }

  /**
   * The engine as the set-up of WASD Engine's tools shows it: only while agents get its tools, and before the user chose
   * only once an agent's call installs it.
   */
  private async setupView(id: GameEngineId, signal: AbortSignal): Promise<GameEngineView | undefined> {
    const provider = this.providers.get(id)
    if (provider === undefined || !this.offers(id)) return undefined
    const view = await look(provider, signal)
    return view.state === 'missing' && this.chosen() === undefined ? undefined : view
  }

  private changed(): void {
    for (const watcher of [...this.watchers]) watcher()
  }

  /** Install an engine that the user chose and that is not there; its view reports how the installation goes. */
  private installChosen(provider: GameEngineProvider): void {
    if (this.chosen()?.includes(provider.id) !== true) return
    const { signal } = this.lifetime
    provider.view(signal).then(async ({ state }) => {
      if (state === 'missing' || state === 'failed') await provider.install(signal)
    }).catch((error: unknown) => {
      if (signal.aborted) return
      this.ctx.logger.warn(`game-engines: installing ${provider.id} failed: ${(error as Error).message}`)
    })
  }
}
