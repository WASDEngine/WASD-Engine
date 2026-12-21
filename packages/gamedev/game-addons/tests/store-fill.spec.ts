/**
 * Fills of one Blender store folder that overlap in one Host, as those of an installation and of the set-up that it
 * starts: the later one waits for the first and uses what it placed, so the archive downloads once, nobody waits for the
 * folder's lock, and no copy of the archive stays in the cache; and a fill of a folder that holds its content deletes a
 * copy of the archive that came back to the cache.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { loadCatalog } from '../src/catalog.ts'
import { GameAddonManager, STORE_MARKER } from '../src/manager.ts'
import { fakeDownloads, pin, scratch, TREES_ARCHIVE, URLS, writeCatalog, writeProject, type Scratch } from './fixtures.ts'

const flags = vi.hoisted(() => ({
  /** Called as each file read starts; the read's result comes back once the returned promise settles. */
  read: undefined as ((path: string) => Promise<unknown> | undefined) | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      const [path] = args
      const late = typeof path === 'string' ? flags.read?.(path) : undefined
      try {
        return await actual.readFile(...args)
      } finally {
        await late
      }
    }) as typeof actual.readFile,
  }
})

let dir: Scratch | undefined

afterEach(async () => {
  flags.read = undefined
  await dir?.cleanup()
  dir = undefined
})

const signal = new AbortController().signal

it('fills a store folder once when an installation and the set-up that it starts fill it at the same time', async () => {
  dir = await scratch('store-fill')
  const downloads = fakeDownloads()
  const store = join(dir.root, 'store')
  const cacheDir = join(dir.root, 'archives')
  const setupEnded = Promise.withResolvers<undefined>()
  let setupFill: Promise<void> | undefined
  const manager: GameAddonManager = new GameAddonManager({
    catalog: await loadCatalog(await writeCatalog(dir.root)),
    downloads: { cacheDir, host: downloads },
    blenderStore: store,
    assetsDir: join(dir.root, 'assets'),
    importProject: () => Promise.resolve({ issues: [] }),
    now: () => new Date('2026-11-11T12:00:00Z'),
    changed: () => {},
    allowed: () => true,
    // As the plugin's set-up does, which then fills the store folders of the add-on too.
    needed: (addon, needSignal) => {
      setupFill = manager.fillStore(addon, needSignal)
      void setupFill.then(() => { setupEnded.resolve(undefined) }, () => { setupEnded.resolve(undefined) })
    },
  })
  const folder = join(store, 'test_trees')
  let looks = 0
  flags.read = (path) => {
    if (path !== join(folder, STORE_MARKER) || existsSync(`${folder}.lock`)) return undefined
    // The second look at the folder outside its lock, which the fill that came later takes, sees the folder only once
    // the set-up's fill ended.
    looks += 1
    return looks === 2 ? setupEnded.promise : undefined
  }
  await expect(manager.install(await writeProject(join(dir.root, 'game')), 'test-trees', {}, signal)).resolves.toMatchObject({
    addon: { id: 'test-trees' }, unchanged: false,
  })
  await setupFill
  expect(downloads.requests).toEqual([URLS.trees])
  expect(await readdir(cacheDir)).toEqual([])
  expect(await readFile(join(folder, '__init__.py'), 'utf8')).toBe('def register():\n    pass\n\ndef unregister():\n    pass\n')
})

it('deletes a copy of the archive that came back to the cache once the store folder holds its content', async () => {
  dir = await scratch('store-fill')
  const downloads = fakeDownloads()
  const cacheDir = join(dir.root, 'archives')
  const manager = new GameAddonManager({
    catalog: await loadCatalog(await writeCatalog(dir.root)),
    downloads: { cacheDir, host: downloads },
    blenderStore: join(dir.root, 'store'),
    assetsDir: join(dir.root, 'assets'),
    importProject: () => Promise.resolve({ issues: [] }),
    now: () => new Date('2026-11-11T12:00:00Z'),
    changed: () => {},
    allowed: () => true,
  })
  const trees = manager.catalog.get('test-trees')!
  await manager.fillStore(trees, signal)
  expect(await readdir(cacheDir)).toEqual([])
  // Another download, such as the set-up's own, brought the archive again.
  await writeFile(join(cacheDir, `${pin(URLS.trees, TREES_ARCHIVE, '').sha256}.zip`), TREES_ARCHIVE)
  await manager.fillStore(trees, signal)
  expect(await readdir(cacheDir)).toEqual([])
  expect(downloads.requests).toEqual([URLS.trees])
})

it('deletes the archive that it downloaded when another process filled the store folder before it took the lock', async () => {
  dir = await scratch('store-fill')
  const downloads = fakeDownloads()
  const store = join(dir.root, 'store')
  const cacheDir = join(dir.root, 'archives')
  const manager = new GameAddonManager({
    catalog: await loadCatalog(await writeCatalog(dir.root)),
    downloads: { cacheDir, host: downloads },
    blenderStore: store,
    assetsDir: join(dir.root, 'assets'),
    importProject: () => Promise.resolve({ issues: [] }),
    now: () => new Date('2026-11-11T12:00:00Z'),
    changed: () => {},
    allowed: () => true,
  })
  const trees = manager.catalog.get('test-trees')!
  const folder = join(store, 'test_trees')
  const marker = `${JSON.stringify({ id: trees.id, version: trees.version, sha256: pin(URLS.trees, TREES_ARCHIVE, '').sha256 })}\n`
  flags.read = (path) => {
    if (path !== join(folder, STORE_MARKER) || !existsSync(`${folder}.lock`) || existsSync(path)) return undefined
    // Another Host placed the content after this one's look outside the lock, while this one downloaded the archive.
    mkdirSync(folder, { recursive: true })
    writeFileSync(path, marker)
    return undefined
  }
  await manager.fillStore(trees, signal)
  expect(downloads.requests).toEqual([URLS.trees])
  expect(await readdir(cacheDir)).toEqual([])
  expect(await readdir(folder)).toEqual([STORE_MARKER])
})
