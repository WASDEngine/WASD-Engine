/** Exports of an Unreal project's game: one ZIP file for Windows or macOS, a folder for browsers, and why a computer cannot make one. */
import { readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GameEngineExporter, GameExportPlatform } from '@deepseek-ai/dsh-godot'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
// The Godot plugin's service writes the ZIP files.
import { writeZip } from '../../godot/src/zip.ts'
import type { OwnBuild, UnrealEngine } from '../src/engine.ts'
import { gameExporter, type ExportHost } from '../src/export.ts'
import { exists } from '../src/files.ts'
import type { OwnTarget } from '../src/targets.ts'
import { WorkFolders } from '../src/work-folders.ts'
import { fakeCommands, installFakeUnreal, type FakeSystem, type FakeUnreal, type FakeUnrealConfig } from './fake-unreal.ts'
import { going, scratch, writeFiles, type Files } from './scratch.ts'
import { windowsProgram } from './windows-programs.ts'

const OWN: OwnBuild = {
  release: '5.9.0-wasd.2', plugins: new Set(), runtimePlugins: new Set(), gamePlugins: new Set(), shaderPlugins: [],
  developerDirs: { Libraries: '/build/Libraries', Source: '/build/Source' },
}
const TARGET: OwnTarget = { id: '0011223344556677', gamePlugins: new Set(), shaderPlugins: [], plugin: 'targets/windows/WasdWindowsTarget.uplugin', files: [] }

/** What an own build's folder holds for the games that it packages on a Mac. */
const BUILD: Files = {
  'GameApp/Info.plist': '<string>@NAME@</string>',
  'Engine/Binaries/Mac/UnrealGame-Mac-Shipping': 'mac program',
  'Engine/Binaries/Win64/BootstrapPackagedGame-Win64-Shipping.exe': windowsProgram(),
  'Engine/Binaries/Win64/UnrealGame-Win64-Shipping.exe': windowsProgram({ icon: 1 }),
  'Engine/Binaries/Win64/UnrealGame-Win64-Shipping.target': '{}',
  'Engine/Extras/Redist/en-us/vc_redist.x64.exe': 'x64',
  'Engine/Extras/Redist/en-us/vc_redist.arm64.exe': 'arm64',
}

interface Exporting extends FakeUnreal {
  readonly exporter: GameEngineExporter
  /** The project's folder, whose project is `Race`. */
  readonly project: string
  /** What the exporter asked for besides the engine: add-ons, and an end of outdated editors. */
  readonly asked: string[]
  /** The folders that the games come together in, which a stop of the plugin ends the use of. */
  readonly workFolders: WorkFolders
}

/**
 * The exports of a project `Race` on a computer.
 * @param options - whether the engine is WASD Engine's own build, the computer's system, the stand-in's behavior, and what
 *   the exporter gets in place of the usual.
 * @returns the exporter and what it works with.
 */
async function setUp(options: {
  readonly own?: boolean
  readonly system?: FakeSystem
  readonly config?: FakeUnrealConfig
  readonly host?: Partial<ExportHost>
} = {}): Promise<Exporting> {
  const folder = await scratch()
  const unreal = await installFakeUnreal(folder, options.config, options.system)
  if (options.own === true) await writeFiles(unreal.engine.root, BUILD)
  const engine: UnrealEngine = options.own === true ? { ...unreal.engine, own: OWN } : unreal.engine
  const project = join(folder, 'work', 'Race')
  await writeFiles(project, { 'Race.uproject': '{}' })
  const asked: string[] = []
  const workFolders = new WorkFolders(join(folder, 'records'), 5000)
  const exporter = gameExporter({
    packages: { commands: await fakeCommands(folder), timeoutMs: 30_000, workFolders },
    folder: join(folder, 'data', 'exports'),
    env: { WASM_EMSDK_ROOT: '/sdk' },
    require: () => Promise.resolve({ state: 'ready', engine, plugin: join(folder, 'plugin', 'WasdEngine.uplugin') }),
    engine: () => Promise.resolve(engine),
    ownBuildInstalls: () => false,
    targetUnavailable: platform => Promise.resolve(platform === 'web' ? 'No browsers yet.' : undefined),
    requireTarget: (platform) => {
      asked.push(platform)
      return Promise.resolve(TARGET)
    },
    endOutdated: ({ name }) => {
      asked.push(`editor of ${name}`)
      return Promise.resolve()
    },
    writeZip,
    ...options.host,
  })
  return { ...unreal, exporter, project, asked, workFolders }
}

const unzip = async (path: string): Promise<Record<string, Uint8Array>> => unzipSync(new Uint8Array(await readFile(path)))

/** Why an engine from Epic's launcher without its part for browsers cannot make a browser build. */
const NO_BROWSERS = 'The Unreal Engine installed from Epic Games lacks its part for browsers. The user can add it in the Epic Games Launcher: Develop, then Tools, then the '
  + '"…" button beside Launch of Unreal Engine 5.9.0, then Manage modules and plugins, then platform_Wasm under Modules, then Modify.'

/** Why one cannot without the SDK that Unreal asks for. */
const NO_SDK = 'Packaging games for browsers with the Unreal Engine installed from Epic Games needs Emscripten\'s SDK 6.0.10. The user installs that version, sets the '
  + 'environment variable WASM_EMSDK_ROOT to its folder, on a Mac in ~/.zprofile, and restarts WASD Engine. '
  + 'Epic\'s guide: https://dev.epicgames.com/documentation/unreal-engine/packaging-your-project-for-webassembly'

describe('an export for Windows or macOS', () => {
  it.skipIf(process.platform === 'win32')('is one ZIP file with the whole game at its top, which a Mac makes for both', async () => {
    const { exporter, project, asked, folder } = await setUp({ own: true })
    const outputDir = join(project, '.wasdengine', 'desktop', 'windows')
    await writeFiles(outputDir, { 'older.zip': 'an earlier export' })
    const windows = await exporter.exportDesktop({ projectDir: project, platform: 'windows', outputDir }, going)
    expect(windows).toEqual({
      projectDir: project, platform: 'windows', outputDir, entry: 'Race.zip', bytes: (await readFile(join(outputDir, 'Race.zip'))).length,
      warnings: ['The Windows build needs a graphics card with DirectX 12 and Shader Model 6.6, since a Mac made it.'],
    })
    expect(await readdir(outputDir)).toEqual(['Race.zip'])
    // Without the lists of files that Unreal writes beside the game.
    expect(Object.keys(await unzip(join(outputDir, 'Race.zip'))).sort()).toEqual([
      'Engine/Binaries/Win64/UnrealGame-Win64-Shipping.exe', 'Engine/Extras/Redist/en-us/vc_redist.arm64.exe', 'Engine/Extras/Redist/en-us/vc_redist.x64.exe',
      'Race.exe', 'Race/Content/Paks/game.pak',
    ])
    expect(asked).toEqual(['windows', 'editor of Race'])
    const macos = await exporter.exportDesktop({ projectDir: project, platform: 'macos', outputDir: join(folder, 'mac') }, going)
    expect(macos).toMatchObject({ platform: 'macos', entry: 'Race.zip', warnings: ['The macOS build runs on Macs with an Apple M2 or later and macOS 15 or later.'] })
    const app = await unzip(join(folder, 'mac', 'Race.zip'))
    expect(Object.keys(app).sort()).toEqual(['Race.app/Contents/Info.plist', 'Race.app/Contents/MacOS/Race', 'Race.app/Contents/UE/Game/Content/Paks/game.pak'])
    expect(Buffer.from(app['Race.app/Contents/MacOS/Race']!).toString()).toBe('mac program')
    // The computer's own system needs no add-on.
    expect(asked).toEqual(['windows', 'editor of Race', 'editor of Race'])
    expect(await readdir(join(folder, 'data', 'exports'))).toEqual([])
  })

  it('of an installed engine is the one for its computer, without a word on what it needs', async () => {
    const { exporter, project, folder, asked } = await setUp({ system: 'windows' })
    const made = await exporter.exportDesktop({ projectDir: project, platform: 'windows', outputDir: join(folder, 'out') }, going)
    expect(made.warnings).toEqual([])
    // The stand-in names every game that it compiles so.
    expect(Object.keys(await unzip(join(folder, 'out', 'Race.zip')))).toContain('Game.exe')
    expect(asked).toEqual(['editor of Race'])
    await expect(exporter.exportDesktop({ projectDir: project, platform: 'macos', outputDir: join(folder, 'mac') }, going)).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE', message: 'Unreal Engine packages games for macOS only on a Mac.',
    })
    expect(await exists(join(folder, 'mac'), 'folder')).toBe(false)
  })

  it('leaves an earlier one as it is when the packaging fails', async () => {
    const { exporter, project, folder, configure, engine } = await setUp({ own: true, config: { package: { exitCode: 25, stdout: 'Cook: ERROR: no such map\n' } } })
    const outputDir = join(folder, 'out')
    await writeFiles(outputDir, { 'Race.zip': 'earlier' })
    const request = { projectDir: project, platform: 'windows', outputDir } as const
    await expect(exporter.exportDesktop(request, going)).rejects.toMatchObject({ code: 'UNREAL_BUILD', message: 'Packaging Race for Windows failed:\nCook: ERROR: no such map' })
    expect(await readFile(join(outputDir, 'Race.zip'), 'utf8')).toBe('earlier')
    await configure({})
    await unlink(join(engine.root, 'Engine/Extras/Redist/en-us/vc_redist.x64.exe'))
    await expect(exporter.exportDesktop(request, going)).rejects.toThrow('left out Engine/Extras/Redist/en-us/vc_redist.x64.exe')
    expect(await readFile(join(outputDir, 'Race.zip'), 'utf8')).toBe('earlier')
  })

  it.each<[string, string, (made: { readonly workFolders: WorkFolders; readonly cancel: () => void }) => void]>([
    ['its call is cancelled', 'never mind', ({ cancel }) => { cancel() }],
    ['the plugin stops', 'The Unreal plugin stopped.', ({ workFolders }) => { void workFolders.dispose() }],
    ['the disk is full', 'The disk is full.', () => { throw new Error('The disk is full.') }],
  ])('leaves an earlier one as it is, and nothing beside it, when %s while the ZIP file is written', async (_why, reason, end) => {
    const call = new AbortController()
    const made = await setUp({
      system: 'windows',
      host: {
        writeZip: async ({ destination }) => {
          await writeFile(destination, 'half')
          end({ workFolders: made.workFolders, cancel: () => { call.abort(new Error('never mind')) } })
          return 4
        },
      },
    })
    const outputDir = join(made.folder, 'exports', 'windows')
    await writeFiles(outputDir, { 'Race.zip': 'earlier' })
    await expect(made.exporter.exportDesktop({ projectDir: made.project, platform: 'windows', outputDir }, call.signal)).rejects.toThrow(reason)
    expect(await readdir(join(made.folder, 'exports'))).toEqual(['windows'])
    expect(await readFile(join(outputDir, 'Race.zip'), 'utf8')).toBe('earlier')
    expect(await readdir(join(made.folder, 'data', 'exports'))).toEqual([])
  })

  it('names WASD Engine\'s data folder when Unreal misreads its path', async () => {
    const { exporter, project, folder, programs } = await setUp({ own: true, host: { folder: '/data – mine/exports' } })
    await expect(exporter.exportDesktop({ projectDir: project, platform: 'macos', outputDir: join(folder, 'out') }, going)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE',
      message: 'Unreal Engine cannot package games in /data – mine/exports: it misreads an en dash (–) in that path. Ask the user to quit WASD Engine, move its data folder, '
        + 'which holds that one, to a path without it, and set the environment variable DSH_HOME to the new path.',
    })
    expect(await programs()).toEqual([])
  })
})

describe('an export for browsers', () => {
  it.each([['WASD Engine\'s own build', true, ['web', 'editor of Race']], ['an installed engine with Epic\'s part for browsers', false, ['editor of Race']]] as const)('is the folder that %s fills', async (_engine, own, wanted) => {
    const { exporter, project, asked, engine } = await setUp({ own, host: { targetUnavailable: () => Promise.resolve(undefined) } })
    await writeFiles(engine.root, { 'Engine/Binaries/Wasm/UnrealGame-Wasm-Shipping.target': '{}' })
    const outputDir = join(project, '.wasdengine', 'web')
    await writeFiles(outputDir, { 'older.html': '' })
    const made = await exporter.exportWeb({ projectDir: project, outputDir }, going)
    const program = 'Race/Binaries/Wasm/UnrealGame-Wasm-Shipping.wasm'
    expect(made).toEqual({
      projectDir: project, outputDir, entry: 'index.html', fileName: 'Race', totalBytes: made.files.reduce((total, { bytes }) => total + bytes, 0),
      files: [
        { path: 'NOTICES.txt', bytes: 6 }, { path: program, bytes: 8 }, { path: `${program}.br`, bytes: 14 }, { path: 'index.html', bytes: 19 },
        { path: 'sw.js', bytes: expect.any(Number) as number }, { path: 'wasm-cache.json', bytes: expect.any(Number) as number },
      ],
      warnings: [expect.stringContaining('needs a browser with WebGPU') as string],
    })
    expect((await readdir(outputDir)).sort()).toEqual(['NOTICES.txt', 'Race', 'index.html', 'sw.js', 'wasm-cache.json'])
    // Whichever engine made it, the game starts again in Safari.
    expect(await readFile(join(outputDir, 'sw.js'), 'utf8')).toMatch(/^worker\n\/\/ Added by WASD Engine: Safari /u)
    expect(asked).toEqual(wanted)
  })

  it('needs Epic\'s part for browsers in an installed engine', async () => {
    const { exporter, project, folder, programs } = await setUp()
    await expect(exporter.exportWeb({ projectDir: project, outputDir: join(folder, 'out') }, going)).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE', message: NO_BROWSERS,
    })
    expect(await programs()).toEqual([])
  })
})

describe('why a computer cannot export a game', () => {
  /** The reason for each system that an exporter gives one for. */
  async function reasons({ exporter, project }: Exporting): Promise<Partial<Record<GameExportPlatform, string>>> {
    const found: Partial<Record<GameExportPlatform, string>> = {}
    for (const platform of ['windows', 'macos', 'web'] as const) {
      const reason = await exporter.unavailable(project, platform, going)
      if (reason !== undefined) found[platform] = reason
    }
    return found
  }

  it('is told of WASD Engine\'s own build by its add-ons', async () => {
    expect(await reasons(await setUp({ own: true }))).toEqual({ web: 'No browsers yet.' })
    expect(await reasons(await setUp({ own: true, system: 'windows' }))).toEqual({
      macos: 'Unreal Engine packages games for macOS only on a Mac.', web: 'No browsers yet.',
    })
  })

  it('is told of an installed engine by what Epic\'s launcher installed', async () => {
    const env: Record<string, string> = { EMSDK: '' }
    const made = await setUp({ host: { env } })
    const other = 'The Unreal Engine installed from Epic Games packages games for Windows only on Windows. WASD Engine\'s own build of Unreal Engine packages them here, '
      + 'for games made with Blueprints alone.'
    const windows = `${other} The user installs it in Settings › General, under Game engines, which offers it while the engineRoot setting of the unreal plugin is empty.`
    expect(await reasons(made)).toEqual({ windows, web: `${NO_BROWSERS}\n${NO_SDK}` })
    await writeFiles(made.engine.root, { 'Engine/Binaries/Wasm/UnrealGame-Wasm-Shipping.target': '{}' })
    expect(await reasons(made)).toEqual({ windows, web: NO_SDK })
    // An SDK that Unreal cannot use is for Unreal to tell.
    env.EMSDK = '/sdk'
    expect(await reasons(made)).toEqual({ windows })
    expect(await reasons(await setUp({ host: { env, ownBuildInstalls: () => true } }))).toMatchObject({
      windows: `${other} It is still being installed; try again once Settings › General shows it, under Game engines.`,
    })
  })

  it('is for the export itself to tell without an engine that is ready', async () => {
    expect(await reasons(await setUp({ host: { engine: () => Promise.resolve(undefined) } }))).toEqual({})
  })

  it('is not waited for longer than the caller does, however long the look at the engine takes', async () => {
    const { exporter, project } = await setUp({ host: { engine: () => new Promise(() => {}) } })
    await expect(exporter.unavailable(project, 'web', AbortSignal.timeout(20))).rejects.toMatchObject({ name: 'TimeoutError' })
  })
})
