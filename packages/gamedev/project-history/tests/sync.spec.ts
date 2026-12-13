import { randomBytes, randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findSystemGit } from '@deepseek-ai/dsh-git-runtime'
import { Project, ProjectHistory, Work } from '../src/history.ts'
import type { NoteCause } from '../src/notes.ts'
import { accountFingerprint, readProjectFile, writeProjectFile } from '../src/project-file.ts'
import { SyncEngine, SyncError } from '../src/sync.ts'
import type { ChangedFileView } from '../src/types.ts'
import { FakeSite } from './fake-site.ts'

const git = await findSystemGit()
const ACCOUNT = accountFingerprint('user-1')

/** One computer: its history, its sync engine, and the notes its agents would get. */
interface Computer {
  readonly history: ProjectHistory
  readonly sync: SyncEngine
  readonly notes: { readonly cause: NoteCause; readonly changed: readonly ChangedFileView[] }[]
}

let root: string
let site: FakeSite
let signedIn: boolean

async function computer(name: string): Promise<Computer> {
  const dataRoot = join(root, `data-${name}`)
  await mkdir(dataRoot, { recursive: true })
  await writeFile(join(dataRoot, 'device.json'), JSON.stringify({ format: 1, id: randomUUID(), name }))
  const work = new Work()
  const history = new ProjectHistory({
    dataRoot,
    git: () => Promise.resolve(git?.path),
    excludes: { patterns: ['/.godot/', '/.wasdengine/*', '!/.wasdengine/project.json'], maxFileBytes: 1024 * 1024 },
    limits: { timeoutMs: 30_000, outputMaxBytes: 64 * 1024 * 1024 },
    maxProjectFiles: 1000,
    maxProjectBytes: 64 * 1024 * 1024,
    retention: { keepAllMs: 14 * 86_400_000, keepHourlyMs: 60 * 86_400_000 },
    account: () => Promise.resolve(signedIn ? ACCOUNT : undefined),
    warn: () => undefined,
    work,
  })
  const notes: Computer['notes'] = []
  const sync = new SyncEngine({
    history,
    dataRoot,
    access: () => Promise.resolve(signedIn ? { origin: site.origin, token: site.token, account: ACCOUNT } : undefined),
    requestTimeoutMs: 10_000,
    accountRefreshMs: 0,
    holdMs: 60_000,
    downloadVersions: 500,
    fetcher: site.fetch,
    warn: (message) => { throw new Error(message) },
    filesChanged: (_project, cause, changed) => { notes.push({ cause, changed }) },
    work,
  })
  return { history, sync, notes }
}

async function gameFolder(name: string): Promise<string> {
  const folder = join(root, name)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'project.godot'), 'config_version=5\n')
  await writeFile(join(folder, 'player.gd'), 'one\ntwo\nthree\nfour\nfive\n')
  return await realpath(folder)
}

async function open(machine: Computer, folder: string): Promise<Project> {
  const opened = await machine.history.open(folder)
  if (!(opened instanceof Project)) throw new Error(`not a project: ${opened.state}`)
  return opened
}

async function turn(machine: Computer, project: Project, label: string, change: () => Promise<void>): Promise<void> {
  const session = randomUUID()
  await machine.history.turnStarted(project, session, 1)
  machine.history.prompted(project, session, label)
  await change()
  await machine.history.turnEnded(project, session, 1)
}

/** Make a computer's hold on a project old enough that the site counts it inactive. */
function idle(projectId: string): void {
  const project = site.projects.get(projectId)
  if (project?.holder) project.holder.active_at = 0
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-project-sync-'))
  site = new FakeSite()
  signedIn = true
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(git === undefined)('SyncEngine', () => {
  it('backs up a game and continues it on another computer, which hands newer versions back', async () => {
    const laptop = await computer('Laptop')
    const desktop = await computer('Desktop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await turn(laptop, project, 'Make the frog jump', () => writeFile(join(folder, 'player.gd'), 'one\ntwo\nthree\nfour\nJUMP\n'))
    expect(await laptop.sync.sync(project)).toEqual({ state: 'up-to-date' })
    const record = site.projects.get(project.id)
    expect(record?.name).toBe('Space Frogs')
    expect(record?.current).toBe((await project.store.latest())?.id)
    expect((await readProjectFile(folder))?.account).toBe(ACCOUNT)

    const listed = await desktop.sync.accountProjects()
    expect(listed.projects).toMatchObject([{ id: project.id, name: 'Space Frogs', directory: null, latest: { label: 'Make the frog jump', deviceName: 'Laptop' } }])
    const parent = join(root, 'Desktop games')
    const copy = await desktop.sync.download(project.id, parent)
    expect(copy).toBe(join(await realpath(parent), 'Space Frogs'))
    expect(await readFile(join(copy, 'player.gd'), 'utf8')).toBe('one\ntwo\nthree\nfour\nJUMP\n')
    const there = await open(desktop, copy)
    expect(there.id).toBe(project.id)
    expect((await desktop.sync.accountProjects()).projects[0]?.directory).toBe(copy)
    // The first conversation in the downloaded game, and only it, is told where its work came from.
    expect(await desktop.history.takeHandoff(there)).toBe(true)
    expect(await desktop.history.takeHandoff(there)).toBe(false)
    expect((await there.store.list()).map(version => version.label)).toContain('Make the frog jump')

    idle(project.id)
    await turn(desktop, there, 'Add a second level', () => writeFile(join(copy, 'level2.tscn'), '[gd_scene format=3]\n'))
    expect(await desktop.sync.sync(there)).toEqual({ state: 'up-to-date' })
    expect(await laptop.sync.sync(project)).toMatchObject({ state: 'held-elsewhere', holder: { deviceName: 'Desktop' } })
    expect(await readFile(join(folder, 'level2.tscn'), 'utf8')).toBe('[gd_scene format=3]\n')
    const cause = expect.objectContaining({ kind: 'sync', label: 'Add a second level', deviceName: 'Desktop' }) as NoteCause
    expect(laptop.notes).toEqual([{ cause, changed: [{ path: 'level2.tscn', change: 'added' }] }])
  })

  it('downloads into a numbered folder when the name is taken', async () => {
    const laptop = await computer('Laptop')
    const desktop = await computer('Desktop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await turn(laptop, project, 'Start', () => writeFile(join(folder, 'a.gd'), 'a\n'))
    await laptop.sync.sync(project)
    const parent = join(root, 'Desktop games')
    await mkdir(join(parent, 'Space Frogs'), { recursive: true })
    expect(await desktop.sync.download(project.id, parent)).toBe(join(await realpath(parent), 'Space Frogs 2'))
  })

  it('asks when both computers changed the game, and combines changes to different lines', async () => {
    const laptop = await computer('Laptop')
    const desktop = await computer('Desktop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await laptop.sync.sync(project)
    const copy = await desktop.sync.download(project.id, join(root, 'Desktop games'))
    const there = await open(desktop, copy)
    idle(project.id)
    await turn(desktop, there, 'Rename two', () => writeFile(join(copy, 'player.gd'), 'one\nTWO\nthree\nfour\nfive\n'))
    await desktop.sync.sync(there)
    idle(project.id)
    await turn(laptop, project, 'Rename five', () => writeFile(join(folder, 'player.gd'), 'one\ntwo\nthree\nfour\nFIVE\n'))
    expect(await laptop.sync.sync(project)).toMatchObject({ state: 'diverged', canCombine: true, latest: { label: 'Rename two', deviceName: 'Desktop' } })
    expect(await readFile(join(folder, 'player.gd'), 'utf8')).toBe('one\ntwo\nthree\nfour\nFIVE\n')

    const { view, changed } = await laptop.sync.resolve(project, 'combine')
    expect(changed).toEqual([{ path: 'player.gd', change: 'modified' }])
    expect(await readFile(join(folder, 'player.gd'), 'utf8')).toBe('one\nTWO\nthree\nfour\nFIVE\n')
    expect(view).toEqual({ state: 'up-to-date' })
    idle(project.id)
    await desktop.sync.sync(there)
    expect(await readFile(join(copy, 'player.gd'), 'utf8')).toBe('one\nTWO\nthree\nfour\nFIVE\n')
  })

  it('keeps this computer\'s version or uses the account\'s, as the user chooses', async () => {
    const laptop = await computer('Laptop')
    const desktop = await computer('Desktop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await laptop.sync.sync(project)
    const copy = await desktop.sync.download(project.id, join(root, 'Desktop games'))
    const there = await open(desktop, copy)
    idle(project.id)
    await turn(desktop, there, 'Theirs', () => writeFile(join(copy, 'player.gd'), 'theirs\n'))
    await desktop.sync.sync(there)
    await turn(laptop, project, 'Mine', () => writeFile(join(folder, 'player.gd'), 'mine\n'))
    expect(await laptop.sync.sync(project)).toMatchObject({ state: 'diverged', latest: { label: 'Theirs' } })

    const kept = await laptop.sync.resolve(project, 'keep-mine')
    expect(kept).toEqual({ view: { state: 'up-to-date' }, changed: [] })
    expect(site.projects.get(project.id)?.current).toBe((await project.store.latest())?.id)
    expect(await readFile(join(folder, 'player.gd'), 'utf8')).toBe('mine\n')

    idle(project.id)
    await turn(desktop, there, 'Theirs again', () => writeFile(join(copy, 'player.gd'), 'theirs again\n'))
    expect((await desktop.sync.sync(there)).state).toBe('diverged')
    const used = await desktop.sync.resolve(there, 'use-latest')
    expect(used.changed).toEqual([{ path: 'player.gd', change: 'modified' }])
    expect(await readFile(join(copy, 'player.gd'), 'utf8')).toBe('mine\n')
    // The unshared version stays in History and in the account.
    const labels = (await there.store.list()).map(version => version.label)
    expect(labels).toContain('Theirs again')
    expect([...(site.projects.get(project.id)?.versions.values() ?? [])].map(version => version.label)).toContain('Theirs again')
  })

  it('uploads versions as history without making them the latest while another computer works on the game', async () => {
    const laptop = await computer('Laptop')
    const desktop = await computer('Desktop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await laptop.sync.sync(project)
    const before = site.projects.get(project.id)?.current
    const copy = await desktop.sync.download(project.id, join(root, 'Desktop games'))
    const there = await open(desktop, copy)
    await turn(desktop, there, 'Desktop work', () => writeFile(join(copy, 'b.gd'), 'b\n'))
    expect(await desktop.sync.sync(there)).toMatchObject({ state: 'held-elsewhere', holder: { deviceName: 'Laptop' } })
    expect(site.projects.get(project.id)?.current).toBe(before)
    expect([...(site.projects.get(project.id)?.versions.values() ?? [])].map(version => version.label)).toContain('Desktop work')

    expect(await desktop.sync.takeOver(there)).toEqual({ state: 'up-to-date' })
    expect(site.projects.get(project.id)?.current).toBe((await there.store.latest())?.id)
  })

  it('keeps games local while backups are off, signed out, or the game belongs to another account', async () => {
    const laptop = await computer('Laptop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    site.backupEnabled = false
    expect(await laptop.sync.sync(project)).toEqual({ state: 'off' })
    signedIn = false
    expect(await laptop.sync.sync(project)).toEqual({ state: 'signed-out' })
    expect(site.projects.size).toBe(0)

    signedIn = true
    site.backupEnabled = true
    await writeProjectFile(folder, { id: project.id, account: 'f'.repeat(24) })
    expect(await laptop.sync.sync(project)).toEqual({ state: 'other-account' })
    expect(site.projects.size).toBe(0)
    const mine = await laptop.sync.adoptCopy(project)
    expect(mine.id).not.toBe(project.id)
    expect(await readProjectFile(folder)).toEqual({ id: mine.id, account: ACCOUNT })
    expect(await laptop.sync.sync(mine)).toEqual({ state: 'up-to-date' })
    expect(site.projects.has(mine.id)).toBe(true)
  })

  it('leaves out a game the user excluded and reports a full account', async () => {
    const laptop = await computer('Laptop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    expect(await laptop.sync.include(project, false)).toEqual({ state: 'off' })
    expect(site.projects.size).toBe(0)
    site.quotaBytes = 10
    expect(await laptop.sync.include(project, true)).toEqual({ state: 'error', error: 'storage-full' })
    site.quotaBytes = 1024 * 1024 * 1024
    site.offline = true
    expect(await laptop.sync.sync(project)).toEqual({ state: 'error', error: 'offline' })
  })

  it('updates a copy that fell behind before a turn starts in it', async () => {
    const laptop = await computer('Laptop')
    const desktop = await computer('Desktop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await turn(laptop, project, 'Start', () => writeFile(join(folder, 'a.gd'), 'a\n'))
    await laptop.sync.sync(project)
    const copy = await desktop.sync.download(project.id, join(root, 'Desktop games'))
    const there = await open(desktop, copy)
    await turn(laptop, project, 'Make the frog jump', () => writeFile(join(folder, 'a.gd'), 'jump\n'))
    expect(await laptop.sync.sync(project)).toEqual({ state: 'up-to-date' })
    expect(await readFile(join(copy, 'a.gd'), 'utf8')).toBe('a\n')
    await desktop.sync.catchUp(there, 30_000)
    expect(await readFile(join(copy, 'a.gd'), 'utf8')).toBe('jump\n')
    const cause = expect.objectContaining({ kind: 'sync', label: 'Make the frog jump', deviceName: 'Laptop' }) as NoteCause
    expect(desktop.notes).toEqual([{ cause, changed: [{ path: 'a.gd', change: 'modified' }] }])
  })

  it('hands a game to the computer where the user prompts, and keeps it there while it is in use', async () => {
    const laptop = await computer('Laptop')
    const desktop = await computer('Desktop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await turn(laptop, project, 'Start', () => writeFile(join(folder, 'a.gd'), 'a\n'))
    expect(await laptop.sync.sync(project)).toEqual({ state: 'up-to-date' })
    const copy = await desktop.sync.download(project.id, join(root, 'Desktop games'))
    const there = await open(desktop, copy)
    there.lastViewed = Date.now()
    // A turn that the user did not prompt, such as a scheduled one, leaves the game to the laptop, which is in use.
    desktop.sync.claim(there, false)
    expect(await desktop.sync.sync(there)).toMatchObject({ state: 'held-elsewhere', holder: { deviceName: 'Laptop' } })
    desktop.sync.claim(there, true)
    expect(await desktop.sync.sync(there)).toEqual({ state: 'up-to-date' })
    expect(await laptop.sync.sync(project)).toMatchObject({ state: 'held-elsewhere', holder: { deviceName: 'Desktop' } })
    expect(await laptop.sync.takeOver(project)).toEqual({ state: 'up-to-date' })
    expect(await desktop.sync.sync(there)).toMatchObject({ state: 'held-elsewhere', holder: { deviceName: 'Laptop' } })
  })

  it('deletes a game from the account and restores it, and keeps a purged game out until the user backs it up again', async () => {
    const laptop = await computer('Laptop')
    const desktop = await computer('Desktop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await turn(laptop, project, 'Start', () => writeFile(join(folder, 'a.gd'), 'a\n'))
    await laptop.sync.sync(project)
    const copy = await desktop.sync.download(project.id, join(root, 'Desktop games'))
    const there = await open(desktop, copy)
    await laptop.sync.trash(project.id, true)
    expect(laptop.sync.view(project)).toEqual({ state: 'deleted', purgeAt: expect.any(Number) as number })
    expect(await desktop.sync.sync(there)).toMatchObject({ state: 'deleted' })
    await laptop.sync.trash(project.id, false)
    expect(laptop.sync.view(project)).toEqual({ state: 'up-to-date' })
    // The laptop is in use, so it holds the restored game.
    expect(await desktop.sync.sync(there)).toMatchObject({ state: 'held-elsewhere', holder: { deviceName: 'Laptop' } })
    // The laptop does not see the game deleted before the account purges it, and still does not upload it again.
    await desktop.sync.trash(project.id, true)
    site.purge(project.id)
    expect(await laptop.sync.sync(project)).toEqual({ state: 'deleted' })
    expect((await laptop.sync.accountProjects()).projects).toEqual([])
    await expect(laptop.sync.trash(project.id, false)).rejects.toMatchObject({ code: 'not-found' })
    expect(await laptop.sync.include(project, true)).toEqual({ state: 'up-to-date' })
    expect(site.projects.get(project.id)).toMatchObject({ purged: false, current: (await project.store.latest())?.id })
  })

  it('registers this computer again when the account forgot it', async () => {
    const laptop = await computer('Laptop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await turn(laptop, project, 'Start', () => writeFile(join(folder, 'a.gd'), 'a\n'))
    await laptop.sync.sync(project)
    site.devices.clear()
    await turn(laptop, project, 'Change', () => writeFile(join(folder, 'a.gd'), 'b\n'))
    expect(await laptop.sync.sync(project)).toEqual({ state: 'up-to-date' })
    expect(site.devices.size).toBe(1)
  })

  it('asks for backups once per account and counts what they would upload', async () => {
    const laptop = await computer('Laptop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await laptop.history.snapshot(project, { kind: 'timer', label: '' })
    site.backupEnabled = false
    const asked = await laptop.sync.settings()
    expect(asked).toMatchObject({ signedIn: true, enabled: false, decided: false })
    // The account takes no computer before backups are on.
    expect(site.devices.size).toBe(0)
    expect(asked.localBytes).toBe('config_version=5\n'.length + 'one\ntwo\nthree\nfour\nfive\n'.length + (await readFile(join(folder, '.wasdengine', 'project.json'))).length)
    expect(await laptop.sync.setBackup(false)).toMatchObject({ enabled: false, decided: true })
    expect(await laptop.sync.setBackup(true)).toMatchObject({ enabled: true, decided: true })
    expect([...site.devices.values()]).toEqual([{ name: 'Laptop', platform: process.platform }])
    // Turning backups on syncs every game.
    await laptop.sync.passAll()
    expect(site.projects.has(project.id)).toBe(true)
  })

  it('goes on with a pack that outlasted its links, sending only the parts storage lacks, then packs the versions since', async () => {
    const laptop = await computer('Laptop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    // Bytes that do not compress, so the first pack takes several parts.
    await turn(laptop, project, 'Add the music', () => writeFile(join(folder, 'music.ogg'), randomBytes(6000)))
    site.partBytes = 1024
    site.refusedParts.add(3)
    expect(await laptop.sync.sync(project)).toEqual({ state: 'error', error: 'refused' })
    const [first = ''] = site.projects.get(project.id)?.packs.keys() ?? []
    expect(site.partUploads).toEqual([`${first}/1`, `${first}/2`])

    await turn(laptop, project, 'Make the frog jump', () => writeFile(join(folder, 'player.gd'), 'jump\n'))
    expect(await laptop.sync.sync(project)).toEqual({ state: 'up-to-date' })
    const parts = site.partUploads.filter(upload => upload.startsWith(`${first}/`))
    expect(parts.length).toBeGreaterThan(3)
    expect(parts).toEqual(parts.map((_, index) => `${first}/${String(index + 1)}`))
    const record = site.projects.get(project.id)
    expect(record?.packs.get(first)?.complete).toBe(true)
    expect(record?.packs.size).toBe(2)
    expect(record?.current).toBe((await project.store.latest())?.id)
    expect([...record?.versions.values() ?? []].map(version => version.label)).toEqual(expect.arrayContaining(['Add the music', 'Make the frog jump']))
  })

  it('reads the account\'s versions in pages the site allows when it fetches a version', async () => {
    const laptop = await computer('Laptop')
    const desktop = await computer('Desktop')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await turn(laptop, project, 'Make the frog jump', () => writeFile(join(folder, 'player.gd'), 'jump\n'))
    await laptop.sync.sync(project)
    const record = site.projects.get(project.id)
    // More older versions than one answer lists, as a game backed up for weeks has.
    for (let index = 0; index < 250; index++) {
      const id = index.toString(16).padStart(40, '0')
      record?.versions.set(id, {
        id, device_id: 'old', based_on: null, turn_start: null, label: '', kind: 'timer', files_changed: 0, packs: [],
        created_at: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
      })
    }
    const copy = await desktop.sync.download(project.id, join(root, 'Desktop games'))
    expect(await readFile(join(copy, 'player.gd'), 'utf8')).toBe('jump\n')
    expect(site.versionLimits).toEqual([200, 200])
  })

  it('downloads a read-only copy of a game the site lets the account open, which keeps no history and changes nothing on the site', async () => {
    const laptop = await computer('Laptop')
    const reviewer = await computer('Reviewer')
    const folder = await gameFolder('Space Frogs')
    await mkdir(join(folder, 'art'))
    await writeFile(join(folder, 'art', 'frog.png'), 'png\n')
    await writeFile(join(folder, 'art', 'frog.png.import'), '[remap]\n')
    const project = await open(laptop, folder)
    await turn(laptop, project, 'Make the frog jump', () => writeFile(join(folder, 'player.gd'), 'jump\n'))
    await laptop.sync.sync(project)
    const record = site.projects.get(project.id)
    const standing = () => ({
      current: record?.current, holder: { ...record?.holder }, devices: site.devices.size, versions: record?.versions.size,
    })
    const before = standing()
    site.copiesAllowed = true
    const asked = site.requests.length
    const parent = join(root, 'Copies')

    const copy = await reviewer.sync.playtest(project.id, parent)
    expect(copy).toBe(join(await realpath(parent), 'Space Frogs'))
    expect(await readFile(join(copy, 'player.gd'), 'utf8')).toBe('jump\n')
    expect(await readFile(join(copy, 'art', 'frog.png'), 'utf8')).toBe('png\n')
    // The game's files are read-only; Godot's import settings, folders, and WASD Engine's folder stay writable.
    expect((await stat(join(copy, 'player.gd'))).mode & 0o222).toBe(0)
    expect((await stat(join(copy, 'art', 'frog.png'))).mode & 0o222).toBe(0)
    expect((await stat(join(copy, 'art', 'frog.png.import'))).mode & 0o200).toBe(0o200)
    expect((await stat(join(copy, 'art'))).mode & 0o200).toBe(0o200)
    expect(await readdir(join(copy, '.wasdengine'))).toEqual(['copy.json'])
    expect(await reviewer.history.open(copy)).toEqual({ state: 'read-only-copy' })
    await expect(access(reviewer.history.storeDir(project.id))).rejects.toThrow()
    expect(await readdir(join(root, 'data-Reviewer', 'tmp'))).toEqual([])
    expect(await readdir(parent)).toEqual(['Space Frogs'])
    // The copy asked the site for itself and read the packs, and nothing else.
    expect(site.requests.slice(asked).filter(request => !request.startsWith('GET /packs/'))).toEqual([`POST /api/v1/projects/${project.id}/playtest`])
    expect(standing()).toEqual(before)

    expect(await reviewer.sync.playtest(project.id, parent)).toBe(join(await realpath(parent), 'Space Frogs 2'))
  })

  it('opens no copy of a game the site refuses, one without a version, or while signed out', async () => {
    const laptop = await computer('Laptop')
    const reviewer = await computer('Reviewer')
    const folder = await gameFolder('Space Frogs')
    const project = await open(laptop, folder)
    await laptop.sync.sync(project)
    const parent = join(root, 'Copies')
    await expect(reviewer.sync.playtest(project.id, parent)).rejects.toMatchObject({ code: 'not-found' })

    site.copiesAllowed = true
    const record = site.projects.get(project.id)
    if (record === undefined) throw new Error('the site lacks the project')
    const current = record.current
    record.current = null
    await expect(reviewer.sync.playtest(project.id, parent)).rejects.toMatchObject({ code: 'not-found' })
    record.current = current
    record.deleted_at = Date.now()
    await expect(reviewer.sync.playtest(project.id, parent)).rejects.toMatchObject({ code: 'not-found' })
    record.deleted_at = null
    signedIn = false
    await expect(reviewer.sync.playtest(project.id, parent)).rejects.toBeInstanceOf(SyncError)
    await expect(reviewer.sync.playtest(project.id, parent)).rejects.toMatchObject({ code: 'signed-out' })
    await expect(access(parent)).rejects.toThrow()
  })
})
