/**
 * The commands that start Unreal without a window: a project's game for the Game tab, and the project's editor for the
 * editor tools. WASD Engine's plugin comes from its data folder for the one process, so no project names it.
 * @module @deepseek-ai/dsh-unreal/src/launch
 */
import { join } from 'node:path'
import type { GameEngineLaunch } from '@deepseek-ai/dsh-godot'
import type { UnrealEngine } from './engine.ts'
import { argumentError } from './errors.ts'
import type { ReadyUnreal } from './installation.ts'
import { failureLines, parseErrors } from './log.ts'
import { changedFiles, gameFiles, type FilesOnDisk, type UnrealProject } from './project.ts'

/** The environment of every Unreal process. */
export const UNREAL_ENV: Readonly<Record<string, string | undefined>> = {
  // The Desktop Host runs as Node inside Electron, which no program of Unreal's may take over.
  ELECTRON_RUN_AS_NODE: undefined,
  // Unreal runs its own Python with its own modules, which writes no compiled files into the engine's folder.
  PYTHONHOME: undefined,
  PYTHONPATH: undefined,
  PYTHONDONTWRITEBYTECODE: '1',
}

/**
 * The environment of the Unreal processes of an engine. WASD Engine's own build also names the answers to Unreal's
 * questions about Xcode: for the shaders that this computer runs, and for a cook always Metal libraries, which every
 * Mac that runs a packaged game takes.
 * @param engine - the engine.
 * @param use - `run` for a game or an editor, `cook` for packaging.
 * @returns the changes to the Host's environment.
 */
export function unrealEnv(engine: UnrealEngine, use: 'run' | 'cook'): Readonly<Record<string, string | undefined>> {
  const { own } = engine
  if (own === undefined) return UNREAL_ENV
  return { ...UNREAL_ENV, DEVELOPER_DIR: own.developerDirs[use === 'run' && engine.platform.ownBuild?.shaders === 'Source' ? 'Source' : 'Libraries'] }
}

/** Unreal's option for shader model 5 where WASD Engine's own build hands Metal source code to the graphics processor. */
function shaderArgs({ own, platform }: UnrealEngine): string[] {
  return own !== undefined && platform.ownBuild?.shaders === 'Source' ? ['-sm5'] : []
}

/**
 * Options that open a window: Unreal's log, its Live Coding console on Windows, the game's own picture outside agent
 * mode, and a commandlet in place of the game, for which Unreal shows its log when it finds none of that name.
 */
const WINDOW_OPTION = /^(?:(?:--?|\/)(?:log|noagentmode|livecoding(?:=.*)?|run=.*)|[^-/].*commandlet)$/iu

/** Console commands that open one: the log, the Live Coding console, and the browser or the folder with what they wrote. */
const WINDOW_COMMAND = /^(?:showlog|livecoding|help|dumpgpu|stopfpschart|dump(?:shader|shaderpipeline|material)stats)$/iu

/**
 * Find a console command that opens a window.
 * @param commands - the command, or several with `|` between them.
 * @returns the name of the first one that does, if any.
 */
export function windowCommand(commands: string): string | undefined {
  // Unreal also runs one with more after its name than ASCII letters and digits, such as `DumpGPU/` or `help@x`.
  return commands.split(/[|\r\n]/u).flatMap(command => /[^\s"'$]+/u.exec(command) ?? []).find(name => WINDOW_COMMAND.test(name.replace(/[^\dA-Za-z].*/su, '')))
}

/**
 * Unreal's option of console commands with its value, where Unreal finds it in its command line: in ASCII letters of
 * either case, after the start or a character that is no ASCII letter or digit, and outside quotation marks, which it
 * counts anew after each value. A value that starts with a quotation mark ends at the next one, and any other runs from
 * the first character that is no space, tab, or line break up to the next one.
 */
const EXEC_CMDS = /"[^"]*"?|(?<![\dA-Za-z])[Ee][Xx][Ee][Cc][Cc][Mm][Dd][Ss]=(?:"([^"]*)"?|[\t\n\r ]*([^\t\n\r ]*))/gu

/**
 * The command lines that Unreal makes of arguments, on a Mac and on Windows, after options that leave no quotation mark
 * open. Each quotes an argument with a space from after its first `=`, Windows only one that starts with `-`, and
 * otherwise the whole argument; a Mac then reads every `$` as a quotation mark.
 */
function commandLines(args: readonly string[]): string[] {
  return [true, false].map((mac) => {
    const line = args.map((arg) => {
      if (!arg.includes(' ')) return arg
      const quote = mac || arg.startsWith('-') ? arg.indexOf('=') + 1 : 0
      return `${arg.slice(0, quote)}"${arg.slice(quote)}"`
    }).join(' ')
    return mac ? line.replaceAll('$', '"') : line
  })
}

/**
 * Check a game's arguments, which Unreal reads as its own options too.
 * @param args - the arguments as the call gives them.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for one that opens a window, and for arguments that leave a quotation mark
 *   open, which hides the options that `-AgentMode` adds after them, such as `-RenderOffScreen`, from Unreal.
 */
export function checkGameArgs(args: readonly string[]): void {
  // Unreal finds an option at every space, and reads a `$` as a quotation mark on a Mac.
  const option = args.flatMap(arg => arg.split(/[\s"$]+/u)).find(word => WINDOW_OPTION.test(word))
  const lines = commandLines(args)
  // The console commands that an argument starting with the option asks for, and those of the option wherever else Unreal
  // finds it, such as in `-Name=ExecCmds=help`, whose value can be the next argument.
  const commands = [
    ...args.flatMap(arg => /^(?:--?|\/)execcmds=(.*)$/isu.exec(arg)?.[1] ?? []),
    ...lines.flatMap(line => [...line.matchAll(EXEC_CMDS)].flatMap(([, quoted, plain]) => quoted ?? plain ?? [])),
  ]
  const refused = option ?? commands.flatMap(value => value.split(',')).map(windowCommand).find(name => name !== undefined)
  if (refused !== undefined) throw argumentError(`args may not hold ${refused}: it opens a window, and Unreal runs without one.`)
  if (lines.some(line => line.split('"').length % 2 === 0)) {
    throw argumentError('args may not leave a quotation mark open, and on a Mac Unreal reads each $ as one: Unreal would read the options that follow args, '
      + 'which keep it without a window, as a part of them.')
  }
}

/** What every Unreal process of WASD Engine starts with. */
export interface UnrealStart {
  /** The engine and the compiled plugin. */
  readonly ready: ReadyUnreal
  /** The project. */
  readonly project: UnrealProject
  /** More command-line options, from the plugin's configuration. */
  readonly engineArgs: readonly string[]
}

/** The game of one run. */
export interface GameStart extends UnrealStart {
  /** The map to open instead of the project's own. */
  readonly map: string | undefined
  /** Size of the picture in pixels. */
  readonly size: { readonly width: number; readonly height: number }
  /** Whether the game makes no sound. */
  readonly muted: boolean
  /** Most frames per second. */
  readonly maxFps: number
  /** The project's own log categories, whose messages belong to the game's log. */
  readonly logCategories: readonly string[]
  /** Arguments for the game itself. */
  readonly args: readonly string[]
  /** Deadline of the start, in milliseconds; the game stands still while it compiles its shaders. */
  readonly startTimeoutMs: number
}

/** The options of both the game and the editor. */
function sharedArgs(start: UnrealStart, port: number, token: string): string[] {
  return [
    `-PLUGIN=${start.ready.plugin}`, `-WasdPort=${port}`, `-WasdToken=${token}`, ...shaderArgs(start.ready.engine),
    // No window, no splash screen, no dialog, also after a crash, and the whole log on stdout, as text.
    '-AgentMode', '-unattended', '-stdout', '-AgentModeTextStdOut', '-NoTraceServer',
    // The editor's own server for AI agents answers anyone on this computer, and its statistics go to Epic Games.
    '-ini:EditorPerProjectUserSettings:[/Script/ModelContextProtocol.ModelContextProtocolSettings]:bAutoStartServer=False',
    '-ini:EditorSettings:[/Script/UnrealEd.AnalyticsPrivacySettings]:bSendUsageData=False',
    ...start.engineArgs,
  ]
}

function program({ ready: { engine } }: UnrealStart): string {
  return join(engine.root, 'Engine', 'Binaries', engine.platform.name, engine.platform.editor)
}

/**
 * The command that starts a project's game.
 * @param start - the engine, the project, and the run's options.
 * @param port - loopback port that WASD Engine's plugin connects to.
 * @param token - token that the plugin presents.
 * @returns the argv.
 */
export function gameArgv(start: GameStart, port: number, token: string): string[] {
  const { map, size, muted, maxFps, logCategories, args } = start
  return [
    program(start), start.project.file, ...map === undefined ? [] : [map], '-game', `-ResX=${size.width}`, `-ResY=${size.height}`,
    ...muted ? ['-nosound'] : [],
    // The picture goes to the Game tab and to agents, which show no wider range of brightness; it has 10 bits for each
    // color, also where the project asks for numbers of a wider range, which the plugin does not read.
    '-nohdr', '-ini:Engine:[/Script/Engine.RendererSettings]:r.DefaultBackBufferPixelFormat=4',
    ...sharedArgs(start, port, token),
    // Unreal's GameInput plugin reads no gamepads in a game that shows no dialogs, unless the game takes input nevertheless.
    '-UnattendedInput',
    // Unreal would end a game that stands still for five minutes; WASD Engine itself ends one that does not start.
    `-HangTimeout=${Math.ceil(start.startTimeoutMs / 1000)}`,
    `-WasdMaxFps=${maxFps}`, ...logCategories.length === 0 ? [] : [`-WasdLogs=${logCategories.join(',')}`],
    ...args,
  ]
}

/**
 * The command that starts a project's editor without a window.
 * @param start - the engine and the project.
 * @param port - loopback port that WASD Engine's plugin connects to.
 * @param token - token that the plugin presents.
 * @returns the argv.
 */
export function editorArgv(start: UnrealStart, port: number, token: string): string[] {
  return [
    program(start), start.project.file, '-nosound',
    // The whole level opens, with every object of one that the game loads piece by piece, and objects that are new stay in it.
    '-ini:EditorSettings:[/Script/WorldPartitionEditor.WorldPartitionEditorSettings]:bEnableLoadingInEditor=False',
    // The editor would look for other Unreal programs on the network, about which Windows' firewall asks the user.
    '-UDPMESSAGING_TRANSPORT_ENABLE=False',
    ...sharedArgs(start, port, token),
  ]
}

/**
 * How the Game tab's runs start a project's game.
 * @param start - the engine, the project, and the run's options.
 * @param prepare - compiles the project's code, and returns the project's files as they were just before; its failure
 *   says why the game cannot start.
 * @returns the launch.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for an argument that opens a window.
 */
export function gameLaunch(start: GameStart, prepare: (signal: AbortSignal) => Promise<FilesOnDisk>): GameEngineLaunch {
  checkGameArgs(start.args)
  let files: FilesOnDisk | undefined
  return {
    kind: 'unreal',
    title: 'Unreal',
    runTool: 'unreal_run',
    quitCall: 'the Quit Game node or UKismetSystemLibrary::QuitGame',
    env: unrealEnv(start.ready.engine, 'run'),
    prepare: async (signal) => {
      files = await prepare(signal)
      return []
    },
    argv: (port, token) => gameArgv(start, port, token),
    // Unreal prints its whole log to stdout, which tells of errors that WASD Engine's plugin could not send.
    parseOutput: (text, stream) => stream === 'stdout' ? parseErrors(text) : [],
    failureOutput: failureLines,
    changedFiles: async signal => files === undefined ? [] : changedFiles(files, await gameFiles(start.project, signal)),
  }
}
