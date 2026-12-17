import { access, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { statusMessage, UnrealInstallation, type InstallationOptions, type UnrealStatus } from '../src/installation.ts'
import { fakeCommands, fakePlatform, installFakeUnreal, type FakeSystem, type FakeUnreal, type FakeUnrealConfig } from './fake-unreal.ts'
import { going, scratch, until, writeFiles } from './scratch.ts'

interface Computer extends FakeUnreal {
  readonly installation: UnrealInstallation
  readonly data: string
  readonly states: UnrealStatus[]
}

async function computer(config: FakeUnrealConfig = {}, options: Partial<InstallationOptions> = {}, system: FakeSystem = 'mac'): Promise<Computer> {
  const folder = await scratch()
  const unreal = await installFakeUnreal(folder, config, system)
  const source = join(folder, 'payload', 'abc123', 'plugin')
  await writeFiles(source, { 'WasdEngine.uplugin': '{}', 'Source/WasdEngine/Private/A.cpp': '' })
  const data = join(folder, 'data')
  const installation = new UnrealInstallation({
    platform: unreal.engine.platform,
    search: { version: '5.9', root: '' },
    dataRoot: data,
    source: () => Promise.resolve(source),
    commands: await fakeCommands(folder),
    buildTimeoutMs: 30_000,
    checkIntervalMs: 10,
    wanted: () => false,
    ...options,
  })
  onTestFinished(() => { installation.dispose() })
  const states: UnrealStatus[] = []
  installation.watch(() => states.push(installation.latest()))
  return { ...unreal, installation, data, states }
}

describe('UnrealInstallation', () => {
  it.each<{ system: FakeSystem; asks: string[]; options: string[] }>([
    { system: 'mac', asks: ['xcode-select', 'xcrun'], options: ['-HostPlatforms=Mac', '-NoTargetPlatforms', '-architecture_Mac=arm64'] },
    { system: 'windows', asks: ['vswhere.exe'], options: ['-HostPlatforms=Win64', '-NoTargetPlatforms'] },
  ])('compiles the plugin for the installed engine once on $system', async ({ system, asks, options }) => {
    const { installation, engine, data, states, programs, records } = await computer({}, {}, system)
    expect(installation.latest()).toEqual({ state: 'missing', needs: 'engine' })
    expect(await installation.view()).toEqual({ state: 'uncompiled', engine })
    await writeFiles(join(data, 'plugin'), { '1-old/WasdEngine.uplugin': '{}' })
    const plugin = join(data, 'plugin', '61469031-abc123', 'WasdEngine.uplugin')
    expect(await Promise.all([installation.install(going), installation.require(going)])).toEqual([{ state: 'ready', engine, plugin }, { state: 'ready', engine, plugin }])
    expect(states.map(({ state }) => state)).toEqual(['uncompiled', 'installing', 'ready'])
    await access(plugin)
    // Earlier plugins, the compiler's own files, and the plugin's object files went.
    expect(await readdir(join(data, 'plugin'))).toEqual(['61469031-abc123'])
    expect(await readdir(join(data, 'plugin', '61469031-abc123'))).toEqual(['WasdEngine.uplugin'])
    expect(await installation.view()).toEqual({ state: 'ready', engine, plugin })
    expect(await programs()).toEqual([...asks, 'AutomationTool.dll'])
    const build = (await records()).at(-1)
    expect(build?.args?.filter(arg => !arg.startsWith('-P'))).toEqual(['BuildPlugin', ...options, '-unattended', '-utf8output', '-nop4', '-WaitForUATMutex'])
  })

  it('says on which computers it runs on any other', async () => {
    const { installation } = await computer({}, { platform: undefined })
    expect(await installation.view()).toEqual({ state: 'unsupported' })
    await expect(installation.require(going)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE',
      message: 'WASD Engine runs Unreal Engine on Macs with Apple silicon and on Windows PCs with an Intel or AMD processor.',
    })
  })

  it('needs an Xcode, not its command line tools alone, and finds one that comes later', async () => {
    const { installation, folder, configure, engine } = await computer({ xcode: '' })
    expect(await installation.install(going)).toEqual({ state: 'missing', needs: 'xcode' })
    await expect(installation.require(going)).rejects.toThrow('Unreal Engine needs Xcode')
    await configure({ xcode: '/Library/Developer/CommandLineTools' })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'xcode' })
    await configure({ xcode: join(folder, 'Gone.app', 'Contents', 'Developer') })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'xcode' })
    await configure({})
    expect(await installation.view()).toEqual({ state: 'uncompiled', engine })
  })

  it('needs a Visual Studio on Windows, and finds one that comes later', async () => {
    const { installation, configure, engine } = await computer({ visualStudio: [] }, {}, 'windows')
    expect(await installation.install(going)).toEqual({ state: 'missing', needs: 'visualStudio' })
    await expect(installation.require(going)).rejects.toThrow('Unreal Engine needs Visual Studio 2026, or 2022 from version 17.14')
    await configure({})
    expect(await installation.view()).toEqual({ state: 'uncompiled', engine })
  })

  it('downloads Apple\'s Metal compiler when Xcode lacks it, and says what to do when it cannot', async () => {
    const downloads = await computer({ metal: 'downloads' })
    expect(await downloads.installation.install(going)).toMatchObject({ state: 'ready' })
    expect(await downloads.programs()).toEqual(['xcode-select', 'xcrun', 'xcodebuild', 'xcrun', 'AutomationTool.dll'])
    const missing = await computer({ metal: 'missing' })
    const status = await missing.installation.install(going)
    expect(status).toMatchObject({ state: 'failed', message: expect.stringContaining('xcodebuild -downloadComponent MetalToolchain') as string })
    expect(status).toMatchObject({ message: expect.stringContaining('error: no network') as string })
  })

  it('reports a failed compilation until the next attempt', async () => {
    const { installation, configure, programs } = await computer({ plugin: { exitCode: 6, stdout: 'Building\nA.cpp:1:2: error: no such thing\n' } })
    const failed = { state: 'failed', message: 'WASD Engine\'s plugin for Unreal Engine 5.9.0 did not compile:\nA.cpp:1:2: error: no such thing' }
    expect(await installation.install(going)).toEqual(failed)
    expect(await installation.view()).toEqual(failed)
    await expect(installation.require(going)).rejects.toThrow('A.cpp:1:2')
    await configure({})
    expect(await installation.install(going)).toMatchObject({ state: 'ready' })
    expect((await programs()).filter(program => program === 'AutomationTool.dll')).toHaveLength(3)
  })

  it('reports a compilation that takes too long', async () => {
    const { installation } = await computer({ plugin: { delayMs: 60_000 } }, { buildTimeoutMs: 300 })
    expect(await installation.install(going)).toEqual({ state: 'failed', message: 'Compiling WASD Engine\'s plugin for Unreal Engine took longer than 0 minutes.' })
  })

  it('goes on compiling when a caller stops waiting, and looks again meanwhile', async () => {
    const { installation } = await computer({ plugin: { delayMs: 300 } })
    const controller = new AbortController()
    const waiting = installation.install(controller.signal)
    await until(() => installation.latest().state === 'installing')
    expect(await installation.view()).toEqual({ state: 'installing', phase: 'preparing' })
    controller.abort(new Error('enough'))
    await expect(waiting).rejects.toThrow('enough')
    await until(() => installation.latest().state === 'ready')
  })

  it('watches for an engine that the user wants and installs, and compiles the plugin once it is there', async () => {
    let wanted = true
    const { installation, folder, states } = await computer({}, { wanted: () => wanted })
    const list = 'home/Library/Application Support/com.epicgames.eglv2/installations.jsonl'
    const line = { installationId: 'a', artifactId: 'UE_5.9', dir: join(folder, 'UE_5.9') }
    await writeFiles(folder, { [list]: `${JSON.stringify({ ...line, complete: false })}\n` })
    expect(await installation.view()).toEqual({ state: 'installing', phase: 'external' })
    // Two looks at once watch once.
    await installation.view()
    await writeFiles(folder, { [list]: `${JSON.stringify({ ...line, complete: true })}\n` })
    await until(() => installation.latest().state === 'ready')
    expect(states).toEqual([
      { state: 'installing', phase: 'external' }, expect.objectContaining({ state: 'uncompiled' }), { state: 'installing', phase: 'preparing' }, expect.objectContaining({ state: 'ready' }),
    ])
    wanted = false
  })

  it('stops watching once the user no longer wants Unreal', async () => {
    let wanted = true
    let refusals = 0
    const { installation, configure, programs } = await computer({ xcode: '' }, {
      wanted: () => {
        if (!wanted) refusals++
        return wanted
      },
    })
    await installation.view()
    wanted = false
    // The watch asks once more before it ends, and once after it for whether to compile the plugin.
    await until(() => refusals === 2)
    const before = (await programs()).length
    await configure({})
    await new Promise(resolve => setTimeout(resolve, 50))
    expect((await programs()).length).toBe(before)
    expect(installation.latest()).toEqual({ state: 'missing', needs: 'xcode' })
  })

  it('shows what keeps it from looking as a failure, and forgets it once a look works', async () => {
    let broken = true
    const { installation, engine } = await computer({}, {
      source: () => broken ? Promise.reject(new Error('no space left')) : Promise.resolve('/payload/abc123/plugin'),
    })
    const failed = { state: 'failed', message: 'WASD Engine could not look for Unreal Engine: no space left' }
    expect(await installation.view()).toEqual(failed)
    expect(await installation.install(going)).toEqual(failed)
    await expect(installation.require(going)).rejects.toMatchObject({ code: 'UNREAL_UNAVAILABLE', message: failed.message })
    broken = false
    expect(await installation.view()).toEqual({ state: 'uncompiled', engine })
  })

  it('ends its watch at a look that fails, and with the plugin', async () => {
    const failing = await computer({ xcode: '' }, { wanted: () => true, source: () => Promise.reject(new Error('no space left')) })
    expect(await failing.installation.view()).toEqual({ state: 'missing', needs: 'xcode' })
    await failing.configure({})
    await until(() => failing.installation.latest().state === 'failed')
    const ending = await computer({ xcode: '' }, { wanted: () => true })
    await ending.installation.view()
    ending.installation.dispose()
    await ending.configure({})
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(ending.installation.latest()).toEqual({ state: 'missing', needs: 'xcode' })
  })

  it('ends a compilation when the plugin stops, without a new status', async () => {
    const { installation, states } = await computer({ plugin: { delayMs: 60_000 } })
    const waiting = installation.install(going)
    await until(() => installation.latest().state === 'installing')
    await new Promise(resolve => setTimeout(resolve, 200))
    installation.dispose()
    expect(await waiting).toEqual({ state: 'failed', message: 'The Unreal plugin stopped.' })
    expect(states.at(-1)).toEqual({ state: 'installing', phase: 'preparing' })
  })
})

describe('statusMessage', () => {
  it('tells what to do in each state', () => {
    const engine = { platform: fakePlatform('mac', '/'), root: '/e', version: '5.9.0', build: '1' }
    expect(statusMessage({ state: 'missing', needs: 'engine' }, '5.9')).toContain('https://www.unrealengine.com/download')
    expect(statusMessage({ state: 'missing', needs: 'xcode' }, '5.9')).toContain('Xcode')
    expect(statusMessage({ state: 'missing', needs: 'visualStudio' }, '5.9')).toContain('https://visualstudio.microsoft.com')
    expect(statusMessage({ state: 'installing', phase: 'external' }, '5.9')).toContain('Epic Games Launcher is still installing Unreal Engine 5.9')
    expect(statusMessage({ state: 'installing', phase: 'preparing' }, '5.9')).toBe(statusMessage({ state: 'uncompiled', engine }, '5.9'))
    expect(statusMessage({ state: 'failed', message: 'why' }, '5.9')).toBe('why')
  })
})
