/**
 * The records that a game project keeps of its files: whose project a file belongs to, how a record changes, what it
 * keeps of a file that another version or the user wrote, and that a failure reaches its owner and stops nothing.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { MAX_RECORDED_PIECES, MUSIC_RECORD_PATH, MusicRecords, ProjectRecord } from '../src/kit.ts'

const ACE = 'ace-music-v1-flash'
const ELEVEN = 'music_v2_5'

/** A folder with a Godot project in it, removed after the test. */
async function godotProject(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'dsh-project-record-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const project = join(folder, 'game')
  await mkdir(join(project, '.wasdengine'), { recursive: true })
  await writeFile(join(project, 'project.godot'), '')
  return project
}

function never(): never {
  throw new Error('no failure expected')
}

async function json(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, 'utf8'))
}

/** A record of files with a title, and with a number when an entry has one. */
function titles(most: number, report: (error: unknown) => void = never): ProjectRecord<{ readonly title: string; readonly size?: number }> {
  return new ProjectRecord({
    file: 'titles.json',
    field: 'files',
    most,
    details: ({ title, size }) => {
      if (typeof title !== 'string') return undefined
      return { title, ...typeof size === 'number' ? { size } : {} }
    },
    report,
  })
}

describe('ProjectRecord', () => {
  it('records a file by its path in the nearest game project above it, of Unreal Engine as of Godot', async () => {
    const project = await godotProject()
    const world = join(project, 'worlds', 'Coded')
    await mkdir(join(world, 'Audio', 'Old.uproject'), { recursive: true })
    await writeFile(join(world, 'Coded.uproject'), '{}')
    const record = titles(10)
    // A folder with a project file's name is no project.
    await record.put(join(world, 'Audio', 'Old.uproject', 'chest.glb'), { title: 'Chest' })
    await record.put(join(project, 'art', 'tree.glb'), { title: 'Tree', size: 3 })
    expect(await record.read(world)).toEqual([{ path: 'Audio/Old.uproject/chest.glb', title: 'Chest' }])
    expect(await record.read(project)).toEqual([{ path: 'art/tree.glb', title: 'Tree', size: 3 }])
    expect(await readFile(join(project, '.wasdengine', 'titles.json'), 'utf8')).toBe(`${JSON.stringify({ format: 1, files: [{ path: 'art/tree.glb', title: 'Tree', size: 3 }] }, null, 2)}\n`)
  })

  it('takes a folder with a project\'s id for a project, before its game has any file', async () => {
    const project = await godotProject()
    const fresh = join(project, '..', 'fresh')
    await mkdir(join(fresh, '.wasdengine'), { recursive: true })
    await writeFile(join(fresh, '.wasdengine', 'project.json'), '{}')
    const record = titles(10)
    expect(await record.put(join(fresh, 'art', 'tree.glb'), { title: 'Tree' })).toBe(true)
    expect(await record.read(fresh)).toEqual([{ path: 'art/tree.glb', title: 'Tree' }])
  })

  it('takes a file out again, and makes no record to take one out of', async () => {
    const project = await godotProject()
    const record = titles(10)
    expect(await record.remove(join(project, 'a.glb'))).toBe(false)
    expect(await readdir(join(project, '.wasdengine'))).toEqual([])
    for (const name of ['a', 'b']) await record.put(join(project, `${name}.glb`), { title: name })
    expect(await record.remove(join(project, 'a.glb'))).toBe(true)
    expect(await record.read(project)).toEqual([{ path: 'b.glb', title: 'b' }])
    expect(await record.remove(join(project, '..', 'b.glb'))).toBe(false)
  })

  it('puts a file recorded again last, and drops the earliest past its cap', async () => {
    const project = await godotProject()
    const record = titles(3)
    for (const name of ['a', 'b', 'c']) await record.put(join(project, `${name}.glb`), { title: name })
    await record.put(join(project, 'a.glb'), { title: 'again' })
    expect((await record.read(project)).map(file => file.title)).toEqual(['b', 'c', 'again'])
    await record.put(join(project, 'd.glb'), { title: 'd' })
    expect((await record.read(project)).map(file => file.title)).toEqual(['c', 'again', 'd'])
  })

  it('keeps the files that calls of two plugins record at once, and takes over the lock that a process left behind', async () => {
    const project = await godotProject()
    const folder = join(project, '.wasdengine')
    const plugins = [titles(100), titles(100)]
    const names = Array.from({ length: 30 }, (_, index) => `${String(index)}.glb`)
    await Promise.all(names.map(async (name, index) => { await plugins[index % 2]?.put(join(project, name), { title: name }) }))
    expect((await titles(100).read(project)).map(file => file.path).sort()).toEqual([...names].sort())
    expect(await readdir(folder)).toEqual(['titles.json'])
    await writeFile(join(folder, 'titles.json.lock'), '')
    const longAgo = new Date(Date.now() - 60_000)
    await utimes(join(folder, 'titles.json.lock'), longAgo, longAgo)
    await plugins[0]?.put(join(project, 'last.glb'), { title: 'last' })
    expect((await titles(100).read(project)).at(-1)).toEqual({ path: 'last.glb', title: 'last' })
    expect(await readdir(folder)).toEqual(['titles.json'])
  })

  it('records nothing for a file outside every project, and reads a project without a record as one without files', async () => {
    const project = await godotProject()
    const record = titles(3)
    expect(await record.put(join(project, '..', 'loose.glb'), { title: 'loose' })).toBe(false)
    expect(await readdir(join(project, '..'))).toEqual(['game'])
    expect(await record.read(project)).toEqual([])
  })
})

describe('MusicRecords', () => {
  it('keeps the valid entries of a record, replaces one that is not its format, and drops the earliest past its cap', async () => {
    const project = await godotProject()
    const file = join(project, MUSIC_RECORD_PATH)
    const records = new MusicRecords(never)
    await writeFile(file, JSON.stringify({ format: 1, pieces: [{ path: 'a.mp3', model: ELEVEN }, 5, { path: '', model: ACE }, { path: 'b.mp3' }] }))
    await records.record(join(project, 'c.mp3'), ACE)
    expect(await json(file)).toEqual({ format: 1, pieces: [{ path: 'a.mp3', model: ELEVEN }, { path: 'c.mp3', model: ACE }] })
    const others = [{ format: 2, pieces: [{ path: 'a.mp3', model: ELEVEN }] }, { format: 1, pieces: { a: 1 } }, [], null]
    for (const replaced of ['not json', ...others.map(other => JSON.stringify(other))]) {
      await writeFile(file, replaced)
      await records.record(join(project, 'music', 'd.mp3'), ACE)
      expect(await json(file)).toEqual({ format: 1, pieces: [{ path: 'music/d.mp3', model: ACE }] })
    }
    const full = Array.from({ length: MAX_RECORDED_PIECES }, (_, index) => ({ path: `${String(index)}.mp3`, model: ELEVEN }))
    await writeFile(file, JSON.stringify({ format: 1, pieces: full }))
    await records.record(join(project, 'last.mp3'), ACE)
    const { pieces } = await json(file) as { pieces: Array<{ path: string }> }
    expect([pieces.length, pieces[0]?.path, pieces.at(-1)?.path]).toEqual([MAX_RECORDED_PIECES, '1.mp3', 'last.mp3'])
  })

  it('reports a record it cannot write instead of failing, and records the next piece', async () => {
    const project = await godotProject()
    await mkdir(join(project, MUSIC_RECORD_PATH), { recursive: true })
    const failures: unknown[] = []
    const records = new MusicRecords(error => failures.push(error))
    await expect(records.record(join(project, 'a.mp3'), ACE)).resolves.toBeUndefined()
    expect(failures).toHaveLength(1)
    await rm(join(project, MUSIC_RECORD_PATH), { recursive: true })
    await records.record(join(project, 'b.mp3'), ACE)
    expect(await json(join(project, MUSIC_RECORD_PATH))).toEqual({ format: 1, pieces: [{ path: 'b.mp3', model: ACE }] })
    expect(failures).toHaveLength(1)
  })
})
