import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, posix, relative } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findSystemGit } from '@deepseek-ai/dsh-git-runtime'
import { UndoConflictError, VersionStore, type StoreExcludes, type StoredVersion, type VersionMeta } from '../src/store.ts'
import { foldsCase } from './file-system.ts'
import { stuckGit } from './stuck-git.ts'

const git = await findSystemGit()
const run = promisify(execFile)
const limits = { timeoutMs: 30_000, outputMaxBytes: 64 * 1024 * 1024, bigFileBytes: 16 * 1024 * 1024 }
const excludes: StoreExcludes = {
  patterns: ['/.godot/', 'recordings/*.mp4'], caches: ['*/**/.godot/', '*/**/.wasdengine/?*', '!*/**/.wasdengine/music.json'],
  secrets: ['.env', '.env.*', '!.env.example', '*.pem'], maxFileBytes: 1024 * 1024, keptDir: '.wasdengine/kept',
}
/** Bytes over {@link excludes}' size limit. */
const LARGE = 2 * 1024 * 1024

let root: string
let project: string

const meta = (kind: VersionMeta['kind'], label = ''): VersionMeta => ({ kind, label, deviceId: 'device-a', deviceName: 'Studio Mac' })

async function open(name = 'store', folder = project, rules = excludes): Promise<VersionStore> {
  if (git === undefined) throw new Error('git is required')
  return await VersionStore.open(git.path, join(root, name), folder, rules, limits, new AbortController().signal)
}

/** Open the project's store as an app did that had no patterns for caches or secrets, whose versions hold them. */
async function openEarlier(): Promise<VersionStore> {
  return await open('store', project, { ...excludes, caches: [], secrets: [] })
}

/** The files a version holds. */
async function filesOf(store: VersionStore, version: StoredVersion): Promise<string[]> {
  return (await store.git.text(['ls-tree', '-r', '-z', '--name-only', version.id])).split('\0').filter(path => path !== '')
}

/** Run Git as the user's own repository would, in a folder of the project, without the user's Git configuration. */
async function userGit(folder: string, ...args: string[]): Promise<void> {
  if (git === undefined) throw new Error('git is required')
  await run(git.path, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: folder, env: { ...process.env, GIT_CONFIG_GLOBAL: '', GIT_CONFIG_NOSYSTEM: '1' },
  })
}

/** Put an Unreal project into a folder of the project, with what Unreal Engine writes while it works and no ignore rules. */
async function addUnrealProject(folder: string): Promise<void> {
  for (const file of [
    'Binaries/Mac/Race', 'Content/Saved/Hero.uasset', 'DerivedDataCache/Boot.ddc', 'Intermediate/Uber.ush', 'Race.uproject', 'Saved/Logs/Race.log',
  ]) {
    await mkdir(dirname(join(folder, file)), { recursive: true })
    await writeFile(join(folder, file), `${file}\n`)
  }
}

/** Write files, by their paths, into a folder. */
async function writeFiles(folder: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, file)), { recursive: true })
    await writeFile(join(folder, file), text)
  }
}

/** The texts of the files below a folder, by their paths relative to it with `/` separators. */
async function textsBelow(folder: string): Promise<Record<string, string>> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
  return Object.fromEntries(await Promise.all(files.map(async file => [relative(folder, file).replaceAll('\\', '/'), await readFile(file, 'utf8')] as const)))
}

/** The source of a plugin's module, which Unreal's build tool builds. */
const pluginSource = (name: string): Record<string, string> => ({
  [`Source/${name}/${name}.Build.cs`]: 'PublicDependencyModuleNames.Add("Core");\n', [`Source/${name}/${name}.cpp`]: `${name}.cpp\n`,
})

/** What Unreal's build tool writes for a plugin's module, except what it works with in `Intermediate`. */
const pluginBuilds = (name: string, text = 'built\n'): Record<string, string> => ({
  [`Binaries/Mac/UnrealEditor-${name}.dylib`]: text, 'Binaries/Mac/UnrealEditor.modules': text,
})

/** A release of a plugin that came built, without source: its module and another vendor's libraries. */
const builtPlugin = (name: string, release = '1.0'): Record<string, string> => ({
  [`${name}.uplugin`]: `${JSON.stringify({ VersionName: release, Modules: [{ Name: name }] })}\n`,
  ...pluginBuilds(name, `built by the vendor for ${release}\n`),
  'Binaries/Mac/libsound.dylib': `sound of ${release}\n`, 'Binaries/ThirdParty/Mac/libvideo.dylib': `video of ${release}\n`,
})

/**
 * Put a code plugin of an Unreal project into a folder of the project, with a library of its own, the builds of its code
 * that Unreal Engine writes, and no ignore rules.
 */
async function addUnrealPlugin(folder: string): Promise<void> {
  const name = basename(folder)
  await writeFiles(folder, {
    [`${name}.uplugin`]: `${JSON.stringify({ Modules: [{ Name: name }] })}\n`, ...pluginSource(name), ...pluginBuilds(name),
    [`Intermediate/Build/Mac/${name}.o`]: 'built\n', 'Resources/Icon128.png': 'icon\n',
    'Source/ThirdParty/Lib/Binaries/Mac/libLib.dylib': 'library\n',
  })
}

/** Save a version of the project in its store. */
async function save(values: VersionMeta): Promise<StoredVersion> {
  return (await (await open()).snapshot(values)).version
}

/** Save a version of the project under rules of the project's own Git, after which the store lists `found` as what it left out. */
async function saveUnder(rules: readonly string[], values: VersionMeta, found: readonly string[]): Promise<StoredVersion> {
  const file = join(project, '.git', 'info', 'exclude')
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${rules.join('\n')}\n`)
  const version = await save(values)
  await rm(file)
  await writeFile(join(root, 'store', 'large-files.json'), JSON.stringify(found))
  return version
}

/**
 * Save a version of the project that holds the folders which Unreal Engine fills, as an app did that did not know them. Rules
 * of the project's own Git let them in, and the store then lists none.
 */
async function saveWithUnrealFolders(values: VersionMeta): Promise<StoredVersion> {
  const folders = ['Binaries', 'DerivedDataCache', 'Intermediate', 'Saved', 'Plugins/*/Binaries', 'Plugins/*/Intermediate']
  return await saveUnder(folders.map(folder => `!/${folder}/`), values, [])
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-project-history-'))
  project = join(root, 'Space Frogs')
  await mkdir(join(project, 'scenes'), { recursive: true })
  await writeFile(join(project, 'project.godot'), 'config_version=5\n')
  await writeFile(join(project, 'scenes', 'main.tscn'), '[gd_scene format=3]\n')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

// Each test runs Git many times, which takes longer than the default limit on a busy computer.
describe.skipIf(git === undefined)('VersionStore', { timeout: 120_000 }, () => {
  it('saves a version only when files changed and lists versions newest first', async () => {
    const store = await open()
    const first = await store.snapshot(meta('turn-start'))
    expect(first.created).toBe(true)
    expect(first.version.filesChanged).toBe(2)
    expect((await store.snapshot(meta('turn'))).created).toBe(false)
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    const second = await store.snapshot(meta('turn', 'Add a\nplayer'))
    expect(second.version).toMatchObject({ kind: 'turn', label: 'Add a player', basedOn: first.version.id, filesChanged: 1, deviceName: 'Studio Mac' })
    expect((await store.list()).map(version => version.id)).toEqual([second.version.id, first.version.id])
    expect(await store.changes(second.version)).toEqual([{ path: 'player.gd', change: 'added' }])
    expect((await store.latest())?.id).toBe(second.version.id)
  })

  it('writes a file at or over the big-file size straight into a pack, whole, and restores it', async () => {
    if (git === undefined) throw new Error('git is required')
    const store = await VersionStore.open(git.path, join(root, 'store'), project, excludes, { ...limits, bigFileBytes: 64 * 1024 }, new AbortController().signal)
    const music = randomBytes(256 * 1024)
    await writeFile(join(project, 'music.ogg'), music)
    const saved = await store.snapshot(meta('turn'))
    // Only the large file is in a pack; the small ones stay loose until the store is compacted.
    const { stdout } = await run(git.path, ['--git-dir', join(root, 'store'), 'count-objects', '-v'])
    expect(stdout).toMatch(/^in-pack: 1$/mu)
    // Packs are mapped into memory in small windows, whatever the store's size.
    expect(await store.git.text(['config', '--get', 'core.packedGitLimit'])).toBe('256m\n')
    await writeFile(join(project, 'music.ogg'), 'cut\n')
    await store.restore(saved.version)
    expect(await readFile(join(project, 'music.ogg'))).toEqual(music)
  })

  it('measures the bytes of the files a pack of versions holds, and those the store\'s objects take', async () => {
    const store = await open()
    await writeFile(join(project, 'music.ogg'), randomBytes(256 * 1024))
    const first = await store.snapshot(meta('turn'))
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    const second = await store.snapshot(meta('turn'))
    const whole = await store.packBytes([second.version.id], [])
    expect(whole).toBeGreaterThan(256 * 1024)
    // A pack exceeds its files' bytes by no more than its headers, even when its files do not compress.
    expect((await store.writePack([second.version.id], [], join(root, 'whole.pack'))).bytes).toBeLessThanOrEqual(whole + 1024)
    expect(await store.packBytes([second.version.id], [first.version.id])).toBeLessThan(4096)
    // Git counts whole KiB, rounded down: of the disk's blocks on a Mac, of the files' bytes on Windows.
    expect(await store.objectBytes()).toBeGreaterThanOrEqual(256 * 1024)
  })

  it('keeps excluded folders, the project\'s own .git, and large new files out of versions', async () => {
    await mkdir(join(project, '.godot', 'imported'), { recursive: true })
    await writeFile(join(project, '.godot', 'imported', 'x.ctex'), 'cache')
    await mkdir(join(project, 'recordings'))
    await writeFile(join(project, 'recordings', 'run.mp4'), 'video')
    await writeFile(join(project, 'recordings', 'notes.txt'), 'kept')
    await writeFile(join(project, 'big.bin'), Buffer.alloc(LARGE))
    await writeFile(join(project, '.gitignore'), 'ignored.txt\n')
    await writeFile(join(project, 'ignored.txt'), 'x')
    await mkdir(join(project, '.git'))
    await writeFile(join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    const store = await open()
    const { version } = await store.snapshot(meta('turn-start'))
    expect((await store.changes(version)).map(file => file.path))
      .toEqual(['.gitignore', 'project.godot', 'recordings/notes.txt', 'scenes/main.tscn'])
    expect((await store.snapshot(meta('timer'))).created).toBe(false)
    await writeFile(join(project, 'big.bin'), 'small now')
    const next = await store.snapshot(meta('timer'))
    expect(await store.changes(next.version)).toEqual([{ path: 'big.bin', change: 'added' }])
  })

  it('leaves out the folders that Unreal Engine fills beside a .uproject file, and keeps others of their names', async () => {
    await mkdir(join(project, 'Saved'))
    await writeFile(join(project, 'Saved', 'slots.tres'), '[gd_resource format=3]\n')
    await addUnrealProject(join(project, 'worlds [old]', 'Race'))
    await addUnrealProject(join(project, 'cloned'))
    await userGit(join(project, 'cloned'), 'init', '--quiet', '--template=')
    const store = await open()
    // The nested repository counts as one.
    expect((await store.pendingFiles(100, LARGE)).count).toBe(6)
    const { version } = await store.snapshot(meta('turn-start'))
    const files = [
      'Saved/slots.tres', 'cloned/Content/Saved/Hero.uasset', 'cloned/Race.uproject', 'project.godot', 'scenes/main.tscn',
      'worlds [old]/Race/Content/Saved/Hero.uasset', 'worlds [old]/Race/Race.uproject',
    ]
    expect(await filesOf(store, version)).toEqual(files)
    await writeFile(join(project, 'cloned', 'Saved', 'Logs', 'Second.log'), 'second\n')
    await writeFile(join(project, 'worlds [old]', 'Race', 'Saved', 'Logs', 'Second.log'), 'second\n')
    expect((await store.snapshot(meta('timer'))).created).toBe(false)
  })

  it('leaves out the builds beside a plugin\'s .uplugin file, also in a nested repository, and keeps the plugin\'s other files', async () => {
    await addUnrealProject(project)
    await addUnrealPlugin(join(project, 'Plugins', 'Tool'))
    await addUnrealPlugin(join(project, 'Plugins', 'Cloned'))
    await userGit(join(project, 'Plugins', 'Cloned'), 'init', '--quiet', '--template=')
    const store = await open()
    // The nested repository counts as one.
    expect((await store.pendingFiles(100, LARGE)).count).toBe(10)
    const { version } = await store.snapshot(meta('turn-start'))
    expect(await filesOf(store, version)).toEqual([
      'Content/Saved/Hero.uasset', 'Plugins/Cloned/Cloned.uplugin', 'Plugins/Cloned/Resources/Icon128.png',
      'Plugins/Cloned/Source/Cloned/Cloned.Build.cs', 'Plugins/Cloned/Source/Cloned/Cloned.cpp',
      'Plugins/Cloned/Source/ThirdParty/Lib/Binaries/Mac/libLib.dylib', 'Plugins/Tool/Resources/Icon128.png',
      'Plugins/Tool/Source/ThirdParty/Lib/Binaries/Mac/libLib.dylib', 'Plugins/Tool/Source/Tool/Tool.Build.cs', 'Plugins/Tool/Source/Tool/Tool.cpp',
      'Plugins/Tool/Tool.uplugin', 'Race.uproject', 'project.godot', 'scenes/main.tscn',
    ])
    for (const name of ['Cloned', 'Tool']) await writeFile(join(project, 'Plugins', name, 'Binaries', 'Mac', `UnrealEditor-${name}.dylib`), 'rebuilt\n')
    expect((await store.snapshot(meta('timer'))).created).toBe(false)
  })

  it('undoes the turn that added a code plugin and leaves the library that Unreal Engine built of it since', async () => {
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    const plugin = join(project, 'Plugins', 'Tool')
    await addUnrealPlugin(plugin)
    const { version: end } = await store.snapshot({ ...meta('turn'), turnStart: start.id })
    const library = join(plugin, 'Binaries', 'Mac', 'UnrealEditor-Tool.dylib')
    await writeFile(library, 'rebuilt\n')
    expect((await store.applyChange(end, start)).changed.map(file => file.path)).toEqual([
      'Plugins/Tool/Resources/Icon128.png', 'Plugins/Tool/Source/ThirdParty/Lib/Binaries/Mac/libLib.dylib', 'Plugins/Tool/Source/Tool/Tool.Build.cs',
      'Plugins/Tool/Source/Tool/Tool.cpp', 'Plugins/Tool/Tool.uplugin',
    ])
    expect(await readFile(library, 'utf8')).toBe('rebuilt\n')
    // What stays on disk is no part of later versions either, also once the app restarted.
    expect((await store.snapshot(meta('undo'))).version.tree).toBe(start.tree)
    expect((await (await open()).snapshot(meta('timer'))).created).toBe(false)
  })

  it('holds the libraries that no build brings back: of plugins that came built, and of other vendors beside the builds', async () => {
    const plugins = join(project, 'Plugins')
    await writeFiles(join(plugins, 'Prebuilt'), builtPlugin('Prebuilt'))
    // This one says that it came built, and its source came with it.
    await writeFiles(join(plugins, 'Bought'), {
      ...builtPlugin('Bought'), ...pluginSource('Bought'), 'Bought.uplugin': '{ "Installed": true, "Modules": [{ "Name": "Bought" }] }\n',
    })
    // Plugins in the folders of others, and names in other letter case.
    await writeFiles(join(plugins, 'Mixed'), { ...builtPlugin('Mixed'), ...pluginSource('Mixed'), 'Binaries/ThirdParty/UnrealEditorBridge/bridge.dylib': 'bridge\n' })
    await writeFiles(join(plugins, 'Mixed', 'Extras', 'Inner'), builtPlugin('Inner'))
    await writeFiles(join(plugins, 'Prebuilt', 'Extras', 'Loud'), {
      'Loud.UPLUGIN': '{ "Modules": [{ "Name": "Loud" }] }\n', 'Source/Loud/Loud.build.cs': '\n', 'Source/Loud/Loud.CPP': '\n', ...pluginBuilds('Loud'),
    })
    const store = await open()
    const { version } = await store.snapshot(meta('turn-start'))
    const held = await filesOf(store, version)
    expect(held.filter(file => file.includes('/Binaries/'))).toEqual([
      'Plugins/Bought/Binaries/Mac/UnrealEditor-Bought.dylib', 'Plugins/Bought/Binaries/Mac/UnrealEditor.modules',
      'Plugins/Bought/Binaries/Mac/libsound.dylib', 'Plugins/Bought/Binaries/ThirdParty/Mac/libvideo.dylib',
      'Plugins/Mixed/Binaries/Mac/libsound.dylib', 'Plugins/Mixed/Binaries/ThirdParty/Mac/libvideo.dylib',
      'Plugins/Mixed/Binaries/ThirdParty/UnrealEditorBridge/bridge.dylib',
      'Plugins/Mixed/Extras/Inner/Binaries/Mac/UnrealEditor-Inner.dylib', 'Plugins/Mixed/Extras/Inner/Binaries/Mac/UnrealEditor.modules',
      'Plugins/Mixed/Extras/Inner/Binaries/Mac/libsound.dylib', 'Plugins/Mixed/Extras/Inner/Binaries/ThirdParty/Mac/libvideo.dylib',
      'Plugins/Prebuilt/Binaries/Mac/UnrealEditor-Prebuilt.dylib', 'Plugins/Prebuilt/Binaries/Mac/UnrealEditor.modules',
      'Plugins/Prebuilt/Binaries/Mac/libsound.dylib', 'Plugins/Prebuilt/Binaries/ThirdParty/Mac/libvideo.dylib',
    ])

    // Another computer gets the plugins whole, but for the builds that it makes itself.
    const elsewhere = join(root, 'Elsewhere')
    await mkdir(elsewhere)
    const other = await open('other-store', elsewhere)
    await store.writePack([version.id], [], join(root, 'plugins.pack'))
    await other.readPack(join(root, 'plugins.pack'))
    await other.adopt([version.id])
    await other.restore(version)
    expect(Object.keys(await textsBelow(elsewhere)).sort()).toEqual([...held].sort())
    expect(await textsBelow(join(elsewhere, 'Plugins', 'Mixed', 'Extras', 'Inner'))).toEqual(builtPlugin('Inner'))
  })

  it.each<[string, (plugins: string) => Promise<void>]>([
    ['deletes', plugins => rm(plugins, { recursive: true })],
    ['updates', async (plugins) => {
      await writeFiles(join(plugins, 'Prebuilt'), builtPlugin('Prebuilt', '2.0'))
      await writeFiles(join(plugins, 'Mixed'), { ...builtPlugin('Mixed', '2.0'), 'Source/Mixed/Mixed.cpp': '2.0\n' })
    }],
    ['moves', plugins => rename(plugins, join(project, 'Moved'))],
  ])('brings plugins back whole when a turn that %s them is undone', async (_, change) => {
    const plugins = join(project, 'Plugins')
    await writeFiles(join(plugins, 'Prebuilt'), builtPlugin('Prebuilt'))
    const { 'Mixed.uplugin': description, 'Binaries/ThirdParty/Mac/libvideo.dylib': video, 'Binaries/Mac/libsound.dylib': sound } = builtPlugin('Mixed')
    await writeFiles(join(plugins, 'Mixed'), { ...builtPlugin('Mixed'), ...pluginSource('Mixed') })
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    await change(plugins)
    const { version: end } = await store.snapshot({ ...meta('turn'), turnStart: start.id })
    await store.applyChange(end, start)
    expect(await textsBelow(join(plugins, 'Prebuilt'))).toEqual(builtPlugin('Prebuilt'))
    expect(await textsBelow(join(plugins, 'Mixed'))).toMatchObject({
      'Mixed.uplugin': description, 'Binaries/ThirdParty/Mac/libvideo.dylib': video, 'Binaries/Mac/libsound.dylib': sound, ...pluginSource('Mixed'),
    })
  })

  it.each([
    ['this release', save], ['an earlier release', saveWithUnrealFolders],
  ])('undoes the turn that gave a built plugin its source, and the turn that had added the plugin, in versions of %s', async (_, saveVersion) => {
    const plugin = join(project, 'Plugins', 'Tool')
    const before = await saveVersion(meta('turn-start'))
    await writeFiles(plugin, builtPlugin('Tool'))
    const added = await saveVersion({ ...meta('turn'), turnStart: before.id })
    const since = { ...pluginSource('Tool'), ...pluginBuilds('Tool', 'built here\n') }
    await writeFiles(plugin, since)
    const sourced = await saveVersion({ ...meta('turn'), turnStart: added.id })

    const store = await open()
    await store.snapshot(meta('timer'))
    // What came after the plugin stays: its source, and the builds in the place of the ones it came with.
    expect((await store.applyChange(added, before)).changed).toEqual([
      { path: 'Plugins/Tool/Binaries/Mac/libsound.dylib', change: 'deleted' }, { path: 'Plugins/Tool/Binaries/ThirdParty/Mac/libvideo.dylib', change: 'deleted' },
      { path: 'Plugins/Tool/Tool.uplugin', change: 'deleted' },
    ])
    expect(await textsBelow(plugin)).toEqual(since)
    await store.snapshot(meta('undo'))
    await store.restore(sourced)
    await store.snapshot(meta('restore'))

    const { kept } = await store.applyChange(sourced, added)
    expect(await textsBelow(plugin)).toEqual(builtPlugin('Tool'))
    expect(await textsBelow(join(project, ...(kept?.folder ?? '').split('/')))).toEqual({
      'Plugins/Tool/Binaries/Mac/UnrealEditor-Tool.dylib': 'built here\n', 'Plugins/Tool/Binaries/Mac/UnrealEditor.modules': 'built here\n',
    })
  })

  it('leaves out the builds of a plugin once its source is here, holds them again once it is gone, and deletes them neither way', async () => {
    const plugin = join(project, 'Plugins', 'Tool')
    const builds = ['Plugins/Tool/Binaries/Mac/UnrealEditor-Tool.dylib', 'Plugins/Tool/Binaries/Mac/UnrealEditor.modules']
    const source = Object.keys(pluginSource('Tool')).map(file => `Plugins/Tool/${file}`)
    await writeFiles(plugin, builtPlugin('Tool'))
    const store = await open()
    const { version: built } = await store.snapshot(meta('turn-start'))
    expect(await filesOf(store, built)).toEqual(expect.arrayContaining(builds))
    await writeFiles(plugin, pluginSource('Tool'))
    const { version: sourced } = await store.snapshot({ ...meta('turn'), turnStart: built.id })
    expect((await filesOf(store, sourced)).filter(file => builds.includes(file))).toEqual([])
    expect(await store.changes(sourced)).toEqual(source.map(path => ({ path, change: 'added' })))
    await rm(join(plugin, 'Source'), { recursive: true })
    const { version: without } = await store.snapshot({ ...meta('turn'), turnStart: sourced.id })
    expect(await store.changes(without)).toEqual([...builds.map(path => ({ path, change: 'added' })), ...source.map(path => ({ path, change: 'deleted' }))])

    // The version with the source lacks the builds because it does not need them, so nothing deletes them.
    const back = source.map(path => ({ path, change: 'added' }))
    expect(await store.applyChange(without, sourced)).toEqual({ changed: back, kept: undefined })
    expect(await textsBelow(plugin)).toEqual({ ...builtPlugin('Tool'), ...pluginSource('Tool') })
    await store.restore(built)
    await store.snapshot(meta('restore'))
    expect(await store.restore(sourced)).toEqual({ changed: back, kept: undefined })
    expect(await textsBelow(plugin)).toEqual({ ...builtPlugin('Tool'), ...pluginSource('Tool') })
  })

  it('holds the libraries of a plugin in a nested repository from the first version after it came back without its source', async () => {
    const plugin = join(project, 'Plugins', 'Tool')
    const store = await open()
    const { version: without } = await store.snapshot(meta('turn-start'))
    await addUnrealPlugin(plugin)
    await store.snapshot(meta('turn'))
    // The builds stay on disk, and versions go on leaving them out until the plugin is back.
    await store.restore(without)
    expect((await store.snapshot(meta('restore'))).version.tree).toBe(without.tree)
    await writeFiles(plugin, builtPlugin('Tool', '2.0'))
    await userGit(plugin, 'init', '--quiet', '--template=')
    const { version } = await store.snapshot(meta('turn'))
    expect(await filesOf(store, version)).toEqual(expect.arrayContaining(Object.keys(builtPlugin('Tool')).map(file => `Plugins/Tool/${file}`)))
  })

  it('goes on holding the libraries of built plugins that versions of an earlier release hold, and drops the builds of plugins with source', async () => {
    await writeFiles(join(project, 'Plugins', 'Prebuilt'), builtPlugin('Prebuilt'))
    await addUnrealPlugin(join(project, 'Plugins', 'Tool'))
    await saveWithUnrealFolders(meta('turn'))
    const store = await open()
    expect((await store.snapshot(meta('timer'))).created).toBe(false)
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    const { version } = await store.snapshot(meta('turn'))
    expect(await store.changes(version)).toEqual([{ path: 'player.gd', change: 'added' }])
    expect((await filesOf(store, version)).filter(file => file.includes('/Binaries/'))).toEqual([
      ...Object.keys(builtPlugin('Prebuilt')).filter(file => file.startsWith('Binaries/')).map(file => `Plugins/Prebuilt/${file}`),
      'Plugins/Tool/Source/ThirdParty/Lib/Binaries/Mac/libLib.dylib',
    ])
  })

  it('takes in the libraries that versions lack since the app left out the whole Binaries folder of each plugin, before the next turn', async () => {
    await writeFiles(join(project, 'Plugins', 'Prebuilt'), builtPlugin('Prebuilt'))
    await addUnrealPlugin(join(project, 'Plugins', 'Tool'))
    await saveUnder(['/Plugins/*/Binaries/', '/Plugins/*/Intermediate/'], meta('turn'), [
      'Plugins/Prebuilt/Binaries/', 'Plugins/Prebuilt/Intermediate/', 'Plugins/Tool/Binaries/', 'Plugins/Tool/Intermediate/',
    ])
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    const libraries = Object.keys(builtPlugin('Prebuilt')).filter(file => file.startsWith('Binaries/')).map(file => `Plugins/Prebuilt/${file}`)
    expect(new Set(await store.changes(start))).toEqual(new Set(libraries.map(path => ({ path, change: 'added' }))))
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    const { version: end } = await store.snapshot({ ...meta('turn'), turnStart: start.id })
    expect(await store.changes(end)).toEqual([{ path: 'player.gd', change: 'added' }])
  })

  it('saves the builds of a plugin where the project\'s .gitignore lets its Binaries folder in', async () => {
    const plugin = join(project, 'Plugins', 'Tool')
    await addUnrealPlugin(plugin)
    await writeFile(join(project, '.gitignore'), '!/Plugins/Tool/Binaries/\n')
    const store = await open()
    const { version } = await store.snapshot(meta('timer'))
    expect(await filesOf(store, version)).toEqual(expect.arrayContaining(['Plugins/Tool/Binaries/Mac/UnrealEditor-Tool.dylib']))
    await writeFiles(plugin, pluginBuilds('Tool', 'rebuilt\n'))
    await store.snapshot(meta('timer'))
    await store.restore(version)
    expect(await textsBelow(plugin)).toMatchObject(pluginBuilds('Tool'))
  })

  it('counts the libraries of a built plugin before the first version, and leaves out one over the size limit as any other file', async () => {
    const plugin = join(project, 'Plugins', 'Prebuilt')
    await writeFiles(plugin, builtPlugin('Prebuilt'))
    const store = await open()
    const small = await store.pendingFiles(100, LARGE)
    expect(small.count).toBe(2 + Object.keys(builtPlugin('Prebuilt')).length)
    await writeFile(join(plugin, 'Binaries', 'ThirdParty', 'Mac', 'libvideo.dylib'), Buffer.alloc(1000 * 1024))
    expect((await store.pendingFiles(100, LARGE)).bytes).toBeGreaterThan(small.bytes + 999 * 1024)
    await writeFile(join(plugin, 'Binaries', 'ThirdParty', 'Mac', 'libvideo.dylib'), Buffer.alloc(LARGE))
    const { version } = await store.snapshot(meta('turn-start'))
    expect((await filesOf(store, version)).filter(file => file.includes('/Binaries/'))).toEqual([
      'Plugins/Prebuilt/Binaries/Mac/UnrealEditor-Prebuilt.dylib', 'Plugins/Prebuilt/Binaries/Mac/UnrealEditor.modules',
      'Plugins/Prebuilt/Binaries/Mac/libsound.dylib',
    ])
  })

  it('goes on listing and undoing changes where the store lost the file that describes another plugin', async () => {
    const plugin = join(project, 'Plugins', 'Tool')
    await addUnrealPlugin(join(project, 'Plugins', 'Lost'))
    await writeFiles(plugin, builtPlugin('Tool'))
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    await writeFiles(plugin, { ...pluginSource('Tool'), ...pluginBuilds('Tool', 'built here\n') })
    const { version: end } = await store.snapshot({ ...meta('turn'), turnStart: start.id })
    const blob = (await store.git.text(['rev-parse', `${end.id}:Plugins/Lost/Lost.uplugin`])).trim()
    await rm(join(root, 'store', 'objects', blob.slice(0, 2), blob.slice(2)))
    expect(await store.changes(end)).toEqual(Object.keys(pluginSource('Tool')).map(file => ({ path: `Plugins/Tool/${file}`, change: 'added' })))
    await store.applyChange(end, start)
    expect(await textsBelow(plugin)).toEqual(builtPlugin('Tool'))
  })

  it.skipIf(process.platform === 'win32')('goes on saving versions once a plugin\'s folder is a link to one elsewhere', async () => {
    const plugin = join(project, 'Plugins', 'Tool')
    await addUnrealPlugin(plugin)
    const store = await open()
    await store.snapshot(meta('timer'))
    await rename(plugin, join(root, 'Tool'))
    await symlink(join(root, 'Tool'), plugin)
    const { version } = await store.snapshot(meta('timer'))
    expect(await filesOf(store, version)).toEqual(['Plugins/Tool', 'project.godot', 'scenes/main.tscn'])
  })

  it('leaves out a folder that Unreal Engine makes while the version is being saved', async () => {
    await writeFile(join(project, 'Race.uproject'), '{}\n')
    const store = await open()
    await store.snapshot(meta('turn'))
    await mkdir(join(project, 'Saved'))
    await writeFile(join(project, 'Saved', 'Race.log'), 'log\n')
    // The rules of that version already name the folder.
    expect(await store.holdsNewFiles()).toBe(false)
  })

  it('undoes the turn that put an Unreal project into the folder while its game goes on writing', async () => {
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    await addUnrealProject(project)
    const { version: end } = await store.snapshot({ ...meta('turn'), turnStart: start.id })
    expect(await store.changes(end)).toEqual([{ path: 'Content/Saved/Hero.uasset', change: 'added' }, { path: 'Race.uproject', change: 'added' }])
    await writeFile(join(project, 'Saved', 'Logs', 'Race.log'), 'a new log\n')
    expect((await store.snapshot(meta('timer'))).created).toBe(false)
    expect((await store.applyChange(end, start)).changed).toEqual([{ path: 'Content/Saved/Hero.uasset', change: 'deleted' }, { path: 'Race.uproject', change: 'deleted' }])
    expect(await readFile(join(project, 'Saved', 'Logs', 'Race.log'), 'utf8')).toBe('a new log\n')
  })

  it.each([
    ['the project folder', ''], ['a nested Git repository', 'cloned'],
  ])('keeps what Unreal Engine wrote in %s out of versions after its .uproject file is gone and the app restarted, until it is gone from disk', async (_, place) => {
    const folder = join(project, place)
    const { version: before } = await (await open()).snapshot(meta('turn-start'))
    await addUnrealProject(folder)
    if (place !== '') await userGit(folder, 'init', '--quiet', '--template=')
    const { version: made } = await (await open()).snapshot(meta('turn'))
    // Each way takes the .uproject file away, and the store opens anew for the versions after it.
    const ways: readonly (readonly [string, (store: VersionStore) => Promise<unknown>])[] = [
      ['restore to before the project', store => store.restore(before)],
      ['deletion', () => rm(join(folder, 'Race.uproject'))],
      ['move into a subfolder', async () => {
        await mkdir(join(folder, 'Race'))
        await rename(join(folder, 'Race.uproject'), join(folder, 'Race', 'Race.uproject'))
      }],
    ]
    for (const [way, takeAway] of ways) {
      const store = await open()
      await store.restore(made)
      await store.snapshot(meta('restore'), { force: true })
      await takeAway(store)
      // Git's index holds the file that is gone until the first version after it.
      await (await open()).snapshot(meta('timer'))
      await writeFile(join(folder, 'Saved', 'Logs', 'Race.log'), `${way}\n`)
      const { version } = await (await open()).snapshot(meta('timer'), { force: true })
      const files = await filesOf(store, version)
      expect(files.filter(file => /(?:^|\/)(?:Binaries|DerivedDataCache|Intermediate)\/|\.log$/u.test(file)), way).toEqual([])
      expect(await readFile(join(folder, 'Saved', 'Logs', 'Race.log'), 'utf8')).toBe(`${way}\n`)
    }
    // Once the project is gone with its folders, a new one of such a name is the game's own.
    const store = await open()
    await store.restore(made)
    await store.snapshot(meta('restore'), { force: true })
    for (const name of ['Binaries', 'DerivedDataCache', 'Intermediate', 'Race.uproject', 'Saved']) await rm(join(folder, name), { recursive: true })
    await store.snapshot(meta('timer'))
    await mkdir(join(folder, 'Saved'))
    await writeFile(join(folder, 'Saved', 'slots.tres'), '[gd_resource format=3]\n')
    const { version } = await store.snapshot(meta('timer'))
    expect(await store.changes(version)).toEqual([{ path: posix.join(place, 'Saved/slots.tres'), change: 'added' }])
  })

  it('brings back the game\'s own folder of such a name from before an Unreal project took its place, and goes on saving it', async () => {
    const own = join(project, 'Saved', 'slots.tres')
    await mkdir(dirname(own))
    await writeFile(own, '[gd_resource format=3]\n')
    const store = await open()
    const { version: before } = await store.snapshot(meta('turn-start'))
    await rm(dirname(own), { recursive: true })
    await writeFile(join(project, 'Race.uproject'), '{}\n')
    const { version: after } = await store.snapshot({ ...meta('turn'), turnStart: before.id })
    const back = [{ path: 'Race.uproject', change: 'deleted' }, { path: 'Saved/slots.tres', change: 'added' }]
    expect((await store.applyChange(after, before)).changed).toEqual(back)
    expect(await filesOf(store, (await store.snapshot(meta('undo'))).version)).toContain('Saved/slots.tres')
    await store.restore(after)
    await store.snapshot(meta('restore'))
    expect((await store.restore(before)).changed).toEqual(back)
    expect(await filesOf(store, (await store.snapshot(meta('restore'))).version)).toContain('Saved/slots.tres')
  })

  it('leaves the folders that Unreal Engine fills as the project has them, also where versions of an earlier release hold them', async () => {
    const { version: before } = await (await open()).snapshot(meta('turn-start'))
    await addUnrealProject(project)
    const made = await saveWithUnrealFolders({ ...meta('turn'), turnStart: before.id })
    const log = join(project, 'Saved', 'Logs', 'Race.log')
    await writeFile(log, 'the next log\n')
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    const played = await saveWithUnrealFolders({ ...meta('turn'), turnStart: made.id })
    const store = await open()
    expect(await filesOf(store, played)).toEqual(expect.arrayContaining(['Binaries/Mac/Race', 'Race.uproject', 'Saved/Logs/Race.log']))
    // Holding them is no reason to keep a version from uploading.
    expect(await store.holdsDropped(played)).toBe(false)
    await writeFile(log, 'a new log\n')
    expect((await store.snapshot(meta('timer'))).created).toBe(false)
    await writeFile(join(project, 'enemy.gd'), 'extends Node\n')
    const { version: later } = await store.snapshot(meta('turn'))
    expect(await filesOf(store, later)).toEqual(['Content/Saved/Hero.uasset', 'Race.uproject', 'enemy.gd', 'player.gd', 'project.godot', 'scenes/main.tscn'])
    expect(await store.changes(later)).toEqual([{ path: 'enemy.gd', change: 'added' }])

    expect(await store.applyChange(played, made)).toEqual({ changed: [{ path: 'player.gd', change: 'deleted' }], kept: undefined })
    await store.snapshot(meta('undo'))
    const removed = [{ path: 'Content/Saved/Hero.uasset', change: 'deleted' }, { path: 'Race.uproject', change: 'deleted' }]
    expect(await store.applyChange(made, before)).toEqual({ changed: removed, kept: undefined })
    await store.snapshot(meta('undo'))
    expect(await readFile(log, 'utf8')).toBe('a new log\n')
    // A restore writes only what the project lacks.
    await rm(join(project, 'Binaries', 'Mac'), { recursive: true })
    expect(await store.restore(made)).toEqual({
      changed: [
        { path: 'Binaries/Mac/Race', change: 'added' }, { path: 'Content/Saved/Hero.uasset', change: 'added' },
        { path: 'enemy.gd', change: 'deleted' }, { path: 'Race.uproject', change: 'added' },
      ],
      kept: undefined,
    })
    expect(await readFile(log, 'utf8')).toBe('a new log\n')
    expect(await filesOf(store, (await store.snapshot(meta('restore'), { force: true })).version)).not.toContain('Binaries/Mac/Race')
    expect(await store.restore(before)).toEqual({ changed: removed, kept: undefined })
    expect(await readFile(log, 'utf8')).toBe('a new log\n')
    expect(await readFile(join(project, 'Binaries', 'Mac', 'Race'), 'utf8')).toBe('Binaries/Mac/Race\n')
  })

  it('leaves out the folders that Unreal Engine filled also where the .uproject file went before the first version since an earlier release', async () => {
    await addUnrealProject(project)
    await saveWithUnrealFolders(meta('turn'))
    await rm(join(project, 'Race.uproject'))
    const store = await open()
    const { version } = await store.snapshot(meta('timer'))
    expect(await store.changes(version)).toEqual([{ path: 'Race.uproject', change: 'deleted' }])
    expect(await filesOf(store, version)).toEqual(['Content/Saved/Hero.uasset', 'project.godot', 'scenes/main.tscn'])
  })

  it('saves a folder that Unreal Engine fills where the project\'s .gitignore lets it in', async () => {
    await addUnrealProject(project)
    await writeFile(join(project, '.gitignore'), '!/Saved/\n')
    const store = await open()
    const { version: first } = await store.snapshot(meta('timer'))
    expect(await filesOf(store, first)).toEqual(['.gitignore', 'Content/Saved/Hero.uasset', 'Race.uproject', 'Saved/Logs/Race.log', 'project.godot', 'scenes/main.tscn'])
    const log = join(project, 'Saved', 'Logs', 'Race.log')
    await writeFile(log, 'a new log\n')
    await store.snapshot(meta('timer'))
    expect((await store.restore(first)).changed).toEqual([{ path: 'Saved/Logs/Race.log', change: 'modified' }])
    await rm(log)
    expect(await store.changes((await store.snapshot(meta('timer'))).version)).toEqual([{ path: 'Saved/Logs/Race.log', change: 'deleted' }])
  })

  it('keeps the caches of games below the project folder out of versions, also in a nested Git repository, and their records in', async () => {
    const files = { 'project.godot': 'config_version=5\n', '.wasdengine/music.json': '{}\n' }
    for (const folder of ['game', 'demos/cloned']) {
      await writeFiles(join(project, folder), { ...files, '.godot/imported/x.ctex': 'cache', '.wasdengine/sheets/props.png': 'sheet' })
    }
    await userGit(join(project, 'demos', 'cloned'), 'init', '--quiet', '--template=')
    // The patterns of caches match nothing in the project folder itself, where `patterns` alone decide.
    await writeFiles(project, { '.godot/uid_cache.bin': 'cache', '.wasdengine/later.json': '{}\n' })
    const store = await open()
    expect(await filesOf(store, (await store.snapshot(meta('timer'))).version)).toEqual([
      '.wasdengine/later.json', 'demos/cloned/.wasdengine/music.json', 'demos/cloned/project.godot', 'game/.wasdengine/music.json',
      'game/project.godot', 'project.godot', 'scenes/main.tscn',
    ])
  })

  it('leaves the caches of a game below the project folder as the project has them, also where versions of an earlier release hold them', async () => {
    const cache = join(project, 'game', '.godot', 'uid_cache.bin')
    const earlier = await openEarlier()
    const { version: before } = await earlier.snapshot(meta('turn-start'))
    await writeFiles(join(project, 'game'), {
      'project.godot': 'config_version=5\n', 'player.gd': 'one\n', '.godot/uid_cache.bin': 'cache 1', '.godot/imported/old.ctex': 'texture',
      '.wasdengine/music.json': '{}\n', '.wasdengine/web/index.pck': 'build 1',
    })
    const { version: made } = await earlier.snapshot({ ...meta('turn'), turnStart: before.id })
    await writeFiles(join(project, 'game'), { 'player.gd': 'two\n', '.godot/uid_cache.bin': 'cache 2', '.wasdengine/web/index.pck': 'build 2' })
    const { version: played } = await earlier.snapshot({ ...meta('turn'), turnStart: made.id })
    expect(await filesOf(earlier, played)).toEqual(expect.arrayContaining(['game/.godot/uid_cache.bin', 'game/.wasdengine/web/index.pck']))

    // The editor goes on with its cache, and deletes a file of it.
    const store = await open()
    await writeFile(cache, 'cache 3')
    await rm(join(project, 'game', '.godot', 'imported'), { recursive: true })
    expect(await store.snapshot(meta('timer'))).toEqual({ version: played, created: false })
    await writeFile(join(project, 'game', 'enemy.gd'), 'enemy\n')
    const { version: later } = await store.snapshot(meta('turn'))
    expect(await filesOf(store, later)).toEqual([
      'game/.wasdengine/music.json', 'game/enemy.gd', 'game/player.gd', 'game/project.godot', 'project.godot', 'scenes/main.tscn',
    ])
    expect(later.filesChanged).toBe(1)
    expect(await store.changes(later)).toEqual([{ path: 'game/enemy.gd', change: 'added' }])
    expect([await store.holdsDropped(played), await store.holdsDropped(later)]).toEqual([true, false])

    expect(await store.applyChange(played, made)).toEqual({ changed: [{ path: 'game/player.gd', change: 'modified' }], kept: undefined })
    await store.snapshot(meta('undo'))
    // A restore writes no old cache beside the one that the editor keeps, not even a file or a folder that is gone from it.
    await rm(join(project, 'game', '.wasdengine', 'web'), { recursive: true })
    expect(await store.restore(played)).toEqual({
      changed: [{ path: 'game/enemy.gd', change: 'deleted' }, { path: 'game/player.gd', change: 'modified' }], kept: undefined,
    })
    expect(await textsBelow(join(project, 'game'))).toEqual({
      'project.godot': 'config_version=5\n', 'player.gd': 'two\n', '.godot/uid_cache.bin': 'cache 3', '.wasdengine/music.json': '{}\n',
    })
    await store.snapshot(meta('restore'))
    expect((await store.restore(before)).changed.map(file => file.path)).toEqual(['game/.wasdengine/music.json', 'game/player.gd', 'game/project.godot'])
    expect(await textsBelow(join(project, 'game'))).toEqual({ '.godot/uid_cache.bin': 'cache 3' })
  })

  it('writes the caches that a version of an earlier release holds where the project folder lacks their game', async () => {
    await writeFiles(join(project, 'game'), { 'project.godot': 'config_version=5\n', '.godot/uid_cache.bin': 'cache 1' })
    const { version } = await (await openEarlier()).snapshot(meta('turn'))
    await rm(join(project, 'game'), { recursive: true })
    const store = await open()
    await store.snapshot(meta('timer'))
    expect((await store.restore(version)).changed).toEqual([
      { path: 'game/.godot/uid_cache.bin', change: 'added' }, { path: 'game/project.godot', change: 'added' },
    ])
    expect(await readFile(join(project, 'game', '.godot', 'uid_cache.bin'), 'utf8')).toBe('cache 1')
    expect(await filesOf(store, (await store.snapshot(meta('restore'))).version)).toEqual(['game/project.godot', 'project.godot', 'scenes/main.tscn'])
  })

  it('stops versioning the files that hold secrets which an earlier version holds, and leaves them on disk', async () => {
    await mkdir(join(project, 'keys'))
    await writeFile(join(project, '.env'), 'KEY=1\n')
    await writeFile(join(project, '.env.example'), 'KEY=\n')
    await writeFile(join(project, 'keys', 'server.pem'), 'private\n')
    await writeFile(join(project, 'keys', 'public.pem'), 'public\n')
    await writeFile(join(project, 'notes.txt'), 'one\n')
    const { version: before } = await (await openEarlier()).snapshot(meta('turn'))
    // The project lets its public certificate in, and ignores its notes only after a version holds them.
    await writeFile(join(project, '.gitignore'), '!keys/public.pem\nnotes.txt\n')
    await writeFile(join(project, '.env'), 'KEY=2\n')
    await writeFile(join(project, 'notes.txt'), 'two\n')
    const store = await open()
    const { version: after } = await store.snapshot(meta('turn'))
    expect(await filesOf(store, after)).toEqual(['.env.example', '.gitignore', 'keys/public.pem', 'notes.txt', 'project.godot', 'scenes/main.tscn'])
    expect([await store.holdsDropped(before), await store.holdsDropped(after)]).toEqual([true, false])
    // A secret that versions stopped holding was not deleted.
    expect(await store.changes(after)).toEqual([{ path: '.gitignore', change: 'added' }, { path: 'notes.txt', change: 'modified' }])
    expect(after.filesChanged).toBe(2)
    expect(await readFile(join(project, '.env'), 'utf8')).toBe('KEY=2\n')
    expect(await readFile(join(project, 'keys', 'server.pem'), 'utf8')).toBe('private\n')
    // The store never read the secret's new text.
    const blob = (await store.git.text(['hash-object', '--stdin'], { input: 'KEY=2\n' })).trim()
    expect((await store.git.run({ args: ['cat-file', '-e', blob], allowExit: [1] })).exitCode).toBe(1)
    await writeFile(join(project, '.env'), 'KEY=3\n')
    expect((await store.snapshot(meta('timer'))).created).toBe(false)
  })

  it('saves no version when only the secrets of the newest one are left out, unless told to', async () => {
    await writeFile(join(project, '.env'), 'KEY=1\n')
    const { version: before } = await (await openEarlier()).snapshot(meta('turn'))
    const store = await open()
    expect(await store.snapshot(meta('timer'))).toEqual({ version: before, created: false })
    const { version: after } = await store.snapshot(meta('timer'), { force: true })
    expect(after).toMatchObject({ basedOn: before.id, filesChanged: 0 })
    expect(await store.holdsDropped(after)).toBe(false)
  })

  it('restores an earlier version without changing the secrets the folder has, and gives back one that it lacks', async () => {
    await mkdir(join(project, 'keys'))
    await writeFile(join(project, '.env'), 'KEY=1\n')
    await writeFile(join(project, 'keys', 'server.pem'), 'private\n')
    const { version: before } = await (await openEarlier()).snapshot(meta('turn'))
    const store = await open()
    await writeFile(join(project, '.env'), 'KEY=2\n')
    await rm(join(project, 'keys'), { recursive: true })
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    const { version: after } = await store.snapshot(meta('turn'))
    expect(await store.restore(before)).toEqual({
      changed: [{ path: 'keys/server.pem', change: 'added' }, { path: 'player.gd', change: 'deleted' }], kept: undefined,
    })
    expect(await readFile(join(project, '.env'), 'utf8')).toBe('KEY=2\n')
    expect(await readFile(join(project, 'keys', 'server.pem'), 'utf8')).toBe('private\n')
    // The version after the restore leaves them out again, and one without them deletes neither.
    expect(await filesOf(store, (await store.snapshot(meta('restore'), { force: true })).version)).toEqual(['project.godot', 'scenes/main.tscn'])
    expect((await store.restore(after)).changed).toEqual([{ path: 'player.gd', change: 'added' }])
    expect(await readFile(join(project, '.env'), 'utf8')).toBe('KEY=2\n')
    expect(await readFile(join(project, 'keys', 'server.pem'), 'utf8')).toBe('private\n')
  })

  it('restores a file that holds secrets when asked for it by name, and leaves it out of the next version', async () => {
    await writeFile(join(project, '.env'), 'KEY=1\n')
    const { version: before } = await (await openEarlier()).snapshot(meta('turn'))
    const store = await open()
    await writeFile(join(project, '.env'), 'KEY=2\n')
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    await store.snapshot(meta('turn'))
    const { changed, kept } = await store.restore(before, ['.env'])
    expect(changed).toEqual([{ path: '.env', change: 'added' }])
    expect(await readFile(join(project, '.env'), 'utf8')).toBe('KEY=1\n')
    expect(await readFile(join(project, ...(kept?.folder ?? '').split('/'), '.env'), 'utf8')).toBe('KEY=2\n')
    expect((await store.snapshot(meta('timer'))).created).toBe(false)
  })

  it('undoes a turn of an earlier version without changing the secrets it changed', async () => {
    await writeFile(join(project, '.env'), 'KEY=1\n')
    await writeFile(join(project, 'notes.txt'), 'one\n')
    const earlier = await openEarlier()
    const { version: start } = await earlier.snapshot(meta('turn-start'))
    await writeFile(join(project, '.env'), 'KEY=2\n')
    await writeFile(join(project, 'notes.txt'), 'two\n')
    const { version: end } = await earlier.snapshot({ ...meta('turn'), turnStart: start.id })
    const store = await open()
    await writeFile(join(project, '.env'), 'KEY=3\n')
    await store.snapshot(meta('timer'))
    expect(await store.applyChange(end, start)).toEqual({ changed: [{ path: 'notes.txt', change: 'modified' }], kept: undefined })
    expect(await readFile(join(project, 'notes.txt'), 'utf8')).toBe('one\n')
    expect(await readFile(join(project, '.env'), 'utf8')).toBe('KEY=3\n')
  })

  it('reads no Git configuration but the store\'s own', async () => {
    const config = join(root, 'user-config')
    await writeFile(config, '[core]\n\tautocrlf = true\n[alias]\n\tst = status\n')
    vi.stubEnv('GIT_CONFIG_GLOBAL', config)
    vi.stubEnv('GIT_CONFIG_SYSTEM', config)
    const store = await open()
    const entries = (await store.git.text(['config', '--list', '--show-scope', '-z'])).split('\0')
    const scopes = new Set(entries.filter((_, index) => index % 2 === 0 && index < entries.length - 1))
    expect([...scopes].sort()).toEqual(['command', 'local'])
    expect((await store.git.text(['config', '--get', 'core.autocrlf'])).trim()).toBe('false')
  })

  it('leaves out what the user\'s own Git ignores outside .gitignore files: its info/exclude and the global ignore file', async () => {
    await userGit(project, 'init', '--quiet', '--template=')
    await mkdir(join(project, '.git', 'info'), { recursive: true })
    await writeFile(join(project, '.git', 'info', 'exclude'), 'secret.txt\n')
    const ignoreFile = join(root, 'global-ignore')
    await writeFile(ignoreFile, '*.psd\n')
    const config = join(root, 'global-config')
    await writeFile(config, `[core]\n\texcludesFile = ${ignoreFile.replaceAll('\\', '/')}\n`)
    vi.stubEnv('GIT_CONFIG_GLOBAL', config)
    await writeFile(join(project, 'secret.txt'), 'x')
    await writeFile(join(project, 'art.psd'), 'x')
    const store = await open()
    const { version } = await store.snapshot(meta('turn-start'))
    expect((await store.changes(version)).map(file => file.path)).toEqual(['project.godot', 'scenes/main.tscn'])
  })

  it('keeps the files of nested Git repositories as ordinary files, whether or not they have a commit', async () => {
    const tool = join(project, 'addons', 'tool')
    const draft = join(project, 'addons', 'draft')
    await mkdir(join(tool, 'build'), { recursive: true })
    await mkdir(draft, { recursive: true })
    await writeFile(join(tool, 'plugin.gd'), 'extends EditorPlugin\n')
    await writeFile(join(tool, '.gitignore'), 'build/\n')
    await writeFile(join(tool, 'build', 'out.bin'), 'built')
    await writeFile(join(draft, 'idea.gd'), 'extends Node\n')
    await userGit(tool, 'init', '--quiet', '--template=')
    await userGit(tool, 'add', '.')
    await userGit(tool, 'commit', '--quiet', '-m', 'First')
    await userGit(draft, 'init', '--quiet', '--template=')
    const store = await open()
    const { version } = await store.snapshot(meta('turn-start'))
    expect((await store.changes(version)).map(file => file.path)).toEqual([
      'addons/draft/idea.gd', 'addons/tool/.gitignore', 'addons/tool/plugin.gd', 'project.godot', 'scenes/main.tscn',
    ])
    await writeFile(join(tool, 'plugin.gd'), 'extends EditorPlugin\n# changed\n')
    const { version: next } = await store.snapshot(meta('turn'))
    expect(await store.changes(next)).toEqual([{ path: 'addons/tool/plugin.gd', change: 'modified' }])
    // A version of the nested files restores as files, not as a link to the nested repository's commit.
    await store.restore(version)
    expect(await readFile(join(tool, 'plugin.gd'), 'utf8')).toBe('extends EditorPlugin\n')
  })

  it('keeps the files of a nested Git repository without a commit where versions hold nothing else beside it', async () => {
    const folders = ['Plugins/Vendor/Tool', 'addons/draft']
    for (const folder of folders) {
      await writeFiles(join(project, folder), { 'main.txt': `${folder}\n` })
      await userGit(join(project, folder), 'init', '--quiet', '--template=')
    }
    const store = await open()
    const { version } = await store.snapshot(meta('turn-start'))
    expect(await filesOf(store, version)).toEqual([...folders.map(folder => `${folder}/main.txt`), 'project.godot', 'scenes/main.tscn'])
  })

  it('keeps bytes exactly, line endings and encodings included, whatever the project\'s .gitattributes says', async () => {
    await writeFile(join(project, '.gitattributes'), '* text=auto eol=lf\n*.gd filter=lfs\n*.txt working-tree-encoding=UTF-16\n*.cfg ident\n')
    await writeFile(join(project, 'crlf.gd'), 'a\r\nb\r\n')
    await writeFile(join(project, 'plain.txt'), 'plain\n')
    await writeFile(join(project, 'id.cfg'), 'version = "$Id$"\n')
    const store = await open()
    const { version } = await store.snapshot(meta('turn-start'))
    expect((await store.readFile(version, 'crlf.gd'))?.toString('utf8')).toBe('a\r\nb\r\n')
    expect((await store.readFile(version, 'plain.txt'))?.toString('utf8')).toBe('plain\n')
    for (const file of ['crlf.gd', 'plain.txt', 'id.cfg']) await writeFile(join(project, file), 'changed')
    await store.snapshot(meta('turn'))
    await store.restore(version)
    expect(await readFile(join(project, 'crlf.gd'), 'utf8')).toBe('a\r\nb\r\n')
    expect(await readFile(join(project, 'plain.txt'), 'utf8')).toBe('plain\n')
    expect(await readFile(join(project, 'id.cfg'), 'utf8')).toBe('version = "$Id$"\n')
  })

  it('restores a whole version, deleting files it lacks and leaving excluded files alone', async () => {
    const store = await open()
    const { version: before } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    await writeFile(join(project, 'scenes', 'main.tscn'), '[gd_scene format=3]\n[node name="Main"]\n')
    await mkdir(join(project, '.godot'))
    await writeFile(join(project, '.godot', 'cache'), 'kept')
    await store.snapshot(meta('turn', 'Add a player'))
    expect(await store.restore(before)).toEqual({
      changed: [{ path: 'player.gd', change: 'deleted' }, { path: 'scenes/main.tscn', change: 'modified' }], kept: undefined,
    })
    await expect(stat(join(project, 'player.gd'))).rejects.toThrow()
    expect(await readFile(join(project, 'scenes', 'main.tscn'), 'utf8')).toBe('[gd_scene format=3]\n')
    expect(await readFile(join(project, '.godot', 'cache'), 'utf8')).toBe('kept')
    expect((await store.snapshot(meta('restore'), { force: true })).created).toBe(true)
  })

  it('restores one file and deletes a file the version lacks', async () => {
    const store = await open()
    const { version: before } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'scenes', 'main.tscn'), 'changed\n')
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    await store.snapshot(meta('turn'))
    expect((await store.restore(before, ['scenes/main.tscn'])).changed).toEqual([{ path: 'scenes/main.tscn', change: 'modified' }])
    expect(await readFile(join(project, 'scenes', 'main.tscn'), 'utf8')).toBe('[gd_scene format=3]\n')
    expect(await readFile(join(project, 'player.gd'), 'utf8')).toBe('extends Node\n')
    await store.restore(before, ['player.gd'])
    await expect(stat(join(project, 'player.gd'))).rejects.toThrow()
  })

  it('moves files no version holds out of a restore\'s way, into a kept folder that versions leave out', async () => {
    await writeFile(join(project, 'data.bin'), 'small\n')
    await mkdir(join(project, 'level'))
    await writeFile(join(project, 'level', 'one.tscn'), 'one\n')
    const store = await open()
    const { version: before } = await store.snapshot(meta('turn-start'))
    await rm(join(project, 'data.bin'))
    await rm(join(project, 'level'), { recursive: true })
    await store.snapshot(meta('turn'))
    // Files too large for versions take the places of a file and of a folder that the earlier version holds.
    await writeFile(join(project, 'data.bin'), Buffer.alloc(LARGE, 1))
    await writeFile(join(project, 'level'), Buffer.alloc(LARGE, 2))
    await store.snapshot(meta('timer'))
    const restored = await store.restore(before)
    expect(restored.changed).toEqual([{ path: 'data.bin', change: 'added' }, { path: 'level/one.tscn', change: 'added' }])
    if (restored.kept === undefined) throw new Error('nothing was kept')
    expect(restored.kept.paths).toEqual(['data.bin', 'level'])
    expect(restored.kept.folder).toMatch(/^\.wasdengine\/kept\/\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/u)
    const kept = join(project, ...restored.kept.folder.split('/'))
    expect((await stat(join(kept, 'data.bin'))).size).toBe(LARGE)
    expect((await stat(join(kept, 'level'))).size).toBe(LARGE)
    expect(await readFile(join(project, 'data.bin'), 'utf8')).toBe('small\n')
    expect(await readFile(join(project, 'level', 'one.tscn'), 'utf8')).toBe('one\n')
    expect(await readFile(join(project, '.wasdengine', 'kept', '.gitignore'), 'utf8')).toBe('*\n')
    const { version: after } = await store.snapshot(meta('restore'), { force: true })
    expect(after.tree).toBe(before.tree)
  })

  it('replaces a folder that holds only versioned files without keeping anything', async () => {
    await writeFile(join(project, 'notes'), 'a file\n')
    const store = await open()
    const { version: before } = await store.snapshot(meta('turn-start'))
    await rm(join(project, 'notes'))
    await mkdir(join(project, 'notes'))
    await writeFile(join(project, 'notes', 'one.txt'), 'one\n')
    await store.snapshot(meta('turn'))
    expect(await store.restore(before)).toEqual({
      changed: [{ path: 'notes', change: 'added' }, { path: 'notes/one.txt', change: 'deleted' }], kept: undefined,
    })
    expect(await readFile(join(project, 'notes'), 'utf8')).toBe('a file\n')
  })

  it.skipIf(!foldsCase)('follows a file renamed only in letter case and restores the spelling a version holds', async () => {
    await writeFile(join(project, 'Player.gd'), 'extends Node\n')
    const store = await open()
    const { version: before } = await store.snapshot(meta('turn-start'))
    await rename(join(project, 'Player.gd'), join(project, 'player.gd'))
    const { version: renamed } = await store.snapshot(meta('turn'))
    expect(new Set(await store.changes(renamed))).toEqual(new Set([{ path: 'Player.gd', change: 'deleted' }, { path: 'player.gd', change: 'added' }]))
    expect((await store.restore(before)).kept).toBeUndefined()
    expect((await readdir(project)).filter(name => name.toLowerCase() === 'player.gd')).toEqual(['Player.gd'])
    expect(await readFile(join(project, 'Player.gd'), 'utf8')).toBe('extends Node\n')
    expect((await store.snapshot(meta('restore'))).version.tree).toBe(before.tree)
  })

  it('undoes a turn and keeps later changes that combine with it', async () => {
    await writeFile(join(project, 'notes.txt'), 'one\ntwo\nthree\nfour\nfive\n')
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'notes.txt'), 'one\nTWO\nthree\nfour\nfive\n')
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    await rm(join(project, 'scenes', 'main.tscn'))
    const { version: end } = await store.snapshot({ ...meta('turn', 'Change things'), turnStart: start.id })
    await writeFile(join(project, 'notes.txt'), 'one\nTWO\nthree\nfour\nFIVE\n')
    await store.snapshot(meta('timer'))
    expect(await store.applyChange(end, start)).toEqual({
      changed: [{ path: 'notes.txt', change: 'modified' }, { path: 'player.gd', change: 'deleted' }, { path: 'scenes/main.tscn', change: 'added' }],
      kept: undefined,
    })
    expect(await readFile(join(project, 'notes.txt'), 'utf8')).toBe('one\ntwo\nthree\nfour\nFIVE\n')
    expect(await readFile(join(project, 'scenes', 'main.tscn'), 'utf8')).toBe('[gd_scene format=3]\n')
  })

  it.skipIf(!foldsCase)('undoes a turn that renamed a file only in letter case, with its other changes', async () => {
    await writeFiles(project, { 'scripts/player.gd': 'player\n', 'scripts/enemy.gd': 'enemy\n' })
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    await rename(join(project, 'scripts', 'player.gd'), join(project, 'scripts', 'Player.gd'))
    await writeFiles(project, { 'scripts/enemy.gd': 'changed\n', 'scripts/new.gd': 'new\n' })
    const { version: end } = await store.snapshot({ ...meta('turn'), turnStart: start.id })
    expect((await store.applyChange(end, start)).kept).toBeUndefined()
    expect(await textsBelow(join(project, 'scripts'))).toEqual({ 'player.gd': 'player\n', 'enemy.gd': 'enemy\n' })
    expect((await store.snapshot(meta('undo'))).version.tree).toBe(start.tree)
  })

  it('undoes a turn that put a folder where a file was and a file where a folder was', async () => {
    const files = { 'data': 'a file\n', 'levels/one.txt': 'one\n', 'levels/two.txt': 'two\n' }
    await writeFiles(project, files)
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    for (const name of ['data', 'levels']) await rm(join(project, name), { recursive: true })
    await writeFiles(project, { 'data/a.txt': 'a\n', 'levels': 'a file\n' })
    const { version: end } = await store.snapshot({ ...meta('turn'), turnStart: start.id })
    expect((await store.applyChange(end, start)).kept).toBeUndefined()
    expect(await textsBelow(project)).toEqual({ ...files, 'project.godot': 'config_version=5\n', 'scenes/main.tscn': '[gd_scene format=3]\n' })
    expect((await store.snapshot(meta('undo'))).version.tree).toBe(start.tree)
  })

  it.skipIf(process.platform === 'win32')('keeps a later change of a file\'s executable bit when it undoes a turn', async () => {
    await writeFile(join(project, 'build.sh'), 'one\ntwo\nthree\nfour\nfive\n')
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'build.sh'), 'one\nTWO\nthree\nfour\nfive\n')
    const { version: end } = await store.snapshot({ ...meta('turn'), turnStart: start.id })
    await writeFile(join(project, 'build.sh'), 'one\nTWO\nthree\nfour\nFIVE\n')
    await chmod(join(project, 'build.sh'), 0o755)
    await store.snapshot(meta('timer'))
    expect((await store.applyChange(end, start)).changed).toEqual([{ path: 'build.sh', change: 'modified' }])
    expect(await readFile(join(project, 'build.sh'), 'utf8')).toBe('one\ntwo\nthree\nfour\nFIVE\n')
    expect((await stat(join(project, 'build.sh'))).mode & 0o111).not.toBe(0)
  })

  it('refuses to undo a turn whose file changed again in the same place, and changes nothing', async () => {
    await writeFile(join(project, 'notes.txt'), 'one\n')
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'notes.txt'), 'two\n')
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    const { version: end } = await store.snapshot(meta('turn'))
    await writeFile(join(project, 'notes.txt'), 'three\n')
    await store.snapshot(meta('timer'))
    await expect(store.applyChange(end, start)).rejects.toEqual(new UndoConflictError(['notes.txt']))
    expect(await readFile(join(project, 'player.gd'), 'utf8')).toBe('extends Node\n')
    expect(await readFile(join(project, 'notes.txt'), 'utf8')).toBe('three\n')
  })

  it('refuses to undo a turn whose file changed again in many places, and changes nothing', async () => {
    // Twelve changed lines, each five unchanged lines from the next, so that the merge counts twelve conflicts.
    const text = (word: string): string => Array.from({ length: 72 }, (_, index) => index % 6 === 0 ? `${word} ${index}\n` : `line ${index}\n`).join('')
    await writeFile(join(project, 'notes.txt'), text('one'))
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'notes.txt'), text('two'))
    const { version: end } = await store.snapshot(meta('turn'))
    await writeFile(join(project, 'notes.txt'), text('three'))
    await store.snapshot(meta('timer'))
    await expect(store.applyChange(end, start)).rejects.toEqual(new UndoConflictError(['notes.txt']))
    expect(await readFile(join(project, 'notes.txt'), 'utf8')).toBe(text('three'))
  })

  it('reports each file it may not touch as a conflict, and changes nothing', async () => {
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    await writeFile(join(project, 'enemy.gd'), 'extends Node\n')
    const { version: end } = await store.snapshot({ ...meta('turn'), turnStart: start.id })
    await expect(store.applyChange(end, start, new Set(['enemy.gd', 'untouched.gd']))).rejects.toEqual(new UndoConflictError(['enemy.gd']))
    expect(await readFile(join(project, 'player.gd'), 'utf8')).toBe('extends Node\n')
  })

  it('combines another computer\'s change with this computer\'s, file by file', async () => {
    await writeFile(join(project, 'notes.txt'), 'one\ntwo\nthree\nfour\nfive\n')
    const store = await open()
    const { version: base } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'notes.txt'), 'one\ntwo\nthree\nfour\nFIVE\n')
    await writeFile(join(project, 'theirs.gd'), 'extends Node\n')
    const { version: theirs } = await store.snapshot(meta('turn'))
    await store.restore(base)
    await store.snapshot(meta('restore'), { force: true })
    await writeFile(join(project, 'notes.txt'), 'ONE\ntwo\nthree\nfour\nfive\n')
    await writeFile(join(project, 'mine.gd'), 'extends Node2D\n')
    await store.snapshot(meta('turn'))
    expect((await store.applyChange(base, theirs)).changed).toEqual([{ path: 'notes.txt', change: 'modified' }, { path: 'theirs.gd', change: 'added' }])
    expect(await readFile(join(project, 'notes.txt'), 'utf8')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n')
    expect(await readFile(join(project, 'mine.gd'), 'utf8')).toBe('extends Node2D\n')
  })

  it('tells whether files changed only toward a version, and how many of a version\'s files a folder holds', async () => {
    await writeFile(join(project, 'a.txt'), '1')
    await writeFile(join(project, 'b.txt'), '1')
    const store = await open()
    const { version: from } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'a.txt'), '2')
    await writeFile(join(project, 'b.txt'), '2')
    const { version: target } = await store.snapshot(meta('sync'))
    // A restore of `target` that stopped after its first file.
    await writeFile(join(project, 'b.txt'), '1')
    const { version: partway } = await store.snapshot(meta('timer'))
    expect(await store.changedToward(from, partway, target)).toBe(true)
    await writeFile(join(project, 'a.txt'), '3')
    const { version: other } = await store.snapshot(meta('timer'))
    expect(await store.changedToward(from, other, target)).toBe(false)
    expect(await store.filesPresent(target, 200)).toEqual({ checked: 4, found: 4 })
    await rm(join(project, 'a.txt'))
    expect(await store.filesPresent(target, 200)).toEqual({ checked: 4, found: 3 })
    expect((await store.filesPresent(target, 2)).checked).toBe(2)
  })

  it('moves versions to another store through a pack and lists them there', async () => {
    const store = await open()
    const { version: first } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    const { version: second } = await store.snapshot(meta('turn', 'Add a player'))
    const elsewhere = join(root, 'Elsewhere')
    await mkdir(elsewhere)
    const other = await open('other-store', elsewhere)
    const firstPack = join(root, 'first.pack')
    const secondPack = join(root, 'second.pack')
    await store.writePack([first.id], [], firstPack)
    const written = await store.writePack([second.id], [first.id], secondPack)
    expect(written.sha256).toMatch(/^[0-9a-f]{64}$/u)
    await other.readPack(firstPack)
    await other.readPack(secondPack)
    expect(await other.adopt([first.id, second.id, 'f'.repeat(40)])).toEqual([first.id, second.id])
    const received = await other.get(second.id)
    expect(received).toMatchObject({ label: 'Add a player', basedOn: first.id })
    if (received === undefined) throw new Error('missing')
    await other.restore(received)
    await other.setLatest(received)
    expect(await readFile(join(elsewhere, 'player.gd'), 'utf8')).toBe('extends Node\n')
    expect((await other.snapshot(meta('timer'))).created).toBe(false)
  })

  it('packs only the files the receiver lacks, and tells a version whose files a store lacks', async () => {
    await writeFile(join(project, 'art.png'), randomBytes(200 * 1024))
    const store = await open()
    const { version: first } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    const { version: second } = await store.snapshot(meta('turn'))
    const firstPack = join(root, 'first.pack')
    const secondPack = join(root, 'second.pack')
    expect((await store.writePack([first.id], [], firstPack)).bytes).toBeGreaterThan(200 * 1024)
    // The second version holds the first one's picture too, which the receiver has already.
    expect((await store.writePack([second.id], [first.id], secondPack)).bytes).toBeLessThan(4 * 1024)
    const elsewhere = join(root, 'Elsewhere')
    await mkdir(elsewhere)
    const other = await open('other-store', elsewhere)
    await other.readPack(secondPack)
    expect(await other.present([first.id, second.id])).toEqual([second.id])
    expect(await other.complete([second.id])).toBe(false)
    await other.readPack(firstPack)
    expect(await other.complete([first.id, second.id])).toBe(true)
  })

  it('prunes old versions to one per hour, then one per day, and keeps the ones it is told to', async () => {
    const store = await open()
    const versions = []
    for (let index = 0; index < 4; index++) {
      await writeFile(join(project, 'counter.txt'), String(index))
      versions.push((await store.snapshot(meta('timer'))).version)
    }
    const now = versions[3]!.createdAt
    // All four fall in one hour: under an all-versions window of 0 ms only the newest of the hour and the latest stay.
    const removed = await store.prune({ keepAllMs: -1, keepHourlyMs: 10 * 60 * 60 * 1000 }, new Set([versions[0]!.id]), now)
    expect(removed.sort()).toEqual([versions[1]!.id, versions[2]!.id].sort())
    await store.compact()
    expect((await store.list()).map(version => version.id)).toEqual([versions[3]!.id, versions[0]!.id])
  })

  it('keeps the version that started a kept turn, so the turn can still be undone', async () => {
    const store = await open()
    const { version: start } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'a.txt'), 'a')
    const { version: end } = await store.snapshot({ ...meta('turn'), turnStart: start.id })
    for (const name of ['b.txt', 'c.txt']) {
      await writeFile(join(project, name), name)
      await store.snapshot(meta('timer'))
    }
    const latest = await store.latest()
    const removed = await store.prune({ keepAllMs: -1, keepHourlyMs: 10 * 60 * 60 * 1000 }, new Set([end.id]), latest!.createdAt)
    expect(removed).not.toContain(start.id)
    expect(removed).not.toContain(end.id)
    expect(await store.get(start.id)).toBeDefined()
  })

  it('gives a store that an earlier release made, or whose making was cut short, the configuration it lacks', async () => {
    const earlier = await open()
    await earlier.git.run({ args: ['config', '--unset', 'core.commitGraph'] })
    await earlier.git.run({ args: ['config', 'core.autocrlf', 'true'] })
    const { git: stored } = await open()
    expect((await stored.text(['config', '--get', 'core.commitGraph'])).trim()).toBe('false')
    expect((await stored.text(['config', '--get', 'core.autocrlf'])).trim()).toBe('false')
  })

  it.skipIf(process.platform === 'win32')('keeps the compaction of removed versions due when it is ended, for the next opening of the store', async () => {
    const store = await open()
    for (const text of ['one', 'two']) {
      await writeFile(join(project, 'counter.txt'), text)
      await store.snapshot(meta('timer'))
    }
    expect(await store.compactDue()).toBe(false)
    const latest = await store.latest()
    expect(await store.prune({ keepAllMs: -1, keepHourlyMs: 10 * 60 * 60 * 1000 }, new Set(), latest!.createdAt)).toHaveLength(1)

    const { path, stuck } = await stuckGit(join(root, 'bin'), git!.path, 'gc')
    const closing = new AbortController()
    const slow = await VersionStore.open(path, join(root, 'store'), project, excludes, limits, new AbortController().signal)
    const compacted = expect(slow.compact(closing.signal)).rejects.toThrow('was cancelled')
    await stuck()
    closing.abort()
    await compacted

    const next = await open()
    expect(await next.compactDue()).toBe(true)
    await next.compact()
    expect(await next.compactDue()).toBe(false)
    expect((await next.list()).map(version => version.id)).toEqual([latest!.id])
  })

  it.skipIf(process.platform === 'win32')('leaves no pack file when packing is ended', async () => {
    const { path, stuck } = await stuckGit(join(root, 'bin'), git!.path, 'pack-objects')
    const store = await VersionStore.open(path, join(root, 'store'), project, excludes, limits, new AbortController().signal)
    const { version } = await store.snapshot(meta('timer'))
    const closing = new AbortController()
    const file = join(root, 'upload.pack')
    const packed = expect(store.writePack([version.id], [], file, closing.signal)).rejects.toThrow('was cancelled')
    await stuck()
    closing.abort()
    await packed
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('counts no files once the app closes, rather than too many', async () => {
    const closing = new AbortController()
    const store = await VersionStore.open(git!.path, join(root, 'store'), project, excludes, limits, closing.signal)
    expect(await store.pendingFiles(100, LARGE)).toMatchObject({ count: 2 })
    closing.abort()
    await expect(store.pendingFiles(100, LARGE)).rejects.toThrow()
  })
})
