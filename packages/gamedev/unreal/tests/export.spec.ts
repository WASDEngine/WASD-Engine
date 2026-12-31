/** Exports of an Unreal project's game: one ZIP file for Windows or macOS, a folder for browsers, and why a computer cannot make one. */
import { readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GameEngineExporter, GameExportPlatform, GameZipRequest } from '@deepseek-ai/dsh-godot'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
// The Godot plugin's service writes the ZIP files.
import { writeZip } from '../../godot/src/zip.ts'
import { gameExporter, type ExportHost } from '../src/export.ts'
import { exists } from '../src/files.ts'
import { WorkFolders } from '../src/work-folders.ts'
import { MAC_ADD_ON, REDIST, WEB_ADD_ON, WINDOWS_ADD_ON, WINDOWS_BINARIES, type FakeSystem } from './fake-build.ts'
import { fakeCommands, installFakeUnreal, type FakeUnreal, type FakeUnrealConfig } from './fake-unreal.ts'
import { going, scratch, writeFiles } from './scratch.ts'

/** The add-on for each system. */
const ADD_ONS = { windows: WINDOWS_ADD_ON, macos: MAC_ADD_ON, web: WEB_ADD_ON } as const satisfies Record<GameExportPlatform, object>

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
 * @param options - the computer's system, the stand-in's behavior, and what the exporter gets in place of the usual.
 * @returns the exporter and what it works with.
 */
async function setUp(options: {
  readonly system?: FakeSystem
  readonly config?: FakeUnrealConfig
  readonly host?: Partial<ExportHost>
} = {}): Promise<Exporting> {
  const folder = await scratch()
  const unreal = await installFakeUnreal(folder, options.config, options.system)
  const project = join(folder, 'work', 'Race')
  await writeFiles(project, { 'Race.uproject': '{}' })
  const asked: string[] = []
  const workFolders = new WorkFolders(join(folder, 'records'), 5000)
  const exporter = gameExporter({
    packages: { commands: await fakeCommands(folder), timeoutMs: 30_000, workFolders, logs: join(folder, 'data', 'logs') },
    folder: join(folder, 'data', 'exports'),
    require: () => Promise.resolve(unreal),
    engine: () => Promise.resolve(unreal.engine),
    targetUnavailable: platform => Promise.resolve(platform === 'web' ? 'No browsers yet.' : undefined),
    requireTarget: (platform) => {
      asked.push(platform)
      return Promise.resolve(ADD_ONS[platform])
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

describe('an export for Windows or macOS', () => {
  it.skipIf(process.platform === 'win32')('is one ZIP file with the whole game at its top, which a Mac makes for both', async () => {
    const { exporter, project, asked, folder } = await setUp()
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
      `${WINDOWS_BINARIES}/UnrealGame-Win64-Shipping.exe`, `${REDIST}/vc_redist.arm64.exe`, `${REDIST}/vc_redist.x64.exe`,
      'Race.exe', 'Race/Content/Paks/game.pak',
    ])
    expect(asked).toEqual(['windows', 'editor of Race'])
    const macos = await exporter.exportDesktop({ projectDir: project, platform: 'macos', outputDir: join(folder, 'mac') }, going)
    expect(macos).toMatchObject({ platform: 'macos', entry: 'Race.zip', warnings: ['The macOS build runs on Macs with an Apple M2 or later and macOS 15 or later.'] })
    const app = await unzip(join(folder, 'mac', 'Race.zip'))
    expect(Object.keys(app).sort()).toEqual([
      'Race.app/Contents/Info.plist', 'Race.app/Contents/MacOS/Race', 'Race.app/Contents/Resources/AppIcon.icns', 'Race.app/Contents/UE/Race/Content/Paks/game.pak',
    ])
    expect(Buffer.from(app['Race.app/Contents/MacOS/Race']!).toString()).toBe('Shipping')
    // The computer's own system needs no add-on.
    expect(asked).toEqual(['windows', 'editor of Race', 'editor of Race'])
    expect(await readdir(join(folder, 'data', 'exports'))).toEqual([])
  })

  it('is made for both on a Windows PC too, with a word on what the one for Macs needs', async () => {
    const { exporter, project, folder, asked } = await setUp({ system: 'windows' })
    const windows = await exporter.exportDesktop({ projectDir: project, platform: 'windows', outputDir: join(folder, 'out') }, going)
    expect(windows.warnings).toEqual([])
    expect(Object.keys(await unzip(join(folder, 'out', 'Race.zip')))).toContain('Race.exe')
    expect(asked).toEqual(['editor of Race'])
    const macos = await exporter.exportDesktop({ projectDir: project, platform: 'macos', outputDir: join(folder, 'mac') }, going)
    expect(macos).toMatchObject({ platform: 'macos', entry: 'Race.zip', warnings: ['The macOS build runs on Macs with an Apple M2 or later and macOS 15 or later.'] })
    const app = await unzip(join(folder, 'mac', 'Race.zip'))
    expect(Object.keys(app)).toEqual(expect.arrayContaining(['Race.app/Contents/MacOS/Race', 'Race.app/Contents/_CodeSignature/CodeResources']))
    expect(asked).toEqual(['editor of Race', 'macos', 'editor of Race'])
  })

  it('hands a Mac game\'s program on as one that may run, which a Windows disk cannot tell', async () => {
    const packed: GameZipRequest[] = []
    const { exporter, project, folder } = await setUp({
      system: 'windows',
      host: {
        writeZip: (request, signal) => {
          packed.push(request)
          return writeZip(request, signal)
        },
      },
    })
    for (const platform of ['macos', 'windows'] as const) await exporter.exportDesktop({ projectDir: project, platform, outputDir: join(folder, platform) }, going)
    const other = join(folder, 'work', 'other')
    await writeFiles(other, { 'M\u00fcller.uproject': '{}' })
    await exporter.exportDesktop({ projectDir: other, platform: 'macos', outputDir: join(folder, 'other') }, going)
    expect(packed.map(({ prefix, programs }) => ({ prefix, programs }))).toEqual([
      { prefix: 'Race.app/', programs: ['Contents/MacOS/Race'] }, {}, { prefix: 'M\u00fcller.app/', programs: ['Contents/MacOS/Mu\u0308ller'] },
    ])
  })

  it('says why the build cannot make one for another system', async () => {
    const { exporter, project, folder, programs } = await setUp({ system: 'windows', host: { targetUnavailable: () => Promise.resolve('No Macs yet.') } })
    await expect(exporter.exportDesktop({ projectDir: project, platform: 'macos', outputDir: join(folder, 'mac') }, going)).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE', message: 'No Macs yet.',
    })
    expect(await exists(join(folder, 'mac'), 'folder')).toBe(false)
    expect(await programs()).toEqual([])
  })

  it('leaves an earlier one as it is when the packaging fails', async () => {
    const { exporter, project, folder, configure, engine } = await setUp({ config: { package: { exitCode: 25, stdout: 'Cook: ERROR: no such map\n' } } })
    const outputDir = join(folder, 'out')
    await writeFiles(outputDir, { 'Race.zip': 'earlier' })
    const request = { projectDir: project, platform: 'windows', outputDir } as const
    await expect(exporter.exportDesktop(request, going)).rejects.toMatchObject({ code: 'UNREAL_BUILD', message: 'Packaging Race for Windows failed:\nCook: ERROR: no such map' })
    expect(await readFile(join(outputDir, 'Race.zip'), 'utf8')).toBe('earlier')
    await configure({})
    await unlink(join(engine.root, REDIST, 'vc_redist.x64.exe'))
    await expect(exporter.exportDesktop(request, going)).rejects.toThrow(`Packaging Race left out ${REDIST}/vc_redist.x64.exe from the Windows game.`)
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
    const { exporter, project, folder, programs } = await setUp({ host: { folder: '/data – mine/exports' } })
    await expect(exporter.exportDesktop({ projectDir: project, platform: 'macos', outputDir: join(folder, 'out') }, going)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE',
      message: 'Unreal Engine cannot package games in /data – mine/exports: it misreads an en dash (–) in that path. Ask the user to quit WASD Engine, move its data folder, '
        + 'which holds that one, to a path without it, and set the environment variable DSH_HOME to the new path.',
    })
    expect(await programs()).toEqual([])
  })
})

describe('an export for browsers', () => {
  it.each(['mac', 'windows'] as const)('is the folder that the add-on fills on %s', async (system) => {
    const { exporter, project, asked } = await setUp({ system, host: { targetUnavailable: () => Promise.resolve(undefined) } })
    const outputDir = join(project, '.wasdengine', 'web')
    await writeFiles(outputDir, { 'older.html': '' })
    const made = await exporter.exportWeb({ projectDir: project, outputDir }, going)
    const program = 'Race/Binaries/Wasm/UnrealGame-Wasm-Shipping.wasm'
    expect(made).toEqual({
      projectDir: project, outputDir, entry: 'index.html', fileName: 'Race', totalBytes: made.files.reduce((total, { bytes }) => total + bytes, 0),
      files: [
        { path: 'NOTICES.txt', bytes: 20 }, { path: program, bytes: 8 }, { path: `${program}.br`, bytes: 11 }, { path: 'index.html', bytes: 19 },
        { path: 'sw.js', bytes: expect.any(Number) as number }, { path: 'wasm-cache.json', bytes: expect.any(Number) as number },
      ],
      warnings: [expect.stringContaining('needs a browser with WebGPU') as string],
    })
    expect((await readdir(outputDir)).sort()).toEqual(['NOTICES.txt', 'Race', 'index.html', 'sw.js', 'wasm-cache.json'])
    // The game starts again in Safari.
    expect(await readFile(join(outputDir, 'sw.js'), 'utf8')).toMatch(/^worker\n\/\/ Added by WASD Engine: Safari /u)
    expect(asked).toEqual(['web', 'editor of Race'])
  })

  it('says why the build cannot make one', async () => {
    const { exporter, project, folder, programs } = await setUp()
    await expect(exporter.exportWeb({ projectDir: project, outputDir: join(folder, 'out') }, going)).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE', message: 'No browsers yet.',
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

  it('is told by the build\'s add-ons, and there is none for the computer\'s own system', async () => {
    const host: Partial<ExportHost> = { targetUnavailable: platform => Promise.resolve(`None for ${platform}.`) }
    expect(await reasons(await setUp({ host }))).toEqual({ windows: 'None for windows.', web: 'None for web.' })
    expect(await reasons(await setUp({ system: 'windows', host }))).toEqual({ macos: 'None for macos.', web: 'None for web.' })
  })

  it('is for the export itself to tell without an engine that is ready', async () => {
    expect(await reasons(await setUp({ host: { engine: () => Promise.resolve(undefined) } }))).toEqual({})
  })

  it('is not waited for longer than the caller does, however long the look at the engine takes', async () => {
    const { exporter, project } = await setUp({ host: { engine: () => new Promise(() => {}) } })
    await expect(exporter.unavailable(project, 'web', AbortSignal.timeout(20))).rejects.toMatchObject({ name: 'TimeoutError' })
  })
})
