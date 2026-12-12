import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findSystemGit } from '@deepseek-ai/dsh-git-runtime'
import { UndoConflictError, VersionStore, type VersionMeta } from '../src/store.ts'

const git = await findSystemGit()
const limits = { timeoutMs: 30_000, outputMaxBytes: 64 * 1024 * 1024 }
const excludes = { patterns: ['.godot/', 'recordings/*.mp4'], maxFileBytes: 1024 * 1024 }

let root: string
let project: string

const meta = (kind: VersionMeta['kind'], label = ''): VersionMeta => ({ kind, label, deviceId: 'device-a', deviceName: 'Studio Mac' })

async function open(name = 'store', folder = project): Promise<VersionStore> {
  if (git === undefined) throw new Error('git is required')
  return await VersionStore.open(git.path, join(root, name), folder, excludes, limits)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-project-history-'))
  project = join(root, 'Space Frogs')
  await mkdir(join(project, 'scenes'), { recursive: true })
  await writeFile(join(project, 'project.godot'), 'config_version=5\n')
  await writeFile(join(project, 'scenes', 'main.tscn'), '[gd_scene format=3]\n')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(git === undefined)('VersionStore', () => {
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

  it('keeps excluded folders, the project\'s own .git, and large new files out of versions', async () => {
    await mkdir(join(project, '.godot', 'imported'), { recursive: true })
    await writeFile(join(project, '.godot', 'imported', 'x.ctex'), 'cache')
    await mkdir(join(project, 'recordings'))
    await writeFile(join(project, 'recordings', 'run.mp4'), 'video')
    await writeFile(join(project, 'recordings', 'notes.txt'), 'kept')
    await writeFile(join(project, 'big.bin'), Buffer.alloc(2 * 1024 * 1024))
    await writeFile(join(project, '.gitignore'), 'ignored.txt\n')
    await writeFile(join(project, 'ignored.txt'), 'x')
    await mkdir(join(project, '.git'))
    await writeFile(join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    const store = await open()
    const { version } = await store.snapshot(meta('turn-start'))
    expect((await store.changes(version)).map(file => file.path))
      .toEqual(['.gitignore', 'project.godot', 'recordings/notes.txt', 'scenes/main.tscn'])
    await writeFile(join(project, 'big.bin'), 'small now')
    const next = await store.snapshot(meta('timer'))
    expect(await store.changes(next.version)).toEqual([{ path: 'big.bin', change: 'added' }])
  })

  it('keeps bytes exactly, line endings included, whatever the project\'s .gitattributes says', async () => {
    await writeFile(join(project, '.gitattributes'), '* text=auto eol=lf\n*.gd filter=lfs\n')
    await writeFile(join(project, 'crlf.gd'), 'a\r\nb\r\n')
    const store = await open()
    const { version } = await store.snapshot(meta('turn-start'))
    expect((await store.readFile(version, 'crlf.gd'))?.toString('utf8')).toBe('a\r\nb\r\n')
    await writeFile(join(project, 'crlf.gd'), 'changed')
    await store.snapshot(meta('turn'))
    await store.restore(version)
    expect(await readFile(join(project, 'crlf.gd'), 'utf8')).toBe('a\r\nb\r\n')
  })

  it('restores a whole version, deleting files it lacks and leaving excluded files alone', async () => {
    const store = await open()
    const { version: before } = await store.snapshot(meta('turn-start'))
    await writeFile(join(project, 'player.gd'), 'extends Node\n')
    await writeFile(join(project, 'scenes', 'main.tscn'), '[gd_scene format=3]\n[node name="Main"]\n')
    await mkdir(join(project, '.godot'))
    await writeFile(join(project, '.godot', 'cache'), 'kept')
    await store.snapshot(meta('turn', 'Add a player'))
    const changed = await store.restore(before)
    expect(changed).toEqual([{ path: 'player.gd', change: 'deleted' }, { path: 'scenes/main.tscn', change: 'modified' }])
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
    expect(await store.restore(before, ['scenes/main.tscn'])).toEqual([{ path: 'scenes/main.tscn', change: 'modified' }])
    expect(await readFile(join(project, 'scenes', 'main.tscn'), 'utf8')).toBe('[gd_scene format=3]\n')
    expect(await readFile(join(project, 'player.gd'), 'utf8')).toBe('extends Node\n')
    await store.restore(before, ['player.gd'])
    await expect(stat(join(project, 'player.gd'))).rejects.toThrow()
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
    const changed = await store.applyChange(end, start)
    expect(changed).toEqual([
      { path: 'notes.txt', change: 'modified' }, { path: 'player.gd', change: 'deleted' }, { path: 'scenes/main.tscn', change: 'added' },
    ])
    expect(await readFile(join(project, 'notes.txt'), 'utf8')).toBe('one\ntwo\nthree\nfour\nFIVE\n')
    expect(await readFile(join(project, 'scenes', 'main.tscn'), 'utf8')).toBe('[gd_scene format=3]\n')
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
    expect(await store.applyChange(base, theirs)).toEqual([{ path: 'notes.txt', change: 'modified' }, { path: 'theirs.gd', change: 'added' }])
    expect(await readFile(join(project, 'notes.txt'), 'utf8')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n')
    expect(await readFile(join(project, 'mine.gd'), 'utf8')).toBe('extends Node2D\n')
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
})
