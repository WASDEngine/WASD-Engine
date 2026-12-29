/**
 * Exports of a project's game for players, which WASD Engine shares and releases: one ZIP file for Windows or macOS, and
 * a folder of files for browsers. A game comes together in WASD Engine's data folder, not beside the project, whose
 * place a cloud may keep in step.
 * @module @deepseek-ai/dsh-unreal/src/export
 */
import { mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  GameEngineExporter, GameExportPlatform, GameZipRequest, GodotDesktopExport, GodotDesktopExportRequest, GodotWebExport,
  GodotWebExportRequest,
} from '@deepseek-ai/dsh-godot'
import { misreadPackageFolder, stageGame, type PackageHost, type StagedGame } from './build.ts'
import type { UnrealEngine } from './engine.ts'
import { untilAborted } from './command.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { folderFiles, replaceFolder } from './files.ts'
import type { ReadyUnreal } from './installation.ts'
import { WEB_PAGE } from './page.ts'
import { resolveProject, type UnrealProject } from './project.ts'
import { GAME_TARGETS, nativeTarget, type OwnTarget } from './targets.ts'

/** What the exports need from the plugin. */
export interface ExportHost {
  /** The tools, the deadline, and the work folders of packaging. */
  readonly packages: PackageHost
  /** The absolute folder in which games come together. */
  readonly folder: string
  /**
   * The engine for a build, once it is ready.
   * @param project - the project to build.
   * @param signal - ends this wait.
   * @returns the engine and WASD Engine's plugin.
   * @throws {UnrealError} `UNREAL_PROJECT` for a project with C++ code, and `UNREAL_UNAVAILABLE` whose message says what is
   *   missing.
   */
  require(project: UnrealProject, signal: AbortSignal): Promise<ReadyUnreal>
  /** @returns the engine as it is now, without a wait for one that is still to install; undefined for none. */
  engine(): Promise<UnrealEngine | undefined>
  /**
   * Tell why the engine, which is ready, cannot package games for another system, even after a download.
   * @param platform - the system.
   * @param signal - cancellation.
   * @returns the reason, or undefined when the engine can, or when only {@link requireTarget} can tell.
   */
  targetUnavailable(platform: GameExportPlatform, signal: AbortSignal): Promise<string | undefined>
  /**
   * Get what the engine, which is ready, packages games for another system with, which downloads the first time.
   * @param platform - the system.
   * @param signal - ends this wait; the download goes on.
   * @returns the add-on.
   * @throws {UnrealError} `UNREAL_UNAVAILABLE` when there is none, or the download failed.
   */
  requireTarget(platform: GameExportPlatform, signal: AbortSignal): Promise<OwnTarget>
  /**
   * End a project's editor when the project changed behind its back.
   * @param project - the project.
   * @param signal - cancellation of the wait.
   */
  endOutdated(project: UnrealProject, signal: AbortSignal): Promise<void>
  /**
   * Pack files into one new ZIP file.
   * @param request - the files, and the ZIP file's path.
   * @param signal - cancellation.
   * @returns the ZIP file's size in bytes.
   */
  writeZip(request: GameZipRequest, signal: AbortSignal): Promise<number>
}

/** A game that was packaged for its export. */
interface PackagedGame {
  readonly made: StagedGame
  readonly project: UnrealProject
  readonly engine: UnrealEngine
  /** The folder that the game lies in, which goes once the export has what it needs. */
  readonly work: string
  /** Ends the export, also when the plugin stops. */
  readonly signal: AbortSignal
}

/** What players of a browser build need, and what Unreal leaves out of one. */
const WEB_NOTE = 'The browser build needs a browser with WebGPU, such as a current Chrome, Edge, or Safari, and has no Nanite geometry, '
  + 'virtual shadow maps, or hardware ray tracing.'

/** What players of a desktop build need, which not every computer of the system has. */
function desktopNotes({ platform: { name } }: UnrealEngine, platform: 'windows' | 'macos'): string[] {
  if (platform === 'macos') return ['The macOS build runs on Macs with an Apple M2 or later and macOS 15 or later.']
  // A Mac compiles the shaders of DirectX 12 alone, so the build cannot fall back to DirectX 11 as one made on Windows can.
  return name === 'Mac' ? ['The Windows build needs a graphics card with DirectX 12 and Shader Model 6.6, since a Mac made it.'] : []
}

/**
 * How WASD Engine exports the games of Unreal projects.
 * @param host - the engine, its add-ons, and the packaging.
 * @returns the exports, for the registry of game engines.
 */
export function gameExporter(host: ExportHost): GameEngineExporter {
  /** Why an engine cannot package games for a system, or undefined when it can, perhaps after a download. */
  const missing = async (engine: UnrealEngine, platform: GameExportPlatform, signal: AbortSignal): Promise<string | undefined> => {
    if (nativeTarget(engine.platform).platform === platform) return undefined
    if (platform === 'macos') return 'Unreal Engine packages games for macOS only on a Mac.'
    return await host.targetUnavailable(platform, signal)
  }

  /** Package a project for players, and hand the game over before the folder that it lies in goes. */
  const stage = async <T>(
    projectDir: string, platform: GameExportPlatform, signal: AbortSignal, use: (game: PackagedGame) => Promise<T>,
  ): Promise<T> => {
    const project = await resolveProject(projectDir, undefined, signal)
    const { engine } = await host.require(project, signal)
    const character = misreadPackageFolder(engine, project, host.folder)
    if (character !== undefined) {
      throw new UnrealError(`Unreal Engine cannot package games in ${host.folder}: it misreads ${character} in that path. Ask the user to quit WASD Engine, move its `
        + 'data folder, which holds that one, to a path without it, and set the environment variable DSH_HOME to the new path.', UNREAL_ERROR.unavailable)
    }
    const reason = await missing(engine, platform, signal)
    if (reason !== undefined) throw new UnrealError(reason, UNREAL_ERROR.export)
    const target = GAME_TARGETS[platform]
    const support = nativeTarget(engine.platform) === target ? undefined : await host.requireTarget(platform, signal)
    await host.endOutdated(project, signal)
    const options = { target, configuration: 'shipping', folder: host.folder, ...support === undefined ? {} : { support } } as const
    return await stageGame(host.packages, engine, project, options, signal, async (made, work, going) => (
      await use({ made, project, engine, work, signal: going })
    ))
  }

  return {
    async unavailable(_projectDir, platform, signal) {
      const engine = await untilAborted(host.engine(), signal)
      // The export itself says what an engine that is not ready lacks.
      return engine === undefined ? undefined : await missing(engine, platform, signal)
    },

    async exportDesktop(request: GodotDesktopExportRequest, signal: AbortSignal): Promise<GodotDesktopExport> {
      const { projectDir, platform, outputDir } = request
      return await stage(projectDir, platform, signal, async ({ made: { path }, project: { name }, engine, work, signal: going }) => {
        const all = await folderFiles(path)
        // The lists of files that Unreal writes beside a game for Windows are for its own tools.
        const content = platform === 'macos' ? { files: all, prefix: `${name}.app/` } : { files: all.filter(file => !/^Manifest_[^/]*$/u.test(file)) }
        const entry = `${name}.zip`
        const folder = join(work, 'export')
        await mkdir(folder)
        const bytes = await host.writeZip({ folder: path, ...content, destination: join(folder, entry) }, going)
        await replaceFolder(folder, outputDir, going)
        return { projectDir, platform, outputDir, entry, bytes, warnings: desktopNotes(engine, platform) }
      })
    },

    async exportWeb(request: GodotWebExportRequest, signal: AbortSignal): Promise<GodotWebExport> {
      const { projectDir, outputDir } = request
      return await stage(projectDir, 'web', signal, async ({ made: { path }, project: { name }, signal: going }) => {
        const files = await Promise.all((await folderFiles(path)).map(async file => (
          { path: file, bytes: (await stat(join(path, ...file.split('/')))).size }
        )))
        const totalBytes = files.reduce((sum, { bytes }) => sum + bytes, 0)
        await replaceFolder(path, outputDir, going)
        return {
          projectDir, outputDir, entry: WEB_PAGE, files, totalBytes, fileName: name,
          warnings: [WEB_NOTE],
        }
      })
    },
  }
}
