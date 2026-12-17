/**
 * Unreal Engine as a second engine of WASD Engine, for users who choose it: the `unreal_*` tools over the user's own
 * installed Unreal Engine, its games in the Game tab, and the installation that the choice of engines shows. WASD
 * Engine brings only its own plugin for Unreal, as source, and compiles it for the installed engine into its data
 * folder; nothing changes in the engine or in the user's projects.
 * @module @deepseek-ai/dsh-unreal
 */
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { materializePayload, unpackedFolder } from '@deepseek-ai/dsh-app-mcp'
import type { GameEngineView } from '@deepseek-ai/dsh-game-engines/types'
import type {} from '@deepseek-ai/dsh-game-engines'
import type {} from '@deepseek-ai/dsh-game-mcp'
import type { GameEngineGame, GameEngineProvider, GodotRunRequest, GodotRuntimeView } from '@deepseek-ai/dsh-godot'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import z from '@deepseek-ai/schemastery'
import { compileProject, defaultPackageFolder, packageGame } from './build.ts'
import { editorTools } from './editor-tools.ts'
import { UnrealEditors } from './editor.ts'
import { gameTools, type UnrealHost } from './game-tools.ts'
import { statusMessage, UnrealInstallation, type UnrealStatus } from './installation.ts'
import { editorArgv, gameLaunch } from './launch.ts'
import { unrealMcpProvider } from './mcp.ts'
import { sessionPictures } from './pictures.ts'
import { unrealPlatform } from './platform.ts'
import { checkMap, findProjectFile, projectLogCategories, resolveProject } from './project.ts'
import { unrealPrompt } from './prompt.ts'

/** Plugin configuration. */
export interface Config {
  /** Absolute folder for the compiled plugin. */
  dataRoot: string
  /** The Unreal Engine release to use, `major.minor`. */
  engineVersion: string
  /** Absolute folder that holds `Engine`; empty finds the installation of Epic's launcher. */
  engineRoot: string
  /** More command-line options for every game and editor that starts. */
  engineArgs: string[]
  /** Width of the game's picture when a start names none, in pixels. */
  width: number
  /** Height of the game's picture when a start names none, in pixels. */
  height: number
  /** Most frames per second of a game. */
  maxFps: number
  /** Frames per second that a window gets which cannot show the game's own picture, as every window on Windows. */
  streamFps: number
  /** Largest width of those frames, in pixels. */
  streamMaxWidth: number
  /** Deadline of a game's or an editor's start, in milliseconds; the first start of a project compiles its shaders. */
  startTimeoutMs: number
  /** Grace between asking a process to end and ending it, in milliseconds. */
  stopGraceMs: number
  /** Deadline of one call of the editor's tools, in milliseconds. */
  callTimeoutMs: number
  /** How long an unused windowless editor stays, in milliseconds. */
  editorIdleMs: number
  /** Most windowless editors at once; each takes several GB of memory. */
  maxEditors: number
  /** Deadline of compiling WASD Engine's plugin or a project's C++ code, in milliseconds. */
  buildTimeoutMs: number
  /** Deadline of packaging a game, in milliseconds. */
  packageTimeoutMs: number
  /** Milliseconds between two looks for an Unreal Engine, an Xcode, or a Visual Studio that the user installs. */
  checkIntervalMs: number
  /** Bytes of output kept per stream of a process. */
  outputBytes: number
}

const MINUTE = 60_000

/** Validated configuration. */
export const Config: z<Partial<Config> & Pick<Config, 'dataRoot'>, Config> = z.object({
  dataRoot: z.string().required(),
  engineVersion: z.string().default('5.9'),
  engineRoot: z.string().default(''),
  engineArgs: z.array(z.string()).default([]),
  width: z.natural().min(320).max(7680).default(1280),
  height: z.natural().min(180).max(4320).default(720),
  maxFps: z.natural().min(10).max(240).default(60),
  streamFps: z.number().min(1).max(60).default(60),
  streamMaxWidth: z.natural().min(64).max(4096).default(1920),
  startTimeoutMs: z.natural().min(MINUTE).default(20 * MINUTE),
  stopGraceMs: z.natural().min(1000).default(15_000),
  callTimeoutMs: z.natural().min(1000).default(10 * MINUTE),
  editorIdleMs: z.natural().min(1000).default(10 * MINUTE),
  maxEditors: z.natural().min(1).default(2),
  buildTimeoutMs: z.natural().min(MINUTE).default(60 * MINUTE),
  packageTimeoutMs: z.natural().min(MINUTE).default(120 * MINUTE),
  checkIntervalMs: z.natural().min(1000).default(5000),
  outputBytes: z.natural().min(64 * 1024).default(8 * 1024 * 1024),
})

export const name = 'unreal'
export const inject = ['tools', 'systemPrompt', 'workingDirectory', 'subprocess', 'godot', 'gameEngines']

/** How the choice of engines shows the installation. */
function engineView(status: UnrealStatus, version: string): GameEngineView {
  const view = { id: 'unreal', version } as const
  switch (status.state) {
    case 'ready': return { ...view, state: 'ready', version: status.engine.version }
    case 'missing': return { ...view, state: 'missing', needs: status.needs }
    case 'uncompiled': return { ...view, state: 'missing' }
    case 'installing': return { ...view, state: 'installing', progress: { phase: status.phase } }
    case 'failed': return { ...view, state: 'failed', message: status.message }
    case 'unsupported': return { ...view, state: 'unsupported' }
  }
}

/** How the Game tab shows the installation. */
function runtimeView(status: UnrealStatus, version: string): GodotRuntimeView {
  if (status.state === 'ready') {
    const { version: installed, platform } = status.engine
    return { kind: 'unreal', state: 'ready', version: installed, windowless: true, commandModifier: platform.commandModifier }
  }
  const message = statusMessage(status, version)
  return { kind: 'unreal', state: status.state === 'uncompiled' ? 'missing' : status.state, message }
}

/**
 * Offer Unreal Engine to users who choose it.
 * @param ctx - plugin context.
 * @param config - validated configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const { engineVersion: version, engineArgs, startTimeoutMs, stopGraceMs } = config
  const commands = { subprocess: ctx.subprocess, graceMs: stopGraceMs, outputBytes: config.outputBytes }
  const offered = (): boolean => ctx.gameEngines.offers('unreal')
  // In the packaged app the source lies outside its archive; the build tool needs plain files in a folder it may write.
  const plugin = pathToFileURL(unpackedFolder(dirname(dirname(fileURLToPath(import.meta.url))), 'plugin'))
  let source: Promise<string> | undefined
  const installation = new UnrealInstallation({
    platform: unrealPlatform({ platform: process.platform, arch: process.arch, home: homedir(), env: process.env }),
    search: { version, root: config.engineRoot },
    dataRoot: config.dataRoot,
    source: () => source ??= materializePayload(plugin, config.dataRoot).catch((error: unknown) => {
      // The next look copies again, such as once the disk has room.
      source = undefined
      throw error
    }),
    commands,
    buildTimeoutMs: config.buildTimeoutMs,
    checkIntervalMs: config.checkIntervalMs,
    wanted: offered,
  })
  ctx.effect(() => () => { installation.dispose() }, 'unreal: installation')
  const builds = { commands, timeoutMs: config.buildTimeoutMs }
  const editors = new UnrealEditors({
    commands,
    startTimeoutMs,
    callTimeoutMs: config.callTimeoutMs,
    idleMs: config.editorIdleMs,
    maxEditors: config.maxEditors,
    prepare: async (project, signal) => {
      const ready = await installation.require(signal)
      await compileProject(builds, ready.engine, project, signal)
      return (port, token) => editorArgv({ ready, project, engineArgs }, port, token)
    },
  })
  ctx.effect(() => async () => { await editors.dispose() }, 'unreal: editors')

  const folder = async (agent: Agent, signal: AbortSignal): Promise<string> => await ctx.workingDirectory.ensure(agent, signal)
  const host: UnrealHost = {
    runs: ctx.godot,
    editors,
    require: signal => installation.require(signal),
    folder,
    project: async (agent, requested, signal) => await resolveProject(await folder(agent, signal), requested, signal),
    package: async (project, options, signal) => {
      const { engine } = await installation.require(signal)
      await editors.endOutdated(project, signal)
      return await packageGame({ commands, timeoutMs: config.packageTimeoutMs }, engine, project, {
        configuration: options.configuration, folder: options.folder ?? defaultPackageFolder(project),
      }, signal)
    },
  }

  const open = async (agent: Agent, request: GodotRunRequest, signal: AbortSignal): Promise<GameEngineGame> => {
    const project = await host.project(agent, request.project, signal)
    const ready = await installation.require(signal)
    const map = request.scene === undefined ? undefined : checkMap(request.scene)
    const size = { width: request.width ?? config.width, height: request.height ?? config.height }
    const launch = gameLaunch({
      ready,
      project,
      engineArgs,
      map,
      size,
      muted: request.muted === true,
      maxFps: config.maxFps,
      logCategories: await projectLogCategories(project, signal),
      args: request.args ?? [],
      startTimeoutMs,
    }, async (cancelled) => {
      await editors.endOutdated(project, cancelled)
      await compileProject(builds, ready.engine, project, cancelled)
    })
    return {
      project: { dir: project.dir, name: project.name, ...project.map === undefined ? {} : { mainScene: project.map } },
      ...map === undefined ? {} : { scene: map },
      size,
      launch,
      stream: { fps: config.streamFps, maxWidth: config.streamMaxWidth },
      startTimeoutMs,
      stopGraceMs,
    }
  }
  const provider: GameEngineProvider = {
    kind: 'unreal',
    offered,
    holdsProject: async (directory, signal) => await findProjectFile(directory, signal) !== undefined,
    open,
    view: async () => runtimeView(await installation.view(), version),
    latest: () => runtimeView(installation.latest(), version),
    watch: listener => installation.watch(listener),
    install: async signal => runtimeView(await installation.install(signal), version),
  }
  ctx.effect(() => ctx.godot.registerEngine(provider), 'unreal: Game tab')
  ctx.effect(() => ctx.gameEngines.provide({
    id: 'unreal',
    view: async () => engineView(await installation.view(), version),
    install: async signal => engineView(await installation.install(signal), version),
    watch: listener => installation.watch(listener),
  }), 'unreal: choice of engines')

  // Agents get the tools while the user builds games with Unreal.
  let withdraw: (() => void) | undefined
  const offer = (): void => {
    if (offered() === (withdraw !== undefined)) return
    withdraw?.()
    withdraw = offered() ? offerTools(ctx, host, () => installation.view(), version) : undefined
  }
  ctx.on('game-engines/changed', offer)
  ctx.effect(() => {
    offer()
    return () => { withdraw?.() }
  }, 'unreal: tools')
}

/** Give the Session's agent and connected agents the tools and their guide; the result withdraws them. */
function offerTools(ctx: Context, host: UnrealHost, status: () => Promise<UnrealStatus>, version: string): () => void {
  const surface = sessionPictures(ctx)
  const tools = [...gameTools(host, surface), ...editorTools(host, surface)].map(definition => ctx.tools.register(definition))
  const unguide = ctx.systemPrompt.section({ name: 'unreal', order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'), text: unrealPrompt(version) })
  const connected = ctx.inject(['gameMcp'], (inner) => {
    inner.effect(() => inner.gameMcp.provide(unrealMcpProvider(host, status, version)), 'unreal: game MCP tools')
  })
  return () => {
    void connected.dispose()
    unguide()
    for (const dispose of tools) dispose()
  }
}
