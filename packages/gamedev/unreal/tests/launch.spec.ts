import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { assert, describe, expect, it, vi } from 'vitest'
import {
  checkPluginPath, checkProjectPath, editorArgv, gameLaunch, misreadCharacter, UNREAL_ENV, unrealEnv, windowCommand, type GameStart,
} from '../src/launch.ts'
import { gameFiles, readProject, type FilesOnDisk } from '../src/project.ts'
import { fakeEngine, type FakeSystem } from './fake-build.ts'
import { going, scratch, writeFiles } from './scratch.ts'

const READY = (system: FakeSystem): GameStart['ready'] => ({ engine: fakeEngine(system, '/WASD Engine/unreal'), plugin: '/data/WasdEngine.uplugin' })

const START: GameStart = {
  ready: READY('mac'),
  project: { dir: '/work/Race', file: '/work/Race/Race.uproject', name: 'Race' },
  engineArgs: ['-extra'],
  map: undefined,
  size: { width: 1280, height: 720 },
  muted: false,
  maxFps: 60,
  args: [],
  startTimeoutMs: 1_200_000,
}

const editorArgs = (start: GameStart, port = 1, token = 't'): string[] => editorArgv({ ...start, longestMs: 2_700_000 }, port, token)

const prepared = (): Promise<FilesOnDisk> => Promise.resolve({ states: new Map(), writtenAt: 0 })

describe('the commands that start Unreal', () => {
  it('answers Unreal\'s questions about Xcode itself on a Mac, whatever the user has, and asks for none on Windows', () => {
    const { engine } = READY('mac')
    const { developerDirs, ...others } = engine.own
    assert(developerDirs !== undefined && engine.platform.ownBuild.key === 'darwin-arm64')
    const source = { ...engine, platform: { ...engine.platform, ownBuild: { ...engine.platform.ownBuild, shaders: 'Source' as const } } }
    expect(unrealEnv(engine, 'run')).toEqual({ ...UNREAL_ENV, DEVELOPER_DIR: developerDirs.Libraries })
    expect(unrealEnv(source, 'run')).toEqual({ ...UNREAL_ENV, DEVELOPER_DIR: developerDirs.Source })
    // Every Mac that runs a packaged game takes Metal libraries.
    expect(unrealEnv(source, 'cook')).toEqual({ ...UNREAL_ENV, DEVELOPER_DIR: developerDirs.Libraries })
    expect(unrealEnv({ ...READY('windows').engine, own: others }, 'cook')).toBe(UNREAL_ENV)
    expect(gameLaunch(START, prepared).env).toEqual({ ...UNREAL_ENV, DEVELOPER_DIR: developerDirs.Libraries })
    expect(gameLaunch({ ...START, ready: READY('windows') }, prepared).env).toBe(UNREAL_ENV)
  })

  it('hands Metal source code to the graphics processor of a Mac that needs it', () => {
    const { engine, plugin } = READY('mac')
    const { ownBuild } = engine.platform
    assert(ownBuild.key === 'darwin-arm64')
    const source = { ...START, ready: { engine: { ...engine, platform: { ...engine.platform, ownBuild: { ...ownBuild, shaders: 'Source' as const } } }, plugin } }
    for (const args of [gameLaunch(START, prepared).argv(1, 't'), editorArgs(START), gameLaunch({ ...START, ready: READY('windows') }, prepared).argv(1, 't')]) {
      expect(args).not.toContain('-sm5')
    }
    for (const args of [gameLaunch(source, prepared).argv(1, 't'), editorArgs(source)]) expect(args).toContain('-sm5')
  })

  it('names the engine as a fork of Unreal Engine, whatever the game reports', () => {
    expect(gameLaunch(START, prepared).formatVersion?.('Unreal Engine')).toContain('a fork of Unreal Engine')
  })

  it('starts a game without a window, with the plugin and the options of the run', () => {
    const argv = gameLaunch(START, prepared).argv(4242, 'secret')
    expect(argv.slice(0, 5)).toEqual(['/WASD Engine/unreal/Engine/Binaries/Mac/UnrealEditor-Cmd', '/work/Race/Race.uproject', '-game', '-ResX=1280', '-ResY=720'])
    for (const option of ['-PLUGIN=/data/WasdEngine.uplugin', '-WasdPort=4242', '-WasdToken=secret', '-AgentMode', '-unattended', '-extra', '-HangTimeout=1200', '-WasdMaxFps=60']) expect(argv).toContain(option)
    expect(argv).not.toContain('-nosound')
    const options = { map: '/Game/Maps/Level1', muted: true, args: ['-cheats'] }
    const all = gameLaunch({ ...START, ...options }, prepared).argv(1, 't')
    expect(all[2]).toBe('/Game/Maps/Level1')
    expect(all).toContain('-nosound')
    expect(all.at(-1)).toBe('-cheats')
    // The picture has a format that the plugin reads, whatever the project's own.
    expect(argv).toEqual(expect.arrayContaining(['-nohdr', '-ini:Engine:[/Script/Engine.RendererSettings]:r.DefaultBackBufferPixelFormat=4']))
  })

  it('starts no game with an argument that opens a window, whoever asks for it', () => {
    expect(() => gameLaunch({ ...START, args: ['-x', '-log'] }, prepared)).toThrow('args may not hold -log: it opens a window, and Unreal runs without one.')
  })

  it('refuses a console command that opens a window wherever Unreal finds -ExecCmds= in the arguments', () => {
    const start = (args: readonly string[]) => () => gameLaunch({ ...START, args }, prepared)
    for (const [args, refused] of [
      // After any character but a letter or a digit: DumpGPU shows its folder in Finder or Explorer, help opens a browser on Windows.
      [['-Name=ExecCmds=dumpgpu'], 'dumpgpu'], [['-Name=ExecCmds=help'], 'help'], [['-name=eXeCcMdS=DumpGPU'], 'DumpGPU'],
      [['-Name=ExecCmds="stat,help"'], 'help'],
      // A Mac quotes an argument with a space from after its first =, which leaves the option outside the quotation marks.
      [['x -ExecCmds=dumpgpu'], 'dumpgpu'], [['x -ExecCmds=stat fps,help'], 'help'],
      // Unreal reads on after each value, and a value that is missing in its argument is the next argument.
      [['-ExecCmds="stat"ExecCmds=dumpgpu'], 'dumpgpu'], [['-ExecCmds=', 'dumpgpu'], 'dumpgpu'],
      // Quotation marks pair up across arguments, and a Mac reads $ as one.
      [['-a="', '-Name="ExecCmds=dumpgpu'], 'dumpgpu'], [['-Name="x$ExecCmds=help'], 'help'],
      // Unreal runs a command also with more after its name.
      [['-ExecCmds=DumpGPU/'], 'DumpGPU/'], [['-Name=ExecCmds=help@x'], 'help@x'],
    ] as const) {
      expect(start(args)).toThrow(`args may not hold ${refused}: it opens a window, and Unreal runs without one.`)
    }
    for (const args of [
      ['-Name=ExecCmds'], ['-ExecCmds', 'help'], ['-Name=xExecCmds=help'], ['-Name="ExecCmds=dumpgpu"'], ['-Name=a -ExecCmds=help'],
      ['-ExecCmds=stat fps,ke * Help'],
    ]) {
      expect(start(args)).not.toThrow()
    }
  })

  it('refuses arguments that leave a quotation mark open, which would hide the options that -AgentMode adds after them', () => {
    const start = (args: readonly string[]) => () => gameLaunch({ ...START, args }, prepared)
    // Also beside the quotation marks that Unreal puts around an argument with a space, and with a $ on a Mac.
    for (const args of [['"'], ['-a="b"', '-c="'], ['-LogCmds="LogTemp Verbose'], ['-Price=$5'], ['-a=$b c'], ['-a="$"']]) {
      expect(start(args)).toThrow('args may not leave a quotation mark open, and on a Mac Unreal reads each $ as one: Unreal would read the options that '
        + 'follow args, which keep it without a window, as a part of them.')
    }
    for (const args of [['-a="b', 'c"'], ['-LogCmds="LogTemp Verbose"'], ['-Price=$5$']]) expect(start(args)).not.toThrow()
  })

  it('finds a console command that opens a window also with more after its name', () => {
    for (const [commands, name] of [
      ['DumpGPU/', 'DumpGPU/'], ['stat fps|help@x', 'help@x'], ['dumpgpu_frames 2', 'dumpgpu_frames'], ['LiveCoding.Compile', 'LiveCoding.Compile'],
    ] as const) {
      expect(windowCommand(commands)).toBe(name)
    }
    for (const commands of ['helpme', 'stat help', 'r.DumpGPU.Explore 0', 'ke * Help', 'executor 1']) expect(windowCommand(commands)).toBeUndefined()
    // Commands that run others, from a file or from the game's settings, which no check sees.
    for (const [commands, name] of [['EXEC cmds.txt', 'EXEC'], ['stat fps|cheatscript Win', 'cheatscript']] as const) expect(windowCommand(commands)).toBe(name)
  })

  it('starts the same game and editor on Windows, with the programs of that system', () => {
    const start = { ...START, ready: READY('windows') }
    const program = '/WASD Engine/unreal/Engine/Binaries/Win64/UnrealEditor-Cmd.exe'
    expect(gameLaunch(start, prepared).argv(1, 't')).toEqual([program, ...gameLaunch(START, prepared).argv(1, 't').slice(1)])
    expect(editorArgs(start)).toEqual([program, ...editorArgs(START).slice(1)])
  })

  it('starts an editor that neither serves other programs nor makes a sound', () => {
    const argv = editorArgs(START, 4242, 'secret')
    expect(argv.slice(0, 3)).toEqual(['/WASD Engine/unreal/Engine/Binaries/Mac/UnrealEditor-Cmd', '/work/Race/Race.uproject', '-nosound'])
    expect(argv).not.toContain('-game')
    expect(argv).toEqual(expect.arrayContaining(['-AgentMode', '-unattended', '-NoMetaHumanAccountPortalLoginFallback']))
    expect(argv.some(option => option.endsWith('bAutoStartServer=False'))).toBe(true)
    expect(argv).toContain('-UDPMESSAGING_TRANSPORT_ENABLE=False')
    // Of this option, which keeps Unreal from ending an editor that stands still for a long call, the first one counts.
    expect(argv.indexOf('-HangTimeout=2700')).toBeGreaterThan(argv.indexOf('-extra'))
    // A later option of the same setting takes its place, so the plugin's configuration has the last word.
    const whole = argv.findIndex(option => option.endsWith('bEnableLoadingInEditor=False'))
    expect(whole).toBeGreaterThan(0)
    expect(argv.indexOf('-extra')).toBeGreaterThan(whole)
    expect(gameLaunch(START, prepared).argv(4242, 'secret').some(option => option.includes('bEnableLoadingInEditor'))).toBe(false)
    // The editor's home screen would ask www.google.com whether the computer is online.
    const home = '-ini:Engine:[ConsoleVariables]:HomeScreen.EnableHomeScreen=0'
    expect(argv).toContain(home)
    expect(gameLaunch(START, prepared).argv(4242, 'secret')).not.toContain(home)
  })

  it('has Unreal print its whole log as text, which says why a start failed or a game crashed', () => {
    for (const argv of [gameLaunch(START, prepared).argv(1, 't'), editorArgs(START)]) {
      expect(argv).toEqual(expect.arrayContaining(['-stdout', '-AgentModeTextStdOut']))
    }
  })

  it('prepares the game before it starts and reads its printed log', async () => {
    const prepare = vi.fn(prepared)
    const launch = gameLaunch(START, prepare)
    expect(launch).toMatchObject({ kind: 'unreal', title: 'Unreal', runTool: 'unreal_run', env: { ELECTRON_RUN_AS_NODE: undefined } })
    expect(await launch.prepare(going)).toEqual([])
    expect(prepare).toHaveBeenCalledWith(going)
    expect(launch.parseOutput('LogX: Error: bad', 'stdout')).toEqual([{ level: 'error', message: 'bad' }])
    expect(launch.parseOutput('LogX: Error: bad', 'stderr')).toEqual([])
    expect(launch.failureOutput('a\nb', 1)).toBe('b')
  })

  it('finds the files that changed since just before it started, also those that went', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'Race.uproject': '{}', 'Config/DefaultGame.ini': '', 'Content/Door.uasset': '' })
    const project = await readProject(join(folder, 'Race.uproject'))
    const launch = gameLaunch({ ...START, project }, async (signal) => {
      const files = await gameFiles(project, signal)
      await writeFiles(folder, { 'Config/DefaultGame.ini': '[Changed]' })
      return files
    })
    expect(await launch.changedFiles(going)).toEqual([])
    await launch.prepare(going)
    expect(await launch.changedFiles(going)).toEqual(['Config/DefaultGame.ini'])
    await rm(join(folder, 'Content/Door.uasset'))
    expect(await launch.changedFiles(going)).toEqual(['Config/DefaultGame.ini', 'Content/Door.uasset'])
  })
})

describe('a project\'s path on Unreal\'s command line', () => {
  it.each<['Mac' | 'Win64', string, string]>([
    // A Mac reads $ as a quotation mark, and puts its own after the first = of an argument with a space.
    ['Mac', '/Users/me/WASD Engine/Cash $ Rush/Race.uproject', '$'],
    ['Mac', '/Users/me/A$$/Race.uproject', '$'],
    ['Mac', '/Users/me/WASD Engine/E=mc2/Race.uproject', '= together with a space'],
    ['Mac', '/Users/me/The "best"/Race.uproject', '"'],
    ['Mac', '/Users/me/Laps 1–2/Race.uproject', 'an en dash (–)'],
    ['Win64', 'C:\\WASD Engine\\Laps 1–2\\Race.uproject', 'an en dash (–)'],
    ['Win64', 'C:\\Games\\1–2\\Race.uproject', 'an en dash (–)'],
    // Windows quotes no path without an ordinary space, so its other white space ends it.
    ['Win64', 'C:\\Games\\東京\u3000レース\\Race.uproject', 'the white space U+3000'],
    ['Win64', 'C:\\Games\\My\u00A0Race\\Race.uproject', 'the white space U+00A0'],
  ])('is refused where Unreal misreads it, on %s: %s', (system, file, character) => {
    expect(misreadCharacter(file, system)).toBe(character)
    expect(() => { checkProjectPath(file, system) }).toThrow(expect.objectContaining({
      code: 'UNREAL_PROJECT',
      message: `Unreal Engine cannot open ${file}: it misreads ${character} in a project's path. Ask the user to rename the folder or file that has it, `
        + 'or use a folder whose path has none.',
    }) as Error)
  })

  it.each<['Mac' | 'Win64', string]>([
    ['Mac', '/Users/me/E=mc2/Race.uproject'],
    ['Mac', '/Users/me/WASD Engine/Rock \'n\' Roll & 100% fun — a Köln (2)/Race.uproject'],
    ['Mac', '/Users/me/東京\u3000レース/Race.uproject'],
    ['Win64', 'C:\\WASD Engine\\E=mc2 for $5\\Race.uproject'],
    ['Win64', 'C:\\WASD Engine\\東京\u3000レース\\Race.uproject'],
  ])('is taken where Unreal reads it right, on %s: %s', (system, file) => {
    expect(misreadCharacter(file, system)).toBeUndefined()
    checkProjectPath(file, system)
  })
})

describe('the path of WASD Engine\'s plugin on Unreal\'s command line', () => {
  const start = (system: FakeSystem, plugin: string): GameStart => ({ ...START, ready: { ...READY(system), plugin } })

  it.each<[FakeSystem, string, 'as it is' | 'in quotation marks']>([
    ['mac', '/Users/me/.wasdengine/WasdEngine.uplugin', 'as it is'],
    ['windows', 'C:/Users/me/A=$5/WasdEngine.uplugin', 'as it is'],
    // Unreal puts its own quotation marks around the value of an option with a space.
    ['mac', '/Volumes/Data (1), E=mc2/WasdEngine.uplugin', 'as it is'],
    ['windows', 'C:/Users/山田 太郎\u3000(2)/WasdEngine.uplugin', 'as it is'],
    ['mac', '/Volumes/Data(1)/WasdEngine.uplugin', 'in quotation marks'],
    ['windows', 'D:/Spiele,privat/WasdEngine.uplugin', 'in quotation marks'],
    ['windows', 'C:/Users/山田\u3000太郎/WasdEngine.uplugin', 'in quotation marks'],
  ])('is whole for a game and an editor, on %s: %s, %s', (system, plugin, how) => {
    const option = how === 'as it is' ? `-PLUGIN=${plugin}` : `-PLUGIN="${plugin}"`
    expect(gameLaunch(start(system, plugin), prepared).argv(1, 't')).toContain(option)
    checkPluginPath(start(system, plugin).ready)
    expect(editorArgs(start(system, plugin))).toContain(option)
  })

  it.each<[FakeSystem, string, string]>([
    ['mac', '/Volumes/A–B/plugin/1', 'an en dash (–)'],
    ['mac', '/Volumes/Cash $ Rush/plugin/1', '$'],
    ['mac', '/Volumes/The"best"/plugin/1', '"'],
    ['windows', 'C:/Users/Ann–Marie Li/plugin/1', 'an en dash (–)'],
  ])('is refused where Unreal misreads it also in quotation marks, on %s: %s', (system, folder, character) => {
    const { ready } = start(system, `${folder}/WasdEngine.uplugin`)
    const refusal = expect.objectContaining({
      code: 'UNREAL_UNAVAILABLE',
      message: `Unreal Engine cannot load WASD Engine's plugin from ${folder}: it misreads ${character} in that path. Ask the user to quit WASD Engine, move its `
        + 'data folder, which holds the plugin, to a path without it, and set the environment variable DSH_HOME to the new path.',
    }) as Error
    expect(() => { checkPluginPath(ready) }).toThrow(refusal)
    expect(() => gameLaunch({ ...START, ready }, prepared)).toThrow(refusal)
  })
})
