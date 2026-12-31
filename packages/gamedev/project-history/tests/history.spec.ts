/**
 * Project history on one computer: which id a folder gets as games are copied, moved, renamed, and replaced, and which
 * game a copy was made from; that a coding agent's worktree and a game in a temporary folder get none; the identity
 * file through restores and new ids, also one that a game fails to get; applies of another computer's version that fail
 * or are cut short; the turns of Sessions that run at once, and turns whose starting version waits too long; the free
 * space that a first version and a compaction leave on the disk; and when the files of a game kept from versions are
 * counted again.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findSystemGit } from '@deepseek-ai/dsh-git-runtime'
import { AGENT_WORKTREE_FOLDERS } from '../src/agent-worktrees.ts'
import { Project, ProjectHistory, Work, type HistoryOptions } from '../src/history.ts'
import { accountFingerprint, newProjectId, readProjectFile, writeProjectFile } from '../src/project-file.ts'
import { UndoConflictError } from '../src/store.ts'
import type { VersionId } from '../src/types.ts'
import { foldsCase } from './file-system.ts'
import { addWorktree, commitFolder } from './repository.ts'

const git = await findSystemGit()
const ACCOUNT = accountFingerprint('user-1')
const OTHER_ACCOUNT = accountFingerprint('user-2')

let root: string
let dataRoot: string
let warnings: string[]

/**
 * The history of this computer, as the app has it after each start.
 * @param minFreeBytes - the free space its large writes leave on the disk; the most there is stands for a full disk.
 * @param options - the most files a game's first version may hold, the time before a game's files are counted again,
 * the time a turn waits for its starting version, which folders are temporary, none unless given, and the work that the
 * app ends as it closes.
 */
function history(
  minFreeBytes = 0, options: Partial<Pick<HistoryOptions, 'maxProjectFiles' | 'recountMs' | 'turnStartWaitMs' | 'temporary' | 'work'>> = {},
): ProjectHistory {
  return new ProjectHistory({
    dataRoot,
    git: () => Promise.resolve(git?.path),
    excludes: {
      patterns: ['/.godot/', '/.wasdengine/*', '!/.wasdengine/project.json'], caches: ['*/**/.godot/', ...AGENT_WORKTREE_FOLDERS],
      secrets: ['.env'],
      maxFileBytes: 1024 * 1024, keptDir: '.wasdengine/kept',
    },
    limits: { timeoutMs: 30_000, outputMaxBytes: 64 * 1024 * 1024, bigFileBytes: 16 * 1024 * 1024 },
    maxProjectFiles: options.maxProjectFiles ?? 1000,
    maxProjectBytes: 64 * 1024 * 1024,
    minFreeBytes,
    recountMs: options.recountMs ?? 60_000,
    turnStartWaitMs: options.turnStartWaitMs ?? 30_000,
    retention: { keepAllMs: 14 * 86_400_000, keepHourlyMs: 60 * 86_400_000 },
    temporary: options.temporary ?? (() => Promise.resolve(false)),
    account: () => Promise.resolve(ACCOUNT),
    warn: (message) => { warnings.push(message) },
    work: options.work ?? new Work(),
  })
}

async function game(name: string, files: Readonly<Record<string, string>> = { 'project.godot': 'config_version=5\n', 'player.gd': 'extends Node\n' }): Promise<string> {
  const folder = join(root, name)
  await mkdir(folder, { recursive: true })
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), text)
  }
  return await realpath(folder)
}

async function open(on: ProjectHistory, folder: string): Promise<Project> {
  const opened = await on.open(folder)
  if (!(opened instanceof Project)) throw new Error(`not a project: ${opened.state}`)
  return opened
}

async function save(on: ProjectHistory, project: Project, kind: 'timer' | 'sync' = 'timer') {
  return (await project.run(() => on.snapshot(project, { kind, label: '' }))).version
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-project-history-')))
  dataRoot = join(root, 'data')
  await mkdir(dataRoot)
  await writeFile(join(dataRoot, 'device.json'), JSON.stringify({ format: 1, id: randomUUID(), name: 'Laptop' }))
  warnings = []
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

// Each test runs Git many times, which takes longer than the default limit on a busy computer.
describe.skipIf(git === undefined)('ProjectHistory', { timeout: 120_000 }, () => {
  it('waits to keep versions of a game until the disk has room for its files and the free space to leave, and keeps those of a game that has some', async () => {
    const folder = await game('Space Frogs')
    const full = history(Number.MAX_SAFE_INTEGER)
    expect(await full.open(folder)).toEqual({ state: 'no-space' })
    const project = await open(history(), folder)
    await save(full, project)
    expect(await history(Number.MAX_SAFE_INTEGER).open(folder)).toBeInstanceOf(Project)
  })

  it('counts a game\'s files again only once recountMs passed, and reads the disk\'s free space each time the game opens', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const files = { 'project.godot': 'config_version=5\n', 'a.gd': 'a', 'b.gd': 'b', 'c.gd': 'c', 'd.gd': 'd' }
    const crowded = await game('Space Frogs', files)
    const small = history(0, { maxProjectFiles: 4, recountMs: 60_000 })
    expect(await small.open(crowded)).toEqual({ state: 'too-large' })
    await rm(join(crowded, 'c.gd'))
    await rm(join(crowded, 'd.gd'))
    expect(await small.open(crowded)).toEqual({ state: 'too-large' })
    vi.setSystemTime(Date.now() + 60_000)
    expect(await small.open(crowded)).toBeInstanceOf(Project)

    const toads = await game('Moon Toads')
    const full = history(Number.MAX_SAFE_INTEGER, { recountMs: 60_000 })
    expect(await full.open(toads)).toEqual({ state: 'no-space' })
    const room = vi.spyOn(full, 'hasRoom')
    expect(await full.open(toads)).toEqual({ state: 'no-space' })
    // The free space was read, and the files were not counted again, which would read it once more.
    expect(room).toHaveBeenCalledTimes(1)
    room.mockResolvedValue(true)
    expect(await full.open(toads)).toBeInstanceOf(Project)
  })

  it('compacts a store whose old versions a prune removed only once the disk has room to write its files again', async () => {
    const folder = await game('Space Frogs')
    const roomy = history()
    const project = await open(roomy, folder)
    await save(roomy, project)
    await writeFile(join(folder, 'player.gd'), 'extends Node2D\n')
    await save(roomy, project)
    const looseObjects = async (): Promise<number> => {
      if (git === undefined) throw new Error('git is required')
      const { stdout } = await promisify(execFile)(git.path, ['--git-dir', roomy.storeDir(project.id), 'count-objects', '-v'])
      return Number(/^count: (\d+)$/mu.exec(stdout)?.[1])
    }
    const later = Date.now() + 100 * 86_400_000
    await history(Number.MAX_SAFE_INTEGER).maintain(project, new Set(), later)
    expect((await project.store.list()).length).toBe(1)
    expect(await project.store.compactDue()).toBe(true)
    expect(await looseObjects()).toBeGreaterThan(0)
    await roomy.maintain(project, new Set(), later + 86_400_000)
    expect(await project.store.compactDue()).toBe(false)
    expect(await looseObjects()).toBe(0)
  })

  it('keeps the id of a folder that lost only its identity file, and gives a new game where a deleted one was its own', async () => {
    const files = { 'project.godot': 'config_version=5\n', 'player.gd': 'a', 'enemy.gd': 'b', 'level.tscn': 'c', 'icon.svg': 'd' }
    const folder = await game('Space Frogs', files)
    const first = await open(history(), folder)
    await save(history(), first)
    // `git clean -x` or a copy without hidden files takes the identity file; the game's files still tell the folder.
    await rm(join(folder, '.wasdengine'), { recursive: true })
    expect((await open(history(), folder)).id).toBe(first.id)
    // The user deletes the game, and the Create game project dialog makes a new one in the same place.
    await rm(folder, { recursive: true })
    await mkdir(folder)
    const fresh = await open(history(), folder)
    expect(fresh.id).not.toBe(first.id)
    expect((await readProjectFile(folder))?.id).toBe(fresh.id)
    await save(history(), fresh)
    // A new game with other files, made outside WASD Engine, in the same place.
    await rm(folder, { recursive: true })
    await game('Space Frogs', { 'project.godot': 'config_version=5\n', 'boat.gd': 'x' })
    const other = await open(history(), folder)
    expect([first.id, fresh.id]).not.toContain(other.id)
  })

  it('gives a copy of a game its own id, and inside a Git work tree leaves the identity file the user\'s Git tracks', async () => {
    const original = await game('Space Frogs')
    const first = await open(history(), original)
    const repository = join(root, 'repository')
    await mkdir(join(repository, '.git'), { recursive: true })
    await cp(original, join(repository, 'Space Frogs'), { recursive: true })
    const clone = await realpath(join(repository, 'Space Frogs'))
    const copy = await open(history(), clone)
    expect(copy.id).not.toBe(first.id)
    expect((await readProjectFile(clone))?.id).toBe(first.id)
    expect((await open(history(), clone)).id).toBe(copy.id)
    expect((await history().known()).find(binding => binding.id === copy.id)?.copyOf).toBe(first.id)
    await cp(original, join(root, 'Space Frogs copy'), { recursive: true })
    const loose = await open(history(), join(root, 'Space Frogs copy'))
    expect([first.id, copy.id]).not.toContain(loose.id)
    expect((await readProjectFile(loose.directory))?.id).toBe(loose.id)
    expect((await open(history(), original)).id).toBe(first.id)
  })

  it('remembers which game a copy was made from, also once the copy moved or got a new id', async () => {
    const original = await game('Space Frogs')
    const first = await open(history(), original)
    expect(first.original).toBeUndefined()
    await cp(original, join(root, 'Space Frogs copy'), { recursive: true })
    const loose = await open(history(), join(root, 'Space Frogs copy'))
    expect(loose.original).toBe(first.id)
    await rename(loose.directory, join(root, 'Moon Frogs'))
    const moved = await open(history(), join(root, 'Moon Frogs'))
    expect([moved.id, moved.original]).toEqual([loose.id, first.id])

    await mkdir(join(root, 'repository', '.git'), { recursive: true })
    await cp(original, join(root, 'repository', 'Space Frogs'), { recursive: true })
    const clone = await open(history(), join(root, 'repository', 'Space Frogs'))
    expect(clone.original).toBe(first.id)
    // The clone's own identity file, which it gets with the new id, no longer tells whose copy it is.
    const mine = await history().rekey(clone, OTHER_ACCOUNT)
    expect(mine.original).toBe(first.id)
    expect((await open(history(), mine.directory)).original).toBe(first.id)
  })

  it('knows a worktree that the user made beside a game for a copy of it, though Git does not track the identity file', async () => {
    const folder = await game('Space Frogs')
    commitFolder(folder)
    const first = await open(history(), folder)
    const worktree = await addWorktree(folder, join(root, 'Space Frogs jump'))
    const beside = await open(history(), worktree)
    expect(beside.id).not.toBe(first.id)
    expect(beside.original).toBe(first.id)
    expect((await readProjectFile(worktree))?.id).toBe(beside.id)
  })

  it.each([
    ['tracks', true], ['does not track', false],
  ])('keeps no versions of an agent\'s worktree of a game whose Git %s the identity file, and opens the game for it', async (_, tracked) => {
    const folder = await game('Space Frogs')
    const on = history()
    if (tracked) await open(on, folder)
    commitFolder(folder)
    const worktree = await addWorktree(folder, join(folder, '.claude', 'worktrees', 'jump'))
    const files = await readdir(worktree)
    expect(await on.open(worktree)).toEqual({ state: 'temporary' })
    await on.identify(worktree)
    expect(await readdir(worktree)).toEqual(files)

    const project = await on.openOriginal(worktree)
    expect(project?.directory).toBe(folder)
    expect(project?.original).toBeUndefined()
    expect((await on.known()).map(binding => binding.directory)).toEqual([folder])
    // The game's versions leave the worktree out, and going back to one leaves the agent's files as they are.
    if (project === undefined) throw new Error('the game did not open')
    const before = await save(on, project)
    await writeFile(join(folder, 'player.gd'), 'jump\n')
    await writeFile(join(worktree, 'player.gd'), 'swim\n')
    await save(on, project)
    expect((await on.restore(project, before.id)).changed).toEqual([{ path: 'player.gd', change: 'modified' }])
    expect(await readFile(join(worktree, 'player.gd'), 'utf8')).toBe('swim\n')

    expect(await on.temporaryGames()).toEqual([worktree])
    await rm(worktree, { recursive: true })
    expect(await on.temporaryGames()).toEqual([])
  })

  it('opens no game for a worktree while its main checkout holds none, as when only the branch of the worktree does', async () => {
    const folder = await game('Space Frogs', { '.gitignore': '.godot/\n' })
    commitFolder(folder)
    const worktree = await addWorktree(folder, join(root, '.codex', 'worktrees', '1a2b', 'Space Frogs'))
    await writeFile(join(worktree, 'project.godot'), 'config_version=5\n')
    const on = history()
    expect(await on.open(worktree)).toEqual({ state: 'temporary' })
    expect(await on.openOriginal(worktree)).toBeUndefined()
    expect(await on.known()).toEqual([])
    expect((await readdir(folder)).sort()).toEqual(['.git', '.gitignore'])
    await writeFile(join(folder, 'project.godot'), 'config_version=5\n')
    expect((await on.openOriginal(worktree))?.directory).toBe(folder)
  })

  it('gives a game the id and the versions that an earlier release kept for a temporary copy of it, which it had opened first', async () => {
    const copies = join(root, 'temporary')
    const folder = await game('Space Frogs')
    await writeProjectFile(folder, { id: newProjectId(), account: ACCOUNT })
    await cp(folder, join(copies, 'Space Frogs'), { recursive: true })
    const earlier = history()
    const copy = await open(earlier, join(copies, 'Space Frogs'))
    const version = await save(earlier, copy)

    const project = await open(history(0, { temporary: directory => Promise.resolve(directory.startsWith(copies)) }), folder)
    expect([project.id, project.original, (await project.store.latest())?.id]).toEqual([copy.id, undefined, version.id])
    expect((await history().known()).map(binding => binding.directory)).toEqual([folder])
  })

  it('names no temporary folder as the game that a copy was made from, also once the folder is gone', async () => {
    const copies = join(root, 'temporary')
    const folder = await game('Space Frogs')
    await writeProjectFile(folder, { id: newProjectId(), account: ACCOUNT })
    await cp(folder, join(copies, 'Space Frogs'), { recursive: true })
    // An earlier release opened the temporary copy first, so it took the game for the copy.
    await open(history(), join(copies, 'Space Frogs'))
    const taken = await open(history(), folder)
    expect(taken.original).toBeDefined()
    const now = () => history(0, { temporary: directory => Promise.resolve(directory.startsWith(copies)) })
    for (const clear of [() => Promise.resolve(), () => rm(copies, { recursive: true })]) {
      await clear()
      const project = await open(now(), folder)
      expect([project.id, project.original]).toEqual([taken.id, undefined])
    }
  })

  it('keeps a game that the user downloads into a temporary folder', async () => {
    const on = history(0, { temporary: () => Promise.resolve(true) })
    const folder = await game('Space Frogs')
    expect(await on.open(folder)).toEqual({ state: 'temporary' })
    const id = newProjectId()
    await writeProjectFile(folder, { id, account: ACCOUNT })
    expect((await on.adoptFolder(folder, id)).id).toBe(id)
    expect(await on.open(folder)).toBeInstanceOf(Project)
  })

  it('keeps one id and one store for a copy in a Git work tree whose disk lacks the room to keep its versions', async () => {
    const original = await game('Space Frogs')
    const first = await open(history(), original)
    const repository = join(root, 'repository')
    await mkdir(join(repository, '.git'), { recursive: true })
    await cp(original, join(repository, 'Space Frogs'), { recursive: true })
    const clone = await realpath(join(repository, 'Space Frogs'))
    expect(await history(Number.MAX_SAFE_INTEGER).open(clone)).toEqual({ state: 'no-space' })
    expect(await history(Number.MAX_SAFE_INTEGER).open(clone)).toEqual({ state: 'no-space' })
    expect(await readdir(join(dataRoot, 'stores'))).toHaveLength(2)
    const copy = (await history().known()).find(binding => binding.copyOf === first.id)
    expect(copy).toMatchObject({ directory: clone })
    expect((await open(history(), clone)).id).toBe(copy?.id)
  })

  it.skipIf(!foldsCase)('keeps a game\'s id when its folder is renamed only in letter case', async () => {
    const folder = await game('Space Frogs')
    const first = await open(history(), folder)
    await rename(folder, join(root, 'space frogs'))
    const renamed = await open(history(), join(root, 'space frogs'))
    expect(renamed.id).toBe(first.id)
    expect((await readProjectFile(renamed.directory))?.id).toBe(first.id)
  })

  it('keeps the folder\'s identity file as it is when it restores a version that holds another', async () => {
    const folder = await game('Space Frogs')
    const on = history()
    const project = await open(on, folder)
    const before = await save(on, project)
    await writeProjectFile(folder, { id: project.id, account: OTHER_ACCOUNT })
    await writeFile(join(folder, 'player.gd'), 'changed\n')
    const restored = await on.restore(project, before.id)
    expect(restored.changed).toEqual([{ path: 'player.gd', change: 'modified' }])
    expect(await readProjectFile(folder)).toEqual({ id: project.id, account: OTHER_ACCOUNT })
  })

  it('saves a version that holds the new identity file when it gives a game a new id', async () => {
    const folder = await game('Space Frogs')
    const on = history()
    const project = await open(on, folder)
    await save(on, project)
    const rekeyed = await on.rekey(project, OTHER_ACCOUNT)
    expect(rekeyed.id).not.toBe(project.id)
    const latest = await rekeyed.store.latest()
    if (latest === undefined) throw new Error('no version')
    const saved = await rekeyed.store.readFile(latest, '.wasdengine/project.json')
    expect(JSON.parse(saved?.toString('utf8') ?? 'null')).toMatchObject({ id: rekeyed.id, account: OTHER_ACCOUNT })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each([
    ['its store cannot move', () => join(dataRoot, 'stores')],
    ['its identity file cannot be written', () => join(root, 'Space Frogs', '.wasdengine')],
  ])('leaves a game as it was, with its versions and its sync record, when it cannot get a new id because %s', async (_, held) => {
    const folder = await game('Space Frogs')
    const on = history()
    const project = await open(on, folder)
    const version = await save(on, project)
    await writeFile(join(on.storeDir(project.id), 'sync.json'), 'the record')
    const identity = await readProjectFile(folder)
    await chmod(held(), 0o555)
    try {
      await expect(on.rekey(project, OTHER_ACCOUNT)).rejects.toMatchObject({ code: 'EACCES' })
    } finally {
      await chmod(held(), 0o755)
    }
    expect(await readProjectFile(folder)).toEqual(identity)
    // Both the app that runs and its next start know the game as before.
    for (const app of [on, history()]) {
      const opened = await open(app, folder)
      expect([opened.id, (await opened.store.latest())?.id]).toEqual([project.id, version.id])
    }
    expect(await readFile(join(on.storeDir(project.id), 'sync.json'), 'utf8')).toBe('the record')

    const rekeyed = await on.rekey(project, OTHER_ACCOUNT)
    expect(await readdir(join(dataRoot, 'stores'))).toEqual([rekeyed.id])
    expect((await rekeyed.store.list()).map(({ id }) => id)).toContain(version.id)
    await expect(stat(join(on.storeDir(rekeyed.id), 'sync.json'))).rejects.toThrow()
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('puts the files back when another computer\'s version cannot be applied, and leaves nothing to replay', async () => {
    const folder = await game('Space Frogs', { 'project.godot': 'config_version=5\n', 'player.gd': 'one\n', 'locked/a.txt': 'a\n' })
    const on = history()
    const project = await open(on, folder)
    const before = await save(on, project)
    await writeFile(join(folder, 'player.gd'), 'two\n')
    await writeFile(join(folder, 'locked', 'b.txt'), 'b\n')
    const target = await save(on, project, 'sync')
    await project.run(async () => {
      await project.store.restore(before)
      await project.store.setLatest(before)
    })
    await chmod(join(folder, 'locked'), 0o555)
    try {
      await expect(project.run(() => on.apply(project, target))).rejects.toThrow()
    } finally {
      await chmod(join(folder, 'locked'), 0o755)
    }
    expect(await readFile(join(folder, 'player.gd'), 'utf8')).toBe('one\n')
    expect((await project.store.latest())?.id).toBe(before.id)
    await expect(stat(join(project.store.git.gitDir, 'applying.json'))).rejects.toThrow()
  })

  it('finishes an apply that a crash cut short only while the files changed toward the version alone', async () => {
    const folder = await game('Space Frogs', { 'project.godot': 'config_version=5\n', 'a.txt': '1', 'b.txt': '1' })
    const on = history()
    const project = await open(on, folder)
    const before = await save(on, project)
    await writeFile(join(folder, 'a.txt'), '2')
    await writeFile(join(folder, 'b.txt'), '2')
    const target = await save(on, project, 'sync')
    await project.run(async () => {
      await project.store.restore(before)
      await project.store.setLatest(before)
    })
    const marker = join(project.store.git.gitDir, 'applying.json')
    // The crash came after the apply wrote its first file.
    await writeFile(join(folder, 'a.txt'), '2')
    await writeFile(marker, JSON.stringify({ format: 2, version: target.id, from: before.id }))
    const resumed = await open(history(), folder)
    expect(await readFile(join(folder, 'b.txt'), 'utf8')).toBe('2')
    expect((await resumed.store.latest())?.id).toBe(target.id)
    await expect(stat(marker)).rejects.toThrow()
    // Cut short again, but the user changed a file in another way since.
    await writeFile(marker, JSON.stringify({ format: 2, version: before.id, from: target.id }))
    await writeFile(join(folder, 'a.txt'), '3')
    await open(history(), folder)
    expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('3')
    expect(await readFile(join(folder, 'b.txt'), 'utf8')).toBe('2')
    await expect(stat(marker)).rejects.toThrow()
    expect(warnings.some(message => message.includes('cut short'))).toBe(true)
    // A mark from before a later version was saved, as a failed apply once left it, replays nothing.
    await writeFile(marker, JSON.stringify({ format: 2, version: before.id, from: target.id }))
    await open(history(), folder)
    expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('3')
    await expect(stat(marker)).rejects.toThrow()
  })

  it('keeps a Session\'s next turn when it starts before the version that ends the previous turn is saved', async () => {
    const folder = await game('Space Frogs')
    const on = history()
    const project = await open(on, folder)
    await on.turnStarted(project, 'session-1', 1)
    await writeFile(join(folder, 'player.gd'), 'first turn\n')
    const ending = on.turnEnded(project, 'session-1', 1)
    const starting = on.turnStarted(project, 'session-1', 2)
    const first = await ending
    await starting
    await writeFile(join(folder, 'player.gd'), 'second turn\n')
    expect(await on.turnEnded(project, 'session-1', 2)).toMatchObject({ kind: 'turn', turn: 2, turnStart: first?.id })
    expect(project.busy).toBe(false)
  })

  it('runs a turn without a starting version that waits longer than turnStartWaitMs, and the turn cannot be undone', async () => {
    const folder = await game('Space Frogs')
    const on = history(0, { turnStartWaitMs: 50 })
    const project = await open(on, folder)
    const stuck = Promise.withResolvers<undefined>()
    void project.run(() => stuck.promise)
    await on.turnStarted(project, 'session-1', 1)
    expect(warnings).toEqual([expect.stringContaining('cannot be undone')])
    await writeFile(join(folder, 'player.gd'), 'jump\n')
    stuck.resolve(undefined)
    const ended = await on.turnEnded(project, 'session-1', 1)
    expect(ended).toMatchObject({ kind: 'turn', turn: 1 })
    expect(ended?.turnStart).toBeUndefined()
    expect((await project.store.list()).map(version => version.kind)).toEqual(['turn'])
  })

  it('starts a turn whose starting version waits too long only once the files a restore writes are written', async () => {
    const folder = await game('Space Frogs')
    const on = history(0, { turnStartWaitMs: 50 })
    const project = await open(on, folder)
    const writing = Promise.withResolvers<undefined>()
    void project.write(() => writing.promise)
    let started = false
    const starting = on.turnStarted(project, 'session-1', 1).then(() => { started = true })
    await new Promise(settle => setTimeout(settle, 200))
    expect(warnings).toEqual([expect.stringContaining('cannot be undone')])
    expect(started).toBe(false)
    writing.resolve(undefined)
    await starting
    expect(started).toBe(true)
  })

  it('leaves the saves and logs of an Unreal game alone as the turns that make its project are undone and restored', async () => {
    const folder = await game('Race', {})
    const on = history()
    const project = await open(on, folder)
    const saved = join(folder, 'Saved', 'SaveGames', 'slot1.sav')
    const log = join(folder, 'Saved', 'Logs', 'Race.log')
    const make = async (turn: number): Promise<VersionId> => {
      await on.turnStarted(project, 'session-1', turn)
      await game('Race', {
        'Binaries/Mac/Race': 'x', 'Content/Main.umap': 'x', 'Intermediate/Uber.ush': 'x', 'Race.uproject': '{}\n',
        'Saved/Logs/Race.log': `turn ${String(turn)}\n`, 'Saved/SaveGames/slot1.sav': 'one hour\n',
      })
      const ended = await on.turnEnded(project, 'session-1', turn)
      if (ended === undefined) throw new Error('the turn saved no version')
      return ended.id
    }
    const first = await make(1)
    const gone = [{ path: 'Content/Main.umap', change: 'deleted' }, { path: 'Race.uproject', change: 'deleted' }]
    expect((await on.undoTurn(project, first)).changed).toEqual(gone)
    await writeFile(saved, 'ten hours\n')
    await save(on, project)
    expect(await on.restore(project, first)).toMatchObject({
      changed: [{ path: 'Content/Main.umap', change: 'added' }, { path: 'Race.uproject', change: 'added' }], kept: undefined,
    })
    expect(await readFile(saved, 'utf8')).toBe('ten hours\n')
    expect((await on.undoTurn(project, first)).changed).toEqual(gone)
    // The game that the next turn makes goes on writing its log.
    const second = await make(2)
    await writeFile(log, 'after the turn\n')
    expect((await on.undoTurn(project, second)).changed).toEqual(gone)
    expect(await readFile(log, 'utf8')).toBe('after the turn\n')
    expect(await readFile(join(folder, 'Binaries', 'Mac', 'Race'), 'utf8')).toBe('x')
  })

  it('finishes a restore that writes the files as the app closes, and begins none that waits behind it', async () => {
    const folder = await game('Space Frogs')
    const work = new Work()
    const project = await open(history(0, { work }), folder)
    const writing = Promise.withResolvers<undefined>()
    const restored = project.write(async () => {
      await writing.promise
      // The store's Git still runs for the restore that began.
      return await project.store.projectHead() ?? 'restored'
    })
    const waiting = expect(project.write(() => Promise.resolve('never'))).rejects.toThrow('aborted')
    await Promise.resolve()
    let closed = false
    const closing = work.close(0).then(() => { closed = true })
    await new Promise(settle => setTimeout(settle, 100))
    expect(closed).toBe(false)
    writing.resolve(undefined)
    expect(await restored).toBe('restored')
    await waiting
    await closing
    await expect(project.store.list()).rejects.toThrow('was cancelled')
  })

  it('gives up the versions of a turn that the app closes during, saying only that the one that ends it is missing', async () => {
    const folder = await game('Space Frogs')
    const work = new Work()
    const on = history(0, { work })
    const project = await open(on, folder)
    // Other work on the store that only the end of its Git ends, as a version of many new files is.
    void project.run(() => new Promise((settle) => { work.stopped.addEventListener('abort', settle) }))
    const started = on.turnStarted(project, 'session-1', 1)
    await writeFile(join(folder, 'player.gd'), 'jump\n')
    const ended = work.track(on.turnEnded(project, 'session-1', 1), 'bounded')
    await work.close(50)
    await started
    expect(await ended).toBeUndefined()
    expect(project.busy).toBe(false)
    expect(warnings).toEqual([expect.stringContaining('the version at the end of turn 1')])
    // The next run saves the files that the turn changed.
    const after = history()
    expect(await save(after, await open(after, folder))).toMatchObject({ kind: 'timer' })
  })

  it('refuses to undo either of two turns that ran at once, and undoes a later turn of one of them', async () => {
    const folder = await game('Space Frogs', { 'project.godot': 'config_version=5\n', 'a.txt': 'a\n', 'b.txt': 'b\n' })
    const on = history()
    const project = await open(on, folder)
    await on.turnStarted(project, 'session-1', 1)
    await on.turnStarted(project, 'session-2', 1)
    await writeFile(join(folder, 'a.txt'), 'A\n')
    await writeFile(join(folder, 'b.txt'), 'B\n')
    // The first turn's version holds both turns' changes; the second turn ends with nothing left to save.
    const first = await on.turnEnded(project, 'session-1', 1)
    const second = await on.turnEnded(project, 'session-2', 1)
    if (first === undefined || second === undefined) throw new Error('a turn saved no version')
    expect(second.id).not.toBe(first.id)
    await expect(on.undoTurn(project, first.id)).rejects.toBeInstanceOf(UndoConflictError)
    await expect(on.undoTurn(project, second.id)).rejects.toBeInstanceOf(UndoConflictError)
    expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('A\n')
    expect(await readFile(join(folder, 'b.txt'), 'utf8')).toBe('B\n')
    await on.turnStarted(project, 'session-1', 2)
    await writeFile(join(folder, 'a.txt'), 'AA\n')
    const later = await on.turnEnded(project, 'session-1', 2)
    if (later === undefined) throw new Error('the turn saved no version')
    expect((await on.undoTurn(project, later.id)).changed).toEqual([{ path: 'a.txt', change: 'modified' }])
    expect(await readFile(join(folder, 'a.txt'), 'utf8')).toBe('A\n')
  })
})
