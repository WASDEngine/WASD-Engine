import { createHash } from 'node:crypto'
import { access, readdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { materializePayload } from '@deepseek-ai/dsh-app-mcp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { OwnBuild, UnrealEngine } from '../src/engine.ts'
import { isUnused } from '@deepseek-ai/dsh-game-mcp/kit'
import type { GameExportPlatform } from '@deepseek-ai/dsh-godot'
import { EXPORT_NOTICE, statusMessage, UnrealInstallation, type InstallationOptions, type OwnBuildSource, type UnrealStatus } from '../src/installation.ts'
import { EPIC_TERMS, WrongBuildError, type OwnBuildFound } from '../src/own-build.ts'
import type { OwnTarget } from '../src/targets.ts'
import { fakeCommands, fakePlatform, installFakeUnreal, type FakeSystem, type FakeUnreal, type FakeUnrealConfig } from './fake-unreal.ts'
import { going, scratch, until, writeFiles } from './scratch.ts'
import { studio } from './studio.ts'

interface Computer extends FakeUnreal {
  readonly installation: UnrealInstallation
  readonly data: string
  readonly states: UnrealStatus[]
}

/** The digits that name the source of the plugin that {@link computer} gives the installation. */
const SOURCE_DIGITS = createHash('sha256').update('Source/WasdEngine/Private/A.cpp\x000\x00').update('WasdEngine.uplugin\x002\x00{}').digest('hex').slice(0, 16)
/** The folder of that plugin, compiled for the engine that {@link installFakeUnreal} installs. */
const COMPILED = `61469031-${SOURCE_DIGITS}`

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
    ownBuild: undefined,
    ...options,
  })
  onTestFinished(() => installation.dispose())
  const states: UnrealStatus[] = []
  installation.watch(() => states.push(installation.latest()))
  return { ...unreal, installation, data, states }
}

/** Where the App Store installs Xcode, another Xcode, and Apple's command line tools. */
const APP_STORE = '/Applications/Xcode.app/Contents/Developer'
const BETA = '/Applications/Xcode-beta.app/Contents/Developer'
const LINE_TOOLS = '/Library/Developer/CommandLineTools'

/**
 * Give a computer a second Xcode and an `xcode-select` that answers as Apple's does: with the folder that `DEVELOPER_DIR`
 * names, and else with the selected one. The computer's Applications folder is the spec's own.
 */
async function select(folder: string, selected: string): Promise<void> {
  await writeFiles(folder, { [`${BETA.slice('/Applications/'.length)}/notes.txt`]: '' })
  await writeFile(join(folder, 'bin', 'xcode-select'), `#!/bin/sh\necho "\${DEVELOPER_DIR:-${selected}}" | sed 's|^/Applications/|${folder}/|'\n`)
}

/** Let Epic's launcher list an engine in the spec's folder, whose installation or update is complete or goes on. */
async function launcher(folder: string, complete: boolean): Promise<void> {
  const line = { installationId: 'a', artifactId: 'UE_5.9', dir: join(folder, 'UE_5.9'), complete }
  await writeFiles(folder, { 'home/Library/Application Support/com.epicgames.eglv2/installations.jsonl': `${JSON.stringify(line)}\n` })
}

/** Name a developer folder in the user's own environment, or none, until the running test ends. */
function nameXcode(folder: string | undefined): void {
  vi.stubEnv('DEVELOPER_DIR', folder)
  onTestFinished(() => { vi.unstubAllEnvs() })
}

describe('UnrealInstallation', () => {
  it.each<{ system: FakeSystem; asks: string[]; options: string[] }>([
    { system: 'mac', asks: ['xcrun'], options: ['-HostPlatforms=Mac', '-NoTargetPlatforms', '-architecture_Mac=arm64'] },
    { system: 'windows', asks: ['vswhere.exe'], options: ['-HostPlatforms=Win64', '-NoTargetPlatforms'] },
  ])('compiles the plugin for the installed engine once on $system', async ({ system, asks, options }) => {
    const { installation, engine, data, states, programs, records } = await computer({}, {}, system)
    expect(installation.latest()).toEqual({ state: 'missing', needs: 'engine' })
    expect(await installation.view()).toEqual({ state: 'uncompiled', engine })
    const plugin = join(data, 'plugin', COMPILED, 'WasdEngine.uplugin')
    expect(await Promise.all([installation.install(going), installation.require(going)])).toEqual([{ state: 'ready', engine, plugin }, { state: 'ready', engine, plugin }])
    expect(states.map(({ state }) => state)).toEqual(['uncompiled', 'installing', 'ready'])
    await access(plugin)
    // The compiler's own files and the plugin's object files went.
    expect(await readdir(join(data, 'plugin'))).toEqual([COMPILED])
    expect(await readdir(join(data, 'plugin', COMPILED))).toEqual(['WasdEngine.uplugin'])
    const started = await programs()
    expect(await installation.view()).toEqual({ state: 'ready', engine, plugin })
    // A view asks nothing about compilers that were found, and an installation only which Xcode is selected.
    expect(await programs()).toEqual(started)
    expect(started.filter(program => program !== 'xcode-select')).toEqual([...asks, 'AutomationTool.dll'])
    const build = (await records()).find(({ program }) => program === 'AutomationTool.dll')
    expect(build?.args?.filter(arg => !arg.startsWith('-P'))).toEqual(['BuildPlugin', ...options, '-unattended', '-utf8output', '-nop4', '-WaitForUATMutex'])
  })

  it('says on which computers it runs on any other', async () => {
    const { installation } = await computer({}, { platform: undefined })
    expect(await installation.view()).toEqual({ state: 'unsupported' })
    expect(await installation.engine()).toBeUndefined()
    await expect(installation.require(going)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE',
      message: 'WASD Engine runs Unreal Engine on Macs with Apple silicon and macOS 14 or later, and on Windows PCs with an Intel or AMD processor.',
    })
  })

  it('needs an Xcode, not its command line tools alone, and finds one that comes later', async () => {
    const { installation, folder, configure, engine } = await computer({ xcode: '' })
    expect(await installation.install(going)).toEqual({ state: 'missing', needs: 'xcode' })
    await expect(installation.require(going)).rejects.toThrow('Unreal Engine needs Xcode')
    await configure({ xcode: '/Library/Developer/CommandLineTools' })
    expect(await installation.install(going)).toEqual({ state: 'missing', needs: 'xcode' })
    await configure({ xcode: join(folder, 'Gone.app', 'Contents', 'Developer') })
    expect(await installation.install(going)).toEqual({ state: 'missing', needs: 'xcode' })
    await configure({})
    // A view asks the system again once checkIntervalMs passed.
    await until(async () => (await installation.view()).state === 'uncompiled')
    expect(installation.latest()).toEqual({ state: 'uncompiled', engine })
  })

  it.each([
    { selected: LINE_TOOLS, named: undefined, told: APP_STORE },
    { selected: BETA, named: undefined, told: undefined },
    // The user's own variable stays, unless it names no Xcode.
    { selected: LINE_TOOLS, named: BETA, told: BETA },
    { selected: APP_STORE, named: LINE_TOOLS, told: APP_STORE },
  ])('compiles with the Xcode that the system names, else with the App Store\'s: %o', async ({ selected, named, told }) => {
    nameXcode(named)
    const { installation, folder, records } = await computer()
    await select(folder, selected)
    expect(await installation.install(going)).toMatchObject({ state: 'ready' })
    expect((await records()).find(({ program }) => program === 'AutomationTool.dll')?.env?.DEVELOPER_DIR).toBe(told)
  })

  it('uses for each start the Xcode that is selected by then', async () => {
    nameXcode(undefined)
    const { installation, folder } = await computer()
    for (const [selected, env] of [
      [APP_STORE, {}], [LINE_TOOLS, { DEVELOPER_DIR: APP_STORE }], [BETA, {}], [LINE_TOOLS, { DEVELOPER_DIR: APP_STORE }],
    ] as const) {
      await select(folder, selected)
      expect((await installation.require(going)).engine.platform.developerTools.env).toEqual(env)
    }
  })

  it('tells every build tool that an agent\'s calls start which Xcode it uses where the system names another', async () => {
    const made = await studio()
    // Only now, since the composition ends every stub of the environment once the plugin saw its computer.
    nameXcode(undefined)
    await select(made.folder, LINE_TOOLS)
    for (const [name, args] of [
      ['unreal_project', { name: 'Race', template: 'third_person', cpp: true }], ['unreal_run', {}], ['unreal_package', {}],
    ] as const) {
      expect((await made.call(name, args)).isError, name).toBe(false)
    }
    const told = (await made.records()).flatMap(({ program, args, env }) => env === undefined ? [] : [`${program} ${args?.[0]} ${env.DEVELOPER_DIR}`])
    expect(new Set(told)).toEqual(new Set([
      `AutomationTool.dll BuildPlugin ${APP_STORE}`, `UnrealBuildTool.dll RaceEditor ${APP_STORE}`, `AutomationTool.dll BuildCookRun ${APP_STORE}`,
    ]))
  })

  it('needs a Visual Studio on Windows, and finds one that comes later', async () => {
    const { installation, configure, engine } = await computer({ visualStudio: [] }, {}, 'windows')
    expect(await installation.install(going)).toEqual({ state: 'missing', needs: 'visualStudio' })
    await expect(installation.require(going)).rejects.toThrow('Unreal Engine needs Visual Studio 2026, or 2022 from version 17.14')
    await configure({})
    await until(async () => (await installation.view()).state === 'uncompiled')
    expect(installation.latest()).toEqual({ state: 'uncompiled', engine })
  })

  it('asks the system for missing compilers at most once per checkIntervalMs while views come, and at once for an installation', async () => {
    const { installation, configure, programs } = await computer({ xcode: '' }, { checkIntervalMs: 60_000 })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'xcode' })
    await configure({})
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'xcode' })
    // One look asks for the Xcode that the system names, and for the App Store's.
    expect(await programs()).toEqual(['xcode-select', 'xcode-select'])
    expect(await installation.install(going)).toMatchObject({ state: 'ready' })
    expect((await programs()).slice(0, 4)).toEqual(['xcode-select', 'xcode-select', 'xcode-select', 'xcrun'])
  })

  it('downloads Apple\'s Metal compiler when Xcode lacks it, and says what to do when it cannot', async () => {
    const downloads = await computer({ metal: 'downloads' })
    expect(await downloads.installation.install(going)).toMatchObject({ state: 'ready' })
    expect(await downloads.programs()).toEqual(['xcode-select', 'xcrun', 'xcodebuild', 'xcrun', 'AutomationTool.dll', 'xcode-select'])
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
    const { installation, data } = await computer({ plugin: { delayMs: 60_000 } }, { buildTimeoutMs: 300 })
    expect(await installation.install(going)).toEqual({ state: 'failed', message: 'Compiling WASD Engine\'s plugin for Unreal Engine took longer than 0 minutes.' })
    expect(await readdir(join(data, 'plugin'))).toEqual([])
  })

  it('deletes its own work, and what is older than a day, but nothing that another Host may use', async () => {
    const { installation, configure, data } = await computer({ plugin: { exitCode: 6, stdout: 'A.cpp:1:2: error: no such thing\n' } })
    const root = join(data, 'plugin')
    const old = ['.build-old', '1-old']
    const others = ['.build-other', '1-other']
    await writeFiles(root, Object.fromEntries([...old, ...others].map(name => [`${name}/WasdEngine.uplugin`, '{}'])))
    const before = new Date(Date.now() - 25 * 60 * 60 * 1000)
    for (const name of old) await utimes(join(root, name), before, before)
    expect(await installation.install(going)).toMatchObject({ state: 'failed' })
    expect((await readdir(root)).sort()).toEqual(others)
    await configure({})
    expect(await installation.install(going)).toMatchObject({ state: 'ready' })
    expect((await readdir(root)).sort()).toEqual([...others, COMPILED])
  })

  it('keeps the compiled plugin while an update changes only its scripts, and compiles it again for other C++ code', async () => {
    const release = async (script: string, code: string): Promise<string> => {
      const folder = join(await scratch(), 'plugin')
      await writeFiles(folder, { 'WasdEngine.uplugin': '{}', 'Content/Python/wasd_human.py': script, 'Source/WasdEngine/Private/A.cpp': code })
      return await materializePayload(pathToFileURL(folder), dirname(folder))
    }
    let source = await release('one = 1', '')
    const { installation } = await computer({}, { source: () => Promise.resolve(source) })
    const compiled = await installation.install(going)
    expect(compiled).toMatchObject({ state: 'ready' })
    source = await release('two = 2', '')
    expect(await installation.view()).toEqual(compiled)
    source = await release('two = 2', 'int Two;')
    expect(await installation.view()).toMatchObject({ state: 'uncompiled' })
  })

  it('marks the plugin as used at each run, which keeps the compilations of other Hosts from deleting it for a day', async () => {
    const { installation } = await computer()
    const folder = dirname((await installation.require(going)).plugin)
    const before = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await utimes(folder, before, before)
    expect(await isUnused(folder)).toBe(true)
    await installation.require(going)
    expect(await isUnused(folder)).toBe(false)
  })

  it('keeps the same plugin that another Host compiled meanwhile and may run', async () => {
    const { installation, data, programs } = await computer({ plugin: { delayMs: 300 } })
    const compiled = installation.install(going)
    await until(async () => (await programs()).includes('AutomationTool.dll'))
    const folder = join(data, 'plugin', COMPILED)
    await writeFiles(folder, { 'WasdEngine.uplugin': '{}', 'Binaries/Mac/UnrealEditor-WasdEngine.dylib': 'the other Host runs it' })
    expect(await compiled).toMatchObject({ state: 'ready' })
    expect((await readdir(folder)).sort()).toEqual(['Binaries', 'WasdEngine.uplugin'])
    expect(await readdir(join(data, 'plugin'))).toEqual([COMPILED])
  })

  it('goes on compiling when a caller stops waiting, and looks again meanwhile', async () => {
    const { installation, engine } = await computer({ plugin: { delayMs: 300 } })
    const controller = new AbortController()
    const waiting = installation.install(controller.signal)
    await until(() => installation.latest().state === 'installing')
    expect(await installation.view()).toEqual({ state: 'installing', phase: 'preparing' })
    // What an export can make depends on the engine alone.
    expect(await installation.engine()).toMatchObject({ root: engine.root })
    controller.abort(new Error('enough'))
    await expect(waiting).rejects.toThrow('enough')
    await until(() => installation.latest().state === 'ready')
  })

  it('watches for an engine that the user wants and installs, and compiles the plugin once it is there', async () => {
    let wanted = true
    const { installation, folder, states } = await computer({}, { wanted: () => wanted })
    await launcher(folder, false)
    expect(await installation.view()).toEqual({ state: 'installing', phase: 'external' })
    // Two looks at once watch once.
    await installation.view()
    await launcher(folder, true)
    await until(() => installation.latest().state === 'ready')
    expect(states).toEqual([
      { state: 'installing', phase: 'external' }, expect.objectContaining({ state: 'uncompiled' }), { state: 'installing', phase: 'preparing' }, expect.objectContaining({ state: 'ready' }),
    ])
    wanted = false
  })

  it.each(['view', 'install'] as const)('compiles the plugin again by itself once the user repaired the engine with which it did not compile, which %s saw', async (look) => {
    let wanted = true
    const { installation, folder, configure } = await computer(
      { plugin: { exitCode: 6, stdout: 'A.cpp:1:2: error: no such thing\n' } }, { wanted: () => wanted, checkIntervalMs: 200 },
    )
    expect(await installation.install(going)).toMatchObject({ state: 'failed' })
    await launcher(folder, false)
    expect(await installation[look](going)).toEqual({ state: 'installing', phase: 'external' })
    await configure({})
    await launcher(folder, true)
    await until(() => installation.latest().state === 'ready')
    wanted = false
  })

  it('shows how a compilation goes while it watches for what came meanwhile', async () => {
    const { installation, configure, states } = await computer({ xcode: '' }, { wanted: () => true, checkIntervalMs: 50 })
    await installation.view()
    await configure({ plugin: { delayMs: 500 } })
    expect(await installation.install(going)).toMatchObject({ state: 'ready' })
    const begun = states.findIndex(({ state }) => state === 'installing')
    expect(states.slice(begun).map(({ state }) => state)).toEqual(['installing', 'ready'])
  })

  it('leaves a compilation that failed while it watched to the next attempt', async () => {
    const wanted = vi.fn(() => true)
    const { installation, configure, programs } = await computer({ xcode: '' }, { wanted, checkIntervalMs: 700 })
    await installation.view()
    const asked = wanted.mock.calls.length
    await configure({ metal: 'missing' })
    const failed = await installation.install(going)
    expect(failed).toMatchObject({ state: 'failed', message: expect.stringContaining('xcodebuild -downloadComponent MetalToolchain') as string })
    // The watch asks once after it ended, for whether to compile the plugin.
    await until(() => wanted.mock.calls.length > asked)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(installation.latest()).toEqual(failed)
    expect((await programs()).filter(program => program === 'xcodebuild')).toHaveLength(1)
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
    const source = await scratch()
    const { installation, engine } = await computer({}, {
      source: () => broken ? Promise.reject(new Error('no space left')) : Promise.resolve(source),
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
    await ending.installation.dispose()
    await ending.configure({})
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(ending.installation.latest()).toEqual({ state: 'missing', needs: 'xcode' })
  })

  it('ends a compilation when the plugin stops, without a new status', async () => {
    const { installation, states, programs } = await computer({ plugin: { delayMs: 60_000 } })
    const waiting = installation.install(going)
    await until(async () => (await programs()).includes('AutomationTool.dll'))
    await installation.dispose()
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
    expect(statusMessage({ state: 'missing', needs: 'agreement' }, '5.9')).toBe('Before WASD Engine installs Unreal Engine, the user accepts Epic\'s license for it in '
      + 'Settings › General, under Game engines. Only the user can accept it. Instead, the user can install Unreal Engine 5.9 from Epic Games with Xcode on a Mac or '
      + 'Visual Studio on Windows, which WASD Engine then uses; engineRoot in the settings of the unreal plugin names an engine that it does not find.')
    expect(statusMessage({ state: 'downloadable' }, '5.9')).toContain('about to download Unreal Engine')
    expect(statusMessage({ state: 'installing', phase: 'downloading', receivedBytes: 1, totalBytes: 2 }, '5.9')).toContain('still downloading Unreal Engine')
    expect(statusMessage({ state: 'installing', phase: 'extracting' }, '5.9')).toContain('still unpacking Unreal Engine')
  })
})

const CURRENT_AGREEMENT = { version: EPIC_TERMS.version, exportNotice: EXPORT_NOTICE, acceptedAt: '2026-12-17T00:00:00.000Z' }

const OWN: OwnBuild = {
  release: '5.9.0-wasd.1', plugins: new Set(['EnhancedInput']), runtimePlugins: new Set(['EnhancedInput']), gamePlugins: new Set(['EnhancedInput']),
  shaderPlugins: [], developerDirs: { Libraries: '/build/Libraries', Source: '/build/Source' },
}

/** An own build that is published, which a download installs, and what it was asked; a read of its manifest waits for `answer`. */
function ownBuild(engine: UnrealEngine, found: OwnBuildFound = { state: 'downloadable' }): OwnBuildSource & {
  found: OwnBuildFound
  failure: Error | undefined
  unread: Error | undefined
  answer: Promise<undefined> | undefined
  reads: number
  readonly installs: string[]
  /** The systems whose add-ons the installed build lacks, and how often a look for them began. */
  missing: () => Promise<GameExportPlatform[]>
  looks: number
  /** The add-on downloads that began, and what ends each. */
  readonly targets: { readonly platform: string; readonly signal: AbortSignal; readonly done: PromiseWithResolvers<OwnTarget> }[]
} {
  const own = {
    targets: [] as ReturnType<typeof ownBuild>['targets'],
    targetUnavailable: (platform: string) => Promise.resolve(platform === 'windows' ? undefined : `No add-on for ${platform}.`),
    missing: () => Promise.resolve([] as GameExportPlatform[]),
    looks: 0,
    missingTargets: () => {
      own.looks += 1
      return own.missing()
    },
    installTarget: (platform: string, signal: AbortSignal) => {
      const done = Promise.withResolvers<OwnTarget>()
      signal.addEventListener('abort', () => { done.reject(signal.reason as Error) }, { once: true })
      own.targets.push({ platform, signal, done })
      return done.promise
    },
    found,
    failure: undefined as Error | undefined,
    unread: undefined as Error | undefined,
    answer: undefined as Promise<undefined> | undefined,
    reads: 0,
    installs: [] as string[],
    find: () => Promise.resolve(own.found),
    readManifest: async () => {
      own.reads += 1
      await own.answer
      if (own.unread !== undefined) throw own.unread
      if (own.found.state === 'downloadable') own.found = { ...own.found, bytes: 4_000_000_000 }
    },
    install: (source: string, progress: Parameters<OwnBuildSource['install']>[1]) => {
      own.installs.push(source)
      progress({ phase: 'downloading', receivedBytes: 0, totalBytes: 100 })
      progress({ phase: 'downloading', receivedBytes: 0, totalBytes: 100 })
      progress({ phase: 'downloading', receivedBytes: 100, totalBytes: 100 })
      progress({ phase: 'extracting' })
      if (own.failure !== undefined) return Promise.reject(own.failure)
      own.found = { state: 'installed', engine: { ...engine, root: '/build', own: OWN }, plugin: '/build/WasdEngine-abc123/WasdEngine.uplugin' }
      return Promise.resolve()
    },
  }
  return own
}

describe('UnrealInstallation with WASD Engine\'s own build', () => {
  it('asks for Epic\'s license with the download\'s size, and downloads the build once the user accepted it', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' }
    const own = ownBuild(engine)
    const { installation, data, states } = await computer({ xcode: '' }, { ownBuild: own })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    await until(() => states.some(status => status.state === 'missing' && 'bytes' in status))
    expect(installation.latest()).toEqual({ state: 'missing', needs: 'agreement', bytes: 4_000_000_000 })
    expect(await installation.install(going)).toEqual({ state: 'missing', needs: 'agreement', bytes: 4_000_000_000 })
    await expect(installation.require(going)).rejects.toThrow('the user accepts Epic\'s license for it in Settings › General')
    expect(own.installs).toEqual([])
    await expect(installation.accept('2026-01-01', EXPORT_NOTICE, going)).rejects.toMatchObject({ code: 'UNREAL_ARGUMENT', message: expect.stringContaining('Read it again.') as string })
    // A window that was open while WASD Engine updated shows an earlier notice, and one of an earlier version names none.
    for (const notice of [undefined, 'unreal-exports-v0']) {
      await expect(installation.accept(EPIC_TERMS.version, notice, going)).rejects.toMatchObject({
        code: 'UNREAL_ARGUMENT', message: 'WASD Engine\'s notice about exported games changed since this page opened. Reload the page and read it again.',
      })
    }
    await expect(access(join(data, 'agreement.json'))).rejects.toThrow('ENOENT')
    expect(own.installs).toEqual([])
    const ready = { state: 'ready', engine: { ...engine, own: OWN }, plugin: '/build/WasdEngine-abc123/WasdEngine.uplugin' }
    expect(await installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).toEqual(ready)
    expect(own.installs).toEqual([SOURCE_DIGITS])
    expect(JSON.parse(await readFile(join(data, 'agreement.json'), 'utf8'))).toEqual({
      ...CURRENT_AGREEMENT, acceptedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u) as string,
    })
    // One status per percent and phase.
    expect(states.filter(({ state }) => state === 'installing')).toEqual([
      { state: 'installing', phase: 'downloading' },
      { state: 'installing', phase: 'downloading', receivedBytes: 0, totalBytes: 100 },
      { state: 'installing', phase: 'downloading', receivedBytes: 100, totalBytes: 100 },
      { state: 'installing', phase: 'extracting' },
    ])
    expect(await installation.require(going)).toEqual(ready)
  })

  it('shows no size while the manifest cannot be read, and reads it again at a later view until a read succeeds', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' }
    const own = ownBuild(engine)
    own.unread = new Error('The network is gone.')
    const answer = Promise.withResolvers<undefined>()
    own.answer = answer.promise
    const { installation } = await computer({ xcode: '' }, { ownBuild: own })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    // One read runs at a time.
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    expect(own.reads).toBe(1)
    answer.resolve(undefined)
    await until(async () => {
      expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
      return own.reads > 1
    })
    own.unread = undefined
    const sized = { state: 'missing', needs: 'agreement', bytes: 4_000_000_000 }
    await until(async () => JSON.stringify(await installation.view()) === JSON.stringify(sized))
    const { reads } = own
    expect(await installation.view()).toEqual(sized)
    expect(own.reads).toBe(reads)
  })

  it('keeps a watcher that fails at the download\'s size from failing anything else', async () => {
    const folder = await scratch()
    const own = ownBuild({ platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' })
    const { installation } = await computer({ xcode: '' }, { ownBuild: own })
    let told = false
    installation.watch(() => {
      if (!('bytes' in installation.latest())) return
      told = true
      throw new Error('The watcher broke.')
    })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    await until(() => told)
    // An unhandled rejection would fail the spec.
    await delay(20)
  })

  it('reads the manifest again only once checkIntervalMs passed after a read failed', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' }
    const own = ownBuild(engine)
    own.unread = new Error('The network is gone.')
    const { installation } = await computer({ xcode: '' }, { ownBuild: own, checkIntervalMs: 60_000 })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    // The read failed meanwhile.
    await delay(20)
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    expect(own.reads).toBe(1)
  })

  it('downloads the build only once the user accepted Epic\'s license in this run, not for a record alone, which an agent could write', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' }
    const own = ownBuild(engine)
    const { installation, data } = await computer({ xcode: '' }, { ownBuild: own })
    await writeFiles(data, { 'agreement.json': JSON.stringify(CURRENT_AGREEMENT) })
    expect(await installation.view()).toMatchObject({ state: 'missing', needs: 'agreement' })
    await expect(installation.require(going)).rejects.toThrow('Only the user can accept it.')
    expect(own.installs).toEqual([])
    expect(await installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).toMatchObject({ state: 'ready' })
    expect(own.installs).toEqual([SOURCE_DIGITS])
  })

  it('keeps the download blocked when it cannot record the user’s acceptance', async () => {
    const folder = await scratch()
    const own = ownBuild({ platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' })
    const { installation, data } = await computer({ xcode: '' }, { ownBuild: own })
    await writeFiles(data, { 'agreement.json/blocked': '' })
    await expect(installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).rejects.toThrow()
    await expect(installation.require(going)).rejects.toThrow('Only the user can accept it.')
    expect(own.installs).toEqual([])
  })

  it('asks again on an installed build and before a plugin update when the export notice is missing or outdated', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' }
    const installed = { state: 'installed', engine: { ...engine, own: OWN }, plugin: '/build/WasdEngine-abc123/WasdEngine.uplugin' } as const
    const own = ownBuild(engine, installed)
    const { installation, data } = await computer({ xcode: '' }, { ownBuild: own })
    for (const older of [
      { version: EPIC_TERMS.version, acceptedAt: CURRENT_AGREEMENT.acceptedAt },
      { ...CURRENT_AGREEMENT, exportNotice: 'unreal-exports-v0' },
      { ...CURRENT_AGREEMENT, acceptedAt: 'invalid' },
    ]) {
      await writeFiles(data, { 'agreement.json': JSON.stringify(older) })
      own.found = installed
      expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement', installed: true })
      await expect(installation.require(going)).rejects.toThrow('Only the user can accept it.')
      own.found = { state: 'downloadable', pluginOnly: true }
      await expect(installation.require(going)).rejects.toThrow('Only the user can accept it.')
    }
    expect(own.installs).toEqual([])
    expect(await installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).toMatchObject({ state: 'ready' })
    expect(own.installs).toEqual([SOURCE_DIGITS])
  })

  it('downloads the plugin of a newer WASD Engine for the build that is there once the user accepted Epic\'s license in an earlier run', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' }
    const own = ownBuild(engine, { state: 'downloadable', pluginOnly: true })
    const permitted: boolean[] = []
    const install = own.install
    own.install = async (source, progress, signal, build) => { permitted.push(build ?? true); await install(source, progress, signal) }
    const { installation, data } = await computer({ xcode: '' }, { ownBuild: own })
    expect(await installation.view()).toMatchObject({ state: 'missing', needs: 'agreement', installed: true })
    await writeFiles(data, { 'agreement.json': JSON.stringify(CURRENT_AGREEMENT) })
    expect(await installation.require(going)).toMatchObject({ plugin: '/build/WasdEngine-abc123/WasdEngine.uplugin' })
    expect(permitted).toEqual([false])
  })

  it('marks the build that it runs as used, which keeps another copy of the app from deleting it for a day', async () => {
    const folder = await scratch()
    const root = join(folder, 'engine', '5.9.0-wasd.1')
    await writeFiles(root, { 'WasdEngine-abc123/WasdEngine.uplugin': '{}' })
    const before = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await utimes(root, before, before)
    const engine = { platform: fakePlatform('mac', folder), root, version: '5.9.0', build: '61469031', own: OWN }
    const installed = { state: 'installed', engine, plugin: join(root, 'WasdEngine-abc123', 'WasdEngine.uplugin') } as const
    const { installation, data } = await computer({ xcode: '' }, { ownBuild: ownBuild(engine, installed) })
    await writeFiles(data, { 'agreement.json': JSON.stringify(CURRENT_AGREEMENT) })
    await installation.require(going)
    expect(await isUnused(root)).toBe(false)
  })

  it.each([false, true])('sees the acceptance of Epic\'s license that another Host recorded, by itself where the user wants Unreal: %s', async (wanted) => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' }
    const installed = { state: 'installed', engine: { ...engine, own: OWN }, plugin: '/build/WasdEngine-abc123/WasdEngine.uplugin' } as const
    const { installation, data } = await computer({ xcode: '' }, { ownBuild: ownBuild(engine, installed), wanted: () => wanted })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement', installed: true })
    await writeFiles(data, { 'agreement.json': JSON.stringify(CURRENT_AGREEMENT) })
    const ready = { state: 'ready', engine: installed.engine, plugin: installed.plugin }
    if (wanted) await until(() => installation.latest().state === 'ready')
    else expect(await installation.view()).toEqual(ready)
    expect(installation.latest()).toEqual(ready)
  })

  it('checks for an external engine and compilers when no managed build is installed or published', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' }
    const own = ownBuild(engine, { state: 'unavailable' })
    const { installation } = await computer({ xcode: '' }, { ownBuild: own })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'xcode' })
    const external = await computer({}, { ownBuild: own })
    expect(await external.installation.view()).toEqual({ state: 'uncompiled', engine: external.engine })
    expect(own.reads).toBe(0)
  })

  it('reports a failed download until the next attempt', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' }
    const own = ownBuild(engine)
    own.failure = new Error('The network is gone.')
    const { installation } = await computer({ xcode: '' }, { ownBuild: own })
    expect(await installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).toEqual({ state: 'failed', message: 'The network is gone.' })
    expect(await installation.view()).toEqual({ state: 'failed', message: 'The network is gone.' })
    own.failure = undefined
    expect(await installation.install(going)).toMatchObject({ state: 'ready' })
  })

  it('downloads a build whose server has a wrong file again only when the user asks, and says so to agents', async () => {
    const folder = await scratch()
    const own = ownBuild({ platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' })
    own.failure = new WrongBuildError('Unreal Engine has 5 bytes instead of 8.')
    const { installation } = await computer({ xcode: '' }, { ownBuild: own })
    const failed = { state: 'failed', message: own.failure.message, wrongFile: true }
    expect(await installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).toEqual(failed)
    expect(await installation.view()).toEqual(failed)
    await expect(installation.require(going)).rejects.toThrow(own.failure.message)
    expect(await installation.install(going)).toEqual(failed)
    expect(own.installs).toHaveLength(1)
    expect(await installation.install(going, true)).toEqual(failed)
    expect(own.installs).toHaveLength(2)
    own.failure = undefined
    expect(await installation.install(going, true)).toMatchObject({ state: 'ready' })
  })

  it('uses an engine from Epic Games until the own build is installed, and offers the build beside it', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    const { installation, engine, data, states } = await computer({}, { ownBuild: own })
    expect(await installation.view()).toEqual({ state: 'uncompiled', engine, ownBuild: { state: 'missing', needs: 'agreement' } })
    const plugin = join(data, 'plugin', COMPILED, 'WasdEngine.uplugin')
    await until(() => installation.latest().ownBuild?.state === 'missing' && 'bytes' in installation.latest().ownBuild!)
    const ownBuildStatus = { state: 'missing', needs: 'agreement', bytes: 4_000_000_000 }
    expect(await installation.require(going)).toEqual({ state: 'ready', engine, plugin, ownBuild: ownBuildStatus })
    expect(states.at(-2)).toEqual({ state: 'installing', phase: 'preparing', ownBuild: ownBuildStatus })
    expect(own.installs).toEqual([])
  })

  it('uses an engine from Epic Games also where it cannot read the own build\'s manifest or look for the build, and where none is made for this computer', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    own.unread = new Error('The network is gone.')
    const { installation, engine } = await computer({}, { ownBuild: own })
    expect(await installation.require(going)).toMatchObject({ engine, ownBuild: { state: 'missing', needs: 'agreement' } })
    const { find } = own
    own.find = () => Promise.reject(new Error('EACCES'))
    expect(await installation.require(going)).toMatchObject({ engine, ownBuild: { state: 'failed', message: 'WASD Engine could not look for Unreal Engine: EACCES' } })
    own.find = find
    // The manifest tells that only once a read of it ended.
    own.readManifest = () => {
      own.found = { state: 'unavailable' }
      return Promise.reject(new Error('It is not made for this computer yet.'))
    }
    await until(async () => (await installation.view()).ownBuild === undefined)
    expect(await installation.require(going)).toEqual({ state: 'ready', engine, plugin: expect.any(String) as string })
  })

  it('stops asking for Epic\'s license by itself once the manifest lists no build for this computer', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    own.readManifest = () => {
      own.found = { state: 'unavailable' }
      return Promise.reject(new Error('It is not made for this computer yet.'))
    }
    const { installation } = await computer({ xcode: '' }, { ownBuild: own })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    await until(() => installation.latest().state === 'missing' && !('bytes' in installation.latest()))
    await until(() => JSON.stringify(installation.latest()) === JSON.stringify({ state: 'missing', needs: 'xcode' }))
  })

  it('goes on with the engine from Epic Games while the own build downloads, which then takes its place', async () => {
    const folder = await scratch()
    const own = ownBuild({ platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' })
    const { install } = own
    const downloaded = Promise.withResolvers<undefined>()
    own.install = async (source, progress, signal, build) => {
      progress({ phase: 'downloading', receivedBytes: 1, totalBytes: 100 })
      await downloaded.promise
      await install(source, progress, signal, build)
    }
    const { installation, engine } = await computer({}, { ownBuild: own })
    await installation.require(going)
    const accepted = installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)
    const progress = { state: 'installing', phase: 'downloading', receivedBytes: 1, totalBytes: 100 }
    await until(() => JSON.stringify(installation.latest().ownBuild) === JSON.stringify(progress))
    // Neither a tool call nor a look for the engine waits for the download, and none starts another one.
    expect(await installation.require(going)).toMatchObject({ state: 'ready', engine, ownBuild: progress })
    expect(await installation.view()).toMatchObject({ state: 'ready', engine, ownBuild: progress })
    expect(await installation.engine()).toEqual(engine)
    downloaded.resolve(undefined)
    const ready = { state: 'ready', engine: { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031', own: OWN }, plugin: '/build/WasdEngine-abc123/WasdEngine.uplugin' }
    expect(JSON.stringify(await accepted)).toBe(JSON.stringify(ready))
    expect((await installation.require(going)).engine.own).toEqual(OWN)
    expect(await installation.engine()).toEqual(ready.engine)
    expect(own.installs).toEqual([SOURCE_DIGITS])
  })

  it('keeps the engine from Epic Games after a failed download, which only the user starts again', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    own.failure = new Error('The network is gone.')
    const { installation, engine } = await computer({}, { ownBuild: own })
    await installation.require(going)
    const kept = { state: 'ready', engine, ownBuild: { state: 'failed', message: 'The network is gone.' } }
    expect(await installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).toMatchObject(kept)
    expect(await installation.require(going)).toMatchObject(kept)
    expect(await installation.view()).toMatchObject(kept)
    own.failure = undefined
    // What the user asks of the engine from Epic Games, such as to pick it for a project, starts no other download.
    expect(await installation.install(going, true)).toMatchObject(kept)
    expect(own.installs).toHaveLength(1)
    expect(await installation.installOwnBuild(going)).toMatchObject({ state: 'ready', engine: { own: OWN } })
    expect(own.installs).toHaveLength(2)
  })

  it('installs nothing of an own build whose license the user has yet to accept, or that is not published', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    const asked = await computer({}, { ownBuild: own })
    expect(await asked.installation.installOwnBuild(going)).toEqual({ state: 'uncompiled', engine: asked.engine, ownBuild: { state: 'missing', needs: 'agreement' } })
    expect(own.installs).toEqual([])
    const { installation, engine } = await computer()
    expect(await installation.installOwnBuild(going)).toEqual({ state: 'uncompiled', engine })
  })

  it('uses an engine from Epic Games that the user installs after the own build\'s download failed', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    own.failure = new Error('The network is gone.')
    const { installation, configure, engine } = await computer({ xcode: '' }, { ownBuild: own })
    expect(await installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).toEqual({ state: 'failed', message: 'The network is gone.' })
    await configure({})
    expect(await installation.require(going)).toMatchObject({ engine, ownBuild: { state: 'failed', message: 'The network is gone.' } })
    expect(own.installs).toHaveLength(1)
  })

  it('compiles the plugin for an engine that the user installs from Epic Games while it asks for the license of the own build', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    const { installation, configure, engine } = await computer({ xcode: '' }, { ownBuild: own, wanted: () => true })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement' })
    await configure({})
    await until(() => installation.latest().state === 'ready')
    expect(installation.latest()).toMatchObject({ engine, ownBuild: { state: 'missing', needs: 'agreement' } })
    expect(own.installs).toEqual([])
  })

  it.each(['installing', 'failed'] as const)('compiles the plugin by itself for an engine from Epic Games that comes while the own build is %s', async (state) => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    const { install } = own
    const downloaded = Promise.withResolvers<undefined>()
    if (state === 'failed') own.failure = new Error('The network is gone.')
    else own.install = async (...args) => {
      await downloaded.promise
      await install(...args)
    }
    const { installation, configure, engine } = await computer({ xcode: '' }, { ownBuild: own, wanted: () => true })
    const accepted = installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)
    await until(() => installation.latest().state === state)
    await configure({})
    await until(() => installation.latest().state === 'ready')
    expect(installation.latest()).toMatchObject({ engine, ownBuild: { state } })
    expect(own.installs).toHaveLength(state === 'failed' ? 1 : 0)
    downloaded.resolve(undefined)
    if (state === 'installing') expect(await accepted).toMatchObject({ state: 'ready', engine: { own: OWN } })
  })

  it('shows that Epic\'s launcher updates the engine that ran games, beside the offer of the own build until the user accepted that', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    const { installation, engine, folder } = await computer({}, { ownBuild: own, wanted: () => true })
    await installation.require(going)
    await until(async () => (await installation.view()).ownBuild?.state === 'missing' && own.reads === 1)
    const offer = { state: 'missing', needs: 'agreement', bytes: 4_000_000_000 }
    await launcher(folder, false)
    expect(await installation.view()).toEqual({ state: 'installing', phase: 'external', ownBuild: offer })
    await launcher(folder, true)
    await until(() => installation.latest().state === 'ready')
    expect(installation.latest()).toMatchObject({ engine, ownBuild: offer })
    await launcher(folder, false)
    const { install } = own
    const downloaded = Promise.withResolvers<undefined>()
    own.install = async (...args) => {
      await downloaded.promise
      await install(...args)
    }
    const accepted = installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)
    await until(() => installation.latest().state === 'installing' && installation.latest().ownBuild === undefined)
    expect(installation.latest()).toEqual({ state: 'installing', phase: 'downloading' })
    downloaded.resolve(undefined)
    expect(await accepted).toMatchObject({ state: 'ready', engine: { own: OWN } })
  })

  it('runs the own build that another Host installed, while its own download of that goes on and once it failed', async () => {
    const engine = { platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031', own: OWN }
    const plugin = '/build/WasdEngine-abc123/WasdEngine.uplugin'
    const own = ownBuild(engine)
    const downloaded = Promise.withResolvers<undefined>()
    own.install = async () => { await downloaded.promise }
    const { installation } = await computer({}, { ownBuild: own })
    const accepted = installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)
    await until(() => installation.latest().ownBuild?.state === 'installing')
    own.found = { state: 'installed', engine, plugin }
    expect(await installation.require(going)).toEqual({ state: 'ready', engine, plugin })
    downloaded.reject(new Error('The network is gone.'))
    expect(await accepted).toEqual({ state: 'ready', engine, plugin })
    expect(await installation.view()).toEqual({ state: 'ready', engine, plugin })
  })

  it('waits for the own build where the plugin does not compile for the engine from Epic Games, and says why both fail', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    const { installation, programs } = await computer({ plugin: { exitCode: 6, stdout: 'A.cpp:1:2: error: no such thing\n' } }, { ownBuild: own })
    const message = 'WASD Engine\'s plugin for Unreal Engine 5.9.0 did not compile:\nA.cpp:1:2: error: no such thing'
    expect(await installation.install(going)).toEqual({ state: 'failed', message, ownBuild: { state: 'missing', needs: 'agreement' } })
    const { install } = own
    const downloaded = Promise.withResolvers<undefined>()
    own.install = async (...args) => {
      await downloaded.promise
      await install(...args)
    }
    own.failure = new Error('The network is gone.')
    const accepted = installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)
    await until(() => installation.latest().state === 'installing')
    expect(installation.latest()).toEqual({ state: 'installing', phase: 'downloading' })
    const refused = expect(installation.require(going)).rejects.toThrow(message)
    // The call first tries to compile the plugin again, and then waits for the download.
    await until(async () => (await programs()).filter(program => program === 'AutomationTool.dll').length === 2)
    await until(() => installation.latest().state === 'installing' && installation.latest().ownBuild === undefined)
    downloaded.resolve(undefined)
    await refused
    expect(await accepted).toEqual({ state: 'failed', message, ownBuild: { state: 'failed', message: 'The network is gone.' } })
    own.failure = undefined
    expect((await installation.require(going)).engine.own).toEqual(OWN)
    expect(own.installs).toHaveLength(2)
  })

  it('waits for the plugin of a newer WASD Engine for the accepted build, also beside an engine from Epic Games', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' }, { state: 'downloadable', pluginOnly: true })
    own.failure = new Error('The network is gone.')
    const { installation, data, programs } = await computer({}, { ownBuild: own })
    await writeFiles(data, { 'agreement.json': JSON.stringify(CURRENT_AGREEMENT) })
    await expect(installation.require(going)).rejects.toMatchObject({
      message: 'The network is gone. WASD Engine\'s build of Unreal Engine runs no games until this download of its plugin succeeds. Until then, engineRoot in the '
        + 'settings of the unreal plugin can name an engine from Epic Games.',
    })
    own.failure = undefined
    expect((await installation.require(going)).engine.own).toEqual(OWN)
    expect(own.installs).toHaveLength(2)
    expect(await programs()).toEqual([])
  })

  it('uses the build that is there at once when the user accepts Epic\'s license beside an engine from Epic Games', async () => {
    const engine = { platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031', own: OWN }
    const own = ownBuild(engine, { state: 'installed', engine, plugin: '/build/WasdEngine-abc123/WasdEngine.uplugin' })
    const { installation, engine: external } = await computer({}, { ownBuild: own })
    expect(await installation.view()).toMatchObject({ state: 'uncompiled', engine: external, ownBuild: { state: 'missing', needs: 'agreement', installed: true } })
    expect(await installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).toMatchObject({ state: 'ready', engine: { own: OWN } })
    expect(own.installs).toEqual([])
  })

  it('keeps what a later look found when an earlier one ends after it', async () => {
    const engine = { platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031', own: OWN }
    const own = ownBuild(engine)
    const { installation, data } = await computer({ xcode: '' }, { ownBuild: own })
    await writeFiles(data, { 'agreement.json': JSON.stringify(CURRENT_AGREEMENT) })
    const { find } = own
    const slow = Promise.withResolvers<OwnBuildFound>()
    own.find = () => slow.promise
    const earlier = installation.view()
    own.find = find
    own.found = { state: 'installed', engine, plugin: '/build/WasdEngine-abc123/WasdEngine.uplugin' }
    expect(await installation.view()).toMatchObject({ state: 'ready' })
    slow.resolve({ state: 'downloadable' })
    expect(await earlier).toMatchObject({ state: 'ready' })
  })

  it('keeps a watcher that fails as a download ends from failing the download', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    const { installation } = await computer({ xcode: '' }, { ownBuild: own })
    installation.watch(() => { if (installation.latest().state === 'ready') throw new Error('The watcher broke.') })
    expect(await installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).toMatchObject({ state: 'ready' })
    // An unhandled rejection would fail the spec.
    await delay(20)
  })

  it('asks again once Epic\'s license changed, and reports a build that is not complete', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031' }
    const own = ownBuild(engine, { state: 'installed', engine: { ...engine, own: OWN }, plugin: '/build/WasdEngine-abc123/WasdEngine.uplugin' })
    const { installation, data } = await computer({ xcode: '' }, { ownBuild: own })
    await writeFiles(data, { 'agreement.json': JSON.stringify({ ...CURRENT_AGREEMENT, version: '2026-01-01' }) })
    expect(await installation.view()).toEqual({ state: 'missing', needs: 'agreement', installed: true })
    own.found = { state: 'failed', message: 'No plugin.' }
    expect(await installation.view()).toEqual({ state: 'failed', message: 'No plugin.' })
  })

  it('reuses the accepted managed build when Epic and Xcode are installed, even with a compiled external plugin', async () => {
    const folder = await scratch()
    const root = join(folder, 'managed')
    const engine = { platform: fakePlatform('mac', folder), root, version: '5.9.0', build: '61469031', own: OWN }
    const plugin = join(root, 'WasdEngine-abc123', 'WasdEngine.uplugin')
    const own = ownBuild(engine, { state: 'installed', engine, plugin })
    const { installation, data, programs } = await computer({}, { ownBuild: own })
    await writeFiles(root, { 'WasdEngine-abc123/WasdEngine.uplugin': '{}' })
    await writeFiles(data, {
      'agreement.json': JSON.stringify(CURRENT_AGREEMENT),
      [`plugin/${COMPILED}/WasdEngine.uplugin`]: '{}',
    })
    expect(await installation.view()).toEqual({ state: 'ready', engine, plugin })
    expect(await installation.require(going)).toEqual({ state: 'ready', engine, plugin })
    expect(own.installs).toEqual([])
    expect(await programs()).toEqual([])
  })

  it('downloads an add-on once for all who ask for it, also when one of them stops waiting, and again after a failure', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    const { installation } = await computer({}, { ownBuild: own })
    const target: OwnTarget = { id: '0011223344556677', gamePlugins: new Set(), shaderPlugins: [], files: [] }
    const impatient = new AbortController()
    const stopped = installation.requireTarget('windows', impatient.signal)
    const waits = installation.requireTarget('windows', going)
    impatient.abort(new Error('The user pressed Stop.'))
    await expect(stopped).rejects.toThrow('The user pressed Stop.')
    expect(own.targets).toHaveLength(1)
    own.targets[0]!.done.resolve(target)
    expect(await waits).toBe(target)
    const failed = installation.requireTarget('windows', going)
    own.targets[1]!.done.reject(new Error('The network is gone.'))
    await expect(failed).rejects.toThrow('The network is gone.')
    const again = installation.requireTarget('windows', going)
    own.targets[2]!.done.resolve(target)
    expect(await again).toBe(target)
    expect(await installation.targetUnavailable('windows', going)).toBeUndefined()
    expect(await installation.targetUnavailable('web', going)).toBe('No add-on for web.')
  })

  it('downloads the add-ons that an installed build lacks, once in a run and only for a user who builds games with Unreal', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031', own: OWN }
    const own = ownBuild(engine, { state: 'installed', engine, plugin: '/build/WasdEngine-abc123/WasdEngine.uplugin' })
    own.missing = () => Promise.resolve(['windows', 'web'])
    let wanted = false
    // The spec looks by itself, not the watch for the user, whose looks would race with its own.
    const { installation, data } = await computer({ xcode: '' }, { ownBuild: own, wanted: () => wanted, checkIntervalMs: 60_000 })
    wanted = true
    // Nothing downloads before the user accepted Epic's license.
    expect(await installation.view()).toMatchObject({ state: 'missing', needs: 'agreement' })
    await writeFiles(data, { 'agreement.json': JSON.stringify(CURRENT_AGREEMENT) })
    wanted = false
    expect(await installation.view()).toMatchObject({ state: 'ready' })
    expect(own.looks).toBe(0)
    wanted = true
    // The build is ready meanwhile, and an export that needs one of them joins its download.
    expect(await installation.view()).toMatchObject({ state: 'ready' })
    await until(() => own.targets.length === 2)
    expect(own.targets.map(({ platform }) => platform)).toEqual(['windows', 'web'])
    const target: OwnTarget = { id: '0011223344556677', gamePlugins: new Set(), shaderPlugins: [], files: [] }
    const exporting = installation.requireTarget('web', going)
    own.targets[0]!.done.reject(new Error('The network is gone.'))
    own.targets[1]!.done.resolve(target)
    expect(await exporting).toBe(target)
    expect(await installation.install(going)).toMatchObject({ state: 'ready' })
    expect([own.looks, own.targets.length]).toEqual([1, 2])
  })

  it('stays ready when it cannot look for add-ons', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: '/build', version: '5.9.0', build: '61469031', own: OWN }
    const own = ownBuild(engine, { state: 'installed', engine, plugin: '/build/WasdEngine-abc123/WasdEngine.uplugin' })
    own.missing = () => Promise.reject(new Error('The disk is gone.'))
    const { installation, data } = await computer({ xcode: '' }, { ownBuild: own, wanted: () => true })
    await writeFiles(data, { 'agreement.json': JSON.stringify(CURRENT_AGREEMENT) })
    expect(await installation.install(going)).toMatchObject({ state: 'ready' })
    await installation.dispose()
    expect(installation.latest()).toMatchObject({ state: 'ready' })
  })

  it('ends the download of an add-on with the plugin', async () => {
    const own = ownBuild({ platform: fakePlatform('mac', '/'), root: '/build', version: '5.9.0', build: '61469031' })
    const { installation } = await computer({}, { ownBuild: own })
    const refused = expect(installation.requireTarget('windows', going)).rejects.toThrow('The Unreal plugin stopped.')
    await installation.dispose()
    await refused
    expect(own.targets[0]!.signal.aborted).toBe(true)
  })

  it('uses only an explicitly configured engine folder even with a managed download available', async () => {
    const folder = await scratch()
    const { engine } = await installFakeUnreal(folder)
    const own = ownBuild(engine)
    const configuredEngine = await computer({}, { ownBuild: own, search: { version: '5.9', root: engine.root } })
    expect(await configuredEngine.installation.view()).toMatchObject({ state: 'uncompiled', engine: { root: engine.root } })
    expect(own.reads).toBe(0)
    expect(own.installs).toEqual([])
    const configured = await computer({ xcode: '' }, { ownBuild: ownBuild(engine), search: { version: '5.9', root: '/elsewhere' } })
    expect(await configured.installation.view()).toEqual({ state: 'missing', needs: 'engine' })
    await expect(configured.installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).resolves.toEqual({ state: 'missing', needs: 'engine' })
    const none = await computer({ xcode: '' })
    await expect(none.installation.accept(EPIC_TERMS.version, EXPORT_NOTICE, going)).rejects.toMatchObject({ code: 'UNREAL_UNAVAILABLE' })
  })
})
