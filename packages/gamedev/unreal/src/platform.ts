/**
 * The computers that WASD Engine runs Unreal Engine on, Macs with Apple silicon and macOS 14 or later, and Windows PCs
 * with an Intel or AMD processor, and everything in which Unreal Engine differs between them.
 * @module @deepseek-ai/dsh-unreal/src/platform
 */
import { join, win32 } from 'node:path'
import { visualStudio, xcode, type DeveloperTools } from './developer-tools.ts'

/** A computer. */
export interface Computer {
  /** Its `process.platform`. */
  readonly platform: string
  /** Its `process.arch`. */
  readonly arch: string
  /** The model of its processor, as `os.cpus()` names it, such as `Apple M2 Pro`, or undefined when the system names none. */
  readonly cpu: string | undefined
  /** The release of its system's kernel, as `os.release()` gives it, such as `24.6.0` for macOS 15.6. */
  readonly release: string
  /** The user's home folder. */
  readonly home: string
  /** Its environment, in which Windows names its own folders. */
  readonly env: Readonly<Record<string, string | undefined>>
}

/** How WASD Engine's own build of Unreal Engine runs on a kind of computer. */
export type OwnBuildPlatform = {
  /** The system's own `tar` unpacks the platform's archives. */
  readonly tar: string
} & ({
  readonly key: 'darwin-arm64'
  /** The system's own `osascript`, which reads the space that macOS makes on the disk for a download. */
  readonly osascript: string
  /**
   * How Unreal hands its shaders to the graphics processor while games and the editor run: as Metal libraries, which
   * Unreal's shader model 6 needs and which run on an Apple M2 or later with macOS 15 or later, or as Metal source code,
   * which macOS compiles and Unreal's shader model 5 runs on every Mac.
   */
  readonly shaders: 'Libraries' | 'Source'
} | {
  readonly key: 'win32-x64'
  readonly osascript?: never
  readonly shaders?: never
})

/** Unreal Engine on one kind of computer. */
export interface UnrealPlatform {
  /** Unreal's name of the system, which its tools take and which the folder of its programs has. */
  readonly name: 'Mac' | 'Win64'
  /** The program that runs games and editors and prints their log, in that folder. */
  readonly editor: string
  /** The .NET that Unreal's build tools run on, below the folder of a .NET release in the engine. */
  readonly dotnet: string
  /** The build tool's options for WASD Engine's plugin besides the system's name. */
  readonly pluginOptions: readonly string[]
  /** The end of the name of what starts a packaged game: an app holds the whole game, a program needs the files beside it. */
  readonly gameProgram: '.app' | '.exe'
  /** The modifier key of a game's shortcuts, such as the one for paste. */
  readonly commandModifier: 'meta' | 'ctrl'
  /** Where the current Epic Games Launcher notes installations: the live file and its backup. */
  readonly launcherLogs: readonly [string, string]
  /** Where the earlier Epic Games Launcher lists installations. */
  readonly launcherList: string
  /** The folder that Epic's launchers install engines into unless the user picks another. */
  readonly installFolder: string
  /** The compilers that the user installs beside Unreal Engine. */
  readonly developerTools: DeveloperTools
  /** WASD Engine's own build of Unreal Engine; undefined where none is made yet. */
  readonly ownBuild: OwnBuildPlatform | undefined
}

/** The files in which Epic's launchers note installations, below the folders where programs keep their data. */
function launcherFiles(ofUser: string, ofComputer: string): Pick<UnrealPlatform, 'launcherLogs' | 'launcherList'> {
  const log = join(ofUser, 'com.epicgames.eglv2', 'installations.jsonl')
  return { launcherLogs: [log, `${log}.prev`], launcherList: join(ofComputer, 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat') }
}

/** The first release of Darwin, the Mac's kernel, in macOS 14, the first macOS that Unreal Engine runs on. */
const UNREAL_DARWIN = 23

/** The first release of Darwin in macOS 15, the first macOS that Unreal's shader model 6 runs on. */
const SHADER_MODEL_6_DARWIN = 24

function mac({ home, cpu, release }: Computer): UnrealPlatform | undefined {
  const darwin = Number.parseInt(release, 10)
  if (darwin < UNREAL_DARWIN) return undefined
  const data = join(home, 'Library', 'Application Support')
  // Unreal's shader model 6 needs the graphics of an Apple M2 or later; shader model 5 runs on every Mac.
  const libraries = cpu !== undefined && !/^Apple M1\b/u.test(cpu) && darwin >= SHADER_MODEL_6_DARWIN
  return {
    name: 'Mac',
    editor: 'UnrealEditor-Cmd',
    dotnet: join('mac-arm64', 'dotnet'),
    pluginOptions: ['-architecture_Mac=arm64'],
    gameProgram: '.app',
    commandModifier: 'meta',
    ...launcherFiles(data, data),
    installFolder: '/Users/Shared/Epic Games',
    developerTools: xcode,
    ownBuild: { key: 'darwin-arm64', tar: '/usr/bin/tar', osascript: '/usr/bin/osascript', shaders: libraries ? 'Libraries' : 'Source' },
  }
}

function windows({ home, env }: Computer): UnrealPlatform {
  return {
    name: 'Win64',
    editor: 'UnrealEditor-Cmd.exe',
    dotnet: join('win-x64', 'dotnet.exe'),
    pluginOptions: [],
    gameProgram: '.exe',
    commandModifier: 'ctrl',
    ...launcherFiles(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), env.ProgramData ?? 'C:\\ProgramData'),
    installFolder: join(env.ProgramFiles ?? 'C:\\Program Files', 'Epic Games'),
    developerTools: visualStudio(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'),
    // Git for Windows also distributes tar. Use Windows' own bsdtar regardless of PATH.
    ownBuild: { key: 'win32-x64', tar: win32.join(env.SystemRoot ?? env.windir ?? 'C:\\Windows', 'System32', 'tar.exe') },
  }
}

/**
 * Unreal Engine on a computer.
 * @param computer - the computer.
 * @returns what differs there, or undefined for a computer that WASD Engine does not run Unreal Engine on.
 */
export function unrealPlatform(computer: Computer): UnrealPlatform | undefined {
  switch (`${computer.platform}-${computer.arch}`) {
    case 'darwin-arm64': return mac(computer)
    case 'win32-x64': return windows(computer)
    default: return undefined
  }
}
