/**
 * The add-ons that the set-up of WASD Engine's tools installs: what is missing of a tool, one progress over all of its
 * archives, the store folders and cached archives that installations in projects then use, and the user's switches.
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { WRONG_FILE_ADVICE } from '@deepseek-ai/dsh-game-mcp/kit'
import { Installation, type InstallationView } from '@deepseek-ai/dsh-game-tool-setup/installation'
import { afterEach, describe, expect, it } from 'vitest'
import { loadCatalog } from '../src/catalog.ts'
import { GameAddonManager } from '../src/manager.ts'
import { addonSetup, setupAddons } from '../src/setup.ts'
import type { GameAddonToolSetup } from '../src/types.ts'
import {
  CAMERA_ARCHIVE, entriesWithTreeAssets, fakeDownloads, OTHER_CAMERA_ARCHIVE, scratch, TREE_ASSETS_ARCHIVE, TREES_ARCHIVE, URLS,
  writeCatalog,
  writeProject, type FakeDownloads, type Scratch,
} from './fixtures.ts'

let dir: Scratch | undefined

afterEach(async () => {
  await dir?.cleanup()
  dir = undefined
})

const signal = new AbortController().signal

/** The size of the trees add-on and its asset pack together. */
const TREES_BYTES = TREES_ARCHIVE.byteLength + TREE_ASSETS_ARCHIVE.byteLength

/**
 * A manager of a catalog whose trees make people, as MakeHuman does, and whose cameras are the animation libraries.
 * @param downloads - the archives' downloads.
 */
async function setup(downloads: FakeDownloads = fakeDownloads()) {
  dir = await scratch('setup')
  const entries = entriesWithTreeAssets()
  // Without a setup script, which the test catalog has no file for.
  entries['test-trees']!.blender = { module: 'test_trees', kind: 'extension' }
  entries['test-trees']!.toolSetup = 'makehuman'
  for (const id of ['test-camera', 'other-camera']) entries[id]!.toolSetup = 'animations'
  const off = new Set<string>()
  const cacheDir = join(dir.root, 'archives')
  const manager = new GameAddonManager({
    catalog: await loadCatalog(await writeCatalog(dir.root, entries)),
    downloads: { cacheDir, host: downloads },
    blenderStore: join(dir.root, 'store'),
    assetsDir: join(dir.root, 'assets'),
    importProject: () => Promise.resolve({ issues: [] }),
    now: () => new Date('2026-11-11T12:00:00Z'),
    changed: () => {},
    allowed: id => !off.has(id),
  })
  return { manager, downloads, off, project: await writeProject(join(dir.root, 'game')), cached: async () => (await readdir(cacheDir)).length }
}

/** The installation of a tool, as the set-up makes it from the steps, for a user who builds games with every host. */
const installed = (manager: GameAddonManager, tool: GameAddonToolSetup): Installation =>
  new Installation(addonSetup(manager, tool, () => true))

describe('addonSetup', () => {
  it('finds the add-ons of a tool by their catalog entries', async () => {
    const { manager } = await setup()
    expect(setupAddons(manager, 'makehuman').map(addon => addon.id)).toEqual(['test-trees'])
    expect(setupAddons(manager, 'animations').map(addon => addon.id)).toEqual(['other-camera', 'test-camera'])
  })

  it('installs a Blender add-on and its asset pack into the shared folders with one progress, and a project then downloads nothing', async () => {
    const { manager, downloads, project, cached } = await setup()
    const installation = installed(manager, 'makehuman')
    expect(await installation.view(signal)).toEqual({ state: 'missing', totalBytes: TREES_BYTES })
    const seen: Promise<InstallationView>[] = []
    installation.watch(() => { seen.push(installation.view(signal)) })
    expect(await installation.install(signal)).toEqual({ state: 'ready', totalBytes: TREES_BYTES })
    const views = await Promise.all(seen)
    expect(views.map(view => view.state)).toEqual(['downloading', 'installing', 'ready'])
    expect(downloads.requests).toEqual([URLS.trees, URLS.treeAssets])
    // Both archives left the cache for the folders that hold their files.
    expect(await cached()).toBe(0)
    await manager.install(project, 'test-trees', {}, signal)
    expect(downloads.requests).toEqual([URLS.trees, URLS.treeAssets])
  })

  it('downloads only what is missing', async () => {
    const { manager, downloads } = await setup()
    const trees = manager.catalog.get('test-trees')!
    const { assets: _assets, ...withoutAssets } = trees
    await manager.fillStore(withoutAssets, signal)
    const installation = installed(manager, 'makehuman')
    expect(await installation.view(signal)).toEqual({ state: 'missing', totalBytes: TREE_ASSETS_ARCHIVE.byteLength })
    expect(await installation.install(signal)).toEqual({ state: 'ready', totalBytes: TREE_ASSETS_ARCHIVE.byteLength })
    expect(downloads.requests).toEqual([URLS.trees, URLS.treeAssets])
  })

  it('keeps the archives of Godot add-ons in the cache for the projects that install them', async () => {
    const { manager, downloads, project, cached } = await setup()
    const installation = installed(manager, 'animations')
    const totalBytes = CAMERA_ARCHIVE.byteLength + OTHER_CAMERA_ARCHIVE.byteLength
    expect(await installation.install(signal)).toEqual({ state: 'ready', totalBytes })
    expect(await cached()).toBe(2)
    await manager.install(project, 'test-camera', {}, signal)
    expect(downloads.requests).toEqual([URLS.otherCamera, URLS.camera])
    expect(await cached()).toBe(2)
  })

  it('leaves out the Godot add-ons while the user builds no games with Godot, and looks again when that changes', async () => {
    const { manager, downloads } = await setup()
    let godot = false
    const installation = new Installation(addonSetup(manager, 'animations', host => host !== 'godot' || godot))
    expect(await installation.install(signal)).toEqual({ state: 'unsupported' })
    expect(downloads.requests).toEqual([])
    // MakeHuman's add-on, which Blender hosts, serves every engine.
    expect(await new Installation(addonSetup(manager, 'makehuman', host => host !== 'godot' || godot)).view(signal)).toMatchObject({ state: 'missing' })
    godot = true
    installation.refresh()
    expect(await installation.view(signal)).toEqual({ state: 'missing', totalBytes: CAMERA_ARCHIVE.byteLength + OTHER_CAMERA_ARCHIVE.byteLength })
  })

  it('leaves out the add-ons that the user turned off', async () => {
    const { manager, off, downloads } = await setup()
    const installation = installed(manager, 'animations')
    off.add('other-camera')
    expect(await installation.view(signal)).toEqual({ state: 'missing', totalBytes: CAMERA_ARCHIVE.byteLength })
    off.add('test-camera')
    expect(await installation.install(signal)).toEqual({ state: 'unsupported' })
    expect(downloads.requests).toEqual([])
  })

  it('tells why it failed, and downloads only the rest the next time', async () => {
    const archives: Record<string, Uint8Array> = { [URLS.otherCamera]: OTHER_CAMERA_ARCHIVE }
    const { manager, downloads } = await setup(fakeDownloads(archives))
    const installation = installed(manager, 'animations')
    expect(await installation.install(signal)).toMatchObject({ state: 'failed', message: `Downloading the archive from ${URLS.camera} failed with HTTP 404.` })
    archives[URLS.camera] = CAMERA_ARCHIVE
    expect(await installation.install(signal)).toEqual({ state: 'ready', totalBytes: CAMERA_ARCHIVE.byteLength })
    expect(downloads.requests).toEqual([URLS.otherCamera, URLS.camera, URLS.camera])
  })

  it('downloads an archive that is not the pinned one once, for itself and for the projects, until the user wants to try again', async () => {
    const wrong = CAMERA_ARCHIVE.toReversed()
    const archives: Record<string, Uint8Array> = { [URLS.otherCamera]: OTHER_CAMERA_ARCHIVE, [URLS.camera]: wrong }
    const { manager, downloads, project } = await setup(fakeDownloads(archives))
    const installation = installed(manager, 'animations')
    const message = `The archive from ${URLS.camera} does not have the SHA-256 that it must have. ${WRONG_FILE_ADVICE}`
    const totalBytes = OTHER_CAMERA_ARCHIVE.byteLength + CAMERA_ARCHIVE.byteLength
    const failed: InstallationView = { state: 'failed', message, wrongFile: true, receivedBytes: totalBytes, totalBytes }
    expect(await installation.install(signal)).toEqual(failed)
    expect(await installation.install(signal)).toEqual(failed)
    await expect(manager.install(project, 'test-camera', {}, signal)).rejects.toThrow(message)
    expect(downloads.requests).toEqual([URLS.otherCamera, URLS.camera])
    archives[URLS.camera] = CAMERA_ARCHIVE
    expect(await installation.install(signal, true)).toEqual({ state: 'ready', totalBytes: CAMERA_ARCHIVE.byteLength })
    expect(downloads.requests).toEqual([URLS.otherCamera, URLS.camera, URLS.camera])
  })

  it('installs the others once the user turns off the add-on whose archive is not the pinned one', async () => {
    const { manager, downloads, off } = await setup(fakeDownloads({ [URLS.otherCamera]: TREES_ARCHIVE, [URLS.camera]: CAMERA_ARCHIVE }))
    const installation = installed(manager, 'animations')
    expect(await installation.install(signal)).toMatchObject({ state: 'failed', wrongFile: true })
    const asked = downloads.requests.length
    off.add('other-camera')
    installation.refresh()
    expect(await installation.install(signal)).toEqual({ state: 'ready', totalBytes: CAMERA_ARCHIVE.byteLength })
    expect(downloads.requests.slice(asked)).toEqual([URLS.camera])
    // Turned on again, it still needs no request to tell what is wrong.
    off.clear()
    installation.refresh()
    expect(await installation.install(signal)).toMatchObject({ state: 'failed', wrongFile: true })
    expect(downloads.requests).toHaveLength(asked + 1)
  })
})
