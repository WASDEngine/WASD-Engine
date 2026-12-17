/**
 * Building with Unreal's own tools: a project's C++ code for the editor, before its game or editor starts, and the
 * packaged game that players get.
 * @module @deepseek-ai/dsh-unreal/src/build
 */
import { mkdir, mkdtemp } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { buildToolFailure, runBuildTool, type BuildToolRun } from './build-tools.ts'
import type { CommandHost, CommandResult } from './command.ts'
import type { UnrealEngine } from './engine.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, isNodeErrno, listFolder, moveFolder, removeUnneeded } from './files.ts'
import type { UnrealProject } from './project.ts'

/** What a build needs. */
export interface BuildHost {
  /** Runs the tools. */
  readonly commands: CommandHost
  /** Deadline of one build, in milliseconds. */
  readonly timeoutMs: number
}

/** Run a build to its end; a failure carries the errors that the tool printed. */
async function build(host: BuildHost, engine: UnrealEngine, what: string, run: Omit<BuildToolRun, 'timeoutMs'>): Promise<CommandResult> {
  const { timeoutMs } = host
  const result = await runBuildTool(host.commands, engine, { ...run, timeoutMs })
  if (result.timedOut) throw new UnrealError(`${what} took longer than ${Math.round(timeoutMs / 60_000)} minutes.`, UNREAL_ERROR.build)
  if (result.exitCode !== 0) throw new UnrealError(`${what} failed:\n${buildToolFailure(engine, result)}`, UNREAL_ERROR.build)
  return result
}

/**
 * Compile a project's C++ code, which takes a moment when nothing changed; a project without C++ code has none.
 * @param host - the tools and the deadline.
 * @param engine - the engine.
 * @param project - the project.
 * @param signal - cancellation; it ends the build.
 * @throws {UnrealError} `UNREAL_BUILD` with the compiler's errors.
 */
export async function compileProject(host: BuildHost, engine: UnrealEngine, project: UnrealProject, signal: AbortSignal): Promise<void> {
  if (project.editorTarget === undefined) return
  await build(host, engine, `Compiling the C++ code of ${project.name}`, {
    tool: 'UnrealBuildTool',
    args: [project.editorTarget, engine.platform.name, 'Development', `-project=${project.file}`, '-WaitMutex', '-NoHotReload'],
    cwd: project.dir,
    signal,
  })
}

/** How a game is packaged. */
export interface PackageOptions {
  /** `shipping` is what players get; `development` keeps the console and the log. */
  readonly configuration: 'shipping' | 'development'
  /** The absolute folder that receives the game. */
  readonly folder: string
}

/**
 * Package a project's game: as an app on a Mac, and as a folder with a program on Windows.
 * @param host - the tools and the deadline.
 * @param engine - the engine.
 * @param project - the project.
 * @param options - the configuration and the folder.
 * @param signal - cancellation; it ends the build.
 * @returns the absolute app or program that starts the game.
 * @throws {UnrealError} `UNREAL_BUILD` with the errors of the failed step.
 */
export async function packageGame(
  host: BuildHost, engine: UnrealEngine, project: UnrealProject, options: PackageOptions, signal: AbortSignal,
): Promise<string> {
  const { platform } = engine
  await mkdir(options.folder, { recursive: true })
  // The tool writes the game beside its place, so a failed build leaves an earlier game as it was.
  const work = await mkdtemp(join(options.folder, '.package-'))
  try {
    const staged = join(work, 'out')
    const result = await build(host, engine, `Packaging ${project.name}`, {
      tool: 'AutomationTool',
      args: [
        'BuildCookRun', `-project=${project.file}`, `-platform=${platform.name}`,
        `-clientconfig=${options.configuration === 'shipping' ? 'Shipping' : 'Development'}`, '-build', '-cook', '-stage', '-pak',
        // A Windows game brings the installer of the Microsoft libraries that it needs, and starts it where they are missing.
        '-prereqs', '-nodebuginfo',
        // The tool's -archive option finds no app of a project without C++ code and reports success; the staged game is complete.
        `-stagingdirectory=${staged}`, '-unattended', '-utf8output', '-nop4', '-WaitForUATMutex',
      ],
      cwd: project.dir,
      logs: join(work, 'logs'),
      signal,
    })
    const program = await findProgram(staged, platform.gameProgram)
    if (program === undefined) throw new UnrealError(`Packaging ${project.name} made no game:\n${buildToolFailure(engine, result)}`, UNREAL_ERROR.build)
    // The tool names an app after its configuration, such as Race-Mac-Shipping.app, and a folder after the system.
    const alone = platform.gameProgram === '.app'
    const game = join(options.folder, alone ? `${project.name}.app` : project.name)
    if (await exists(game, 'folder')) await setAside(game, join(work, 'previous'))
    await moveFolder(alone ? program : dirname(program), game)
    return alone ? game : join(game, basename(program))
  } finally {
    await removeUnneeded(work)
  }
}

/** Move an earlier game out of the way of the new one. */
async function setAside(game: string, to: string): Promise<void> {
  try {
    await moveFolder(game, to)
  } catch (error) {
    if (!isNodeErrno(error, 'EPERM', 'EACCES', 'EBUSY')) throw error
    throw new UnrealError(`The game packaged earlier in ${game} is in use, so it cannot be replaced. Close it, then package again, which takes less time now, or pass another output folder.`, UNREAL_ERROR.build)
  }
}

/** What starts the game in the folder that the build tool filled; programs that the game brings along lie deeper. */
async function findProgram(folder: string, ending: string): Promise<string | undefined> {
  const entries = await listFolder(folder)
  const program = entries.find(entry => entry.name.endsWith(ending))
  if (program !== undefined) return join(folder, program.name)
  for (const entry of entries) {
    const found = entry.isDirectory() ? await findProgram(join(folder, entry.name), ending) : undefined
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * Where a packaged game goes when the call names no folder.
 * @param project - the project.
 * @returns a folder beside the project's, which Unreal neither loads nor packages.
 */
export function defaultPackageFolder(project: UnrealProject): string {
  return join(dirname(project.dir), `${basename(project.dir)} builds`)
}
