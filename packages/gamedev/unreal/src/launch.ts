/**
 * The commands that start Unreal without a window: a project's game for the Game tab, and the project's editor for the
 * editor tools. WASD Engine's plugin comes from its data folder for the one process, so no project names it.
 * @module @deepseek-ai/dsh-unreal/src/launch
 */
import { dirname, join } from 'node:path'
import type { GameEngineLaunch } from '@deepseek-ai/dsh-godot'
import type { UnrealEngine } from './engine.ts'
import { argumentError, UNREAL_ERROR, UnrealError } from './errors.ts'
import { isNodeErrno, readUnrealText } from './files.ts'
import type { ReadyUnreal } from './installation.ts'
import { failureLines, parseErrors } from './log.ts'
import { runEngineName } from './own-build.ts'
import type { UnrealPlatform } from './platform.ts'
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
 * The environment of the Unreal processes of an engine. The user's engine also gets the `Developer` folder of the Xcode
 * that it uses, where the system names another. WASD Engine's Mac build names the answers to Unreal's questions about
 * Xcode instead: for the shaders that this computer runs, and for a cook always Metal libraries, which every Mac that
 * runs a packaged game takes.
 * @param engine - the engine.
 * @param use - `run` for a game or an editor, `cook` for packaging.
 * @returns the changes to the Host's environment.
 */
export function unrealEnv(engine: UnrealEngine, use: 'run' | 'cook'): Readonly<Record<string, string | undefined>> {
  const { own, platform } = engine
  if (platform.name === 'Win64') return UNREAL_ENV
  const shaders = use === 'run' && platform.ownBuild?.shaders === 'Source' ? 'Source' : 'Libraries'
  const DEVELOPER_DIR = own === undefined ? platform.developerTools.env.DEVELOPER_DIR : own.developerDirs?.[shaders]
  return DEVELOPER_DIR === undefined ? UNREAL_ENV : { ...UNREAL_ENV, DEVELOPER_DIR }
}

/** Unreal's option for shader model 5 where WASD Engine's own build hands Metal source code to the graphics processor. */
function shaderArgs({ own, platform }: UnrealEngine): string[] {
  return own !== undefined && platform.ownBuild?.shaders === 'Source' ? ['-sm5'] : []
}

/**
 * Options that open a window: Unreal's log, its Live Coding console on Windows, the game's own picture outside agent
 * mode, and a commandlet in place of the game, for which Unreal shows its log when it finds none of that name. It takes
 * any word that ends so for one, also after a `/`, and only a `-` before it makes an option of it.
 */
const WINDOW_OPTION = /^(?:(?:--?|\/)(?:log|noagentmode|livecoding(?:=.*)?|run=.*)|(?!-).*commandlet)$/iu

/**
 * Options that run what a file holds, which no check sees: the console commands of `EXEC=`, and the options of
 * `-CmdLineFile=`, which Unreal reads before anything of WASD Engine's plugin runs. Unreal finds both anywhere in its
 * command line after the start or a character that is no ASCII letter or digit, `EXEC=` also without a `-`.
 */
const FILE_OPTION = /(?<![\da-z])(?:exec|-cmdlinefile)=/iu

/** A path on another computer, alone or as an option's value, which opening on Windows would sign in to with the user's name. */
const NETWORK_PATH = /(?:^|[=,])[\\/]{2}/u

/** Console commands that open one: the log, the Live Coding console, and the browser or the folder with what they wrote. */
const WINDOW_COMMAND = /^(?:showlog|livecoding|help|dumpgpu|stopfpschart|dump(?:shader|shaderpipeline|material)stats)$/iu

/** Console commands that run others, which no check sees: those of a file, and those of a cheat script in the game's settings. */
const RUNNING_COMMAND = /^(?:exec|cheatscript)$/iu

/** The name of a console command as Unreal runs it, which takes one with more after its name, such as `DumpGPU/` or `help@x`. */
function commandName(name: string): string {
  return name.replace(/[^\dA-Za-z].*/su, '')
}

/**
 * Find a console command that opens a window, or that runs others, which may open one.
 * @param commands - the command, or several with `|` between them.
 * @returns the name of the first one that does, if any.
 */
export function windowCommand(commands: string): string | undefined {
  return commands.split(/[|\r\n]/u).flatMap(command => /[^\s"'$]+/u.exec(command) ?? []).find((name) => {
    const bare = commandName(name)
    return WINDOW_COMMAND.test(bare) || RUNNING_COMMAND.test(bare)
  })
}

/**
 * What a console command that {@link windowCommand} found does, which keeps it from running.
 * @param name - the command's name as the call gives it.
 * @returns words that follow the command, such as `opens a window`.
 */
export function windowEffect(name: string): string {
  return RUNNING_COMMAND.test(commandName(name)) ? 'runs console commands that no check sees, which may open a window' : 'opens a window'
}

/** Largest side of a game's picture: that of Unreal's largest texture, beyond which the game ends as it starts. */
const MAX_PICTURE_SIDE = 16_384

/** Most pixels of a game's picture, those of 7680x4320: a larger one takes gigabytes of memory more for each of its frames. */
const MAX_PICTURE_PIXELS = 7680 * 4320

/**
 * Check the size of a game's picture that a start asks for.
 * @param width - its width in pixels, or undefined.
 * @param height - its height in pixels, or undefined.
 * @returns the size, or undefined when the start names none.
 * @throws {UnrealError} `UNREAL_ARGUMENT` when only one is given, when either is not an integer from 1 to 16384, and for
 *   more pixels than 7680x4320 has.
 */
export function checkPictureSize(width: number | undefined, height: number | undefined): { width: number; height: number } | undefined {
  if (width === undefined && height === undefined) return undefined
  if (width === undefined || height === undefined) throw argumentError('Give width and height together.')
  const sides = [width, height].every(side => Number.isInteger(side) && side >= 1 && side <= MAX_PICTURE_SIDE)
  if (!sides || width * height > MAX_PICTURE_PIXELS) {
    throw argumentError(`width and height must be integers from 1 to ${MAX_PICTURE_SIDE}, with at most the pixels of 7680x4320.`)
  }
  return { width, height }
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
 * @throws {UnrealError} `UNREAL_ARGUMENT` for one that opens a window or runs what a file holds, for a path on another
 *   computer, and for arguments that leave a quotation mark open, which hides the options that `-AgentMode` adds after
 *   them, such as `-RenderOffScreen`, from Unreal.
 */
export function checkGameArgs(args: readonly string[]): void {
  // Unreal finds an option at every space, and reads a `$` as a quotation mark on a Mac.
  const words = args.flatMap(arg => arg.split(/[\s"$]+/u))
  const option = words.find(word => WINDOW_OPTION.test(word))
  if (option !== undefined) throw argumentError(`args may not hold ${option}: it opens a window, and Unreal runs without one.`)
  const file = args.map(arg => FILE_OPTION.exec(arg)?.[0]).find(found => found !== undefined)
  if (file !== undefined) {
    throw argumentError(`args may not hold ${file}: it runs what a file holds, which no check sees and which may open a window, and Unreal runs without one.`)
  }
  const remote = words.find(word => NETWORK_PATH.test(word))
  if (remote !== undefined) throw argumentError(`args may not hold ${remote}: it names a path on another computer; pass one on this computer.`)
  const lines = commandLines(args)
  // The console commands that an argument starting with the option asks for, and those of the option wherever else Unreal
  // finds it, such as in `-Name=ExecCmds=help`, whose value can be the next argument.
  const commands = [
    ...args.flatMap(arg => /^(?:--?|\/)execcmds=(.*)$/isu.exec(arg)?.[1] ?? []),
    ...lines.flatMap(line => [...line.matchAll(EXEC_CMDS)].flatMap(([, quoted, plain]) => quoted ?? plain ?? [])),
  ]
  const refused = commands.flatMap(value => value.split(',')).map(windowCommand).find(name => name !== undefined)
  if (refused !== undefined) throw argumentError(`args may not hold ${refused}: it ${windowEffect(refused)}, and Unreal runs without one.`)
  if (lines.some(line => line.split('"').length % 2 === 0)) {
    throw argumentError('args may not leave a quotation mark open, and on a Mac Unreal reads each $ as one: Unreal would read the options that follow args, '
      + 'which keep it without a window, as a part of them.')
  }
}

/**
 * The characters that Unreal misreads in a path on its command line, `spaced` in a path with an ordinary space, `plain` in
 * one without, and `quoted` in one that is in quotation marks, as the value of an option can be. An en dash ends every
 * program of Unreal's as it starts. On a Mac, Unreal reads each `$` as a quotation mark, and quotes an argument with a space
 * from after its first `=`. On Windows it quotes the whole path, but only one with an ordinary space: any other white
 * space, such as the wide space of Japanese text, ends the path.
 */
const MISREAD = {
  Mac: { spaced: /[\u2013"$=]/u, plain: /[\u2013"$]/u, quoted: /[\u2013"$]/u },
  Win64: { spaced: /\u2013/u, plain: /[\u2013\s]/u, quoted: /\u2013/u },
} as const satisfies Record<UnrealPlatform['name'], object>

/** The first misread character of a path in words, since an en dash looks like a hyphen and white space like nothing. */
function nameMisread(path: string, misread: RegExp): string | undefined {
  const [character] = misread.exec(path) ?? []
  switch (character) {
    case undefined: return undefined
    case '\u2013': return 'an en dash (–)'
    case '=': return '= together with a space'
    case '"': case '$': return character
    default: return `the white space U+${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
  }
}

/**
 * Find a character that Unreal misreads in a path on its command line. `wasdengine-game-project.ts` in
 * `@deepseek-ai/dsh-api-workspace-controller` keeps a copy for the folder of a new game.
 * @param path - absolute path.
 * @param system - Unreal's name of the system.
 * @returns the character in words; undefined for none.
 */
export function misreadCharacter(path: string, system: UnrealPlatform['name']): string | undefined {
  return nameMisread(path, MISREAD[system][path.includes(' ') ? 'spaced' : 'plain'])
}

/**
 * Refuse a project whose path Unreal misreads on its command line: its editor would open the user's last project instead,
 * and its other programs end without saying why.
 * @param file - the absolute project file.
 * @param system - Unreal's name of the system.
 * @throws {UnrealError} `UNREAL_PROJECT` that names the character.
 */
export function checkProjectPath(file: string, system: UnrealPlatform['name']): void {
  const character = misreadCharacter(file, system)
  if (character === undefined) return
  throw new UnrealError(`Unreal Engine cannot open ${file}: it misreads ${character} in a project's path. Ask the user to rename the folder or file that has it, `
    + 'or use a folder whose path has none.', UNREAL_ERROR.project)
}

/**
 * Unreal's option that loads WASD Engine's plugin. Unreal itself puts a path with an ordinary space in quotation marks.
 * In one without them, it ends the path at a comma or a closing parenthesis, and on Windows takes what follows other
 * white space for the map to open.
 */
function pluginArg(plugin: string): string {
  return !plugin.includes(' ') && /[\s,)]/u.test(plugin) ? `-PLUGIN="${plugin}"` : `-PLUGIN=${plugin}`
}

/**
 * Refuse a start for which Unreal misreads the path of WASD Engine's plugin on its command line: a game or an editor
 * without the plugin never answers. The plugin lies in WASD Engine's data folder, which `DSH_HOME` moves.
 * @param ready - the engine and the compiled plugin.
 * @throws {UnrealError} `UNREAL_UNAVAILABLE` that names the plugin's folder and the character.
 */
export function checkPluginPath(ready: ReadyUnreal): void {
  const character = nameMisread(ready.plugin, MISREAD[ready.engine.platform.name].quoted)
  if (character === undefined) return
  throw new UnrealError(`Unreal Engine cannot load WASD Engine's plugin from ${dirname(ready.plugin)}: it misreads ${character} in that path. Ask the user to `
    + 'quit WASD Engine, move its data folder, which holds the plugin, to a path without it, and set the environment variable DSH_HOME to the new path.', UNREAL_ERROR.unavailable)
}

/** The section of `Config/CommandLineAliases.ini` whose entries Unreal puts in the place of options as it starts. */
const ALIASES_SECTION = '[commandlinealiases]'

/**
 * Refuse a project whose `Config/CommandLineAliases.ini` names aliases of command-line options. Unreal puts them in the
 * place of its options as it starts, before anything of WASD Engine's plugin runs, so one could take the place of an
 * option that keeps it without a window, or add one that opens a window.
 * @param project - the project.
 * @throws {UnrealError} `UNREAL_PROJECT` for a project with such aliases.
 */
export async function checkCommandLineAliases(project: UnrealProject): Promise<void> {
  let text: string
  try {
    text = (await readUnrealText(join(project.dir, 'Config', 'CommandLineAliases.ini'))).text
  } catch (error) {
    if (isNodeErrno(error, 'ENOENT', 'ENOTDIR')) return
    throw error
  }
  let section = ''
  for (const line of text.split(/[\r\n]/u).map(part => part.trim())) {
    if (line.startsWith('[')) section = line.toLowerCase()
    else if (section === ALIASES_SECTION && line !== '' && !line.startsWith(';')) {
      throw new UnrealError(`${project.name}'s Config/CommandLineAliases.ini names aliases of command-line options, which Unreal puts in the place of the `
        + 'options that keep it without a window as it starts. Remove its [CommandLineAliases] section, or the file.', UNREAL_ERROR.project)
    }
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

/** The windowless editor of a project. */
export interface EditorStart extends UnrealStart {
  /** The longest time that one of its calls or its start may take, in milliseconds; the editor may stand still for all of it. */
  readonly longestMs: number
}

/** The options of both the game and the editor. */
function sharedArgs(start: UnrealStart, port: number, token: string): string[] {
  return [
    pluginArg(start.ready.plugin), `-WasdPort=${port}`, `-WasdToken=${token}`, ...shaderArgs(start.ready.engine),
    // No window, no splash screen, no dialog, also after a crash, and the whole log on stdout, as text.
    '-AgentMode', '-unattended', '-stdout', '-AgentModeTextStdOut', '-NoTraceServer',
    // The editor's own server for AI agents answers anyone on this computer, and its statistics go to Epic Games.
    '-ini:EditorPerProjectUserSettings:[/Script/ModelContextProtocol.ModelContextProtocolSettings]:bAutoStartServer=False',
    '-ini:EditorSettings:[/Script/UnrealEd.AnalyticsPrivacySettings]:bSendUsageData=False',
    ...start.engineArgs,
  ]
}

function program({ ready: { engine } }: Pick<UnrealStart, 'ready'>): string {
  return join(engine.root, 'Engine', 'Binaries', engine.platform.name, engine.platform.editor)
}

/**
 * Only the Settings helper may ask EOS to open Epic's account portal. It has no game project, custom arguments,
 * agent connection or log file.
 * @param ready - the engine and compiled plugin.
 * @param file - private empty project created for this attempt.
 * @returns the sign-in command.
 */
export function signInArgv(ready: ReadyUnreal, file: string): string[] {
  checkProjectPath(file, ready.engine.platform.name)
  checkPluginPath(ready)
  return [
    program({ ready }), file, pluginArg(ready.plugin), ...shaderArgs(ready.engine),
    '-AgentMode', '-unattended', '-nosound', '-nop4', '-NoTraceServer', '-WasdMetaHumanSignIn',
    '-NoDefaultLog', '-NoDebugOutput', '-NoConsole', '-UDPMESSAGING_TRANSPORT_ENABLE=False',
    '-ini:EditorPerProjectUserSettings:[/Script/ModelContextProtocol.ModelContextProtocolSettings]:bAutoStartServer=False',
    '-ini:EditorSettings:[/Script/UnrealEd.AnalyticsPrivacySettings]:bSendUsageData=False',
    '-ini:Engine:[ConsoleVariables]:HomeScreen.EnableHomeScreen=0',
  ]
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
 * @param start - the engine, the project, and the editor's longest limit.
 * @param port - loopback port that WASD Engine's plugin connects to.
 * @param token - token that the plugin presents.
 * @returns the argv.
 */
export function editorArgv(start: EditorStart, port: number, token: string): string[] {
  return [
    program(start), start.project.file, '-nosound',
    // Keep the account portal disabled even for projects that already enable Creator.
    '-NoMetaHumanAccountPortalLoginFallback',
    // The whole level opens, with every object of one that the game loads piece by piece, and objects that are new stay in it.
    '-ini:EditorSettings:[/Script/WorldPartitionEditor.WorldPartitionEditorSettings]:bEnableLoadingInEditor=False',
    // The editor would look for other Unreal programs on the network, about which Windows' firewall asks the user.
    '-UDPMESSAGING_TRANSPORT_ENABLE=False',
    // Without a window the editor's home screen has no use, but it asks www.google.com every 30 seconds whether the computer is online.
    '-ini:Engine:[ConsoleVariables]:HomeScreen.EnableHomeScreen=0',
    ...sharedArgs(start, port, token),
    // Unreal would end an editor that stands still for 15 minutes; WASD Engine itself ends one that exceeds a limit.
    `-HangTimeout=${Math.ceil(start.longestMs / 1000)}`,
  ]
}

/**
 * How the Game tab's runs start a project's game.
 * @param start - the engine, the project, and the run's options.
 * @param prepare - compiles the project's code, and returns the project's files as they were just before; its failure
 *   says why the game cannot start.
 * @returns the launch.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for an argument that opens a window, and `UNREAL_UNAVAILABLE` where Unreal
 *   misreads the path of WASD Engine's plugin.
 */
export function gameLaunch(start: GameStart, prepare: (signal: AbortSignal) => Promise<FilesOnDisk>): GameEngineLaunch {
  checkGameArgs(start.args)
  checkPluginPath(start.ready)
  let files: FilesOnDisk | undefined
  return {
    kind: 'unreal',
    title: 'Unreal',
    formatVersion: reported => runEngineName(start.ready.engine, reported),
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
