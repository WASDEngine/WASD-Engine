/**
 * WASD Engine's own build of Unreal Engine: what a look finds, and how an installation downloads, checks, unpacks,
 * continues, and cleans up, or refuses before it changes anything.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, readdir, readFile, statfs, utimes, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  OwnBuildInstaller, pluginSourceDigits, runEngineName, systemFreeBytes, systemTar, WrongBuildError,
  type OwnBuildOptions, type OwnBuildProgress,
} from '../src/own-build.ts'
import { CREATOR_FILES, CREATOR_PLUGINS, OPTIONAL } from './creator-files.ts'
import { fakeEngine, fakePlatform } from './fake-build.ts'
import { fakeCommands } from './fake-unreal.ts'
import { going, scratch, writeFiles } from './scratch.ts'
import { MAC_TARGET, MANIFEST, network, PARTS, plugin, published, RUNTIME, sha256, SOURCE, TARGET, targetArchives, unpack, VERSION, type TestTarget } from './test-release.ts'

const OTHER = 'fedcba9876543210'
const THIRD = '00112233aabbccdd'

async function installer(files: ReadonlyMap<string, string>, options: Partial<OwnBuildOptions> = {}): Promise<{
  readonly own: OwnBuildInstaller
  readonly root: string
  readonly folder: string
  readonly asked: string[]
}> {
  const folder = await scratch()
  const download = network(files)
  const root = join(folder, 'engine')
  const own = new OwnBuildInstaller({
    platform: fakePlatform('mac'), version: VERSION, manifestUrl: MANIFEST, manifestSha256: '', root, local: undefined, download, unpack,
    freeBytes: () => Promise.resolve(1e12), ...options,
  })
  return { own, root, folder, asked: download.asked }
}

describe('WASD Engine\'s own build of Unreal Engine', () => {
  it('finds only a build that is there while the settings turn downloads off', async () => {
    const { own, folder, root, asked } = await installer(published(), { manifestUrl: '' })
    expect(await own.find(SOURCE)).toEqual({ state: 'off' })
    const build = join(root, VERSION)
    await writeFiles(build, { ...CREATOR_FILES, 'runtime.json': JSON.stringify(RUNTIME), [`WasdEngine-${SOURCE}/WasdEngine.uplugin`]: '{}' })
    expect(await own.find(SOURCE)).toMatchObject({ state: 'installed', plugin: join(build, `WasdEngine-${SOURCE}`, 'WasdEngine.uplugin') })
    // Another version of WASD Engine has another plugin, which only a download would bring.
    expect(await own.find(OTHER)).toEqual({ state: 'off' })
    expect(asked).toEqual([])
    expect(await readdir(folder)).toEqual(['engine'])
  })

  it('finds the build of a source checkout, with the plugin of this source, before it downloads one', async () => {
    const folder = await scratch()
    await writeFiles(folder, { ...CREATOR_FILES, 'runtime.json': JSON.stringify(RUNTIME), [`WasdEngine-${SOURCE}/WasdEngine.uplugin`]: '{}' })
    const { own, asked } = await installer(published(), { local: folder })
    const found = await own.find(SOURCE)
    expect(found).toMatchObject({ state: 'installed', plugin: join(folder, `WasdEngine-${SOURCE}`, 'WasdEngine.uplugin') })
    if (found.state !== 'installed') throw new Error('not installed')
    expect(found.engine).toMatchObject({ root: folder, version: '5.9.0', build: '61469031' })
    expect(found.engine.own).toMatchObject({
      release: VERSION, shaderPlugins: [],
      developerDirs: { Libraries: join(folder, 'XcodeStandIn', 'Libraries.app', 'Contents', 'Developer'), Source: join(folder, 'XcodeStandIn', 'Source.app', 'Contents', 'Developer') },
    })
    expect([...found.engine.own.runtimePlugins]).toEqual(['DataRegistry', 'EnhancedInput', ...CREATOR_PLUGINS])
    expect(await own.find(OTHER)).toEqual({
      state: 'failed',
      message: `The Unreal Engine build in ${folder} holds no WASD Engine plugin compiled from this source. Run wasdengine/unreal/build.sh --out <folder> --plugin-only --install packages/gamedev/unreal/runtime.`,
    })
    expect(asked).toEqual([])
  })

  it('refuses a folder whose build is not one for this computer', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'runtime.json': JSON.stringify({ ...RUNTIME, platform: 'win32', arch: 'x64' }) })
    const { own } = await installer(published(), { local: folder })
    await expect(own.find(SOURCE)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE',
      message: `${join(folder, 'runtime.json')} does not describe a build of Unreal Engine for this computer. Delete ${folder}, and WASD Engine installs the build again.`,
    })
  })

  it('downloads, checks, and unpacks the build and its plugin, then deletes the older build and the downloads', async () => {
    const { own, root, asked } = await installer(published())
    await writeFiles(root, {
      '5.9.0-wasd.0/runtime.json': '{}', '5.8.0-wasd.3/runtime.json': '{}', '5.9.0-wasd.3/runtime.json': '{}', '.part-left': 'left',
    })
    // Another copy of the app used one older build within a day.
    const before = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await utimes(join(root, '5.9.0-wasd.0'), before, before)
    expect(await own.find(SOURCE)).toEqual({ state: 'downloadable' })
    await own.readManifest(going)
    const total = PARTS.reduce((sum, part) => sum + Buffer.byteLength(part), 0) + Buffer.byteLength(plugin(SOURCE))
    expect(await own.find(SOURCE)).toEqual({ state: 'downloadable', bytes: total })
    const progress: OwnBuildProgress[] = []
    await own.install(SOURCE, step => progress.push(step), going)
    expect(progress[0]).toEqual({ phase: 'downloading', receivedBytes: 0, totalBytes: total })
    expect(progress.at(-2)).toEqual({ phase: 'downloading', receivedBytes: total, totalBytes: total })
    expect(progress.at(-1)).toEqual({ phase: 'extracting' })
    expect(await own.find(SOURCE)).toMatchObject({ state: 'installed', plugin: join(root, VERSION, `WasdEngine-${SOURCE}`, 'WasdEngine.uplugin') })
    // A newer build stays for another copy of the app that uses it, and so does an older one that a copy used within a day.
    expect(await readdir(root)).toEqual(['5.8.0-wasd.3', VERSION, '5.9.0-wasd.3'])
    expect(asked.filter(url => url === MANIFEST)).toHaveLength(1)
  })

  it.each([
    ['a game without RigLogic', { runtime: { ...RUNTIME, gamePlugins: ['MetaHumanCharacter', 'MetaHumanSDK'] } }],
    ['another engine build', { runtime: { ...RUNTIME, build: 'old' } }],
    ['no Creator', { creatorFiles: {} }],
    ['missing Creator SDK dependency', { creatorFiles: { ...CREATOR_FILES, 'Engine/Binaries/ThirdParty/EOSSDK/Mac/libEOSSDK-Mac-Shipping.dylib': '' } }],
    ['an empty preset', { creatorFiles: { ...CREATOR_FILES, [`${OPTIONAL}/Presets/Ada.uasset`]: '' } }],
    ['a truncated texture model', { creatorFiles: { ...CREATOR_FILES, [`${OPTIONAL}/TextureSynthesis/TS/compressed.ar`]: 'cut' } }],
  ] as const)('keeps the previous release when the archive contains %s', async (_problem, options) => {
    const { own, root } = await installer(published(options))
    const previous = '5.9.0-wasd.1'
    await writeFiles(root, { [`${previous}/runtime.json`]: '{}' })
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toBeInstanceOf(WrongBuildError)
    expect((await readdir(root)).filter(name => !name.startsWith('.part-'))).toEqual([previous])
  })

  it.each([
    'Engine/Binaries/Win64/UnrealGame-Win64-Shipping.exe',
    'Engine/Binaries/Win64/UnrealEditor-Cmd.exe',
    'Engine/Binaries/Win64/EOSSDK-Win64-Shipping.dll',
    'Engine/Plugins/MetaHuman/MetaHumanCharacter/Binaries/Win64/UnrealEditor-MetaHumanCharacterEditor.dll',
    'Binaries/Win64/UnrealEditor-WasdEngineStart.dll',
    'Binaries/Win64/UnrealEditor-WasdMetaHumanSignIn.dll',
  ])('keeps the previous Windows build if unpacking leaves an empty %s', async (file) => {
    const { own, root } = await installer(published({ windows: true }), {
      platform: fakePlatform('windows'),
      unpack: async (path, folder) => {
        await unpack(path, folder)
        if (Object.hasOwn(JSON.parse(await readFile(path, 'utf8')) as object, file)) await writeFile(join(folder, file), '')
      },
    })
    await writeFiles(root, { '5.9.0-wasd.1/runtime.json': '{}' })
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toBeInstanceOf(WrongBuildError)
    expect((await readdir(root)).filter(name => !name.startsWith('.part-'))).toEqual(['5.9.0-wasd.1'])
  })

  it('checks the installed Windows build before replacing only the plugin', async () => {
    const { own, root, asked } = await installer(published({ windows: true }), { platform: fakePlatform('windows') })
    const descriptor = `${VERSION}/runtime.json`
    const windows = { ...RUNTIME, platform: 'win32', arch: 'x64' }
    await writeFiles(root, { [descriptor]: JSON.stringify(RUNTIME) })
    await expect(own.install(SOURCE, () => undefined, going, false)).rejects.toThrow('for this computer')
    await writeFiles(root, { [descriptor]: JSON.stringify({ ...windows, build: 'different' }) })
    await expect(own.install(SOURCE, () => undefined, going, false)).rejects.toBeInstanceOf(WrongBuildError)
    expect(asked).toEqual([MANIFEST])
    await writeFiles(root, { [descriptor]: JSON.stringify(windows) })
    await own.install(SOURCE, () => undefined, going, false)
    expect(asked).toEqual([MANIFEST, `https://example.test/unreal/win-plugin-${SOURCE}.tar.gz`])
  })

  it('resumes the Windows builder’s split archives and extracts them under a non-ASCII profile', async () => {
    const folder = await scratch()
    const platform = fakePlatform('windows')
    const script = 'from test_windows import make_release; import sys; print(make_release(sys.argv[1]))'
    const manifest = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-c', script, folder], {
      cwd: fileURLToPath(new URL('../../../../wasdengine/unreal/', import.meta.url)), encoding: 'utf8', windowsHide: true,
    }).trim()
    const commands = await fakeCommands(folder)
    const free = systemFreeBytes(commands, platform.ownBuild.osascript, 60_000)
    expect(await free(folder, going)).toBeGreaterThan(0)
    const requests: string[] = []
    let interrupted = false
    const download = {
      ...network(new Map()),
      fetch: async (url: string) => {
        requests.push(url)
        if (!interrupted && url.endsWith('.2.tar.gz')) {
          interrupted = true
          return new Response('interrupted', { status: 404 })
        }
        const path = url === MANIFEST ? manifest : join(dirname(manifest), basename(url))
        return new Response(new Uint8Array(await readFile(path)))
      },
    }
    const root = join(folder, 'Zoë 王', 'engine')
    const tar = process.platform === 'win32' ? platform.ownBuild.tar : '/usr/bin/tar'
    const { own } = await installer(new Map(), {
      platform, root, download, manifestSha256: sha256(await readFile(manifest, 'utf8')), unpack: systemTar(commands, tar, 60_000),
    })
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toThrow('404')
    expect(await readdir(root)).toEqual([expect.stringMatching(/^\.part-/u)])
    await own.install(SOURCE, () => undefined, going)
    expect(requests.filter(url => url.endsWith('.1.tar.gz'))).toHaveLength(1)
    expect(requests.filter(url => url.endsWith('.2.tar.gz'))).toHaveLength(2)
    const found = await own.find(SOURCE)
    expect(found).toMatchObject({ state: 'installed', engine: { platform: { name: 'Win64' }, own: { release: VERSION } } })
    if (found.state === 'installed') expect(found.engine.own.developerDirs).toBeUndefined()
    expect(await readdir(root)).toEqual([VERSION])
  }, 30_000)

  it('continues from the downloads that finished before, and downloads one of another size again', async () => {
    const { own, root, asked } = await installer(published())
    await writeFiles(root, { [`.part-${sha256(PARTS[0]!)}`]: PARTS[0]!, [`.part-${sha256(PARTS[1]!)}`]: 'cut off' })
    await own.install(SOURCE, () => undefined, going)
    expect(asked).toEqual([MANIFEST, 'https://example.test/unreal/part-2.tar.xz', `https://example.test/unreal/plugin-${SOURCE}.tar.xz`])
    expect(await own.find(SOURCE)).toMatchObject({ state: 'installed' })
  })

  it('stops before it downloads when it cannot give a finished download a name of its own', async () => {
    const { own, root, asked } = await installer(published())
    // A folder, to which the system makes no second name.
    await writeFiles(root, { [`.part-${sha256(PARTS[0]!)}/part`]: PARTS[0]! })
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toMatchObject({ syscall: 'link' })
    expect(asked).toEqual([MANIFEST])
    expect((await readdir(root)).filter(name => !name.startsWith('.part-'))).toEqual([])
  })

  it('downloads only the plugin of another source into the build that is there, and deletes the plugins that no Host used for a day', async () => {
    const first = await installer(published())
    await first.own.install(SOURCE, () => undefined, going)
    const before = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await utimes(join(first.root, VERSION, `WasdEngine-${SOURCE}`), before, before)
    await writeFiles(join(first.root, VERSION), { [`WasdEngine-${THIRD}/WasdEngine.uplugin`]: '{}' })
    const files = published({ source: OTHER })
    const download = network(files)
    const second = new OwnBuildInstaller({
      platform: fakePlatform('mac'), version: VERSION, manifestUrl: MANIFEST, manifestSha256: '', root: first.root, local: undefined, download, unpack,
      freeBytes: () => Promise.resolve(1e12),
    })
    expect(await second.find(OTHER)).toEqual({ state: 'downloadable', pluginOnly: true })
    await second.readManifest(going)
    expect(await second.find(OTHER)).toEqual({ state: 'downloadable', pluginOnly: true, bytes: Buffer.byteLength(plugin(OTHER)) })
    // Without the user's acceptance in this run, the plugin downloads, and the build would not.
    await second.install(OTHER, () => undefined, going, false)
    expect(download.asked).toEqual([MANIFEST, `https://example.test/unreal/plugin-${OTHER}.tar.xz`])
    // Another copy of the app may run the plugin that it used within a day.
    expect((await readdir(join(first.root, VERSION))).filter(name => name.startsWith('WasdEngine-')).sort()).toEqual([`WasdEngine-${THIRD}`, `WasdEngine-${OTHER}`])
  })

  it('lets two Hosts install at once, neither deleting a download that the other unpacks or the other\'s plugin', async () => {
    const first = await installer(published())
    let installed: Promise<void> | undefined
    // Another Host installs the same build with another plugin, and finishes while this one unpacks.
    const meanwhile = async (path: string, folder: string): Promise<void> => {
      installed ??= first.own.install(SOURCE, () => undefined, going)
      await installed
      await unpack(path, folder)
    }
    const second = await installer(published({ source: OTHER }), { root: first.root, unpack: meanwhile })
    await second.own.install(OTHER, () => undefined, going)
    // The other Host used the parts that this one downloaded.
    expect(first.asked).toEqual([MANIFEST, `https://example.test/unreal/plugin-${SOURCE}.tar.xz`])
    expect(await first.own.find(SOURCE)).toMatchObject({ state: 'installed' })
    expect(await second.own.find(OTHER)).toMatchObject({ state: 'installed' })
    expect(await readdir(first.root)).toEqual([VERSION])
  })

  it('keeps the build that another Host installed meanwhile, and adds the plugin of this source to it', async () => {
    let root = ''
    let installed = false
    const meanwhile = async (path: string, folder: string): Promise<void> => {
      await unpack(path, folder)
      if (installed) return
      installed = true
      await writeFiles(join(root, VERSION), { ...CREATOR_FILES, 'runtime.json': JSON.stringify(RUNTIME), 'Engine/theirs.txt': 'theirs' })
    }
    const made = await installer(published(), { unpack: meanwhile })
    root = made.root
    await made.own.install(SOURCE, () => undefined, going)
    expect(await readFile(join(root, VERSION, 'Engine', 'theirs.txt'), 'utf8')).toBe('theirs')
    expect((await readdir(join(root, VERSION))).sort()).toEqual(['Engine', `WasdEngine-${SOURCE}`, 'runtime.json'])
    expect(await made.own.find(SOURCE)).toMatchObject({ state: 'installed', plugin: join(root, VERSION, `WasdEngine-${SOURCE}`, 'WasdEngine.uplugin') })
    expect(await readdir(root)).toEqual([VERSION])
  })

  it.each([
    ['another version', { manifest: { version: '5.9.0-wasd.7' } }, `lists version 5.9.0-wasd.7, not ${VERSION}`],
    ['no build for this computer', { manifest: { artifacts: {} } }, `WASD Engine's build of Unreal Engine ${VERSION} is not made for this computer yet.`],
    ['a damaged manifest', { manifest: { format: 2 } }, `The manifest of Unreal Engine at ${MANIFEST} is damaged`],
  ])('refuses a manifest of %s', async (_case, options, message) => {
    const { own, root } = await installer(published(options))
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toThrow(message)
    expect(await readdir(root).catch(() => [])).toEqual([])
  })

  it('has no build to download once the manifest lists none for this computer', async () => {
    const { own } = await installer(published({ manifest: { artifacts: {} } }))
    expect(await own.find(SOURCE)).toEqual({ state: 'downloadable' })
    await expect(own.readManifest(going)).rejects.toThrow('is not made for this computer yet')
    expect(await own.find(SOURCE)).toEqual({ state: 'unavailable' })
  })

  it('downloads no build without the user\'s acceptance in this run', async () => {
    const { own, root, asked } = await installer(published())
    await expect(own.install(SOURCE, () => undefined, going, false)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE', message: expect.stringContaining('the user accepts Epic\'s license for it in Settings › General') as string,
    })
    expect(asked).toEqual([MANIFEST])
    expect(await readdir(root)).toEqual([])
  })

  it('refuses the plugin of another version of WASD Engine', async () => {
    const { own } = await installer(published({ source: OTHER }))
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toThrow('holds WASD Engine\'s plugin of another version of WASD Engine. Update WASD Engine.')
  })

  it('refuses a download that differs from its manifest, and keeps none of it', async () => {
    const files = published()
    files.set('https://example.test/unreal/part-2.tar.xz', 'other bytes!')
    const { own, root } = await installer(files)
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toEqual(new WrongBuildError(
      `Unreal Engine from https://example.test/unreal/part-2.tar.xz has 12 bytes instead of ${String(PARTS[1]!.length)}.`,
    ))
    expect((await readdir(root)).filter(name => !name.startsWith('.part-'))).toEqual([])
  })

  it('tells a manifest that differs from its pin from the sign-in page of a network in its place', async () => {
    const pin = sha256('another manifest')
    const { own } = await installer(published(), { manifestSha256: pin })
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toEqual(new WrongBuildError(
      `The manifest of Unreal Engine ${MANIFEST} has SHA-256 ${sha256(published().get(MANIFEST)!)}, not the pinned ${pin}.`,
    ))
    const page = (): Promise<Response> => Promise.resolve(new Response('<html>Sign in</html>', { headers: { 'content-type': 'text/html' } }))
    const behind = await installer(published(), { manifestSha256: pin, download: { ...network(published()), fetch: page } })
    await expect(behind.own.install(SOURCE, () => undefined, going)).rejects.toSatisfy(error => !(error instanceof WrongBuildError))
  })

  it('refuses an installation that the disk has no room for, once it deleted what installations that were cut off left', async () => {
    const { own, root } = await installer(published(), { freeBytes: () => Promise.resolve(1.5e9) })
    // The files of an installation whose process ended, and of one that runs.
    const { pid: ended } = spawnSync(process.execPath, ['-e', ''])
    const left = [`.staging-pid${ended}-a`, `.download-pid${ended}-b`]
    const running = [`.staging-pid${process.pid}-c`, '.staging-d']
    await writeFiles(root, Object.fromEntries([...left, ...running].map(name => [`${name}/file`, 'x'])))
    await expect(own.install(SOURCE, () => undefined, going))
      .rejects.toThrow(/needs 3 GB free on the disk of .*, which has 2 GB free\. Free up space, then try again\./u)
    expect((await readdir(root)).filter(name => !name.startsWith('.part-')).sort()).toEqual(running.sort())
  })

  it('refuses archives that hold another version of the build', async () => {
    const { own, root } = await installer(published({ runtime: { ...RUNTIME, version: '5.9.0-wasd.0' } }))
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toThrow(`The downloaded build of Unreal Engine is version 5.9.0-wasd.0, not ${VERSION}.`)
    expect((await readdir(root)).filter(name => !name.startsWith('.part-'))).toEqual([])
  })

  it('stops the other archives when one fails to unpack', async () => {
    const failing = (path: string, folder: string): Promise<void> => path.includes(sha256(PARTS[1]!)) ? Promise.reject(new Error('tar failed')) : unpack(path, folder)
    const { own, root } = await installer(published(), { unpack: failing })
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toThrow('tar failed')
    expect((await readdir(root)).filter(name => !name.startsWith('.part-'))).toEqual([])
  })

  it('reads the manifest again after a failure', async () => {
    const files = published()
    const manifest = files.get(MANIFEST)!
    files.delete(MANIFEST)
    const { own } = await installer(files)
    await expect(own.readManifest(going)).rejects.toThrow()
    files.set(MANIFEST, manifest)
    await own.readManifest(going)
    expect(await own.find(SOURCE)).toMatchObject({ state: 'downloadable', bytes: expect.any(Number) as number })
  })

  it.skipIf(process.platform === 'win32')('unpacks with the system\'s tar', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'in/Engine/a.txt': 'a' })
    execFileSync('/usr/bin/tar', ['-cf', join(folder, 'a.tar'), '-C', join(folder, 'in'), 'Engine'])
    await mkdir(join(folder, 'out'))
    const tar = systemTar(await fakeCommands(folder), '/usr/bin/tar', 60_000)
    await tar(join(folder, 'a.tar'), join(folder, 'out'), going)
    expect(await readFile(join(folder, 'out', 'Engine', 'a.txt'), 'utf8')).toBe('a')
    await expect(tar(join(folder, 'missing.tar'), join(folder, 'out'), going)).rejects.toThrow('Unpacking Unreal Engine failed: ')
  })

  it('tells the free bytes of a folder\'s disk, with the space that macOS makes for a download', async () => {
    const folder = await scratch()
    const commands = await fakeCommands(folder)
    const { bavail, bsize } = await statfs(folder)
    // A Mac counts the space that it frees on demand, and no more than the disk's size.
    if (process.platform === 'darwin') {
      const free = await systemFreeBytes(commands, '/usr/bin/osascript', 60_000)(folder, going)
      expect(free).toBeGreaterThanOrEqual(bavail * bsize)
      const { blocks } = await statfs(folder)
      expect(free).toBeLessThanOrEqual(blocks * bsize)
    }
    // A reading that fails leaves the disk's free bytes.
    const failing = join(folder, 'osascript')
    await writeFile(failing, '#!/bin/sh\necho 1e30\nexit 1\n', { mode: 0o755 })
    const silent = join(folder, 'silent')
    await writeFile(silent, '#!/bin/sh\necho\n', { mode: 0o755 })
    for (const program of process.platform === 'win32' ? [] : [failing, silent]) {
      const free = await systemFreeBytes(commands, program, 60_000)(folder, going)
      expect(Math.abs(free - bavail * bsize)).toBeLessThan(1e9)
    }
  })

  it('names itself as a fork of Unreal Engine, as Epic\'s license asks', () => {
    expect(runEngineName(fakeEngine('mac', '/build')))
      .toBe('Unreal Engine 5.9.0 in WASD Engine\'s own build, a fork of Unreal Engine maintained independently of Epic Games')
  })
})

describe('the add-on that packages games for another system', () => {
  const GAME = 'Engine/Binaries/Win64/UnrealGame-Win64-Shipping.exe'
  const NEWER: TestTarget = { id: '1111222233334444', files: { [GAME]: 'newer game', 'Engine/Config/Mac/MacEngine.ini': 'settings' } }
  const [DESCRIPTION = '', CONTENT = ''] = targetArchives(TARGET).keys()

  type Installed = Awaited<ReturnType<typeof installer>> & { readonly build: string }

  /** The build of a release, installed, whose folder is `build`, beside an installer that a release of `target` serves. */
  async function installed(target: TestTarget | undefined, options: Partial<OwnBuildOptions> = {}): Promise<Installed> {
    const made = await installer(published(target === undefined ? {} : { target }), options)
    await writeFiles(join(made.root, VERSION), { 'runtime.json': JSON.stringify(RUNTIME), [`WasdEngine-${SOURCE}/WasdEngine.uplugin`]: '{}', 'Engine/own.txt': 'own' })
    return { ...made, build: join(made.root, VERSION) }
  }

  it('downloads the first time, and joins the files of the build', async () => {
    const { own, root, build, asked } = await installed(TARGET)
    expect(await own.targetUnavailable('windows', going)).toBeUndefined()
    expect(asked).toEqual([MANIFEST])
    const target = await own.installTarget('windows', going)
    expect(target).toEqual({ id: TARGET.id, gamePlugins: new Set(['EnhancedInput']), shaderPlugins: ['NFORDenoise'], files: Object.keys(TARGET.files) })
    for (const [path, text] of Object.entries({ ...TARGET.files, 'Engine/own.txt': 'own' })) expect(await readFile(join(build, path), 'utf8')).toBe(text)
    expect(asked).toEqual([MANIFEST, DESCRIPTION, CONTENT])
    expect(await readdir(root)).toEqual([VERSION])
    expect(await own.installTarget('windows', going)).toEqual(target)
    expect(asked).toHaveLength(3)
    // The build stays the installed one, with its plugin.
    expect(await own.find(SOURCE)).toMatchObject({ state: 'installed', engine: { root: build } })
  })

  it('comes with the build that downloads, whose size counts it', async () => {
    const files = published({ target: TARGET })
    const { own, root, asked } = await installer(files)
    await own.readManifest(going)
    const total = [...files].reduce((sum, [url, text]) => url === MANIFEST ? sum : sum + Buffer.byteLength(text), 0)
    expect(await own.find(SOURCE)).toEqual({ state: 'downloadable', bytes: total })
    await own.install(SOURCE, () => undefined, going)
    expect([...asked].sort()).toEqual([...files.keys()].sort())
    expect(await own.missingTargets(going)).toEqual([])
    expect(await own.installTarget('windows', going)).toMatchObject({ id: TARGET.id })
    expect(asked).toHaveLength(files.size)
    for (const [path, text] of Object.entries(TARGET.files)) expect(await readFile(join(root, VERSION, path), 'utf8')).toBe(text)
    expect(await readdir(root)).toEqual([VERSION])
  })

  it('keeps the build from its place when it is not the one that the manifest lists', async () => {
    const { own, root } = await installer(published({ target: { ...TARGET, described: { id: NEWER.id } } }))
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toEqual(new WrongBuildError('The unpacked add-on for Windows does not match its manifest.'))
    expect((await readdir(root)).filter(name => !name.startsWith('.part-'))).toEqual([])
  })

  it('counts for the space that the build needs', async () => {
    const free = { freeBytes: () => Promise.resolve(2_000_100_000) }
    const alone = await installer(published(), free)
    await alone.own.install(SOURCE, () => undefined, going)
    const { own } = await installer(published({ target: { ...TARGET, bytes: 4_000_000_000 } }), free)
    await expect(own.install(SOURCE, () => undefined, going)).rejects.toThrow('needs 7 GB free')
  })

  it('is missing from a build that is there without one that the release lists', async () => {
    const { own, asked } = await installed(TARGET)
    expect(await own.missingTargets(going)).toEqual(['windows'])
    await own.installTarget('windows', going)
    expect(await own.missingTargets(going)).toEqual([])
    expect(asked.filter(url => url === MANIFEST)).toHaveLength(1)
    const offline = await installed(TARGET, { download: network(new Map()) })
    expect(await offline.own.missingTargets(going)).toEqual([])
  })

  it('is missing from the build of a Windows PC that was there before the release had one for Mac games', async () => {
    const platform = fakePlatform('windows')
    const { own, root } = await installer(published({ windows: true, target: TARGET }), { platform })
    await own.install(SOURCE, () => undefined, going)
    // A PC packages games for Windows without an add-on, and the Mac's is not for it.
    expect(await own.missingTargets(going)).toEqual([])
    expect(await own.targetUnavailable('macos', going)).toBe('WASD Engine\'s own build of Unreal Engine cannot package games for macOS on this computer yet.')
    const later = new OwnBuildInstaller({
      platform, version: VERSION, manifestUrl: MANIFEST, manifestSha256: '', root, local: undefined, unpack, freeBytes: () => Promise.resolve(1e12),
      download: network(published({ windows: true, target: TARGET, windowsTarget: MAC_TARGET })),
    })
    expect(await later.missingTargets(going)).toEqual(['macos'])
    expect(await later.installTarget('macos', going)).toMatchObject({ id: MAC_TARGET.id, metal: 'MetalStandIn' })
    expect(await readFile(join(root, VERSION, 'Engine', 'Binaries', 'Mac', 'UnrealGame-Mac-Shipping'), 'utf8')).toBe('mac game')
    expect(await later.missingTargets(going)).toEqual([])
  })

  it('continues after a cut off download, and installs nothing before everything is there', async () => {
    const files = published({ target: TARGET })
    const { own, root, build, asked } = await installed(TARGET, { download: network(files) })
    files.delete(CONTENT)
    await expect(own.installTarget('windows', going)).rejects.toMatchObject({ code: 'UNREAL_UNAVAILABLE', message: expect.stringContaining('404') as string })
    expect((await readdir(root)).sort()).toEqual([`.part-${sha256(files.get(DESCRIPTION)!)}`, VERSION])
    expect(await readdir(build)).not.toContain('targets')
    files.set(CONTENT, targetArchives(TARGET).get(CONTENT)!)
    const next = network(files)
    const later = new OwnBuildInstaller({
      platform: fakePlatform('mac'), version: VERSION, manifestUrl: MANIFEST, manifestSha256: '', root, local: undefined, download: next, unpack,
      freeBytes: () => Promise.resolve(1e12),
    })
    await later.installTarget('windows', going)
    expect(next.asked).toEqual([MANIFEST, CONTENT])
    expect(asked).toEqual([])
    expect(await readdir(root)).toEqual([VERSION])
  })

  it('takes the place of the add-on of another release, and starts again after an installation that was cut off', async () => {
    const { own, build } = await installed(NEWER)
    const [described = '', content = ''] = targetArchives(TARGET).values()
    await writeFiles(build, { ...JSON.parse(described) as Record<string, string>, ...JSON.parse(content) as Record<string, string> })
    expect(await own.installTarget('windows', going)).toMatchObject({ id: NEWER.id })
    expect(await readFile(join(build, GAME), 'utf8')).toBe('newer game')
    expect(await readdir(join(build, 'targets', 'windows'))).toEqual([])
    // The file that describes the add-on comes last, so a folder without it holds only some of the files.
    const cutOff = await installed(NEWER)
    await writeFiles(cutOff.build, { [GAME]: 'newer' })
    await cutOff.own.installTarget('windows', going)
    expect(await readFile(join(cutOff.build, GAME), 'utf8')).toBe('newer game')
  })

  it('stays usable without a connection, and cannot be installed without one, which says nothing of whether there is one', async () => {
    const { own, build } = await installed(TARGET, { download: network(new Map()) })
    expect(await own.targetUnavailable('windows', going)).toBeUndefined()
    await expect(own.installTarget('windows', going)).rejects.toMatchObject({
      code: 'UNREAL_UNAVAILABLE', message: expect.stringMatching(/^WASD Engine could not look for what packages games for Windows: ./u) as string,
    })
    await writeFiles(build, JSON.parse(targetArchives(TARGET).get(DESCRIPTION)!) as Record<string, string>)
    expect(await own.targetUnavailable('windows', going)).toBeUndefined()
    expect(await own.installTarget('windows', going)).toMatchObject({ id: TARGET.id })
    const stop = new AbortController()
    stop.abort(new Error('stopped'))
    await expect(own.targetUnavailable('windows', stop.signal)).rejects.toThrow('stopped')
  })

  it('is one that the release lists, or that is there already', async () => {
    const { own, build } = await installed(undefined)
    const reason = 'WASD Engine\'s own build of Unreal Engine cannot package games for Windows on this computer yet.'
    expect(await own.targetUnavailable('windows', going)).toBe(reason)
    await expect(own.installTarget('windows', going)).rejects.toMatchObject({ code: 'UNREAL_UNAVAILABLE', message: reason })
    expect(await own.targetUnavailable('web', going)).toContain('cannot package games for browsers on this computer yet.')
    await writeFiles(build, JSON.parse(targetArchives(TARGET).get(DESCRIPTION)!) as Record<string, string>)
    expect(await own.targetUnavailable('windows', going)).toBeUndefined()
  })

  it('needs the build, and comes from the build of a source checkout alone where there is one', async () => {
    const { own } = await installer(published({ target: TARGET }))
    expect(await own.targetUnavailable('windows', going)).toBe('Unreal Engine is not installed.')
    const local = await scratch()
    await writeFiles(local, { 'runtime.json': JSON.stringify(RUNTIME) })
    const checkout = await installer(published({ target: TARGET }), { local })
    const reason = `The Unreal Engine build in ${local} has no add-on that packages games for Windows; wasdengine/unreal/BUILD.md says how to make one.`
    expect(await checkout.own.targetUnavailable('windows', going)).toBe(reason)
    await writeFiles(local, JSON.parse(targetArchives(TARGET).get(DESCRIPTION)!) as Record<string, string>)
    expect(await checkout.own.installTarget('windows', going)).toMatchObject({ id: TARGET.id })
    expect(checkout.asked).toEqual([])
  })

  it.each<[string, TestTarget]>([
    ['another add-on', { ...TARGET, described: { id: NEWER.id } }],
    ['one of another engine build', { ...TARGET, described: { build: '1' } }],
    ['one that names a file outside the build', { ...TARGET, described: { files: ['../../outside'] } }],
  ])('refuses an archive that holds %s', async (_what, target) => {
    const { own, root, build } = await installed(target)
    await expect(own.installTarget('windows', going)).rejects.toEqual(new WrongBuildError('The unpacked add-on for Windows does not match its manifest.'))
    expect((await readdir(root)).filter(name => !name.startsWith('.part-'))).toEqual([VERSION])
    expect((await readdir(build)).sort()).toEqual(['Engine', `WasdEngine-${SOURCE}`, 'runtime.json'])
  })

  it('is installed by one Host at a time, and another one takes what the first one installed', async () => {
    const first = await installed(TARGET)
    const second = await installer(published({ target: TARGET }), { root: first.root })
    const [one, other] = await Promise.all([first.own.installTarget('windows', going), second.own.installTarget('windows', going)])
    expect(one).toEqual(other)
    expect(await readFile(join(first.build, GAME), 'utf8')).toBe('game')
    expect(await readdir(first.root)).toEqual([VERSION])
  })

  it('leaves room on the disk for the logs and shaders that Unreal writes', async () => {
    const { own, build } = await installed(TARGET, { freeBytes: () => Promise.resolve(1.5e9) })
    await expect(own.installTarget('windows', going)).rejects.toThrow(/needs 3 GB free on the disk of .*, which has 2 GB free\./u)
    expect(await readdir(build)).not.toContain('targets')
  })
})

describe('pluginSourceDigits', () => {
  it('hashes the files that the app ships, without what packaging leaves out, as wasdengine/unreal/runtime.py does', async () => {
    const folder = await scratch()
    // The same files as PLUGIN_FIXTURE in wasdengine/unreal/test_runtime.py, whose digits it expects too.
    await writeFiles(folder, {
      'WasdEngine.uplugin': '{}',
      'Source/WasdEngine/WasdEngine.Build.cs': 'rules',
      'Source/WasdEngine/Private/A.cpp': 'code',
      'Source/WasdEngine/Private.h': 'header',
      'Source/.DS_Store': 'finder',
      'Source/WasdEngine/._A.h': 'resource fork',
      'Source/WasdEngine/A.cpp.orig': 'merge',
      'Source/CVS/Entries': 'cvs',
      'Source/.git/HEAD': 'git',
      '.DS_Store': 'finder',
      'Binaries/Mac/left.dylib': 'compiled in place',
      'Intermediate/x.o': 'object',
    })
    expect(await pluginSourceDigits(folder)).toBe('901af108c701ede4')
  })
})
