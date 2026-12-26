/**
 * Unreal Engine as a second engine of WASD Engine, for users who choose it: the `unreal_*` tools, its games in the Game
 * tab, and installation from the engine picker. A managed build includes MetaHuman Creator and the compiled plugin.
 * Users accept Epic's license in the app before the download. External engines support projects with C++ code.
 * @module @deepseek-ai/dsh-unreal
 */
import { cpus, homedir, release } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { materializePayload, unpackedFolder } from '@deepseek-ai/dsh-app-mcp'
import type {} from '@deepseek-ai/dsh-game-engines'
import type {} from '@deepseek-ai/dsh-game-mcp'
import { isDownloadUrl, nodeDownloadHost } from '@deepseek-ai/dsh-game-mcp/kit'
import type { GameEngineGame, GameEngineProvider, GodotRunRequest } from '@deepseek-ai/dsh-godot'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import z from '@deepseek-ai/schemastery'
import { checkStart, defaultPackageFolder, packageGame, prepareProject } from './build.ts'
import { connectMetaHuman } from './creator-sign-in.ts'
import { editorTools } from './editor-tools.ts'
import { UnrealEditors } from './editor.ts'
import { gameExporter } from './export.ts'
import { gameTools, type UnrealHost } from './game-tools.ts'
import { checkHumanImport, unrealHuman } from './human.ts'
import { UnrealInstallation, type UnrealStatus } from './installation.ts'
import { checkPictureSize, checkPluginPath, editorArgv, gameLaunch, unrealEnv } from './launch.ts'
import { unrealMcpProvider } from './mcp.ts'
import { OwnBuildInstaller, systemFreeBytes, systemTar } from './own-build.ts'
import { sessionPictures } from './pictures.ts'
import { unrealPlatform } from './platform.ts'
import { convertOlderProject } from './project-release.ts'
import { checkMap, findProjectFile, gameFiles, projectLogCategories, resolveProject } from './project.ts'
import { unrealPrompt } from './prompt.ts'
import { engineView, runtimeView } from './views.ts'
import { WorkFolders } from './work-folders.ts'

/** Plugin configuration. */
export interface Config {
  /** Absolute folder for the compiled plugin. */
  dataRoot: string
  /** The Unreal Engine release to use, `major.minor`. */
  engineVersion: string
  /**
   * Absolute folder containing `Engine`, the only engine that WASD Engine then uses. Empty uses WASD Engine's own build once
   * it is installed and the user accepted its license, and until then the engine that Epic's launcher installed.
   */
  engineRoot: string
  /** The version of WASD Engine's own build of Unreal Engine, which names its folder. */
  ownBuildVersion: string
  /** URL of the managed build's manifest. Empty disables new downloads and still allows an installed build. */
  ownBuildManifestUrl: string
  /** SHA-256 of that manifest in lowercase hex; empty takes any manifest. */
  ownBuildManifestSha256: string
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
  /**
   * Grace between asking a process to end and ending it, in milliseconds. One that ignores the request takes it twice,
   * which must fit into the few seconds that a closing app waits.
   */
  stopGraceMs: number
  /** Deadline of one call of the editor's tools, in milliseconds. */
  callTimeoutMs: number
  /** Deadline for a local human import or preset assembly, in milliseconds. */
  humanTimeoutMs: number
  /** How long an unused windowless editor stays, in milliseconds. */
  editorIdleMs: number
  /** Most windowless editors at once; each takes several GB of memory. */
  maxEditors: number
  /** Deadline of compiling WASD Engine's plugin or a project's C++ code, in milliseconds. */
  buildTimeoutMs: number
  /** Deadline of packaging a game, in milliseconds. */
  packageTimeoutMs: number
  /**
   * Milliseconds between two looks for an Unreal Engine, an Xcode, or a Visual Studio that the user installs, and from a
   * failed read of the own build's manifest to the next read.
   */
  checkIntervalMs: number
  /** Bytes of output kept per stream of a process. */
  outputBytes: number
}

const MINUTE = 60_000

/** Longest delay that Node waits for; it ends a longer one after a millisecond. */
const MAX_TIMER_DELAY_MS = 2_147_483_647

/** The random names that a copy of the folder `plugin` has before it gets its own, in the errors of `materializePayload`. */
const TEMPORARY_COPY = /\.plugin\.[0-9a-f]{16}\.(?:tmp|old)/gu

/** Validated configuration. */
export const Config: z<Partial<Config> & Pick<Config, 'dataRoot'>, Config> = z.object({
  dataRoot: z.string().required(),
  engineVersion: z.string().default('5.9'),
  engineRoot: z.string().default(''),
  ownBuildVersion: z.string().pattern(/^[0-9A-Za-z][0-9A-Za-z.+-]*$/u).default('5.9.0-wasd.2'),
  ownBuildManifestUrl: z.string().default(
    'https://github.com/WASDEngine/WASD-Engine/releases/download/unreal-5.9.0-wasd.2-add-ons.1/'
    + 'manifest-0fedcf60765eab9e-3a5bfa2ce27fe2ba-077d4cc91edab863-2bbbf8e6f5f06f35.json',
  ),
  ownBuildManifestSha256: z.string().pattern(/^(?:[0-9a-f]{64})?$/u).default('35a392d46922404a7a020c964365f381f43f83233bc0f2e22996a56c94ba0c36'),
  engineArgs: z.array(z.string()).default([]),
  width: z.natural().min(320).max(7680).default(1280),
  height: z.natural().min(180).max(4320).default(720),
  maxFps: z.natural().min(10).max(240).default(60),
  streamFps: z.number().min(1).max(60).default(60),
  streamMaxWidth: z.natural().min(64).max(4096).default(1920),
  startTimeoutMs: z.natural().min(MINUTE).max(MAX_TIMER_DELAY_MS).default(20 * MINUTE),
  stopGraceMs: z.natural().min(1000).max(MAX_TIMER_DELAY_MS).default(3000),
  callTimeoutMs: z.natural().min(1000).max(MAX_TIMER_DELAY_MS).default(10 * MINUTE),
  humanTimeoutMs: z.natural().min(1000).max(MAX_TIMER_DELAY_MS).default(45 * MINUTE),
  editorIdleMs: z.natural().min(1000).max(MAX_TIMER_DELAY_MS).default(10 * MINUTE),
  maxEditors: z.natural().min(1).default(2),
  buildTimeoutMs: z.natural().min(MINUTE).max(MAX_TIMER_DELAY_MS).default(60 * MINUTE),
  packageTimeoutMs: z.natural().min(MINUTE).max(MAX_TIMER_DELAY_MS).default(120 * MINUTE),
  checkIntervalMs: z.natural().min(1000).max(MAX_TIMER_DELAY_MS).default(5000),
  outputBytes: z.natural().min(64 * 1024).default(8 * 1024 * 1024),
})

export const name = 'unreal'
export const inject = ['tools', 'systemPrompt', 'workingDirectory', 'subprocess', 'godot', 'gameEngines']

/**
 * Offer Unreal Engine to users who choose it.
 * @param ctx - plugin context.
 * @param config - validated configuration.
 * @throws Error when `ownBuildManifestUrl` is neither empty, an https URL, nor an http URL of this computer.
 */
export function apply(ctx: Context, config: Config): void {
  if (config.ownBuildManifestUrl !== '' && !isDownloadUrl(config.ownBuildManifestUrl)) {
    throw new Error(`Unreal plugin: ownBuildManifestUrl must be empty, an https URL, or an http URL of this computer, got ${JSON.stringify(config.ownBuildManifestUrl)}.`)
  }
  const { engineVersion: version, engineArgs, startTimeoutMs, stopGraceMs } = config
  const commands = { subprocess: ctx.subprocess, graceMs: stopGraceMs, outputBytes: config.outputBytes }
  const offered = (): boolean => ctx.gameEngines.offers('unreal')
  // In the packaged app the source lies outside its archive; the build tool needs plain files in a folder it may write.
  const packageFolder = dirname(dirname(fileURLToPath(import.meta.url)))
  const plugin = pathToFileURL(unpackedFolder(packageFolder, 'plugin'))
  let source: Promise<string> | undefined
  const platform = unrealPlatform({
    platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model, release: release(), home: homedir(), env: process.env,
  })
  const own = config.engineRoot === '' ? platform?.ownBuild : undefined
  const installation = new UnrealInstallation({
    platform,
    search: { version, root: config.engineRoot },
    dataRoot: config.dataRoot,
    source: () => source ??= materializePayload(plugin, config.dataRoot).catch((error: unknown) => {
      // The next look copies again, such as once the disk has room. A random name in the message would count as a change
      // at each look, after which everyone who shows the engine looks again.
      source = undefined
      throw new Error((error as Error).message.replace(TEMPORARY_COPY, 'plugin'), { cause: error })
    }),
    commands,
    buildTimeoutMs: config.buildTimeoutMs,
    checkIntervalMs: config.checkIntervalMs,
    wanted: offered,
    ownBuild: platform === undefined || own === undefined ? undefined : new OwnBuildInstaller({
      platform,
      own,
      version: config.ownBuildVersion,
      manifestUrl: config.ownBuildManifestUrl,
      manifestSha256: config.ownBuildManifestSha256,
      root: join(config.dataRoot, 'engine'),
      // A source checkout's build, made with --install. The app holds none.
      local: join(packageFolder, 'runtime', own.key),
      download: nodeDownloadHost,
      unpack: systemTar(commands, own.tar, config.buildTimeoutMs),
      freeBytes: systemFreeBytes(commands, own.osascript, config.buildTimeoutMs),
    }),
  })
  ctx.effect(() => async () => { await installation.dispose() }, 'unreal: installation')
  const builds = { commands, timeoutMs: config.buildTimeoutMs }
  const longestMs = Math.max(startTimeoutMs, config.callTimeoutMs, config.humanTimeoutMs)
  const editors = new UnrealEditors({
    commands,
    startTimeoutMs,
    callTimeoutMs: config.callTimeoutMs,
    idleMs: config.editorIdleMs,
    maxEditors: config.maxEditors,
    prepare: async (project, signal) => {
      const ready = await installation.require(signal)
      const { engine, plugin } = ready
      checkPluginPath(ready)
      await prepareProject(builds, engine, project, signal)
      return { engine, plugin, argv: (port, token) => editorArgv({ ready, project, engineArgs, longestMs }, port, token), env: unrealEnv(engine, 'run') }
    },
    ready: () => {
      const status = installation.latest()
      return status.state === 'ready' ? status : undefined
    },
  })
  ctx.effect(() => async () => { await editors.dispose() }, 'unreal: editors')
  // A build tool that ignores the request to end takes the grace once, and the rest is for deleting what it wrote.
  const workFolders = new WorkFolders(join(config.dataRoot, 'work'), 2 * stopGraceMs)
  ctx.effect(() => async () => { await workFolders.dispose() }, 'unreal: work folders')
  const packages = { commands, timeoutMs: config.packageTimeoutMs, workFolders }

  const folder = async (agent: Agent, signal: AbortSignal): Promise<string> => await ctx.workingDirectory.ensure(agent, signal)
  const host: UnrealHost = {
    runs: ctx.godot,
    editors,
    workFolders,
    require: signal => installation.require(signal),
    folder,
    project: async (agent, requested, signal) => await resolveProject(await folder(agent, signal), requested, signal),
    allowChanges: async (project, convert, signal) => {
      if (convert) {
        // Without an engine that can start with it, the project stays as it is.
        const ready = await installation.require(signal)
        checkPluginPath(ready)
        await checkStart(ready.engine, project)
      }
      await convertOlderProject(project, version, convert)
    },
    package: async (project, options, signal) => {
      const { engine } = await installation.require(signal)
      await editors.endOutdated(project, signal)
      return await packageGame(packages, engine, project, {
        configuration: options.configuration, folder: options.folder ?? defaultPackageFolder(project),
      }, signal)
    },
  }

  const open = async (agent: Agent, request: GodotRunRequest, signal: AbortSignal): Promise<GameEngineGame> => {
    const project = await host.project(agent, request.project, signal)
    const ready = await installation.require(signal)
    const map = request.scene === undefined ? undefined : checkMap(request.scene)
    const size = checkPictureSize(request.width, request.height) ?? { width: config.width, height: config.height }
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
      const files = await gameFiles(project, cancelled)
      await prepareProject(builds, ready.engine, project, cancelled)
      return files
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
    projectFile: 'a .uproject file',
    exporter: gameExporter({
      packages,
      folder: join(config.dataRoot, 'exports'),
      env: process.env,
      require: signal => installation.require(signal),
      engine: () => installation.engine(),
      ownBuildInstalls: () => installation.latest().ownBuild?.state === 'installing',
      targetUnavailable: (platform, signal) => installation.targetUnavailable(platform, signal),
      requireTarget: (platform, signal) => installation.requireTarget(platform, signal),
      endOutdated: (project, signal) => editors.endOutdated(project, signal),
      writeZip: (request, signal) => ctx.godot.writeZip(request, signal),
    }),
    project: async (path, signal) => {
      const file = await findProjectFile(path, signal)
      return file === undefined ? undefined : { dir: dirname(file), name: basename(file, '.uproject') }
    },
    open,
    view: async () => runtimeView(await installation.view(), version),
    latest: () => runtimeView(installation.latest(), version),
    watch: listener => installation.watch(listener),
    // The user's press of the Game tab's Install button.
    install: async signal => runtimeView(await installation.install(signal, true), version),
  }
  ctx.effect(() => ctx.godot.registerEngine(provider), 'unreal: Game tab')
  ctx.effect(() => ctx.gameEngines.provide({
    id: 'unreal',
    view: async () => engineView(await installation.view(), version),
    install: async (signal, again) => engineView(await installation.install(signal, again), version),
    installOwnBuild: async signal => engineView(await installation.installOwnBuild(signal), version),
    watch: listener => installation.watch(listener),
    accept: async (terms, notice, signal) => engineView(await installation.accept(terms, notice, signal), version),
    connectMetaHuman: async (signal) => {
      const ready = await installation.view()
      if (ready.state !== 'ready' || !offered()) return false
      return await connectMetaHuman(commands, ready, config.dataRoot, startTimeoutMs, signal)
    },
  }), 'unreal: choice of engines')

  // Agents get the tools while the user builds games with Unreal.
  let withdraw: (() => void) | undefined
  const offer = (): void => {
    // A plugin that stops registers nothing more.
    if (ctx.fiber.state === FiberState.UNLOADING || offered() === (withdraw !== undefined)) return
    withdraw?.()
    withdraw = offered()
      ? offerTools(ctx, host, () => installation.view(), version, fileURLToPath(plugin), config.humanTimeoutMs)
      : undefined
  }
  ctx.on('game-engines/changed', offer)
  ctx.effect(() => {
    offer()
    return () => { withdraw?.() }
  }, 'unreal: tools')
}

/** Give the Session's agent and connected agents the tools and their guide; the result withdraws them. */
function offerTools(
  ctx: Context, host: UnrealHost, status: () => Promise<UnrealStatus>, version: string, plugin: string, humanTimeoutMs: number,
): () => void {
  const surface = sessionPictures(ctx)
  const uncheck = ctx.on('game-mcp/check-unreal-human', (project, name, built, convert, signal) => checkHumanImport(host, version, project, name, built, convert, signal))
  // As for a cancelled call, nobody may hear of what a call left that WASD Engine's end cuts off.
  const unhuman = ctx.on('game-mcp/unreal-human', (project, spec, glb, convert, caller) => {
    const signal = AbortSignal.any([caller, host.editors.closing])
    return unrealHuman(host, plugin, humanTimeoutMs, project, spec, glb, convert, signal, () => ctx.gameEngines.usesMetaHumanCloud())
  })
  const tools = [...gameTools(host, surface), ...editorTools(host, surface)].map(definition => ctx.tools.register(definition))
  const unguide = ctx.systemPrompt.section({ name: 'unreal', order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'), text: unrealPrompt(version) })
  const connected = ctx.inject(['gameMcp'], (inner) => {
    inner.effect(() => inner.gameMcp.provide(unrealMcpProvider(host, status, version)), 'unreal: game MCP tools')
  })
  return () => {
    void connected.dispose()
    uncheck()
    unhuman()
    unguide()
    for (const dispose of tools) dispose()
  }
}
