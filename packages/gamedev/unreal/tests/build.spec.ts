import { access, readdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { checkStart, defaultPackageFolder, packageGame, stageGame, type PackageHost, type StageOptions } from '../src/build.ts'
import { exists, folderFiles, moveFolder } from '../src/files.ts'
import { readProject, type UnrealProject } from '../src/project.ts'
import { GAME_TARGETS } from '../src/targets.ts'
import { WorkFolders } from '../src/work-folders.ts'
import { BOOTSTRAP, MAC_ADD_ON, REDIST, WEB_ADD_ON, WINDOWS_ADD_ON, WINDOWS_BINARIES, type FakeSystem } from './fake-build.ts'
import { fakeCommands, installFakeUnreal, loggedException, type FakeUnreal, type FakeUnrealConfig } from './fake-unreal.ts'
import { going, scratch, until, utf16, writeFiles, type Files } from './scratch.ts'
import { readProgram } from './windows-programs.ts'

vi.mock(import('../src/files.ts'), async (original) => {
  const files = await original()
  return { ...files, moveFolder: vi.fn(files.moveFolder) }
})

// What every Mac game's cook gets: Apple's developer tools would make the other library.
const UNREAL_SHADER_LIBRARY = '-ini:Game:[/Script/UnrealEd.ProjectPackagingSettings]:bSharedMaterialNativeLibraries=False'

interface Building extends FakeUnreal {
  readonly host: PackageHost
  readonly project: UnrealProject
}

async function setUp(
  config: FakeUnrealConfig, files: Files = {}, system: FakeSystem = 'mac', timeoutMs = 30_000,
): Promise<Building> {
  const folder = await scratch()
  const unreal = await installFakeUnreal(folder, config, system)
  await writeFiles(join(folder, 'work', 'game'), { 'Game.uproject': '{}', ...files })
  const host = { commands: await fakeCommands(folder), timeoutMs, workFolders: new WorkFolders(join(folder, 'records'), 5000), logs: join(folder, 'logs') }
  return { ...unreal, host, project: await readProject(join(folder, 'work', 'game', 'Game.uproject')) }
}

describe('checkStart', () => {
  it('takes a project made with Blueprints, and refuses one with C++ code, which the build cannot compile', async () => {
    const blueprint = await setUp({})
    await checkStart(blueprint.engine, blueprint.project, going)
    const code = await setUp({}, { 'Source/GameEditor.Target.cs': '' })
    const refusal = {
      code: 'UNREAL_PROJECT', message: expect.stringMatching(/^Game has C\+\+ code of its own, in .*, which WASD Engine's build of Unreal Engine cannot compile, /u) as string,
    }
    await expect(checkStart(code.engine, code.project, going)).rejects.toMatchObject(refusal)
    const folder = defaultPackageFolder(code.project)
    await expect(packageGame(code.host, code.engine, code.project, { configuration: 'shipping', folder }, going)).rejects.toMatchObject(refusal)
    expect(await code.programs()).toEqual([])
    expect(await exists(folder, 'folder')).toBe(false)
  })
})

describe('a path that Unreal misreads', () => {
  it('is neither opened nor packaged from, on the system that misreads it', async () => {
    const path = join('Cash $ Rush', 'Race.uproject')
    const { host, engine, folder, programs } = await setUp({})
    await writeFiles(folder, { [path]: '{}' })
    const project = await readProject(join(folder, path))
    const refusal = { code: 'UNREAL_PROJECT', message: expect.stringContaining(`cannot open ${project.file}: it misreads $ in a project's path.`) as string }
    const out = join(folder, 'out')
    await expect(checkStart(engine, project, going)).rejects.toMatchObject(refusal)
    await expect(packageGame(host, engine, project, { configuration: 'shipping', folder: out }, going)).rejects.toMatchObject(refusal)
    expect(await programs()).toEqual([])
    expect(await exists(out, 'folder')).toBe(false)
    const windows = await setUp({}, {}, 'windows')
    await writeFiles(windows.folder, { [path]: '{}' })
    await checkStart(windows.engine, await readProject(join(windows.folder, path)), going)
  })

  it.each([
    ['E=mc2 builds', '= together with a space'],
    ['Laps 1–2', 'an en dash (–)'],
  ])('is no place for a packaged game either, since Unreal cooks the project there: %s', async (name, character) => {
    const { host, engine, folder, project, programs } = await setUp({})
    const out = join(folder, name)
    await expect(packageGame(host, engine, project, { configuration: 'shipping', folder: out }, going)).rejects.toMatchObject({
      code: 'UNREAL_ARGUMENT', message: `Unreal Engine cannot package a game into ${out}: it misreads ${character} in the path. Pass another folder.`,
    })
    expect(await exists(out, 'folder')).toBe(false)
    expect(await programs()).toEqual([])
  })
})

describe('a project of another Unreal Engine', () => {
  const made = (release: string): Files => ({ 'Game.uproject': `{"EngineAssociation": "${release}"}` })

  it('is neither opened nor packaged when that one is newer', async () => {
    const { host, engine, project, programs } = await setUp({}, made('5.10'))
    const refusal = { code: 'UNREAL_PROJECT', message: expect.stringContaining('Game was made with Unreal Engine 5.10, and WASD Engine runs Unreal Engine 5.9,') as string }
    const folder = defaultPackageFolder(project)
    await expect(checkStart(engine, project, going)).rejects.toMatchObject(refusal)
    await expect(packageGame(host, engine, project, { configuration: 'shipping', folder }, going)).rejects.toMatchObject(refusal)
    expect(await programs()).toEqual([])
    expect(await exists(folder, 'folder')).toBe(false)
  })

  it('opens and is packaged as it is when that one is older, since neither saves its assets', async () => {
    const { host, engine, project, programs } = await setUp({}, made('5.3'), 'windows')
    const before = await readFile(project.file, 'utf8')
    await checkStart(engine, project, going)
    await packageGame(host, engine, project, { configuration: 'shipping', folder: defaultPackageFolder(project) }, going)
    expect(await programs()).toEqual(['AutomationTool.dll'])
    expect(await readFile(project.file, 'utf8')).toBe(before)
  })
})

describe('the aliases of command-line options', () => {
  it.each<[string, string | Uint8Array]>([
    ['UTF-8', '\uFEFF; Shortcuts\n[commandlinealiases]\nAgentMode=-log\n'],
    ['UTF-16', utf16('; Shortcuts\r\n[CommandLineAliases]\r\nAgentMode=-log\r\n')],
    ['lines that end as on an old Mac', '; Shortcuts\r[CommandLineAliases]\rAgentMode=-log\r'],
  ])('refuse a project whose aliases, in %s, would take the place of the options that keep Unreal without a window', async (_how, aliases) => {
    const { host, engine, project, programs } = await setUp({}, { 'Config/CommandLineAliases.ini': aliases })
    const refusal = { code: 'UNREAL_PROJECT', message: expect.stringContaining('Game\'s Config/CommandLineAliases.ini names aliases') as string }
    await expect(checkStart(engine, project, going)).rejects.toMatchObject(refusal)
    await expect(packageGame(host, engine, project, { configuration: 'shipping', folder: join(project.dir, '..', 'out') }, going)).rejects.toMatchObject(refusal)
    expect(await programs()).toEqual([])
  })

  it('change nothing as comments, or in another section', async () => {
    const { engine, project } = await setUp({}, { 'Config/CommandLineAliases.ini': '[Other]\nAgentMode=-log\n[CommandLineAliases]\n; none\n' })
    await checkStart(engine, project, going)
  })
})

describe('packageGame', () => {
  it.each<{ system: FakeSystem; name: string; start: string; holds: string; tools: readonly string[]; dotnet: string }>([
    { system: 'mac', name: 'Mac', start: 'Game.app', holds: 'Game.app', tools: ['AutomationTool.dll', 'codesign'], dotnet: 'mac-arm64' },
    { system: 'windows', name: 'Win64', start: 'Game/Game.exe', holds: 'Game', tools: ['AutomationTool.dll'], dotnet: 'win-x64' },
  ])('makes the game on $system without compilers, and replaces an earlier one only by a new one', async ({ system, name, start, holds, tools, dotnet }) => {
    const { host, engine, project, configure, records, programs } = await setUp({}, {}, system)
    const folder = defaultPackageFolder(project)
    expect(folder).toBe(join(project.dir, '..', 'game builds'))
    const built = async (): Promise<string> => await readFile(join(folder, holds, system === 'mac' ? 'Contents/UE' : '', 'Game', 'Content', 'Paks', 'game.pak'), 'utf8')
    expect(await packageGame(host, engine, project, { configuration: 'shipping', folder }, going)).toBe(join(folder, start))
    expect(await built()).toBe('Shipping')
    expect(await programs()).toEqual(tools)
    await configure({ package: { exitCode: 25, stdout: 'Cook: ERROR: no such map\n' } })
    await expect(packageGame(host, engine, project, { configuration: 'development', folder }, going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Packaging Game failed:\nCook: ERROR: no such map',
    })
    expect(await built()).toBe('Shipping')
    await configure({})
    expect(await packageGame(host, engine, project, { configuration: 'development', folder }, going)).toBe(join(folder, start))
    expect(await built()).toBe('Development')
    // The folder holds the game alone, also after a failure.
    expect(await readdir(folder)).toEqual([holds])
    const [first] = await records()
    expect(first?.args).toEqual(expect.arrayContaining(['BuildCookRun', `-platform=${name}`, '-clientconfig=Shipping', '-cook', '-stage', '-pak', '-prereqs', '-unattended']))
    expect(first?.args).not.toContain('-build')
    // Unreal's packaging takes the build's game program for a project below a folder named Templates.
    expect(first?.args?.find(arg => arg.startsWith('-project='))).toMatch(/[\\/]\.package-[^\\/]+[\\/]Templates[\\/]Game[\\/]Game\.uproject$/u)
    expect(first?.env).toMatchObject({
      DOTNET_ROOT: join(engine.root, 'Engine', 'Binaries', 'ThirdParty', 'DotNet', '10.0.1', dotnet), DOTNET_ROLL_FORWARD: 'Major', DOTNET_gcServer: '0',
      UBT_EXTRA_ARGS: '-UBADisableRemote -NoHotReloadFromIDE', uebp_LOCAL_ROOT: engine.root,
      uebp_LogFolder: expect.stringContaining(join(folder, '.package-')) as string, uebp_FinalLogFolder: first?.env?.uebp_LogFolder,
      // The editor that cooks the game inherits agent mode, which shows no dialog.
      UE_AGENT_MODE: '1', UE_AGENT_MODE_PARENT: String(process.pid),
    })
  })

  it.skipIf(process.platform === 'win32')('puts the app of a Mac game together, with the project\'s name and settings, and signs it', async () => {
    const ini = '[/Script/EngineSettings.GeneralProjectSettings]\nProjectName=Other\n[/Script/MacTargetPlatform.XcodeProjectSettings]\nBundleIdentifier=com.example.$(UE_PRODUCT_NAME)\n'
    const made = await setUp({}, { 'Config/DefaultEngine.ini': ini })
    const { host, project, records, configure } = made
    const engine = { ...made.engine, own: { ...made.engine.own, shaderPlugins: ['GeometryMask', 'Niagara'] } }
    const folder = defaultPackageFolder(project)
    const game = await packageGame(host, engine, project, { configuration: 'shipping', folder }, going)
    expect(game).toBe(join(folder, 'Game.app'))
    expect(await readFile(join(game, 'Contents', 'Info.plist'), 'utf8')).toBe('<string>Game</string><string>com.example.Game</string>')
    expect(await readFile(join(game, 'Contents', 'MacOS', 'Game'), 'utf8')).toBe('Shipping')
    expect(await readFile(join(game, 'Contents', 'Resources', 'AppIcon.icns'), 'utf8')).toBe('icon')
    // The staged files without the lists of them and the app that Xcode would have made.
    expect(await readdir(join(game, 'Contents', 'UE'))).toEqual(['Game'])
    const [cook, sign] = await records()
    expect(cook?.args).toContain(`-AdditionalCookerOptions=-EnablePlugins=GeometryMask,Niagara -NoTraceServer ${UNREAL_SHADER_LIBRARY}`)
    expect(cook?.env).toMatchObject({ DEVELOPER_DIR: engine.own.developerDirs?.Libraries })
    expect(sign?.args?.slice(0, 5)).toEqual(['--force', '--sign', '-', '--entitlements', join(engine.root, 'Engine', 'Build', 'Mac', 'Resources', 'Sandbox.NoNet.entitlements')])
    await configure({ codesign: { exitCode: 1, stdout: 'no identity\n' } })
    await expect(packageGame(host, engine, project, { configuration: 'development', folder }, going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Signing the app of Game failed:\nno identity',
    })
    expect(await readFile(join(game, 'Contents', 'MacOS', 'Game'), 'utf8')).toBe('Shipping')
  })

  it.skipIf(process.platform === 'win32')('names an app as Unreal does without the project\'s setting, and refuses an empty list of modules', async () => {
    const { host, engine, project, records } = await setUp({})
    const identifier = async (app: string): Promise<string | undefined> => (await readFile(join(app, 'Contents', 'Info.plist'), 'utf8')).split('<string>').at(-1)?.replace('</string>', '')
    const folder = defaultPackageFolder(project)
    expect(await identifier(await packageGame(host, engine, project, { configuration: 'development', folder }, going))).toBe('com.YourCompany.GameGame')
    expect((await records())[0]?.args).toContain(`-AdditionalCookerOptions=-NoTraceServer ${UNREAL_SHADER_LIBRARY}`)
    // The signing prefix and the stripped name fill in the setting, and what Apple does not allow becomes -.
    const ini = '[/Script/MacTargetPlatform.XcodeProjectSettings]\nCodeSigningPrefix=org.my_studio\nBundleIdentifier=$(UE_SIGNING_PREFIX).$(UE_PRODUCT_NAME_STRIPPED).$(UE_PRODUCT_NAME)\n'
    await writeFiles(project.dir, { 'Config/DefaultEngine.ini': utf16(ini) })
    const named = await packageGame(host, engine, { ...project, name: 'Fast_Race' }, { configuration: 'development', folder: join(folder, '..', 'named') }, going)
    expect(named).toBe(join(folder, '..', 'named', 'Fast_Race.app'))
    expect(await identifier(named)).toBe('org.my-studio.FastRace.Fast-Race')
    const before = (await records()).length
    await writeFile(project.file, '{"FileVersion": 3, "Modules": []}')
    await expect(packageGame(host, engine, project, { configuration: 'development', folder }, going)).rejects.toMatchObject({
      code: 'UNREAL_PROJECT', message: 'Game.uproject holds an empty "Modules" list, which makes Unreal\'s packaging look for C++ code. Remove that list from it.',
    })
    expect(await records()).toHaveLength(before)
  })

  it('brings what a Windows game needs beside its launcher: the game program of the configuration and Microsoft\'s installers', async () => {
    const made = await setUp({}, { 'Game.uproject': '{"Plugins":[{"Name":"MetaHumanCharacter","Enabled":true}]}' }, 'windows')
    const { host, project, records, programs } = made
    const engine = { ...made.engine, own: { ...made.engine.own, shaderPlugins: ['RigLogic'] } }
    const folder = defaultPackageFolder(project)
    const game = join(folder, 'Game')
    for (const [configuration, program] of [['shipping', 'UnrealGame-Win64-Shipping.exe'], ['development', 'UnrealGame.exe']] as const) {
      expect(await packageGame(host, engine, project, { configuration, folder }, going)).toBe(join(game, 'Game.exe'))
      expect(await readFile(join(game, 'Game.exe'))).toEqual(await readFile(join(engine.root, BOOTSTRAP)))
      expect((await folderFiles(game)).sort()).toEqual([
        `${WINDOWS_BINARIES}/${program}`, `${REDIST}/vc_redist.arm64.exe`, `${REDIST}/vc_redist.x64.exe`,
        'Game.exe', 'Game/Content/Paks/game.pak', 'Manifest_UFSFiles_Win64.txt',
      ])
      expect(await readFile(join(game, WINDOWS_BINARIES, program))).toEqual(await readFile(join(engine.root, WINDOWS_BINARIES, program)))
      await access(project.file)
      expect(await readdir(folder)).toEqual(['Game'])
      expect((await records()).at(-1)?.args).toEqual(expect.arrayContaining([
        '-platform=Win64', '-NoCompile', '-NoCompileEditor', '-specifiedarchitecture=x64', '-unrealexe=UnrealEditor-Cmd.exe',
        '-AdditionalCookerOptions=-EnablePlugins=RigLogic -NoTraceServer',
      ]))
    }
    expect(await programs()).toEqual(['AutomationTool.dll', 'AutomationTool.dll'])
  })

  it.each([
    [BOOTSTRAP, 'Game.exe'],
    [`${WINDOWS_BINARIES}/UnrealGame-Win64-Shipping.exe`, `${WINDOWS_BINARIES}/UnrealGame-Win64-Shipping.exe`],
    [`${REDIST}/vc_redist.x64.exe`, `${REDIST}/vc_redist.x64.exe`],
  ])('keeps the previous Windows game if the packaging omits %s', async (file, missing) => {
    const { host, engine, project } = await setUp({}, {}, 'windows')
    await unlink(join(engine.root, file))
    const folder = defaultPackageFolder(project)
    await writeFiles(folder, { 'Game/Game.exe': 'earlier', 'Game/Engine/marker': '' })
    await expect(packageGame(host, engine, project, { configuration: 'shipping', folder }, going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: `Packaging Game left out ${missing} from the Windows game.`,
    })
    expect(await readFile(join(folder, 'Game', 'Game.exe'), 'utf8')).toBe('earlier')
    expect(await readdir(folder)).toEqual(['Game'])
  })

  it('says so when the build lacks the .NET that packages games', async () => {
    const { host, engine, project } = await setUp({})
    const incomplete = { ...engine, root: await scratch() }
    await expect(packageGame(host, incomplete, project, { configuration: 'shipping', folder: defaultPackageFolder(project) }, going)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE', message: 'WASD Engine\'s build of Unreal Engine 5.9.0-wasd.2 lacks the .NET runtime that packages games.',
    })
  })

  it('ends a packaging that takes too long', async () => {
    const { host, engine, project } = await setUp({ package: { delayMs: 60_000 } }, {}, 'mac', 300)
    await expect(packageGame(host, engine, project, { configuration: 'shipping', folder: defaultPackageFolder(project) }, going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD',
      message: 'Packaging Game took longer than 0 minutes. Unreal Engine keeps the shaders it compiled, so the next try goes on from there.',
    })
  })

  it('says so when the earlier game is in use, and keeps it', async () => {
    const { host, engine, project } = await setUp({}, {}, 'windows')
    const folder = defaultPackageFolder(project)
    const package_ = (): Promise<string> => packageGame(host, engine, project, { configuration: 'shipping', folder }, going)
    await package_()
    vi.mocked(moveFolder).mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }))
    await expect(package_()).rejects.toMatchObject({ code: 'UNREAL_BUILD', message: expect.stringContaining(`The game packaged earlier in ${join(folder, 'Game')} is in use`) as string })
    vi.mocked(moveFolder).mockRejectedValueOnce(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }))
    await expect(package_()).rejects.toMatchObject({ code: 'EIO' })
    expect(await readdir(folder)).toEqual(['Game'])
  })

  it('keeps the earlier game when the new one cannot take its place', async () => {
    const { host, engine, project, configure } = await setUp({}, {}, 'windows')
    const folder = defaultPackageFolder(project)
    const package_ = (configuration: 'shipping' | 'development'): Promise<string> => packageGame(host, engine, project, { configuration, folder }, going)
    const move = vi.mocked(moveFolder).getMockImplementation()!
    const held = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
    vi.mocked(moveFolder).mockRejectedValueOnce(held)
    await expect(package_('shipping')).rejects.toBe(held)
    expect(await readdir(folder)).toEqual([])
    await package_('shipping')
    const PAK = join('Game', 'Content', 'Paks', 'game.pak')
    vi.mocked(moveFolder).mockImplementationOnce(move).mockRejectedValueOnce(held)
    await expect(package_('development')).rejects.toBe(held)
    expect(await readdir(folder)).toEqual(['Game'])
    expect(await readFile(join(folder, 'Game', PAK), 'utf8')).toBe('Shipping')
    // An earlier game that cannot go back either stays beside its place, and the message says where.
    vi.mocked(moveFolder).mockImplementationOnce(move).mockRejectedValueOnce(held).mockRejectedValueOnce(new Error('EPERM again'))
    const failure = await package_('development').catch((error: unknown) => error as Error)
    const [kept = ''] = await readdir(folder)
    const aside = join(folder, kept, 'previous', 'Game')
    expect(failure).toMatchObject({ code: 'UNREAL_BUILD', message: `EPERM: operation not permitted\nThe game packaged earlier is now in ${aside}. The next packaging puts it back.`, cause: held })
    expect(await readFile(join(aside, PAK), 'utf8')).toBe('Shipping')
    await configure({ package: { exitCode: 25 } })
    await expect(package_('development')).rejects.toMatchObject({ code: 'UNREAL_BUILD' })
    expect(await readdir(folder)).toEqual(['Game'])
    expect(await readFile(join(folder, 'Game', PAK), 'utf8')).toBe('Shipping')
  })
})

describe('the log of a failed packaging', () => {
  const LOGS = { 'Log.txt': 'Cooking\n', 'Log.json': '{}', 'Cook-1.txt': 'cook' }

  /** Package a game, which fails, and return the message with `<kept>` in the place of the folder that keeps the logs. */
  async function failed({ host, engine, project }: Building): Promise<string> {
    const folder = defaultPackageFolder(project)
    const error = await packageGame(host, engine, project, { configuration: 'shipping', folder }, going).catch((failure: unknown) => failure as Error)
    expect(error).toMatchObject({ code: 'UNREAL_BUILD' })
    expect(await readdir(folder)).toEqual([])
    const names = await readdir(host.logs)
    expect(names).toHaveLength(1)
    const kept = join(host.logs, names[0]!)
    expect((await readdir(kept)).sort()).toEqual(['Cook-1.txt', 'Log.txt'])
    return (error as Error).message.replaceAll(kept, '<kept>')
  }

  it('stays when the folder around the game goes, and the failure names it with the exception in it', async () => {
    const cook = 'CommandletException: Editor terminated with exit code 1 while running Cook for Game; see log <logs>/Cook-1.txt'
    const log = loggedException('Cook failed.', `${cook}\n   at Project.Cook()Wrapped by AutomationException: Cook failed.\n   at BuildCookRun.ExecuteBuild()`)
    const made = await setUp({ package: { exitCode: 25, stdout: 'LogCook: Error: No such map\nCook failed.\n', logs: { ...LOGS, 'Log.txt': log } } })
    expect(await failed(made)).toBe([
      'Packaging Game failed:',
      cook.replace('<logs>', '<kept>'),
      'Wrapped by AutomationException: Cook failed.',
      'Errors that Unreal printed before that:',
      'LogCook: Error: No such map',
      `Unreal's whole log: ${join('<kept>', 'Log.txt')}`,
    ].join('\n'))
  })

  it('stays when the tool reports success without a game, or with a part of one', async () => {
    expect(await failed(await setUp({ package: { makes: false, stdout: 'nothing to do\n', logs: LOGS } })))
      .toBe(`Packaging Game made no game:\nnothing to do\nUnreal's whole log: ${join('<kept>', 'Log.txt')}`)
    const windows = await setUp({ package: { logs: LOGS } }, {}, 'windows')
    await unlink(join(windows.engine.root, BOOTSTRAP))
    expect(await failed(windows)).toBe(`Packaging Game left out Game.exe from the Windows game.\nUnreal's whole log: ${join('<kept>', 'Log.txt')}`)
  })

  it('stays when the packaging takes too long', async () => {
    const made = await setUp({ package: { delayMs: 60_000, logs: LOGS } })
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    onTestFinished(() => { timeout.mockRestore() })
    const failure = failed(made)
    await until(async () => await exists(join((await made.records())[0]?.env?.uebp_LogFolder ?? made.folder, 'Cook-1.txt'), 'file'))
    deadline.abort()
    expect(await failure).toBe('Packaging Game took longer than 1 minutes. Unreal Engine keeps the shaders it compiled, so the next try goes on from there.\n'
      + `Unreal's whole log: ${join('<kept>', 'Log.txt')}`)
  })

  it('goes with a game that was made, and with a packaging that is cancelled', async () => {
    const { host, engine, project, configure, records } = await setUp({ package: { logs: LOGS } })
    const options = { configuration: 'shipping', folder: defaultPackageFolder(project) } as const
    await packageGame(host, engine, project, options, going)
    await configure({ package: { delayMs: 60_000, logs: LOGS } })
    const before = (await records()).length
    const call = new AbortController()
    const cancelled = expect(packageGame(host, engine, project, options, call.signal)).rejects.toThrow('never mind')
    await until(async () => (await records()).length > before)
    call.abort(new Error('never mind'))
    await cancelled
    expect(await exists(host.logs, 'folder')).toBe(false)
  })
})

describe('stageGame', () => {
  /** The files of a staged game and what starts it, by their paths in the game's folder. */
  interface Staged {
    readonly program: string
    readonly files: Readonly<Record<string, Buffer>>
  }

  /** Stage a game for players. */
  async function stage(made: Building, options: Pick<StageOptions, 'target' | 'support'>): Promise<Staged> {
    const folder = join(made.folder, 'exports')
    const staged = await stageGame(made.host, made.engine, made.project, { configuration: 'shipping', folder, ...options }, going, async (game) => {
      const files: Record<string, Buffer> = {}
      for (const file of await folderFiles(game.path)) files[file] = await readFile(join(game.path, file))
      return { program: relative(game.path, game.program), files }
    })
    expect(await readdir(folder)).toEqual([])
    return staged
  }

  it.skipIf(process.platform === 'win32')('makes a Windows game on a Mac with the add-on, whose launcher starts the game', async () => {
    const made = await setUp({}, { 'Game.uproject': '{"Plugins":[{"Name":"EnhancedInput","Enabled":true}]}' })
    const { program, files } = await stage(made, { target: GAME_TARGETS.windows, support: WINDOWS_ADD_ON })
    expect(program).toBe('Game.exe')
    expect(Object.keys(files).sort()).toEqual([
      `${WINDOWS_BINARIES}/UnrealGame-Win64-Shipping.exe`, `${REDIST}/vc_redist.arm64.exe`, `${REDIST}/vc_redist.x64.exe`,
      'Game.exe', 'Game/Content/Paks/game.pak', 'Manifest_UFSFiles_Win64.txt',
    ])
    expect(readProgram(files['Game.exe']!)).toEqual({
      texts: { 201: 'Engine\\Binaries\\Win64\\UnrealGame-Win64-Shipping.exe\0', 202: '..\\..\\..\\Game\\Game.uproject\0', 205: '\0' }, icons: { 101: ['03'.repeat(16)] },
    })
    const [cook] = await made.records()
    expect(cook?.args).toEqual(expect.arrayContaining([
      'BuildCookRun', '-platform=Win64', '-clientconfig=Shipping', '-cook', '-stage', '-pak', '-prereqs', '-NoCompile', '-NoCompileEditor', '-specifiedarchitecture=x64',
      `-AdditionalCookerOptions=-EnablePlugins=NFORDenoise,Niagara -NoTraceServer -PLUGIN="${join(made.engine.root, 'targets', 'windows', 'WasdWindowsTarget.uplugin')}" `
      + '-ini:Editor:[CustomTargetPlatforms]:ModuleName=WasdWindows',
    ]))
    // The editor is the Mac's own, which Unreal's tools find by themselves.
    expect(cook?.args?.filter(arg => arg === '-build' || arg === '-package' || arg.startsWith('-unrealexe='))).toEqual([])
    expect(cook?.args?.find(arg => arg.startsWith('-project='))).toMatch(/\/exports\/\.package-[^/]+\/Templates\/Game\/Game\.uproject$/u)
    expect(await made.programs()).toEqual(['AutomationTool.dll'])
  })

  it('makes a Mac game on a Windows PC with the add-on, and signs its app without a Mac\'s tool', async () => {
    const made = await setUp({}, {}, 'windows')
    const spawn = vi.spyOn(made.host.commands.subprocess, 'spawn')
    const { program, files } = await stage(made, { target: GAME_TARGETS.macos, support: MAC_ADD_ON })
    // The app itself is what the caller gets, as on a Mac.
    expect(program).toBe('')
    expect(Object.keys(files).sort()).toEqual([
      'Contents/Info.plist', 'Contents/MacOS/Game', 'Contents/Resources/AppIcon.icns', 'Contents/UE/Game/Content/Paks/game.pak', 'Contents/_CodeSignature/CodeResources',
    ])
    expect(files['Contents/Info.plist']!.toString()).toBe('<string>Game</string><string>com.YourCompany.GameGame</string>')
    expect(files['Contents/MacOS/Game']!.toString('latin1')).toContain('com.YourCompany.GameGame\0')
    expect(files['Contents/_CodeSignature/CodeResources']!.toString()).toContain('<key>UE/Game/Content/Paks/game.pak</key>')
    const [cook] = await made.records()
    expect(cook?.args).toEqual(expect.arrayContaining([
      '-platform=Mac', '-clientconfig=Shipping', '-NoCompile', '-NoCompileEditor', '-unrealexe=UnrealEditor-Cmd.exe',
      // The add-on's metal-strip changes each shader, whatever the project says about that step.
      `-AdditionalCookerOptions=-EnablePlugins=Niagara -NoTraceServer ${UNREAL_SHADER_LIBRARY}`
        + ' -ini:Engine:[/Script/MacTargetPlatform.MacTargetSettings]:StripIndividualMetalLibs=True -ForceDPCVars=r.Shaders.Symbols=0,r.Shaders.ExtraData=0',
    ]))
    expect(await made.programs()).toEqual(['AutomationTool.dll'])
    // Read where it is handed on, since the shell of a stand-in keeps no variable with a hyphen in its name.
    expect(spawn.mock.calls[0]?.[0].env).toMatchObject({
      'UE-CmdLineArgs': `-ini:Engine:[/Script/IOSRuntimeSettings.IOSRuntimeSettings]:WindowsMetalToolchainOverride="${join(made.engine.root, 'MetalStandIn')}"`,
      UE_SKIP_UBT_SDK_SETUP: '1',
    })
  })

  it.skipIf(process.platform === 'win32').each(['mac', 'windows'] as const)('names the program of a Mac game made on %s in NFD, as macOS looks for it', async (system) => {
    const made = await setUp({}, {}, system)
    const project = { ...made.project, name: 'M\u00fcller' }
    const { files } = await stage({ ...made, project }, { target: GAME_TARGETS.macos, ...system === 'windows' ? { support: MAC_ADD_ON } : {} })
    expect(Object.keys(files).filter(file => file.startsWith('Contents/MacOS/'))).toEqual(['Contents/MacOS/Mu\u0308ller'])
    expect(files['Contents/Info.plist']!.toString()).toContain('<string>M\u00fcller</string>')
  })

  it('writes the name of a project into its app as it is, with characters that JavaScript or a property list reads otherwise', async () => {
    const made = await setUp({}, {}, 'windows')
    const project = { ...made.project, name: 'Cash$$ & Co' }
    const { files } = await stage({ ...made, project }, { target: GAME_TARGETS.macos, support: MAC_ADD_ON })
    expect(files['Contents/Info.plist']!.toString()).toContain('<string>Cash$$ &amp; Co</string>')
  })

  it.each(['mac', 'windows'] as const)('makes a game for browsers on %s with the add-on, whose page is at the top', async (system) => {
    const made = await setUp({}, {}, system)
    const { program, files } = await stage(made, { target: GAME_TARGETS.web, support: WEB_ADD_ON })
    expect(program).toBe('index.html')
    const url = 'Game/Binaries/Wasm/UnrealGame-Wasm-Shipping.wasm'
    expect(Object.keys(files).sort()).toEqual([url, `${url}.br`, 'NOTICES.txt', 'index.html', 'sw.js', 'wasm-cache.json'])
    // Unreal compresses quickly, and the add-on brings the game program compressed well.
    expect(files[`${url}.br`]!.toString()).toBe('packed well')
    expect(JSON.parse(files['wasm-cache.json']!.toString())).toMatchObject([{ url, br: 11 }])
    expect(files['NOTICES.txt']!.toString()).toBe('notice\n\nmore notices')
    const [cook] = await made.records()
    expect(cook?.args).toEqual(expect.arrayContaining([
      '-platform=Wasm', '-package', '-NoCompile', '-NoCompileEditor', '-AdditionalCookerOptions=-EnablePlugins=Niagara -NoTraceServer',
      '-ini:Engine:[/Script/WasmTargetPlatform.WasmTargetSettings]:BrotliQualityRelease=9',
    ]))
    expect(cook?.args).not.toContain('-specifiedarchitecture=x64')
    // Unreal's packaging asks for Emscripten's SDK, for which the add-on's folder answers.
    expect(cook?.env).toMatchObject({ WASM_EMSDK_ROOT: join(made.engine.root, 'EmscriptenStandIn') })
  })

  it('has Unreal take the project\'s content also from folders with a system\'s name', async () => {
    const made = await setUp({}, { 'Content/Props/windows/windows.uasset': '' })
    await stage(made, { target: GAME_TARGETS.web, support: WEB_ADD_ON })
    const [cook] = await made.records()
    expect(cook?.args?.filter(arg => arg.includes('[Staging]'))).toEqual(['-ini:Game:[Staging]:+AllowedDirectories="$(ProjectName)/Content"'])
    expect(await readdir(made.project.dir)).toEqual(['Content', 'Game.uproject'])
  })

  it('refuses a plugin that the other system\'s game program lacks, and tells failures by the system', async () => {
    // The Mac's own game program has the plugin's code.
    const plugin = await setUp({}, { 'Game.uproject': '{"Plugins":[{"Name":"MetaHumanCharacter","Enabled":true}]}' })
    await expect(stage(plugin, { target: GAME_TARGETS.windows, support: WINDOWS_ADD_ON })).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE', message: expect.stringContaining('Game uses the plugin MetaHumanCharacter, whose code is not in the games') as string,
    })
    expect(await plugin.programs()).toEqual([])
    const failing = await setUp({ package: { exitCode: 25, stdout: 'Cook: ERROR: no such map\n' } })
    await expect(stage(failing, { target: GAME_TARGETS.windows, support: WINDOWS_ADD_ON })).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Packaging Game for Windows failed:\nCook: ERROR: no such map',
    })
    const empty = await setUp({ package: { makes: false, stdout: 'nothing to do\n' } })
    await expect(stage(empty, { target: GAME_TARGETS.web, support: WEB_ADD_ON })).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Packaging Game for browsers made no game:\nnothing to do',
    })
  })
})

describe('the place of a packaged game', () => {
  type Texts = Readonly<Record<string, string>>

  const RACE: Texts = { 'Race/Race.uproject': '{}', 'Race/Content/Hero.uasset': 'hero', 'Race/Saved/Race.exe': 'own program' }

  /** Package the project among `files` into `folder`, and return why that is refused before anything starts or changes. */
  async function refusal(system: FakeSystem, files: Texts, folder: string): Promise<string> {
    const { host, engine, programs, folder: root } = await setUp({}, {}, system)
    await writeFiles(root, files)
    await symlink(root, join(root, 'link'), 'dir')
    const project = await readProject(join(root, Object.keys(files).find(path => path.endsWith('.uproject'))!))
    const options = { configuration: 'shipping', folder: join(root, folder) } as const
    const error = await packageGame(host, engine, project, options, going).catch((failure: unknown) => failure as Error)
    expect(error).toMatchObject({ code: 'UNREAL_ARGUMENT' })
    expect(await programs()).toEqual([])
    for (const [path, text] of Object.entries(files)) expect(await readFile(join(root, path), 'utf8')).toBe(text)
    expect((await readdir(root, { recursive: true })).filter(path => path.includes('.package-'))).toEqual([])
    return (error as Error).message.replaceAll(root, '<root>')
  }

  it.each<[string, Texts, string, string]>([
    ['the folder of the project\'s', RACE, '', '<root>/Race builds'],
    ['a link to that folder', RACE, 'link', '<root>/Race builds'],
    // With what a packaged game has at its top.
    ['a folder that holds the project deeper', { 'Race/Game/Race.uproject': '{}', 'Race/tool.exe': '', 'Race/Engine/x.txt': '' }, '', '<root>/Race/Game builds'],
  ])('is never the project itself: %s', async (_case, files, folder, beside) => {
    expect(await refusal('windows', files, folder))
      .toBe(`The game would replace ${join('<root>', folder, 'Race')}, which holds the project itself. Pass another folder, or none for ${beside}.`)
  })

  it.skipIf(process.platform !== 'darwin')('is never the project itself in another letter case, which a Mac\'s volume ignores', async () => {
    expect(await refusal('windows', { 'race/Race.uproject': '{}' }, '')).toContain('The game would replace <root>/Race, which holds the project itself.')
  })

  it.each<[FakeSystem, string, string, Texts]>([
    ['windows', 'a folder of that name', 'Race', { 'builds/Race/notes.txt': 'mine', 'builds/Race/tools/setup.exe': 'mine' }],
    ['windows', 'a game without Unreal\'s files', 'Race', { 'builds/Race/Race.exe': 'mine' }],
    ['windows', 'a file', 'Race', { 'builds/Race': 'mine' }],
    ['mac', 'another application', 'Race.app', { 'builds/Race.app/Contents/MacOS/Race': 'mine' }],
  ])('is free or holds an earlier game on %s, not %s', async (system, _what, name, files) => {
    expect(await refusal(system, { ...RACE, ...files }, 'builds'))
      .toBe(`<root>/builds/${name} is there already and is not a packaged game, so the new game does not replace it. Pass another folder, or move it away.`)
  })

  it('is looked at again after the build, which takes long', async () => {
    const { host, engine, project, programs } = await setUp({ package: { delayMs: 300 } }, {}, 'windows')
    const folder = defaultPackageFolder(project)
    const refused = expect(packageGame(host, engine, project, { configuration: 'shipping', folder }, going)).rejects.toMatchObject({
      code: 'UNREAL_ARGUMENT', message: expect.stringContaining('is not a packaged game') as string,
    })
    await until(async () => (await programs()).length > 0)
    await writeFiles(join(folder, 'Game'), { 'notes.txt': 'mine' })
    await refused
    expect(await readdir(folder, { recursive: true })).toEqual(['Game', join('Game', 'notes.txt')])
  })
})
