/**
 * The set-up of WASD Engine's tools: what the app does not ship but downloads and installs while the user goes through
 * the introduction, plays, and builds. Plugins register how their tool is installed through {@link ToolSetup.provide},
 * as the game engines plugin does for the engines that the user chose, and {@link ToolSetup.installation} makes the
 * installation for a plugin that has none of its own. With `background`, as in the Desktop app, missing
 * tools install one after another, Blender first, once a window follows them, and a failed one is tried again after a
 * while, unless its server has another file than the expected one; without it, a tool installs when an agent's call needs
 * it. The `toolSetup` Remote tells the window how far each tool is. A Host without a window, such as the one that tests
 * the packaged app, downloads nothing by itself. Each start also deletes, in the background, the data folders of tools
 * that WASD Engine no longer has (`removedToolData`).
 * @module @deepseek-ai/dsh-game-tool-setup
 */
import { dirname, isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { stateChanges } from '@deepseek-ai/dsh-game-mcp/kit'
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { Installation, type InstallationSteps } from './installation.ts'
import { SetupLane } from './lane.ts'
import { removeToolData } from './removed-tools.ts'
import { SetupTool, type SetupInstallation } from './tool.ts'
import type { ToolSetupCalls, ToolSetupId, ToolSetupItem, ToolSetupView } from './types.ts'

export type * from './types.ts'
export type { Installation, InstallationProgress, InstallationSteps, InstallationView } from './installation.ts'
export type { SetupInstallation } from './tool.ts'

/** Plugin configuration. */
export interface Config {
  /**
   * Whether missing tools install by themselves once a window shows them; otherwise each one installs when an agent's
   * call needs it.
   */
  background: boolean
  /**
   * Milliseconds before a failed tool is tried again, which double after each further failure; one whose server has a
   * wrong file is not tried again by itself.
   */
  retryInitialMs: number
  /** The longest of these waits. At least `retryInitialMs`. */
  retryMaxMs: number
  /**
   * Absolute data folders of tools that WASD Engine no longer has, which each start deletes in the background while no
   * process of an earlier release uses them.
   */
  removedToolData: string[]
}

/** A tool that a plugin installs. */
export interface ToolSetupProvider {
  /** The tool. */
  readonly id: ToolSetupId
  /** Its installation. */
  readonly installation: SetupInstallation
  /** The calls of agents' tools that wait for it: those that any of these describes; a function tells them for each view. */
  readonly calls: readonly ToolSetupCalls[] | (() => readonly ToolSetupCalls[])
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The tools that WASD Engine downloads and installs by itself. */
    toolSetup: ToolSetup
  }
}

/** Every tool, in display order. */
const TOOL_IDS: readonly ToolSetupId[] = ['blender', 'godot', 'unreal', 'makehuman', 'animations']

/**
 * The tools that install one after another, in order. Godot installs beside the others, since the user's first game
 * needs it soon. Unreal Engine is in no lane: its large download is tried again only when the user asks.
 */
const LANES: readonly (readonly ToolSetupId[])[] = [['blender', 'makehuman', 'animations'], ['godot']]

/** Shortest time in milliseconds between two views of one window, since a fast download changes many times a second. */
const VIEW_INTERVAL_MS = 250

/** Host owner of the set-up of WASD Engine's tools. */
export default class ToolSetup extends TypertRemoteService {
  static inject = ['typert']
  static Config: z<Partial<Config>, Config> = z.object({
    background: z.boolean().default(false),
    retryInitialMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(60_000),
    retryMaxMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(3_600_000),
    removedToolData: z.array(z.string()).default([]),
  })

  private readonly tools = new Map<ToolSetupId, SetupTool>()
  private readonly watchers = new Set<() => void>()
  /** Ends the lanes and the follow streams when the plugin stops. */
  private readonly lifetime = new AbortController()
  private readonly lanes: readonly SetupLane[]
  /** Settles once the lanes ended; undefined until a window follows the set-up. */
  private running: Promise<unknown> | undefined
  /** Settles once the clean-up of the removed tools' data folders ended; it never rejects. */
  private readonly removing: Promise<void>

  /**
   * @param ctx - plugin context.
   * @param config - validated configuration.
   * @throws {Error} when `retryMaxMs` is below `retryInitialMs`, and when a folder of `removedToolData` is not absolute or
   *   is a root.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'toolSetup', { namespace: 'toolSetup' })
    const { retryInitialMs, retryMaxMs, removedToolData } = config
    if (retryMaxMs < retryInitialMs) {
      throw new Error(`Tool set-up plugin: retryMaxMs (${String(retryMaxMs)}) must be at least retryInitialMs (${String(retryInitialMs)}).`)
    }
    for (const folder of removedToolData) {
      if (!isAbsolute(folder) || dirname(folder) === folder) {
        throw new Error(`Tool set-up plugin: removedToolData must hold absolute folders other than a root, got ${JSON.stringify(folder)}.`)
      }
    }
    const { signal } = this.lifetime
    this.lanes = LANES.map(ids => new SetupLane(
      () => ids.flatMap(id => this.tools.get(id) ?? []), { initialMs: retryInitialMs, maxMs: retryMaxMs }, signal,
    ))
    this.removing = removeToolData(removedToolData, signal)
    ctx.effect(() => async () => {
      this.lifetime.abort(new Error('The tool set-up plugin stopped.'))
      await Promise.all([this.running, this.removing])
    }, 'game-tool-setup: lifetime')
  }

  /**
   * Make an installation from its steps, for a plugin that has none of its own to hand to {@link provide}.
   * @param steps - how the tool is found and installed.
   * @returns the installation, which the plugin owns and disposes.
   */
  installation(steps: InstallationSteps): Installation {
    return new Installation(steps)
  }

  /**
   * Register how a tool is installed. While the set-up runs in the background, a missing tool installs in its turn.
   * @param provider - the tool and its installation, which its plugin owns.
   * @returns the disposer that withdraws it.
   * @throws {Error} when a provider of the same tool is registered.
   */
  provide(provider: ToolSetupProvider): () => void {
    const { id, installation, calls } = provider
    if (this.tools.has(id)) throw new Error(`Tool set-up plugin: ${id} already has a provider.`)
    const tool = new SetupTool(id, typeof calls === 'function' ? calls : () => calls, installation)
    this.tools.set(id, tool)
    const lane = LANES.findIndex(ids => ids.includes(id))
    const changed = (): void => {
      this.lanes[lane]?.changed()
      for (const watcher of [...this.watchers]) watcher()
    }
    const unwatch = tool.watch(changed)
    changed()
    return () => {
      unwatch()
      this.tools.delete(id)
      changed()
    }
  }

  /**
   * Follow the set-up for the window. With `background`, the first follower starts it.
   * @param signal - stream cancellation.
   * @returns the current view, then the view after changes, until cancelled or the plugin is disposed.
   */
  @Remote({ mode: 'stream' })
  async* follow(signal: AbortSignal): AsyncIterable<ToolSetupView> {
    if (this.config.background) this.start()
    const ended = AbortSignal.any([signal, this.lifetime.signal])
    for await (const _change of stateChanges(this.watchers, ended)) {
      yield await this.view(ended)
      // Only the end of the stream cuts this short, which then ends the loop.
      await delay(VIEW_INTERVAL_MS, undefined, { signal: ended }).catch(() => undefined)
    }
  }

  /**
   * Try every failed tool again now, as the user asks, also beside one that installs, and also one whose server had a
   * wrong file. The view tells how it goes.
   * @returns once the attempts began.
   */
  @Remote
  async retry(): Promise<void> {
    const { signal } = this.lifetime
    for (const tool of [...this.tools.values()]) {
      if ((await tool.view(signal)).state !== 'failed') continue
      tool.install(signal, true).catch((error: unknown) => { this.stopped(error) })
    }
  }

  /** Begin to install what is missing, and keep it installed until the plugin stops. */
  private start(): void {
    this.running ??= Promise.all(this.lanes.map(lane => lane.run().catch((error: unknown) => { this.stopped(error) })))
  }

  /** Report an error of the set-up itself; every lane and attempt also ends with the plugin, which is none. */
  private stopped(error: unknown): void {
    if (this.lifetime.signal.aborted) return
    this.ctx.logger.error(`game-tool-setup: the set-up stopped: ${(error as Error).message}`)
  }

  private async view(signal: AbortSignal): Promise<ToolSetupView> {
    const tools = TOOL_IDS.flatMap(id => this.tools.get(id) ?? [])
    const items = await Promise.all(tools.map(tool => tool.item(signal, this.config.background)))
    return { items: items.filter((item): item is ToolSetupItem => item !== undefined) }
  }
}
