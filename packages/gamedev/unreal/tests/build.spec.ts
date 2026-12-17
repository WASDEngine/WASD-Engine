import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compileProject, defaultPackageFolder, packageGame, type BuildHost } from '../src/build.ts'
import { readProject, type UnrealProject } from '../src/project.ts'
import { fakeCommands, installFakeUnreal, type FakeUnreal, type FakeUnrealConfig } from './fake-unreal.ts'
import { going, scratch, writeFiles } from './scratch.ts'

interface Building extends FakeUnreal {
  readonly host: BuildHost
  readonly project: UnrealProject
}

async function setUp(config: FakeUnrealConfig, files: Readonly<Record<string, string>> = {}, timeoutMs = 30_000): Promise<Building> {
  const folder = await scratch()
  const unreal = await installFakeUnreal(folder, config)
  await writeFiles(join(folder, 'work', 'game'), { 'Game.uproject': '{}', ...files })
  return { ...unreal, host: { commands: await fakeCommands(folder), timeoutMs }, project: await readProject(join(folder, 'work', 'game', 'Game.uproject')) }
}

describe('compileProject', () => {
  const CODE = { 'Source/GameEditor.Target.cs': '' }

  it('compiles the editor\'s modules of a project with C++ code, and does nothing for others', async () => {
    const blueprint = await setUp({})
    await compileProject(blueprint.host, blueprint.engine, blueprint.project, going)
    expect(await blueprint.programs()).toEqual([])
    const code = await setUp({}, CODE)
    await compileProject(code.host, code.engine, code.project, going)
    expect(await code.records()).toEqual([{ program: 'Build.sh', args: ['GameEditor', 'Mac', 'Development', `-project=${code.project.file}`, '-WaitMutex', '-NoHotReload'] }])
  })

  it('reports the compiler\'s errors, and a build that takes too long', async () => {
    const failing = await setUp({ build: { exitCode: 6, stdout: '[1/2] Compile Game.cpp\nGame.cpp:3:1: error: expected \';\'\n' } }, CODE)
    await expect(compileProject(failing.host, failing.engine, failing.project, going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Compiling the C++ code of Game failed:\nGame.cpp:3:1: error: expected \';\'',
    })
    const slow = await setUp({ build: { delayMs: 60_000 } }, CODE, 300)
    await expect(compileProject(slow.host, slow.engine, slow.project, going)).rejects.toMatchObject({ code: 'UNREAL_BUILD', message: 'Compiling the C++ code of Game took longer than 0 minutes.' })
  })
})

describe('packageGame', () => {
  it('makes the app, and replaces an earlier one only by a new one', async () => {
    const { host, engine, project, configure, records } = await setUp({})
    const folder = defaultPackageFolder(project)
    expect(folder).toBe(join(project.dir, '..', 'game builds'))
    const app = join(folder, 'Game.app')
    const built = (): Promise<string> => readFile(join(app, 'Contents', 'game'), 'utf8')
    expect(await packageGame(host, engine, project, { configuration: 'shipping', folder }, going)).toBe(app)
    expect(await built()).toBe('Shipping')
    await configure({ package: { exitCode: 25, stdout: 'Cook: ERROR: no such map\n' } })
    await expect(packageGame(host, engine, project, { configuration: 'development', folder }, going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Packaging Game failed:\nCook: ERROR: no such map',
    })
    expect(await built()).toBe('Shipping')
    await configure({})
    expect(await packageGame(host, engine, project, { configuration: 'development', folder }, going)).toBe(app)
    expect(await built()).toBe('Development')
    // The folder holds the app alone, also after a failure.
    expect(await readdir(folder)).toEqual(['Game.app'])
    expect((await records())[0]?.args).toEqual(expect.arrayContaining(['BuildCookRun', `-project=${project.file}`, '-platform=Mac', '-clientconfig=Shipping', '-cook', '-stage', '-pak']))
  })

  it('reports a tool that ends well without an app', async () => {
    const { host, engine, project, folder } = await setUp({ package: { makes: false, stdout: 'nothing to do\n' } })
    await expect(packageGame(host, engine, project, { configuration: 'shipping', folder: join(folder, 'out') }, going)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Packaging Game made no app:\nnothing to do',
    })
    await access(join(folder, 'out'))
  })
})
