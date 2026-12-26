/**
 * Installing from the catalog as the packaged Desktop app keeps it, inside `app.asar`, once the app has run for days.
 * Electron answers `copyFile`, `cp`, `open`, and read streams of a file there from a temporary copy, which it makes once
 * and uses until the app quits, although macOS deletes temporary files after three days. Such a call then fails with
 * `ENOENT … '/var/folders/…/T/.org.chromium.Chromium.KKqdPX'`, while `readFile` reads the archive itself.
 */
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadCatalog } from '../src/catalog.ts'
import { GameAddonManager, STORE_SETUP_DIR } from '../src/manager.ts'
import { entriesWithoutConflicts, fakeDownloads, scratch, writeCatalog, writeProject, type Scratch } from './fixtures.ts'

/** The path that Electron passes on in place of one inside `app.asar`: the temporary copy, which is gone. */
const passedOn = vi.hoisted(() => <T>(path: T): T | string => typeof path === 'string' && /[\\/]app\.asar[\\/]/u.test(path)
  ? '/var/folders/deleted/T/.org.chromium.Chromium.KKqdPX'
  : path)

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    createReadStream: (path, options) => actual.createReadStream(passedOn(path), options),
  } satisfies typeof actual
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    copyFile: async (from, to, mode) => { await actual.copyFile(passedOn(from), to, mode) },
    cp: async (from, to, options) => { await actual.cp(passedOn(from), to, options) },
    open: async (path, flags, mode) => await actual.open(passedOn(path), flags, mode),
  } satisfies typeof actual
})

/** A catalog file whose bytes are no text, such as a font or a picture of WASD UI. */
const FONT = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x80, 0x0d, 0x0a])

/** The catalog files that the entries name, by path. */
const FILES: Readonly<Record<string, string | Buffer>> = {
  'test-camera/overlay/rig.gd.import': '[remap]\n',
  'camera-tools/tools/framing.gd': 'extends SceneTree\n',
  'other-camera/addon/plugin.cfg': '[plugin]\n\nname="Other"\nversion="0.1"\nscript="plugin.gd"\n',
  'other-camera/addon/plugin.gd': '@tool\nextends EditorPlugin\n',
  'other-camera/addon/fonts/hud.ttf': FONT,
  'test-trees/extension/blender_manifest.toml': 'schema_version = "1.0.0"\nid = "test_trees"\n',
  'test-trees/extension/tools/grow.py': 'def grow():\n    return 1\n',
  'test-trees/setup.py': 'def setup(module, assets):\n    pass\n',
  'test-trees/canopy/elm/bark.png': FONT,
}

let dir: Scratch
let catalogDir: string
let manager: GameAddonManager
const signal = new AbortController().signal

beforeEach(async () => {
  dir = await scratch('packaged')
  const entries = entriesWithoutConflicts()
  // An add-on with an archive and overlay folders, as the Universal Animation Library is; one that WASD Engine wrote,
  // as WASD Look is; and an extension of WASD Engine's with a setup script and its data.
  Object.assign(entries['test-camera']?.godot as object, { overlay: ['test-camera/overlay', 'camera-tools'] })
  delete entries['other-camera']?.archive
  Object.assign(entries['other-camera']?.godot as object, { overlay: ['other-camera/addon'] })
  delete entries['test-trees']?.archive
  Object.assign(entries['test-trees']?.blender as object, { files: 'test-trees/extension', setup: 'setup.py', setupData: 'canopy' })
  catalogDir = await writeCatalog(join(dir.root, 'Resources', 'app.asar'), entries)
  for (const [path, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(catalogDir, path)), { recursive: true })
    await writeFile(join(catalogDir, path), content)
  }
  manager = new GameAddonManager({
    catalog: await loadCatalog(catalogDir),
    downloads: { cacheDir: join(dir.root, 'archives'), host: fakeDownloads() },
    blenderStore: join(dir.root, 'store'),
    assetsDir: join(dir.root, 'assets'),
    importProject: () => Promise.resolve({ issues: [] }),
    now: () => new Date('2026-11-11T12:00:00Z'),
    changed: () => {},
    allowed: () => true,
  })
  // The stand-in for Electron does what the app met.
  await expect(copyFile(join(catalogDir, 'test-trees', 'setup.py'), join(dir.root, 'copy.py')))
    .rejects.toThrow(/^ENOENT: .*copyfile '.*\.org\.chromium\.Chromium\.KKqdPX' -> '.*copy\.py'$/u)
})

afterEach(async () => { await dir.cleanup() })

it('installs the catalog files of Godot add-ons, with an archive and without one', async () => {
  const project = await writeProject(join(dir.root, 'game'))
  const result = await manager.installAll(project, ['test-camera', 'other-camera'], {}, signal)
  expect(result.outcomes).toMatchObject([{ state: 'installed', id: 'test-camera' }, { state: 'installed', id: 'other-camera' }])
  const installed = async (path: string): Promise<Buffer> => await readFile(join(project, 'addons', ...path.split('/')))
  expect((await installed('test_camera/rig.gd.import')).toString()).toBe('[remap]\n')
  expect((await installed('test_camera/tools/framing.gd')).toString()).toBe('extends SceneTree\n')
  expect((await installed('other_camera/plugin.gd')).toString()).toBe('@tool\nextends EditorPlugin\n')
  expect(await installed('other_camera/fonts/hud.ttf')).toEqual(FONT)
})

it('copies a Blender extension of the catalog, its setup script, and the script\'s data into the store', async () => {
  await manager.install(await writeProject(join(dir.root, 'game')), 'test-trees', {}, signal)
  const stored = async (...path: string[]): Promise<Buffer> => await readFile(join(dir.root, 'store', ...path))
  expect((await stored('test_trees', 'tools', 'grow.py')).toString()).toBe('def grow():\n    return 1\n')
  expect((await stored(STORE_SETUP_DIR, 'test-trees', 'setup.py')).toString()).toBe('def setup(module, assets):\n    pass\n')
  expect(await stored(STORE_SETUP_DIR, 'test-trees', 'canopy', 'elm', 'bark.png')).toEqual(FONT)
})
