/**
 * Unreal's AutomationTool, which packages games. It starts with the .NET that comes with the engine, in the environment
 * that Epic's scripts set for it, so it runs alike on every system.
 * @module @deepseek-ai/dsh-unreal/src/build-tools
 */
import { dirname, join } from 'node:path'
import { runCommand, type CommandHost, type CommandResult } from './command.ts'
import type { UnrealEngine } from './engine.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, listFolder } from './files.ts'

/** One run of AutomationTool. */
export interface AutomationRun {
  /** Its arguments. */
  readonly args: readonly string[]
  /** Working directory. */
  readonly cwd: string
  /** Folder for its logs, which would fill the engine's own folder otherwise. */
  readonly logs: string
  /** More changes to the Host's environment. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** Deadline, in milliseconds. */
  readonly timeoutMs: number
  /** Cancellation; it ends the tool and the programs that it started. */
  readonly signal: AbortSignal
}

/**
 * Options for the UnrealBuildTool that AutomationTool starts: work on this computer alone, instead of waiting on the
 * network for others that help, and beside an Unreal Editor that the user has open.
 */
const UBT_OPTIONS = '-UBADisableRemote -NoHotReloadFromIDE'

/** The .NET in the engine, in the folder of the release that its tools are built for. */
async function findDotnet(engine: UnrealEngine): Promise<string> {
  const releases = join(engine.root, 'Engine', 'Binaries', 'ThirdParty', 'DotNet')
  for (const { name } of await listFolder(releases)) {
    const program = join(releases, name, engine.platform.dotnet)
    if (await exists(program, 'file')) return program
  }
  throw new UnrealError(`WASD Engine's build of Unreal Engine ${engine.own.release} lacks the .NET runtime that packages games.`, UNREAL_ERROR.unavailable)
}

/**
 * Run AutomationTool to its end.
 * @param commands - runs the process.
 * @param engine - the engine that the tool belongs to.
 * @param run - its arguments, environment, and limits.
 * @returns how it ended and what it printed.
 * @throws {UnrealError} `UNREAL_UNAVAILABLE` for an incomplete engine.
 */
export async function runAutomationTool(commands: CommandHost, engine: UnrealEngine, run: AutomationRun): Promise<CommandResult> {
  const { args, cwd, logs, env, timeoutMs, signal } = run
  const dotnet = await findDotnet(engine)
  return await runCommand(commands, {
    argv: [dotnet, join(engine.root, 'Engine', 'Binaries', 'DotNET', 'AutomationTool', 'AutomationTool.dll'), ...args],
    cwd,
    env: {
      DOTNET_ROOT: dirname(dotnet),
      DOTNET_ROLL_FORWARD: 'Major',
      DOTNET_gcServer: '0',
      UBT_EXTRA_ARGS: UBT_OPTIONS,
      uebp_LOCAL_ROOT: engine.root,
      // What an Unreal program in agent mode hands on to those that it starts: the ones of this tool, such as the editor
      // that cooks a game, then show no window and no dialog either.
      UE_AGENT_MODE: '1',
      UE_AGENT_MODE_PARENT: String(process.pid),
      uebp_LogFolder: logs,
      uebp_FinalLogFolder: logs,
      ...env,
    },
    timeoutMs,
    signal,
  })
}
