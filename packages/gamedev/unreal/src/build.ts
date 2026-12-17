/**
 * Building with Unreal's own tools: a project's C++ code for the editor, before its game or editor starts, and the
 * packaged game that players get.
 * @module @deepseek-ai/dsh-unreal/src/build
 */
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { runCommand, type CommandHost, type CommandResult } from './command.ts'
import type { UnrealEngine } from './engine.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, listFolder } from './files.ts'
import { automationEnv, buildFailure } from './installation.ts'
import type { UnrealProject } from './project.ts'

/** What a build needs. */
export interface BuildHost {
  /** Runs the tools. */
  readonly commands: CommandHost
  /** Deadline of one build, in milliseconds. */
  readonly timeoutMs: number
}

/** Throw the failure of a build that did not succeed. */
function checkBuild(result: CommandResult, what: string, timeoutMs: number): void {
  if (result.timedOut) throw new UnrealError(`${what} took longer than ${Math.round(timeoutMs / 60_000)} minutes.`, UNREAL_ERROR.build)
  if (result.exitCode !== 0) throw new UnrealError(`${what} failed:\n${buildFailure(result)}`, UNREAL_ERROR.build)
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
  const result = await runCommand(host.commands, {
    argv: [
      join(engine.root, 'Engine', 'Build', 'BatchFiles', 'Mac', 'Build.sh'),
      project.editorTarget, 'Mac', 'Development', `-project=${project.file}`, '-WaitMutex', '-NoHotReload',
    ],
    cwd: project.dir,
    timeoutMs: host.timeoutMs,
    signal,
  })
  checkBuild(result, `Compiling the C++ code of ${project.name}`, host.timeoutMs)
}

/** How a game is packaged. */
export interface PackageOptions {
  /** `shipping` is what players get; `development` keeps the console and the log. */
  readonly configuration: 'shipping' | 'development'
  /** The absolute folder that receives the app. */
  readonly folder: string
}

/**
 * Package a project's game as a Mac app.
 * @param host - the tools and the deadline.
 * @param engine - the engine.
 * @param project - the project.
 * @param options - the configuration and the folder.
 * @param signal - cancellation; it ends the build.
 * @returns the absolute app.
 * @throws {UnrealError} `UNREAL_BUILD` with the errors of the failed step.
 */
export async function packageGame(
  host: BuildHost, engine: UnrealEngine, project: UnrealProject, options: PackageOptions, signal: AbortSignal,
): Promise<string> {
  await mkdir(options.folder, { recursive: true })
  // The tool writes the game beside its place, so a failed build leaves an earlier app as it was.
  const work = await mkdtemp(join(options.folder, '.package-'))
  try {
    const result = await runCommand(host.commands, {
      argv: [
        join(engine.root, 'Engine', 'Build', 'BatchFiles', 'RunUAT.sh'), 'BuildCookRun', `-project=${project.file}`, '-platform=Mac',
        `-clientconfig=${options.configuration === 'shipping' ? 'Shipping' : 'Development'}`, '-build', '-cook', '-stage', '-pak',
        // The tool's -archive option finds no app of a project without C++ code and reports success; the staged app is complete.
        `-stagingdirectory=${join(work, 'out')}`, '-unattended', '-utf8output', '-nop4', '-WaitForUATMutex',
      ],
      cwd: project.dir,
      env: automationEnv(engine, join(work, 'logs')),
      timeoutMs: host.timeoutMs,
      signal,
    })
    checkBuild(result, `Packaging ${project.name}`, host.timeoutMs)
    const built = await findApp(join(work, 'out'))
    if (built === undefined) throw new UnrealError(`Packaging ${project.name} made no app:\n${buildFailure(result)}`, UNREAL_ERROR.build)
    // The tool names the app after the configuration, such as Race-Mac-Shipping.app.
    const app = join(options.folder, `${project.name}.app`)
    if (await exists(app, 'folder')) await rename(app, join(work, 'previous.app'))
    await rename(built, app)
    return app
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** The app in the folder that the build tool filled, which holds it in a folder named after the platform. */
async function findApp(folder: string): Promise<string | undefined> {
  for (const entry of await listFolder(folder)) {
    if (!entry.isDirectory()) continue
    const path = join(folder, entry.name)
    if (entry.name.endsWith('.app')) return path
    const inner = await findApp(path)
    if (inner !== undefined) return inner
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
