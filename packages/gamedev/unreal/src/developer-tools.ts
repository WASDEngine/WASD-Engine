/**
 * The compilers that Unreal Engine needs besides its own programs, which the user installs: Apple's Xcode on a Mac, and
 * Microsoft's Visual Studio on Windows.
 * @module @deepseek-ai/dsh-unreal/src/developer-tools
 */
import { join } from 'node:path'
import { z } from 'zod'
import { buildFailure, type CommandResult } from './command.ts'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, parseJson } from './files.ts'

/** Runs a program, with changes to the Host's environment where it needs any, until it ends or its deadline, in milliseconds, passes. */
export type RunProgram = (argv: readonly string[], timeoutMs: number, env?: Readonly<Record<string, string>>) => Promise<CommandResult>

/** Compilers that a look found. */
export interface FoundTools {
  /** The folder that holds them. */
  readonly folder: string
  /** The compilers, with the environment in which Unreal's programs find them. */
  readonly tools: DeveloperTools
}

/** The compilers for one system. */
export interface DeveloperTools {
  /** What the user installs. */
  readonly need: 'xcode' | 'visualStudio'
  /**
   * Whether the user selects them for every program of the computer, as with `xcode-select`, and may select others at any
   * time, so that each start looks for them again.
   */
  readonly selectable: boolean
  /**
   * Environment of the builds, which the compilers inherit. A `DEVELOPER_DIR` in it names an Xcode that the system does not
   * name, and goes to every game and editor too, which ask for Xcode themselves and through their shader compiler.
   */
  readonly env: Readonly<Record<string, string>>
  /**
   * Look for them.
   * @param run - runs the programs that know.
   * @returns them, or undefined when the user has yet to install them or the part for C++.
   */
  find(run: RunProgram): Promise<FoundTools | undefined>
  /**
   * Add what comes apart from them and needs no action of the user.
   * @param run - runs their programs.
   * @param timeoutMs - deadline of a download, in milliseconds.
   * @throws {UnrealError} `UNREAL_UNAVAILABLE` whose message says what the user does about a part that could not be added.
   */
  prepare(run: RunProgram, timeoutMs: number): Promise<void>
  /**
   * Say what ends a failure of a build that Unreal's tools and the compilers name but do not explain.
   * @param output - what the build printed.
   * @returns the help, or undefined when the output names no such failure.
   */
  help(output: string): string | undefined
}

/** Deadline of the commands that only look, in milliseconds. */
const LOOK_TIMEOUT_MS = 60_000

/**
 * The parts of Visual Studio that Unreal compiles with, by their names in its installer. The workloads of Visual Studio
 * 2026 bring along its newest compiler; Unreal Engine 5.9 refuses 14.51 and is made for 14.50.
 */
const PARTS = 'the workloads "Desktop development with C++", "Game development with C++", and ".NET desktop development", and for Visual Studio 2026 '
  + 'also the individual component "MSVC Build Tools v14.50 for x64/x86"'

/** What the user does when the compilers are missing. */
export const INSTALL_HELP = {
  // An Xcode in another place is not looked for: only the user knows which of several to use.
  xcode: 'Unreal Engine needs Xcode, which the user installs from the App Store and opens once. An Xcode anywhere but at /Applications/Xcode.app works '
    + 'once the user selects it, for which they enter their Mac password: in its Settings, in the Locations tab, in the Command Line Tools dropdown, or in '
    + 'Terminal with "sudo xcode-select -s <path of that Xcode>".',
  visualStudio: 'Unreal Engine needs Visual Studio 2026, or 2022 from version 17.14, which the user installs from https://visualstudio.microsoft.com '
    + `with ${PARTS}. The free Community edition is enough.`,
} as const satisfies Record<DeveloperTools['need'], string>

/** The names of the compilers that the user installs. */
export const TOOLS_NAME = { xcode: 'Xcode', visualStudio: 'Visual Studio' } as const satisfies Record<DeveloperTools['need'], string>

/** Whether Apple's Metal compiler works, which Unreal compiles shaders with. */
async function hasMetalCompiler(run: RunProgram, env: DeveloperTools['env']): Promise<boolean> {
  return (await run(['/usr/bin/xcrun', '--sdk', 'macosx', 'metal', '--version'], LOOK_TIMEOUT_MS, env)).exitCode === 0
}

/**
 * Apple's Xcode. Apple's tools and Unreal's programs all ask the system for its `Developer` folder, and take one that
 * `DEVELOPER_DIR` names over the system's.
 * @param developerDir - the folder of an Xcode that the system does not name; undefined for the Xcode that it names, which
 *   the user selected, or which a `DEVELOPER_DIR` of their own names.
 * @returns the compilers.
 */
function xcodeIn(developerDir?: string): DeveloperTools {
  const env: DeveloperTools['env'] = developerDir === undefined ? {} : { DEVELOPER_DIR: developerDir }
  return {
    need: 'xcode',
    selectable: true,
    env,
    find: findXcode,
    async prepare(run, timeoutMs) {
      if (await hasMetalCompiler(run, env)) return
      // Newer Xcodes download their Metal compiler apart.
      const download = await run(['/usr/bin/xcodebuild', '-downloadComponent', 'MetalToolchain'], timeoutMs, env)
      if (await hasMetalCompiler(run, env)) return
      const command = `${developerDir === undefined ? '' : `DEVELOPER_DIR=${developerDir} `}xcodebuild -downloadComponent MetalToolchain`
      throw new UnrealError('Unreal Engine needs Apple\'s Metal compiler, which Xcode could not download. Open Xcode once to accept its license, then run '
        + `"${command}" in Terminal.\n${buildFailure(download)}`, UNREAL_ERROR.unavailable)
    },
    help: () => undefined,
  }
}

/** The Xcode that the system names. */
export const xcode: DeveloperTools = xcodeIn()

/** The Xcode where the App Store installs it, which the system does not name while Apple's command line tools are selected. */
const appStoreXcode = xcodeIn('/Applications/Xcode.app/Contents/Developer')

/** Look for the Xcode that the system names, and for the App Store's where it names none. */
async function findXcode(run: RunProgram): Promise<FoundTools | undefined> {
  for (const tools of [xcode, appStoreXcode]) {
    const folder = (await run(['/usr/bin/xcode-select', '-p'], LOOK_TIMEOUT_MS, tools.env)).stdout.trim()
    // Apple's command line tools alone, which lie in no app, cannot compile Unreal's code.
    if (folder.includes('.app/') && await exists(folder, 'folder')) return { folder, tools }
  }
  return undefined
}

/** The installations that Visual Studio's own locator lists. */
const Installations = z.array(z.object({ installationPath: z.string(), installationVersion: z.string() }))

/** The compilers for C++ in Visual Studio's installer, any of which will do: the newest one, 2026's 14.50, and 2022's 14.44. */
const COMPILERS = ['Tools', '14.50.18.0', '14.44.17.14'].map(name => `Microsoft.VisualStudio.Component.VC.${name}.x86.x64`)

/** Whether Unreal accepts a version of Visual Studio: 2026 and later, and 2022 from 17.14. */
function acceptsVisualStudio(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number)
  return major > 17 || (major === 17 && minor >= 14)
}

/** What ends a failure caused by a part of Visual Studio that is missing or too new. */
const LACKS_PART = 'Visual Studio lacks a part that Unreal Engine compiles with. The user opens the Visual Studio Installer, updates Visual Studio, and adds '
  + `${PARTS}.`

/** Failures of a build on Windows, as their output names them, and what ends them. */
const WINDOWS_FAILURES: readonly { readonly output: RegExp; readonly help: string }[] = [{
  // A compiler that Unreal accepts, a Windows SDK, or a .NET Framework SDK that Visual Studio did not bring along.
  output: /C\+\+ toolchain|the MSVC \S+ toolchain|must be installed in order to build|NetFxSDK|not a valid platform to build/iu,
  help: LACKS_PART,
}, {
  // A newer compiler than the engine is made for, which Unreal tries, stops at an error in the engine's own code.
  output: /is (?:newer than latest|not a) preferred version[^]*[\\/]Engine[\\/](?:Source|Plugins)[\\/][^\n]*\berror C\d/iu,
  help: LACKS_PART,
}, {
  // Windows locks the libraries of a running program; the code and the path are the same in every language of Visual Studio.
  output: /\bLNK1104\b.*[\\/]Binaries[\\/].*\.(?:dll|exe)\b/iu,
  help: 'A running game or editor of the project holds that file: stop the game with unreal_stop, and close the project in Unreal Editor.',
}]

/**
 * Microsoft's Visual Studio, or its build tools alone.
 * @param programs - the folder of 32-bit programs, which holds Visual Studio's installer.
 * @returns the compilers.
 */
export function visualStudio(programs: string): DeveloperTools {
  const locator = join(programs, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  const tools: DeveloperTools = {
    need: 'visualStudio',
    // Unreal picks one of the installations itself.
    selectable: false,
    // English messages, where Visual Studio has them, instead of the user's language in the encoding of the user's console.
    env: { VSLANG: '1033' },
    async find(run) {
      if (!await exists(locator, 'file')) return undefined
      const { stdout } = await run([
        locator, '-products', '*', '-prerelease', '-requires', ...COMPILERS, '-requiresAny', '-format', 'json', '-utf8', '-nologo',
      ], LOOK_TIMEOUT_MS)
      const { data: installations = [] } = Installations.safeParse(parseJson(stdout))
      const folder = installations.find(({ installationVersion }) => acceptsVisualStudio(installationVersion))?.installationPath
      return folder === undefined ? undefined : { folder, tools }
    },
    prepare: () => Promise.resolve(),
    help: text => WINDOWS_FAILURES.find(({ output }) => output.test(text))?.help,
  }
  return tools
}
