/**
 * Building with Unreal's own tools: a project's C++ code for the editor, before its game or editor starts, and the
 * packaged game that players get. WASD Engine's own build of Unreal Engine packages without compilers: Unreal's
 * packaging takes the game program that the build, or its add-on for another system, holds. A Windows game gets a
 * launcher from AutomationTool, which WASD Engine completes on a Mac (`launcher.ts`), and a browser game a page, which it
 * completes too (`page.ts`). WASD Engine puts a Mac game's app together from the build's `GameApp` folder and signs it
 * with `codesign`.
 * @module @deepseek-ai/dsh-unreal/src/build
 */
import { chmod, copyFile, cp, mkdir, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { buildToolFailure, runBuildTool, type BuildToolRun } from './build-tools.ts'
import { buildFailure, runCommand, type CommandHost, type CommandResult } from './command.ts'
import { engineRelease, type UnrealEngine } from './engine.ts'
import { argumentError, UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, isNodeErrno, listFolder, moveFolder, readUnrealText, removeUnneeded } from './files.ts'
import { completeLauncher } from './launcher.ts'
import { checkCommandLineAliases, checkProjectPath, misreadCharacter, unrealEnv } from './launch.ts'
import { checkOwnBuildProject, projectHasCode } from './own-project.ts'
import { completePage, QUICK_COMPRESSION_OPTION, readStoredFilesInSlices, WEB_PAGE } from './page.ts'
import type { UnrealPlatform } from './platform.ts'
import { refuseNewerProject } from './project-release.ts'
import type { UnrealProject } from './project.ts'
import { nativeTarget, type GameTarget, type OwnTarget, type OwnWebTarget } from './targets.ts'
import { PREVIOUS, type WorkFolders } from './work-folders.ts'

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
 * @throws {UnrealError} `UNREAL_BUILD` with the compiler's errors, and `UNREAL_PROJECT` for a project or plugin file
 *   that is not valid.
 */
export async function compileProject(host: BuildHost, engine: UnrealEngine, project: UnrealProject, signal: AbortSignal): Promise<void> {
  // A project without an editor target of its own, such as one made with Blueprints, may still have plugins with C++ code.
  // Unreal compiles them for its own editor, as an editor that starts without their libraries asks to; an unattended one
  // fails instead.
  let target: string[]
  if (project.editorTarget !== undefined) target = [project.editorTarget]
  else if (await projectHasCode(project)) target = []
  else return
  await build(host, engine, `Compiling the C++ code of ${project.name}`, {
    tool: 'UnrealBuildTool',
    args: [
      ...target, engine.platform.name, 'Development', `-project=${project.file}`,
      ...target.length === 0 ? ['-TargetType=Editor', '-NoEngineChanges'] : [], '-WaitMutex', '-NoHotReload',
    ],
    cwd: project.dir,
    signal,
  })
}

/** Refuse a project that no Unreal process of this engine may start with. */
async function checkProject(engine: UnrealEngine, project: UnrealProject): Promise<void> {
  checkProjectPath(project.file, engine.platform.name)
  await refuseNewerProject(project, engineRelease(engine))
  await checkCommandLineAliases(project)
}

/**
 * Refuse a project that neither an editor nor a game can start with, before anything of it is compiled or changed.
 * @param engine - the engine.
 * @param project - the project.
 * @throws {UnrealError} `UNREAL_PROJECT` for what {@link prepareProject} refuses.
 */
export async function checkStart(engine: UnrealEngine, project: UnrealProject): Promise<void> {
  await checkProject(engine, project)
  if (engine.own !== undefined) await checkOwnBuildProject(engine, engine.own, project, { for: 'edit' })
}

/**
 * Get a project ready for an editor or a game: an installed engine compiles its C++ code, and WASD Engine's own build,
 * which compiles nothing, refuses what it cannot run before Unreal waits for it forever.
 * @param host - the tools and the deadline.
 * @param engine - the engine.
 * @param project - the project.
 * @param signal - cancellation; it ends the build.
 * @throws {UnrealError} `UNREAL_BUILD` with the compiler's errors, and `UNREAL_PROJECT` for a path that Unreal misreads,
 *   for a project of a newer Unreal Engine, for what the own build lacks, and for aliases of command-line options, which
 *   could open a window.
 */
export async function prepareProject(host: BuildHost, engine: UnrealEngine, project: UnrealProject, signal: AbortSignal): Promise<void> {
  await checkStart(engine, project)
  if (engine.own === undefined) await compileProject(host, engine, project, signal)
}

/** The settings of a project that name its app on a Mac. */
const MAC_APP_SECTION = '[/script/mactargetplatform.xcodeprojectsettings]'

/** Deadline of signing a game's app, in milliseconds. */
const SIGN_TIMEOUT_MS = 10 * 60_000

/** What packaging a game needs. */
export interface PackageHost extends BuildHost {
  /** The folders in which games come together. */
  readonly workFolders: WorkFolders
}

/** The configuration of a packaged game: `shipping` is what players get; `development` keeps the console and the log. */
export type PackageConfiguration = 'shipping' | 'development'

/** How a game is packaged. */
export interface PackageOptions {
  /** The configuration. */
  readonly configuration: PackageConfiguration
  /** The absolute folder that receives the game. */
  readonly folder: string
}

/**
 * Package a project's game for the computer's own system: as an app on a Mac, and as a folder with a program on Windows.
 * @param host - the tools, the deadline, and the work folders.
 * @param engine - the engine.
 * @param project - the project.
 * @param options - the configuration and the folder.
 * @param signal - cancellation; it ends the build.
 * @returns the absolute app or program that starts the game.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for a folder whose path Unreal misreads and for one where the game would replace
 *   the project or anything else than a packaged game, and what {@link stageGame} throws.
 */
export async function packageGame(
  host: PackageHost, engine: UnrealEngine, project: UnrealProject, options: PackageOptions, signal: AbortSignal,
): Promise<string> {
  const { platform } = engine
  const alone = platform.gameProgram === '.app'
  const game = join(options.folder, alone ? `${project.name}.app` : project.name)
  // Before the folder, whose path may hold the same character that Unreal misreads in the project's.
  await checkProject(engine, project)
  const character = misreadPackageFolder(engine, project, options.folder)
  if (character !== undefined) throw argumentError(`Unreal Engine cannot package a game into ${options.folder}: it misreads ${character} in the path. Pass another folder.`)
  await checkPlace(game, project, platform)
  const { configuration, folder } = options
  // The tool writes the game beside its place, so a failed build leaves an earlier game as it was.
  return await stageGame(host, engine, project, { target: nativeTarget(platform), configuration, folder }, signal, async (made, work) => {
    // A build takes minutes to hours, in which something else may have come to the game's place.
    await checkPlace(game, project, platform)
    // The tool names an app after its configuration, such as Race-Mac-Shipping.app, and a folder after the system.
    await replaceGame(made.path, game, join(work, PREVIOUS))
    return alone ? game : join(game, basename(made.program))
  })
}

/** What {@link stageGame} makes. */
export interface StageOptions {
  /** The system that the game runs on. */
  readonly target: GameTarget
  /** What WASD Engine's own build packages with for another system than the computer's; absent for its own. */
  readonly support?: OwnTarget
  /** The configuration. */
  readonly configuration: PackageConfiguration
  /** The absolute folder in which the hidden folder comes that Unreal writes the game into. */
  readonly folder: string
}

/** A game as Unreal's packaging left it. */
export interface StagedGame {
  /** The absolute app of a Mac game, or the absolute folder that holds the whole game. */
  readonly path: string
  /** What starts it: the app, the program at the folder's top, or a browser game's page. */
  readonly program: string
}

/**
 * Package a project's game in a folder of its own, and hand it over before that folder goes.
 * @param host - the tools, the deadline, and the work folders.
 * @param engine - the engine.
 * @param project - the project.
 * @param options - the system, the configuration, and where the folder comes.
 * @param signal - cancellation; it ends the build.
 * @param use - takes the game out of the folder `work`, which is deleted afterwards.
 * @returns what `use` returned.
 * @throws {UnrealError} `UNREAL_BUILD` with the errors of the failed step, `UNREAL_PROJECT` for what WASD Engine's own
 *   build cannot package and for what {@link prepareProject} refuses of any engine's projects, and
 *   `GAME_EXPORT_UNAVAILABLE` for what it cannot package for another system alone.
 */
export async function stageGame<T>(
  host: PackageHost, engine: UnrealEngine, project: UnrealProject, options: StageOptions, signal: AbortSignal,
  use: (made: StagedGame, work: string, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const { own } = engine
  const { target, support } = options
  await checkProject(engine, project)
  if (own !== undefined) {
    await checkOwnBuildProject(engine, own, project, { for: 'package', target, gamePlugins: (support ?? own).gamePlugins })
  }
  await mkdir(options.folder, { recursive: true })
  return await host.workFolders.use('package', options.folder, signal, async (work, signal) => {
    const staged = join(work, 'out')
    const projectFile = own === undefined ? project.file : await linkProject(work, project, engine.platform)
    const shipping = options.configuration === 'shipping'
    const what = target.platform === nativeTarget(engine.platform).platform ? `Packaging ${project.name}` : `Packaging ${project.name} for ${target.title}`
    const result = await build(host, engine, what, {
      tool: 'AutomationTool',
      args: [
        'BuildCookRun', `-project=${projectFile}`, `-platform=${target.name}`,
        `-clientconfig=${shipping ? 'Shipping' : 'Development'}`, ...own === undefined ? ['-build'] : [], '-cook', '-stage', '-pak',
        // A Windows game brings the installer of the Microsoft libraries that it needs, and starts it where they are missing.
        '-prereqs', '-nodebuginfo',
        // Unreal's last step for a browser game lists its files for the page, compresses the largest, and takes the debug files out.
        ...target.platform === 'web' ? ['-package'] : [],
        // The tool's -archive option finds no app of a project without C++ code and reports success; the staged game is complete.
        `-stagingdirectory=${staged}`, '-unattended', '-utf8output', '-nop4', '-WaitForUATMutex',
        ...own === undefined ? [] : managedCookOptions(engine, target, support ?? own),
      ],
      cwd: project.dir,
      logs: join(work, 'logs'),
      ...own === undefined ? {} : { env: managedCookEnv(engine, support?.web) },
      signal,
    })
    let made: StagedGame | undefined
    if (target.platform === 'web') made = await stagedPage(engine, project, join(staged, target.staged), support?.web)
    else if (own === undefined) made = await stagedProgram(staged, engine.platform)
    else if (target.platform === 'windows') made = await stagedLauncher(engine, project, join(staged, target.staged), shipping)
    else made = await assembleApp(host, engine, project, { staged: join(staged, target.staged), work, shipping }, signal)
    if (made === undefined) throw new UnrealError(`${what} made no game:\n${buildToolFailure(engine, result)}`, UNREAL_ERROR.build)
    return await use(made, work, signal)
  })
}

/**
 * Where WASD Engine's own build packages a project: a link to its folder below a folder named `Templates`, for which
 * Unreal's packaging takes the game program that the engine holds, instead of compiling one for a project whose
 * plugins differ from the engine's.
 */
async function linkProject(work: string, project: UnrealProject, platform: UnrealPlatform): Promise<string> {
  const link = join(work, 'Templates', project.name)
  await mkdir(dirname(link))
  // A directory junction on Windows works without Developer Mode or the privilege to create symbolic links.
  await symlink(project.dir, link, platform.name === 'Win64' ? 'junction' : 'dir')
  return join(link, basename(project.file))
}

/** Has Unreal take the system that the editor plugin of the Windows add-on (`wasdengine/unreal/targets/windows`) cooks for. */
const TARGET_PLUGIN_OPTION = '-ini:Editor:[CustomTargetPlatforms]:ModuleName=WasdWindows'

/** The environment of the packaging with WASD Engine's own build, in which Unreal finds what stands in for the SDK of browsers. */
function managedCookEnv(engine: UnrealEngine, web: OwnWebTarget | undefined): ReturnType<typeof unrealEnv> {
  const env = unrealEnv(engine, 'cook')
  return web === undefined ? env : { ...env, WASM_EMSDK_ROOT: join(engine.root, ...web.sdk.split('/')) }
}

/**
 * The packaging's options for WASD Engine's own build: the plugins whose shaders the game program needs, which a game
 * whose project leaves them off would otherwise lack at its start, no trace server, which would outlive the cook, the
 * plugin of the add-on for another system, and quick compression where the add-on brings the game program compressed.
 */
function managedCookOptions(
  { platform, root }: UnrealEngine, target: GameTarget, support: Pick<OwnTarget, 'shaderPlugins' | 'plugin' | 'web'>,
): string[] {
  const cook = [
    ...support.shaderPlugins.length === 0 ? [] : [`-EnablePlugins=${support.shaderPlugins.join(',')}`],
    '-NoTraceServer',
    ...support.plugin === undefined ? [] : [`-PLUGIN="${join(root, ...support.plugin.split('/'))}"`, TARGET_PLUGIN_OPTION],
  ]
  return [
    ...target.name === 'Mac' ? [] : ['-NoCompile', '-NoCompileEditor'],
    ...target.name === 'Win64' ? ['-specifiedarchitecture=x64'] : [],
    ...platform.name === 'Win64' ? [`-unrealexe=${platform.editor}`] : [],
    ...support.web === undefined ? [] : [QUICK_COMPRESSION_OPTION],
    `-AdditionalCookerOptions=${cook.join(' ')}`,
  ]
}

/** A browser game: the folder that a web server serves, with its page at the top. */
async function stagedPage(
  { root }: UnrealEngine, { name }: UnrealProject, folder: string, web: OwnWebTarget | undefined,
): Promise<StagedGame | undefined> {
  const page = join(folder, WEB_PAGE)
  if (!await exists(page, 'file')) return undefined
  await readStoredFilesInSlices(folder)
  if (web !== undefined) await completePage({ folder, name }, root, web)
  return { path: folder, program: page }
}

/** The game that an installed engine packaged for its computer. */
async function stagedProgram(staged: string, platform: UnrealPlatform): Promise<StagedGame | undefined> {
  const program = await findProgram(staged, platform.gameProgram)
  if (program === undefined) return undefined
  return { path: platform.gameProgram === '.app' ? program : dirname(program), program }
}

/**
 * Win64 stages a launcher at the top of Windows/ and the precompiled game under Engine/. Searching recursively
 * could return a prerequisites installer or the inner executable without the project arguments the launcher adds. Only on
 * Windows does Unreal write into the launcher which program it starts.
 */
async function stagedLauncher(engine: UnrealEngine, project: UnrealProject, folder: string, shipping: boolean): Promise<StagedGame> {
  const { name } = project
  const program = join(folder, `${name}.exe`)
  const game = `Engine/Binaries/Win64/${shipping ? 'UnrealGame-Win64-Shipping.exe' : 'UnrealGame.exe'}`
  const redist = 'Engine/Extras/Redist/en-us'
  for (const file of [`${name}.exe`, game, `${redist}/vc_redist.x64.exe`, `${redist}/vc_redist.arm64.exe`]) {
    if (!await exists(join(folder, file), 'file')) {
      throw new UnrealError(`Packaging ${name} left out ${file} from the Windows game.`, UNREAL_ERROR.build)
    }
  }
  if (engine.platform.name !== 'Win64') await completeLauncher(program, { folder, game, project })
  return { path: folder, program }
}

/** Write text where it goes into a property list. */
function plistText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/**
 * The identifier of a project's app: the project's setting, as Unreal fills it in with the project's signing prefix and
 * name, or the one that Unreal gives a project without it. What Apple does not allow in one, such as `_`, becomes `-`.
 */
async function bundleIdentifier(project: UnrealProject): Promise<string> {
  let section = ''
  let identifier: string | undefined
  let prefix = 'com.YourCompany'
  const settings = await readUnrealText(join(project.dir, 'Config', 'DefaultEngine.ini')).then(({ text }) => text, () => '')
  for (const line of settings.split(/\r?\n/u)) {
    const text = line.trim()
    if (text.startsWith('[')) section = text.toLowerCase()
    else if (section === MAC_APP_SECTION) {
      identifier = /^BundleIdentifier=(.+)$/u.exec(text)?.[1] ?? identifier
      prefix = /^CodeSigningPrefix=(.+)$/u.exec(text)?.[1] ?? prefix
    }
  }
  // Unreal leaves out underscores and spaces of the stripped name.
  const stripped = project.name.replaceAll(/[_ ]/gu, '')
  return (identifier ?? `$(UE_SIGNING_PREFIX).${stripped}Game`)
    .replaceAll('$(UE_SIGNING_PREFIX)', prefix)
    .replaceAll('$(UE_PRODUCT_NAME_STRIPPED)', stripped)
    .replaceAll('$(UE_PRODUCT_NAME)', project.name)
    .replaceAll(/[^\d.A-Za-z-]/gu, '-')
}

/**
 * Put a game's app together from what Unreal's packaging staged, as Xcode does for an installed Unreal Engine: the
 * build's `GameApp` files with the project's name and identifier, the game program, the staged files, and an ad hoc
 * signature with the entitlements that Unreal gives each configuration.
 */
async function assembleApp(
  host: BuildHost, engine: UnrealEngine, project: UnrealProject,
  made: { readonly staged: string; readonly work: string; readonly shipping: boolean }, signal: AbortSignal,
): Promise<StagedGame> {
  const app = join(made.work, `${project.name}.app`)
  const contents = join(app, 'Contents')
  await cp(join(engine.root, 'GameApp'), contents, { recursive: true })
  const plist = join(contents, 'Info.plist')
  const identifier = plistText(await bundleIdentifier(project))
  await writeFile(plist, (await readFile(plist, 'utf8')).replaceAll('@NAME@', plistText(project.name)).replaceAll('@IDENTIFIER@', identifier))
  const program = join(contents, 'MacOS', project.name)
  await mkdir(dirname(program))
  await copyFile(join(engine.root, 'Engine', 'Binaries', engine.platform.name, made.shipping ? 'UnrealGame-Mac-Shipping' : 'UnrealGame'), program)
  await chmod(program, 0o755)
  const files = join(contents, 'UE')
  await rename(made.staged, files)
  // Lists of the staged files, and what Unreal stages for an app that Xcode would make.
  for (const { name } of await listFolder(files)) {
    if (name.startsWith('Manifest_') || name.endsWith('.app') || name === 'Info.plist') await removeUnneeded(join(files, name))
  }
  const entitlements = join(engine.root, 'Engine', 'Build', 'Mac', 'Resources', made.shipping ? 'Sandbox.NoNet.entitlements' : 'Sandbox.Server.entitlements')
  const signed = await runCommand(host.commands, {
    argv: ['/usr/bin/codesign', '--force', '--sign', '-', '--entitlements', entitlements, app], cwd: made.work, timeoutMs: SIGN_TIMEOUT_MS, signal,
  })
  if (signed.exitCode !== 0 || signed.timedOut) throw new UnrealError(`Signing the app of ${project.name} failed:\n${buildFailure(signed)}`, UNREAL_ERROR.build)
  return { path: app, program: app }
}

/**
 * Find a character that Unreal misreads in the path of a folder in which a game comes together. WASD Engine's own build
 * cooks the project by its link in it. Of an installed engine only the program that packs the game's files takes the path,
 * and an en dash alone ends that one.
 * @param engine - the engine.
 * @param project - the project.
 * @param folder - the absolute folder.
 * @returns the character in words; undefined for none.
 */
export function misreadPackageFolder(engine: UnrealEngine, project: UnrealProject, folder: string): string | undefined {
  if (engine.own === undefined && !folder.includes('\u2013')) return undefined
  return misreadCharacter(join(folder, project.name), engine.platform.name)
}

/**
 * Refuse a place for the game, which replaces what is there, that holds the project or anything else than a packaged
 * game. The system names a folder by one real path, whatever links and letter case lead to it.
 */
async function checkPlace(game: string, project: UnrealProject, platform: UnrealPlatform): Promise<void> {
  if (!await exists(game, 'folder') && !await exists(game, 'file')) return
  if (`${await realpath(project.dir)}${sep}`.startsWith(`${await realpath(game)}${sep}`)) {
    throw argumentError(`The game would replace ${game}, which holds the project itself. Pass another folder, or none for ${defaultPackageFolder(project)}.`)
  }
  if (!await isPackagedGame(game, platform)) {
    throw argumentError(`${game} is there already and is not a packaged game, so the new game does not replace it. Pass another folder, or move it away.`)
  }
}

/** Whether a game that Unreal packaged is at a path: an app, or a folder with a program at its top, with files of the engine in it. */
async function isPackagedGame(path: string, { gameProgram }: UnrealPlatform): Promise<boolean> {
  if (gameProgram === '.app') return await exists(join(path, 'Contents', 'UE'), 'folder')
  return await exists(join(path, 'Engine'), 'folder') && (await listFolder(path)).some(({ name }) => name.endsWith(gameProgram))
}

/** Put a new game into its place. An earlier game waits in the folder `previous`, and goes with the work folder around it. */
async function replaceGame(made: string, game: string, previous: string): Promise<void> {
  const aside = join(previous, basename(game))
  const replaces = await exists(game, 'folder')
  if (replaces) {
    await mkdir(previous)
    await setAside(game, aside)
  }
  try {
    await moveFolder(made, game)
  } catch (error) {
    if (replaces) await putBack(aside, game, error)
    throw error
  }
}

/** Move an earlier game back after `failure` kept the new one from its place. */
async function putBack(aside: string, game: string, failure: unknown): Promise<void> {
  try {
    await moveFolder(aside, game)
  } catch (_held) {
    // The first failure says what went wrong; a program holds a file of the earlier game, which stays where it is.
    throw new UnrealError(`${(failure as Error).message}\nThe game packaged earlier is now in ${aside}. The next packaging puts it back.`, UNREAL_ERROR.build, { cause: failure })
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
