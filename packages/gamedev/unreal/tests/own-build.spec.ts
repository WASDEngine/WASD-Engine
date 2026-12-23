/**
 * WASD Engine's own build of Unreal Engine: what a look finds, and how an installation downloads, checks, unpacks,
 * continues, and cleans up, or refuses before it changes anything.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, statfs, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DownloadHost } from '@deepseek-ai/dsh-game-mcp/kit'
import { describe, expect, it } from 'vitest'
import {
  OwnBuildInstaller, pluginSourceDigits, runEngineName, systemFreeBytes, systemTar, WrongBuildError,
  type OwnBuildOptions, type OwnBuildProgress,
} from '../src/own-build.ts'
import { fakeCommands, fakePlatform } from './fake-unreal.ts'
import { going, scratch, writeFiles } from './scratch.ts'

const VERSION = '5.9.0-wasd.1'
const SOURCE = '0123456789abcdef'
const OTHER = 'fedcba9876543210'
const THIRD = '00112233aabbccdd'
const MANIFEST = 'https://example.test/unreal/manifest.json'
const RUNTIME = {
  format: 1, version: VERSION, unreal: '5.9.0', build: '61469031', platform: 'darwin', arch: 'arm64',
  plugins: ['DataRegistry', 'EnhancedInput', 'Paper2D'], runtimePlugins: ['DataRegistry', 'EnhancedInput'], gamePlugins: ['EnhancedInput'], shaderPlugins: [],
}

/** An archive of the stand-in unpacking: the files it holds, as JSON. */
const archive = (files: Readonly<Record<string, string>>): string => JSON.stringify(files)
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')
const listed = (url: string, text: string): { url: string; bytes: number; sha256: string } => (
  { url, bytes: Buffer.byteLength(text), sha256: sha256(text) }
)

const PARTS = [
  archive({ 'runtime.json': JSON.stringify(RUNTIME), 'Engine/Binaries/Mac/UnrealEditor-Cmd': 'editor' }),
  archive({ 'GameApp/Info.plist': '<plist/>', 'XcodeStandIn/Libraries.app/Contents/Developer/usr/bin/xcrun': 'answers' }),
]
const plugin = (source: string): string => archive({ 'WasdEngine.uplugin': `{"source": "${source}"}` })

/** The files that a manifest lists, by URL, and the manifest. */
function published(options: { readonly source?: string; readonly runtime?: object; readonly manifest?: object } = {}): Map<string, string> {
  const { source = SOURCE } = options
  const parts = options.runtime === undefined ? PARTS : [archive({ 'runtime.json': JSON.stringify(options.runtime) }), PARTS[1]!]
  const files = new Map(parts.map((part, index) => [`https://example.test/unreal/part-${index + 1}.tar.xz`, part]))
  files.set(`https://example.test/unreal/plugin-${source}.tar.xz`, plugin(source))
  const manifest = {
    format: 1, version: VERSION, unreal: '5.9.0',
    artifacts: {
      'darwin-arm64': {
        build: '61469031', files: 4, bytes: 4000,
        parts: [...files].filter(([url]) => url.includes('/part-')).map(([url, text]) => listed(url, text)),
        plugin: { source, ...listed(`https://example.test/unreal/plugin-${source}.tar.xz`, plugin(source)) },
      },
    },
    ...options.manifest,
  }
  files.set(MANIFEST, JSON.stringify(manifest))
  return files
}

/** A network that serves `files`, and the URLs that it was asked for. */
function network(files: ReadonlyMap<string, string>): DownloadHost & { readonly asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    fetch: (url) => {
      asked.push(url)
      const text = files.get(url)
      return Promise.resolve(text === undefined ? new Response('missing', { status: 404 }) : new Response(text))
    },
    rename,
    wait: () => Promise.resolve(),
  }
}

/** Unpack an archive of the stand-in unpacking. */
async function unpack(path: string, folder: string): Promise<void> {
  for (const [name, text] of Object.entries(JSON.parse(await readFile(path, 'utf8')) as Record<string, string>)) {
    await mkdir(dirname(join(folder, name)), { recursive: true })
    await writeFile(join(folder, name), text)
  }
}

async function installer(files: ReadonlyMap<string, string>, options: Partial<OwnBuildOptions> = {}): Promise<{
  readonly own: OwnBuildInstaller
  readonly root: string
  readonly folder: string
  readonly asked: string[]
}> {
  const folder = await scratch()
  const platform = fakePlatform('mac', folder)
  const download = network(files)
  const root = join(folder, 'engine')
  const own = new OwnBuildInstaller({
    platform, own: platform.ownBuild!, version: VERSION, manifestUrl: MANIFEST, manifestSha256: '', root, local: undefined, download, unpack,
    freeBytes: () => Promise.resolve(1e12), ...options,
  })
  return { own, root, folder, asked: download.asked }
}

describe('WASD Engine\'s own build of Unreal Engine', () => {
  it('finds no build while none is published', async () => {
    const { own } = await installer(published(), { manifestUrl: '' })
    expect(await own.find(SOURCE)).toEqual({ state: 'unavailable' })
  })

  it('finds the build of a source checkout, with the plugin of this source, before it downloads one', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'runtime.json': JSON.stringify(RUNTIME), [`WasdEngine-${SOURCE}/WasdEngine.uplugin`]: '{}' })
    const { own, asked } = await installer(published(), { local: folder })
    const found = await own.find(SOURCE)
    expect(found).toMatchObject({ state: 'installed', plugin: join(folder, `WasdEngine-${SOURCE}`, 'WasdEngine.uplugin') })
    if (found.state !== 'installed') throw new Error('not installed')
    expect(found.engine).toMatchObject({ root: folder, version: '5.9.0', build: '61469031' })
    expect(found.engine.own).toMatchObject({
      release: VERSION, shaderPlugins: [],
      developerDirs: { Libraries: join(folder, 'XcodeStandIn', 'Libraries.app', 'Contents', 'Developer'), Source: join(folder, 'XcodeStandIn', 'Source.app', 'Contents', 'Developer') },
    })
    expect([...found.engine.own!.runtimePlugins]).toEqual(['DataRegistry', 'EnhancedInput'])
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
    await expect(own.find(SOURCE)).rejects.toThrow(`${join(folder, 'runtime.json')} does not describe a build of Unreal Engine for this computer.`)
  })

  it('downloads, checks, and unpacks the build and its plugin, then deletes the older build and the downloads', async () => {
    const { own, root, asked } = await installer(published())
    await writeFiles(root, {
      '5.9.0-wasd.0/runtime.json': '{}', '5.8.0-wasd.3/runtime.json': '{}', '5.9.0-wasd.2/runtime.json': '{}', '.part-left': 'left',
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
    expect(await readdir(root)).toEqual(['5.8.0-wasd.3', '5.9.0-wasd.1', '5.9.0-wasd.2'])
    expect(asked.filter(url => url === MANIFEST)).toHaveLength(1)
  })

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
      platform: fakePlatform('mac', first.folder), own: fakePlatform('mac', first.folder).ownBuild!, version: VERSION, manifestUrl: MANIFEST, manifestSha256: '',
      root: first.root, local: undefined, download, unpack, freeBytes: () => Promise.resolve(1e12),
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
      await writeFiles(join(root, VERSION), { 'runtime.json': JSON.stringify(RUNTIME), 'Engine/theirs.txt': 'theirs' })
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

  it('names the build as a fork of Unreal Engine, and an installed engine as it reports itself', async () => {
    const folder = await scratch()
    const engine = { platform: fakePlatform('mac', folder), root: folder, version: '5.9.0', build: '61469031' }
    const own = { release: VERSION, plugins: new Set<string>(), runtimePlugins: new Set<string>(), gamePlugins: new Set<string>(), shaderPlugins: [], developerDirs: { Libraries: '', Source: '' } }
    expect(runEngineName({ ...engine, own }, 'Unreal Engine 5.9.0'))
      .toBe('Unreal Engine 5.9.0 in WASD Engine\'s own build, a fork of Unreal Engine maintained independently of Epic Games')
    expect(runEngineName(engine, 'Unreal Engine 5.9.0')).toBe('Unreal Engine 5.9.0')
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
