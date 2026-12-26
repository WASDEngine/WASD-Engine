import { createHash } from 'node:crypto'
import { access, mkdir, readdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { checkStart, compileProject, defaultPackageFolder, packageGame, prepareProject, stageGame, type PackageHost, type StageOptions } from '../src/build.ts'
import type { OwnBuild } from '../src/engine.ts'
import { exists, folderFiles, moveFolder } from '../src/files.ts'
import { readProject, type UnrealProject } from '../src/project.ts'
import { GAME_TARGETS, type OwnTarget } from '../src/targets.ts'
import { WorkFolders } from '../src/work-folders.ts'
import { fakeCommands, installFakeUnreal, type FakeSystem, type FakeUnreal, type FakeUnrealConfig } from './fake-unreal.ts'
import { going, scratch, until, utf16, writeFiles, type Files } from './scratch.ts'
import { readProgram, windowsProgram } from './windows-programs.ts'

vi.mock(import('../src/files.ts'), async (original) => {
  const files = await original()
  return { ...files, moveFolder: vi.fn(files.moveFolder) }
})

/** WASD Engine's own build, which has no compilers. */
const OWN: OwnBuild = {
  release: '5.9.0-wasd.1', plugins: new Set(), runtimePlugins: new Set(), gamePlugins: new Set(), shaderPlugins: [],
  developerDirs: { Libraries: '/build/Libraries', Source: '/build/Source' },
}

/** Windows uses the precompiled Blueprint game named by each configuration's receipt. */
const WINDOWS: OwnBuild = {
  release: '5.9.0-wasd.2', plugins: new Set(['MetaHumanCharacter']), runtimePlugins: new Set(['MetaHumanCharacter']),
  gamePlugins: new Set(['MetaHumanCharacter']), shaderPlugins: ['RigLogic'],
}

const BINARIES = 'Engine/Binaries/Win64'
const BOOTSTRAP = `${BINARIES}/BootstrapPackagedGame-Win64-Shipping.exe`
const REDIST = 'Engine/Extras/Redist/en-us'
const WINDOWS_FILES = {
  [BOOTSTRAP]: 'launcher',
  [`${BINARIES}/UnrealGame-Win64-Shipping.exe`]: 'Shipping',
  [`${BINARIES}/UnrealGame-Win64-Shipping.target`]: '{}',
  [`${BINARIES}/UnrealGame.exe`]: 'Development',
  [`${BINARIES}/UnrealGame.target`]: '{}',
  [`${REDIST}/vc_redist.x64.exe`]: 'x64',
  [`${REDIST}/vc_redist.arm64.exe`]: 'arm64',
}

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
  const host = { commands: await fakeCommands(folder), timeoutMs, workFolders: new WorkFolders(join(folder, 'records'), 5000) }
  return { ...unreal, host, project: await readProject(join(folder, 'work', 'game', 'Game.uproject')) }
}

describe('prepareProject', () => {
  it('compiles with an installed engine, and only checks the project with WASD Engine\'s own build', async () => {
    const code = await setUp({}, { 'Source/GameEditor.Target.cs': '' })
    // The check alone comes before a change to the project, and compiles nothing.
    await checkStart(code.engine, code.project)
    expect(await code.records()).toHaveLength(0)
    await prepareProject(code.host, code.engine, code.project, going)
    expect(await code.records()).toHaveLength(1)
    const refusal = {
      code: 'UNREAL_PROJECT', message: expect.stringContaining('Game has C++ code, which WASD Engine\'s own build of Unreal Engine cannot compile') as string,
    }
    await expect(prepareProject(code.host, { ...code.engine, own: OWN }, code.project, going)).rejects.toMatchObject(refusal)
    await expect(checkStart({ ...code.engine, own: OWN }, code.project)).rejects.toMatchObject(refusal)
    const blueprint = await setUp({})
    await prepareProject(blueprint.host, { ...blueprint.engine, own: OWN }, blueprint.project, going)
    expect(await blueprint.programs()).toEqual([])
  })
})

describe('a path that Unreal misreads', () => {
  it('is neither opened nor packaged from, on the system that misreads it', async () => {
    const path = join('Cash $ Rush', 'Race.uproject')
    const { host, engine, folder, programs } = await setUp({})
    await writeFiles(folder, { [path]: '{}', 'Cash $ Rush/Source/RaceEditor.Target.cs': '' })
    const project = await readProject(join(folder, path))
    const refusal = { code: 'UNREAL_PROJECT', message: expect.stringContaining(`cannot open ${project.file}: it misreads $ in a project's path.`) as string }
    const out = join(folder, 'out')
    await expect(prepareProject(host, engine, project, going)).rejects.toMatchObject(refusal)
    await expect(packageGame(host, engine, project, { configuration: 'shipping', folder: out }, going)).rejects.toMatchObject(refusal)
    expect(await programs()).toEqual([])
    expect(await exists(out, 'folder')).toBe(false)
    const windows = await setUp({}, {}, 'windows')
    await writeFiles(windows.folder, { [path]: '{}', 'Cash $ Rush/Source/RaceEditor.Target.cs': '' })
    await prepareProject(windows.host, windows.engine, await readProject(join(windows.folder, path)), going)
    expect(await windows.programs()).toEqual(['UnrealBuildTool.dll'])
  })

  it('is no place for a packaged game: any with WASD Engine\'s own build, which cooks the project there, and one with an en dash with every engine', async () => {
    const { host, engine, folder, project, programs } = await setUp({})
    const own = { ...engine, own: OWN }
    for (const [used, name, character] of [[own, 'E=mc2 builds', '= together with a space'], [own, 'Laps 1–2', 'an en dash (–)'], [engine, 'Laps 1–2', 'an en dash (–)']] as const) {
      const out = join(folder, name)
      await expect(packageGame(host, used, project, { configuration: 'shipping', folder: out }, going)).rejects.toMatchObject({
        code: 'UNREAL_ARGUMENT', message: `Unreal Engine cannot package a game into ${out}: it misreads ${character} in the path. Pass another folder.`,
      })
      expect(await exists(out, 'folder')).toBe(false)
    }
    expect(await programs()).toEqual([])
    const out = join(folder, 'E=mc2 builds')
    expect(await packageGame(host, engine, project, { configuration: 'shipping', folder: out }, going)).toBe(join(out, 'Game.app'))
  })
})

describe('a project of another Unreal Engine', () => {
  const made = (release: string): Files => ({ 'Game.uproject': `{"EngineAssociation": "${release}"}`, 'Source/GameEditor.Target.cs': '' })

  it('is neither opened nor packaged when that one is newer', async () => {
    const { host, engine, project, programs } = await setUp({}, made('5.10'))
    const refusal = { code: 'UNREAL_PROJECT', message: expect.stringContaining('Game was made with Unreal Engine 5.10, and WASD Engine runs Unreal Engine 5.9,') as string }
    const folder = defaultPackageFolder(project)
    await expect(prepareProject(host, engine, project, going)).rejects.toMatchObject(refusal)
    await expect(packageGame(host, engine, project, { configuration: 'shipping', folder }, going)).rejects.toMatchObject(refusal)
    expect(await programs()).toEqual([])
    expect(await exists(folder, 'folder')).toBe(false)
  })

  it('opens and is packaged as it is when that one is older, since neither saves its assets', async () => {
    const { host, engine, project, programs } = await setUp({}, made('5.3'))
    const before = await readFile(project.file, 'utf8')
    await prepareProject(host, engine, project, going)
    await packageGame(host, engine, project, { configuration: 'shipping', folder: defaultPackageFolder(project) }, going)
    expect(await programs()).toEqual(['UnrealBuildTool.dll', 'AutomationTool.dll'])
    expect(await readFile(project.file, 'utf8')).toBe(before)
  })
})

describe('the aliases of command-line options', () => {
  it.each<[string, string | Uint8Array]>([
    ['UTF-8', '\uFEFF; Shortcuts\n[commandlinealiases]\nAgentMode=-log\n'],
    ['UTF-16', utf16('; Shortcuts\r\n[CommandLineAliases]\r\nAgentMode=-log\r\n')],
    ['lines that end as on an old Mac', '; Shortcuts\r[CommandLineAliases]\rAgentMode=-log\r'],
  ])('refuse a project whose aliases, in %s, would take the place of the options that keep Unreal without a window', async (_how, aliases) => {
    const { host, engine, project, programs } = await setUp({}, { 'Config/CommandLineAliases.ini': aliases, 'Source/GameEditor.Target.cs': '' })
    const refusal = { code: 'UNREAL_PROJECT', message: expect.stringContaining('Game\'s Config/CommandLineAliases.ini names aliases') as string }
    await expect(prepareProject(host, engine, project, going)).rejects.toMatchObject(refusal)
    await expect(packageGame(host, engine, project, { configuration: 'shipping', folder: join(project.dir, '..', 'out') }, going)).rejects.toMatchObject(refusal)
    expect(await programs()).toEqual([])
  })

  it('change nothing as comments, or in another section', async () => {
    const { host, engine, project } = await setUp({}, { 'Config/CommandLineAliases.ini': '[Other]\nAgentMode=-log\n[CommandLineAliases]\n; none\n' })
    await prepareProject(host, engine, project, going)
  })
})

describe('compileProject', () => {
  const CODE = { 'Source/GameEditor.Target.cs': '' }

  it.each<[FakeSystem, string, string, object]>([
    ['mac', 'Mac', 'mac-arm64', {}],
    ['windows', 'Win64', 'win-x64', { VSLANG: '1033' }],
  ])('compiles the editor\'s modules of a project with C++ code on %s, and does nothing for others', async (system, name, dotnet, env) => {
    const blueprint = await setUp({}, {}, system)
    await compileProject(blueprint.host, blueprint.engine, blueprint.project, going)
    expect(await blueprint.programs()).toEqual([])
    const code = await setUp({}, CODE, system)
    await compileProject(code.host, code.engine, code.project, going)
    expect(await code.records()).toEqual([{
      program: 'UnrealBuildTool.dll',
      args: ['GameEditor', name, 'Development', `-project=${code.project.file}`, '-WaitMutex', '-NoHotReload'],
      env: {
        DOTNET_ROOT: join(code.engine.root, 'Engine', 'Binaries', 'ThirdParty', 'DotNet', '10.0.1', dotnet), DOTNET_ROLL_FORWARD: 'Major', DOTNET_gcServer: '0',
        UBT_EXTRA_ARGS: '-UBADisableRemote -NoHotReloadFromIDE', uebp_LOCAL_ROOT: code.engine.root,
        UE_AGENT_MODE: '1', UE_AGENT_MODE_PARENT: String(process.pid), ...env,
      },
    }])
  })

  it('compiles the C++ plugins of a project without an editor target for Unreal\'s own editor, and skips plugins without code', async () => {
    const without = await setUp({}, { 'Plugins/Art/Art.uplugin': '{"Modules": []}', 'Plugins/More/Deep/Deep.uplugin': '{}' })
    await compileProject(without.host, without.engine, without.project, going)
    expect(await without.programs()).toEqual([])
    const plugin = await setUp({}, { 'Plugins/Tools/Doors/Doors.uplugin': '{"Modules": [{"Name": "Doors", "Type": "Runtime"}]}' })
    await compileProject(plugin.host, plugin.engine, plugin.project, going)
    expect((await plugin.records()).map(({ args }) => args)).toEqual([
      ['Mac', 'Development', `-project=${plugin.project.file}`, '-TargetType=Editor', '-NoEngineChanges', '-WaitMutex', '-NoHotReload'],
    ])
  })

  it('says so when the engine lacks the .NET that its tools run on', async () => {
    const { host, engine, project } = await setUp({}, CODE)
    const root = await scratch()
    await expect(compileProject(host, { ...engine, root }, project, going)).rejects.toMatchObject({ code: 'UNREAL_UNAVAILABLE', message: expect.stringContaining(`The Unreal Engine in ${root} lacks the .NET`) as string })
  })

  it('identifies a missing managed runtime without sending the user to repair an external engine', async () => {
    const { host, engine, project } = await setUp({})
    const managed = { ...engine, own: OWN, root: await scratch() }
    await expect(packageGame(host, managed, project, { configuration: 'shipping', folder: defaultPackageFolder(project) }, going)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE', message: `WASD Engine's managed Unreal build ${OWN.release} is missing the .NET runtime needed to package games.`,
    })
  })

  it('tells what ends a failure that only Windows has', async () => {
    const line = 'LINK : fatal error LNK1104: cannot open file \'C:\\Game\\Binaries\\Win64\\UnrealEditor-Game.dll\''
    const { host, engine, project } = await setUp({ build: { exitCode: 6, stdout: `${line}\n` } }, CODE, 'windows')
    await expect(compileProject(host, engine, project, going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD',
      message: `Compiling the C++ code of Game failed:\n${line}\nA running game or editor of the project holds that file: stop the game with unreal_stop, and close the project in Unreal Editor.`,
    })
  })

  it('reports the compiler\'s errors, and a build that takes too long', async () => {
    const failing = await setUp({ build: { exitCode: 6, stdout: '[1/2] Compile Game.cpp\nGame.cpp:3:1: error: expected \';\'\n' } }, CODE)
    await expect(compileProject(failing.host, failing.engine, failing.project, going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Compiling the C++ code of Game failed:\nGame.cpp:3:1: error: expected \';\'',
    })
    const slow = await setUp({ build: { delayMs: 60_000 } }, CODE, 'mac', 300)
    await expect(compileProject(slow.host, slow.engine, slow.project, going)).rejects.toMatchObject({ code: 'UNREAL_BUILD', message: 'Compiling the C++ code of Game took longer than 0 minutes.' })
  })
})

describe('packageGame', () => {
  it.each<{ system: FakeSystem; name: string; start: string; holds: string; content: string }>([
    { system: 'mac', name: 'Mac', start: 'Game.app', holds: 'Game.app', content: 'Contents/game' },
    { system: 'windows', name: 'Win64', start: 'Game/Game.exe', holds: 'Game', content: 'Game.exe' },
  ])('makes the game on $system, and replaces an earlier one only by a new one', async ({ system, name, start, holds, content }) => {
    const { host, engine, project, configure, records } = await setUp({}, {}, system)
    const folder = defaultPackageFolder(project)
    expect(folder).toBe(join(project.dir, '..', 'game builds'))
    const built = (): Promise<string> => readFile(join(folder, holds, content), 'utf8')
    expect(await packageGame(host, engine, project, { configuration: 'shipping', folder }, going)).toBe(join(folder, start))
    expect(await built()).toBe('Shipping')
    // The stand-in's app lacks the folder of Unreal's files that a real one has.
    if (system === 'mac') await mkdir(join(folder, holds, 'Contents', 'UE'))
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
    expect(first?.args).toEqual(expect.arrayContaining(['BuildCookRun', `-project=${project.file}`, `-platform=${name}`, '-clientconfig=Shipping', '-cook', '-stage', '-pak', '-prereqs']))
    expect(first?.env).toMatchObject({ uebp_LogFolder: expect.stringContaining(join(folder, '.package-')) as string, uebp_FinalLogFolder: first?.env?.uebp_LogFolder })
    // The editor that cooks the game inherits agent mode, which shows no dialog.
    expect(first?.env).toMatchObject({ UE_AGENT_MODE: '1', UE_AGENT_MODE_PARENT: String(process.pid) })
  })

  it.skipIf(process.platform === 'win32')('packages with WASD Engine\'s own build, without compilers, and puts the game\'s app together', async () => {
    const ini = '[/Script/EngineSettings.GeneralProjectSettings]\nProjectName=Other\n[/Script/MacTargetPlatform.XcodeProjectSettings]\nBundleIdentifier=com.example.$(UE_PRODUCT_NAME)\n'
    const { host, engine, project, records, configure } = await setUp({}, { 'Config/DefaultEngine.ini': ini })
    await writeFiles(engine.root, {
      'GameApp/Info.plist': '<string>@NAME@</string><string>@IDENTIFIER@</string>',
      'GameApp/Resources/AppIcon.icns': 'icon',
      'Engine/Binaries/Mac/UnrealGame': 'development program',
      'Engine/Binaries/Mac/UnrealGame-Mac-Shipping': 'shipping program',
    })
    const own = { ...engine, own: { ...OWN, shaderPlugins: ['GeometryMask', 'Niagara'] } }
    const folder = defaultPackageFolder(project)
    const game = await packageGame(host, own, project, { configuration: 'shipping', folder }, going)
    expect(game).toBe(join(folder, 'Game.app'))
    expect(await readFile(join(game, 'Contents', 'Info.plist'), 'utf8')).toBe('<string>Game</string><string>com.example.Game</string>')
    expect(await readFile(join(game, 'Contents', 'MacOS', 'Game'), 'utf8')).toBe('shipping program')
    expect(await readFile(join(game, 'Contents', 'Resources', 'AppIcon.icns'), 'utf8')).toBe('icon')
    // The staged files without the lists of them and the app that Xcode would have made.
    expect(await readdir(join(game, 'Contents', 'UE'))).toEqual(['Game'])
    const [cook, sign] = (await records()).slice(-2)
    // Unreal's packaging takes the build's game program for a project below a folder named Templates.
    expect(cook?.args?.find(arg => arg.startsWith('-project='))).toMatch(/\/\.package-[^/]+\/Templates\/Game\/Game\.uproject$/u)
    expect(cook?.args).toContain('-AdditionalCookerOptions=-EnablePlugins=GeometryMask,Niagara -NoTraceServer')
    expect(cook?.args).not.toContain('-build')
    expect(cook?.env).toMatchObject({ DEVELOPER_DIR: '/build/Libraries' })
    expect(sign?.args?.slice(0, 5)).toEqual(['--force', '--sign', '-', '--entitlements', join(engine.root, 'Engine', 'Build', 'Mac', 'Resources', 'Sandbox.NoNet.entitlements')])
    await configure({ codesign: { exitCode: 1, stdout: 'no identity\n' } })
    await expect(packageGame(host, own, project, { configuration: 'development', folder }, going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Signing the app of Game failed:\nno identity',
    })
    expect(await readFile(join(game, 'Contents', 'MacOS', 'Game'), 'utf8')).toBe('shipping program')
  })

  it.skipIf(process.platform === 'win32')('names an app as Unreal does without the project\'s setting, and refuses what the own build cannot package', async () => {
    const { host, engine, project, records } = await setUp({})
    await writeFiles(engine.root, { 'GameApp/Info.plist': '<string>@IDENTIFIER@</string>', 'Engine/Binaries/Mac/UnrealGame': 'development program' })
    const own = { ...engine, own: OWN }
    const folder = defaultPackageFolder(project)
    const game = await packageGame(host, own, project, { configuration: 'development', folder }, going)
    expect(await readFile(join(game, 'Contents', 'Info.plist'), 'utf8')).toBe('<string>com.YourCompany.GameGame</string>')
    // The signing prefix and the stripped name fill in the setting, and what Apple does not allow becomes -.
    const ini = '[/Script/MacTargetPlatform.XcodeProjectSettings]\nCodeSigningPrefix=org.my_studio\nBundleIdentifier=$(UE_SIGNING_PREFIX).$(UE_PRODUCT_NAME_STRIPPED).$(UE_PRODUCT_NAME)\n'
    await writeFiles(project.dir, { 'Config/DefaultEngine.ini': utf16(ini) })
    const named = { ...project, name: 'Fast_Race' }
    await packageGame(host, own, named, { configuration: 'development', folder: join(folder, '..', 'named') }, going)
    expect(await readFile(join(folder, '..', 'named', 'Fast_Race.app', 'Contents', 'Info.plist'), 'utf8')).toBe('<string>org.my-studio.FastRace.Fast-Race</string>')
    expect((await records()).at(-2)?.args).toContain('-AdditionalCookerOptions=-NoTraceServer')
    const before = (await records()).length
    await writeFile(project.file, '{"FileVersion": 3, "Modules": []}')
    await expect(packageGame(host, own, project, { configuration: 'development', folder }, going)).rejects.toMatchObject({
      code: 'UNREAL_PROJECT', message: 'Game.uproject holds an empty "Modules" list, which makes Unreal\'s packaging look for C++ code. Remove that list from it.',
    })
    expect(await records()).toHaveLength(before)
  })

  it('brings the files that a Windows game needs beside its program', async () => {
    const { host, engine, project } = await setUp({}, {}, 'windows')
    const folder = defaultPackageFolder(project)
    await packageGame(host, engine, project, { configuration: 'shipping', folder }, going)
    expect((await readdir(join(folder, 'Game'), { recursive: true })).filter(path => path.includes('.')).sort()).toEqual([
      join('Engine', 'Extras', 'Redist', 'en-us', 'vc_redist.x64.exe'), 'Game.exe', join('Game', 'Content', 'Paks', 'game.pak'),
    ])
  })

  it('packages Windows Blueprint games from the managed runtime without compiling or signing', async () => {
    const { host, engine, project, records, programs } = await setUp({ visualStudio: [] }, {
      'Game.uproject': '{"Plugins":[{"Name":"MetaHumanCharacter","Enabled":true}]}',
    }, 'windows')
    await writeFiles(engine.root, WINDOWS_FILES)
    const managed = { ...engine, own: WINDOWS }
    await prepareProject(host, managed, project, going)
    const folder = defaultPackageFolder(project)
    const game = join(folder, 'Game')
    for (const configuration of ['shipping', 'development'] as const) {
      const launch = await packageGame(host, managed, project, { configuration, folder }, going)
      expect(launch).toBe(join(game, 'Game.exe'))
      expect(await readFile(launch, 'utf8')).toBe('launcher')
      const binary = configuration === 'shipping' ? 'UnrealGame-Win64-Shipping.exe' : 'UnrealGame.exe'
      expect(await readFile(join(game, BINARIES, binary), 'utf8')).toBe(WINDOWS_FILES[`${BINARIES}/${binary}`])
      expect(await readFile(join(game, REDIST, 'vc_redist.x64.exe'), 'utf8')).toBe('x64')
      expect(await readFile(join(game, REDIST, 'vc_redist.arm64.exe'), 'utf8')).toBe('arm64')
      await access(join(game, 'Game', 'Content', 'Paks', 'game.pak'))
      await access(project.file)
      expect(await readdir(folder)).toEqual(['Game'])
      const cook = (await records()).at(-1)
      expect(cook?.args).toEqual(expect.arrayContaining([
        'BuildCookRun', '-platform=Win64', '-cook', '-stage', '-pak', '-prereqs', '-unattended',
        '-NoCompile', '-NoCompileEditor', '-specifiedarchitecture=x64', '-unrealexe=UnrealEditor-Cmd.exe',
        '-AdditionalCookerOptions=-EnablePlugins=RigLogic -NoTraceServer',
      ]))
      expect(cook?.args).not.toContain('-build')
      expect(cook?.args?.find(arg => arg.startsWith('-project='))).toContain(join('Templates', 'Game', 'Game.uproject'))
      expect(cook?.env).toMatchObject({ UE_AGENT_MODE: '1', UE_AGENT_MODE_PARENT: String(process.pid) })
    }
    expect(await programs()).toEqual(['AutomationTool.dll', 'AutomationTool.dll'])
  })

  it.each([
    [BOOTSTRAP, 'Game.exe'],
    [`${BINARIES}/UnrealGame-Win64-Shipping.exe`, 'UnrealGame-Win64-Shipping.exe'],
    [`${REDIST}/vc_redist.x64.exe`, 'vc_redist.x64.exe'],
  ] as const)('keeps the previous Windows export if the managed cook omits %s', async (file, missing) => {
    const { host, engine, project } = await setUp({}, {}, 'windows')
    await writeFiles(engine.root, WINDOWS_FILES)
    await unlink(join(engine.root, file))
    const folder = defaultPackageFolder(project)
    await writeFiles(folder, { 'Game/Game.exe': 'earlier', 'Game/Engine/marker': '' })
    const cook = packageGame(host, { ...engine, own: WINDOWS }, project, { configuration: 'shipping', folder }, going)
    await expect(cook).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: expect.stringContaining(missing) as string,
    })
    expect(await readFile(join(folder, 'Game', 'Game.exe'), 'utf8')).toBe('earlier')
    expect(await readdir(folder)).toEqual(['Game'])
  })

  it('keeps managed Windows cook failures independent of Visual Studio setup', async () => {
    const line = 'ERROR: Win64 is not a valid platform to build'
    const { host, engine, project } = await setUp({ package: { exitCode: 1, stdout: line } }, {}, 'windows')
    await expect(packageGame(host, { ...engine, own: WINDOWS }, project, {
      configuration: 'shipping', folder: defaultPackageFolder(project),
    }, going)).rejects.toMatchObject({ code: 'UNREAL_BUILD', message: `Packaging Game failed:\n${line}` })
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
    vi.mocked(moveFolder).mockImplementationOnce(move).mockRejectedValueOnce(held)
    await expect(package_('development')).rejects.toBe(held)
    expect(await readdir(folder)).toEqual(['Game'])
    expect(await readFile(join(folder, 'Game', 'Game.exe'), 'utf8')).toBe('Shipping')
    // An earlier game that cannot go back either stays beside its place, and the message says where.
    vi.mocked(moveFolder).mockImplementationOnce(move).mockRejectedValueOnce(held).mockRejectedValueOnce(new Error('EPERM again'))
    const failure = await package_('development').catch((error: unknown) => error as Error)
    const [kept = ''] = await readdir(folder)
    const aside = join(folder, kept, 'previous', 'Game')
    expect(failure).toMatchObject({ code: 'UNREAL_BUILD', message: `EPERM: operation not permitted\nThe game packaged earlier is now in ${aside}. The next packaging puts it back.`, cause: held })
    expect(await readFile(join(aside, 'Game.exe'), 'utf8')).toBe('Shipping')
    await configure({ package: { exitCode: 25 } })
    await expect(package_('development')).rejects.toMatchObject({ code: 'UNREAL_BUILD' })
    expect(await readdir(folder)).toEqual(['Game'])
    expect(await readFile(join(folder, 'Game', 'Game.exe'), 'utf8')).toBe('Shipping')
  })

  it('reports a tool that ends well without a game', async () => {
    const { host, engine, project, folder } = await setUp({ package: { makes: false, stdout: 'nothing to do\n' } })
    await expect(packageGame(host, engine, project, { configuration: 'shipping', folder: join(folder, 'out') }, going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Packaging Game made no game:\nnothing to do',
    })
    await access(join(folder, 'out'))
  })
})

describe('stageGame', () => {
  /** What a Mac packages Windows games with. */
  const WINDOWS_ON_MAC: OwnTarget = {
    id: '0011223344556677', gamePlugins: new Set(['EnhancedInput']), shaderPlugins: ['NFORDenoise', 'Niagara'],
    plugin: 'targets/windows/WasdWindowsTarget.uplugin', files: [BOOTSTRAP],
  }
  const PACKED = 'Engine/Binaries/Wasm/UnrealGame-Wasm-Shipping.wasm.br'
  /** What a Mac packages browser games with. The stand-in for Unreal's packaging stages the configuration as the program. */
  const BROWSERS_ON_MAC: OwnTarget = {
    id: 'ffeeddccbbaa9988', gamePlugins: new Set(), shaderPlugins: ['Niagara'], files: [PACKED],
    web: {
      sdk: 'EmscriptenStandIn', notices: 'targets/web/NOTICES.txt',
      program: { packed: PACKED, sha1: createHash('sha1').update('Shipping').digest('hex') },
    },
  }
  const plugins = new Set(['EnhancedInput', 'Paper2D'])
  const MAC: OwnBuild = { ...OWN, plugins, runtimePlugins: plugins, gamePlugins: new Set(['Paper2D']) }

  /** The files of a staged game and what starts it, by their paths in the game's folder. */
  interface Staged {
    readonly program: string
    readonly files: Readonly<Record<string, Buffer>>
  }

  /** Stage a game with WASD Engine's own build on a Mac. */
  async function stage(made: Building, options: Pick<StageOptions, 'target'> & Partial<StageOptions>): Promise<Staged> {
    const folder = join(made.folder, 'exports')
    const engine = { ...made.engine, own: MAC }
    const staged = await stageGame(made.host, engine, made.project, { configuration: 'shipping', folder, ...options }, going, async (game) => {
      const files: Record<string, Buffer> = {}
      for (const file of await folderFiles(game.path)) files[file] = await readFile(join(game.path, file))
      return { program: relative(game.path, game.program), files }
    })
    expect(await readdir(folder)).toEqual([])
    return staged
  }

  it.skipIf(process.platform === 'win32')('makes a Windows game on a Mac with the add-on, whose launcher starts the game', async () => {
    const made = await setUp({}, { 'Game.uproject': '{"Plugins":[{"Name":"EnhancedInput","Enabled":true}]}' })
    await writeFiles(made.engine.root, { ...WINDOWS_FILES, [BOOTSTRAP]: windowsProgram(), [`${BINARIES}/UnrealGame-Win64-Shipping.exe`]: windowsProgram({ icon: 3 }) })
    const { program, files } = await stage(made, { target: GAME_TARGETS.windows, support: WINDOWS_ON_MAC })
    expect(program).toBe('Game.exe')
    expect(Object.keys(files).sort()).toEqual([
      `${BINARIES}/UnrealGame-Win64-Shipping.exe`, `${REDIST}/vc_redist.arm64.exe`, `${REDIST}/vc_redist.x64.exe`,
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

  it('makes a game for browsers with the add-on, whose page is at the top', async () => {
    const made = await setUp({})
    await writeFiles(made.engine.root, { [PACKED]: 'packed well', 'targets/web/NOTICES.txt': '\n\nmore notices' })
    const { program, files } = await stage(made, { target: GAME_TARGETS.web, support: BROWSERS_ON_MAC })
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

  it('compiles the game program of a browser game with an installed engine', async () => {
    const { host, engine, project, folder, records } = await setUp({}, {}, 'windows')
    const options = { target: GAME_TARGETS.web, configuration: 'shipping', folder: join(folder, 'exports') } as const
    expect(await stageGame(host, engine, project, options, going, ({ program }) => readFile(program, 'utf8'))).toBe('<title>Game</title>')
    const [cook] = await records()
    expect(cook?.args).toEqual(expect.arrayContaining(['-platform=Wasm', '-build', '-package', `-project=${project.file}`]))
    expect(cook?.args?.filter(arg => arg.startsWith('-ini:'))).toEqual([])
  })

  it('refuses a plugin that the other system\'s game program lacks, and tells failures by the system', async () => {
    const plugin = await setUp({}, { 'Game.uproject': '{"Plugins":[{"Name":"Paper2D","Enabled":true}]}' })
    await expect(stage(plugin, { target: GAME_TARGETS.windows, support: WINDOWS_ON_MAC })).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE', message: expect.stringContaining('turns on the plugin Paper2D, whose code is not in the games') as string,
    })
    expect(await plugin.programs()).toEqual([])
    const failing = await setUp({ package: { exitCode: 25, stdout: 'Cook: ERROR: no such map\n' } })
    await expect(stage(failing, { target: GAME_TARGETS.windows, support: WINDOWS_ON_MAC })).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Packaging Game for Windows failed:\nCook: ERROR: no such map',
    })
    const empty = await setUp({ package: { makes: false, stdout: 'nothing to do\n' } })
    await expect(stage(empty, { target: GAME_TARGETS.web, support: WINDOWS_ON_MAC })).rejects.toMatchObject({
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
