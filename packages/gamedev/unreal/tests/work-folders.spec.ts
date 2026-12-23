import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, readdir, readFile, rename, rm, symlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { exists, moveFolder, removeUnneeded } from '../src/files.ts'
import { PREVIOUS, WorkFolders } from '../src/work-folders.ts'
import { going, scratch, until, writeFiles, type Files } from './scratch.ts'

vi.mock(import('../src/files.ts'), async (original) => {
  const files = await original()
  return { ...files, moveFolder: vi.fn(files.moveFolder), removeUnneeded: vi.fn(files.removeUnneeded) }
})

/** What a rename fails with on Windows while a program holds a file in the folder. */
const HELD = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })

/** The id of a process that has ended. */
const { pid: ENDED } = spawnSync(process.execPath, ['-e', ''])

/** WASD Engine in a process of its own, which takes a game out of its place for a new one and never gets on with that. */
const OTHER_PROCESS = `
  const [, module, records, builds] = process.argv;
  const { mkdir, rename, writeFile } = await import('node:fs/promises');
  const { WorkFolders } = await import(module);
  await new WorkFolders(records, 0).use('package', builds, new AbortController().signal, async (work) => {
    await mkdir(work + '/previous');
    await rename(builds + '/Race', work + '/previous/Race');
    await writeFile(work + '/half.pak', '');
    await new Promise((resolve) => { setTimeout(resolve, 60_000) });
  });
`

interface Place {
  /** The folder that gets the results. */
  readonly builds: string
  readonly records: string
  readonly workFolders: WorkFolders
  /** Do work that does nothing, in another folder. */
  readonly next: () => Promise<void>
  /**
   * Leave what a process leaves that ends during its work.
   * @param files - the files in its work folder.
   * @returns the work folder.
   */
  readonly leave: (files: Files) => Promise<string>
}

async function setUp(): Promise<Place> {
  const root = await scratch()
  const [builds, other, records] = [join(root, 'race builds'), join(root, 'other'), join(root, 'data', 'work')]
  await mkdir(builds)
  await mkdir(other)
  const workFolders = new WorkFolders(records, 5000)
  const name = 'package-0a1b2c'
  return {
    builds,
    records,
    workFolders,
    next: () => workFolders.use('new-project', other, going, () => Promise.resolve()),
    leave: async (files) => {
      await writeFiles(records, { [name]: builds, [`${name}.lock`]: `${ENDED}\n` })
      await writeFiles(join(builds, `.${name}`), files)
      return join(builds, `.${name}`)
    },
  }
}

describe('a work folder', () => {
  it.each(['package', 'new-project'] as const)('lies hidden beside the place of the %s, out of every version of a project, and goes with the work', async (kind) => {
    const { builds, records, workFolders } = await setUp()
    const made = await workFolders.use(kind, builds, going, async (work) => {
      expect(dirname(work)).toBe(builds)
      expect(basename(work)).toMatch(new RegExp(`^\\.${kind}-[0-9a-f]{6}$`, 'u'))
      expect(await readFile(join(work, '.gitignore'), 'utf8')).toBe('*\n')
      await writeFiles(work, { 'out/Race.exe': 'game' })
      await rename(join(work, 'out'), join(builds, 'Race'))
      return 'made'
    })
    expect(made).toBe('made')
    const failure = new Error('the cook failed')
    await expect(workFolders.use(kind, builds, going, async (work) => {
      await writeFiles(work, { 'out/Race.exe': 'half' })
      throw failure
    })).rejects.toBe(failure)
    expect(await readdir(builds)).toEqual(['Race'])
    expect(await readdir(records)).toEqual([])
  })

  it('is not made for a call that was cancelled, or in a folder that is not there', async () => {
    const { builds, records, workFolders } = await setUp()
    const work = vi.fn(() => Promise.resolve())
    await expect(workFolders.use('package', builds, AbortSignal.abort(new Error('never mind')), work)).rejects.toThrow('never mind')
    await expect(workFolders.use('package', join(builds, 'gone'), going, work)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(work).not.toHaveBeenCalled()
    expect(await readdir(builds)).toEqual([])
    expect(await readdir(records)).toEqual([])
  })

  it('stays with an earlier game that could not go back to its place, until it can', async () => {
    const { builds, workFolders, next } = await setUp()
    await expect(workFolders.use('package', builds, going, async (work) => {
      await writeFiles(work, { [`${PREVIOUS}/Race/Race.exe`]: 'earlier' })
      throw new Error('a program holds a file of it')
    })).rejects.toThrow('a program holds a file of it')
    const [kept = ''] = await readdir(builds)
    expect(await readFile(join(builds, kept, PREVIOUS, 'Race', 'Race.exe'), 'utf8')).toBe('earlier')
    await next()
    expect(await readdir(builds)).toEqual(['Race'])
    expect(await readFile(join(builds, 'Race', 'Race.exe'), 'utf8')).toBe('earlier')
  })

  it('goes with the next work when it cannot go with its own, which still ends well', async () => {
    const { builds, workFolders, next } = await setUp()
    vi.mocked(moveFolder).mockRejectedValueOnce(HELD)
    expect(await workFolders.use('package', builds, going, async (work) => {
      await writeFiles(work, { [`${PREVIOUS}/Race/Race.exe`]: 'earlier' })
      await writeFiles(builds, { 'Race/Race.exe': 'new' })
      return 'made'
    })).toBe('made')
    expect(await readdir(builds)).toHaveLength(2)
    await next()
    expect(await readdir(builds)).toEqual(['Race'])
    expect(await readFile(join(builds, 'Race', 'Race.exe'), 'utf8')).toBe('new')
  })

  it('never hands back an earlier game of which a part may be deleted', async () => {
    const { builds, workFolders, next } = await setUp()
    // As if the process ended while it deletes the folder.
    vi.mocked(removeUnneeded).mockResolvedValueOnce()
    await workFolders.use('package', builds, going, async (work) => {
      await writeFiles(work, { [`${PREVIOUS}/Race/Race.exe`]: 'earlier' })
      await writeFiles(builds, { 'Race/Race.exe': 'new' })
    })
    expect(await readdir(builds)).toHaveLength(2)
    // The user takes the new game away.
    await rm(join(builds, 'Race'), { recursive: true })
    await next()
    expect(await readdir(builds)).toEqual([])
  })
})

describe('work that a crash cut off', () => {
  it('leaves nothing once other work starts anywhere, not even what its build tool, which went on, writes later', async () => {
    const { builds, records, leave, next } = await setUp()
    await writeFiles(builds, { 'Race/Race.exe': 'game', '.package-notes/mine.txt': 'mine' })
    const work = await leave({ 'out/Windows/Race.exe': 'half' })
    await next()
    expect((await readdir(builds)).sort()).toEqual(['.package-notes', 'Race'])
    await writeFiles(work, { 'out/Windows/Race.pak': 'late' })
    await next()
    expect((await readdir(builds)).sort()).toEqual(['.package-notes', 'Race'])
    await next()
    expect(await readdir(records)).toEqual([])
  })

  it('gives an earlier game back that it had moved out of its place, before the next work starts', async () => {
    const { builds, workFolders, leave } = await setUp()
    await leave({ [`${PREVIOUS}/Race.app/Contents/MacOS/Race`]: 'earlier', 'out/Mac/Race.app/Contents/MacOS/Race': 'new' })
    await workFolders.use('package', builds, going, async (work) => {
      expect((await readdir(builds)).sort()).toEqual([basename(work), 'Race.app'])
      expect(await readFile(join(builds, 'Race.app', 'Contents', 'MacOS', 'Race'), 'utf8')).toBe('earlier')
    })
  })

  it.each<[string, (place: string) => Promise<void>]>([
    ['a new game', place => writeFiles(place, { 'Race.exe': 'new' })],
    ['an empty folder', async (place) => { await mkdir(place) }],
    ['a link that leads nowhere', place => symlink(`${place} that was deleted`, place)],
  ])('leaves %s alone that is at the earlier game\'s place', async (_what, put) => {
    const { builds, leave, next } = await setUp()
    await leave({ [`${PREVIOUS}/Race/Race.exe`]: 'earlier' })
    await put(join(builds, 'Race'))
    await next()
    expect(await readdir(builds)).toEqual(['Race'])
    expect(await exists(join(builds, 'Race', 'Race.exe'), 'file') ? await readFile(join(builds, 'Race', 'Race.exe'), 'utf8') : 'none').not.toBe('earlier')
  })

  it('keeps the earlier game while it cannot go back, and lets the next work begin', async () => {
    const { builds, leave, next } = await setUp()
    const work = await leave({ [`${PREVIOUS}/Race/Race.exe`]: 'earlier' })
    vi.mocked(moveFolder).mockRejectedValueOnce(HELD)
    await next()
    expect(await readFile(join(work, PREVIOUS, 'Race', 'Race.exe'), 'utf8')).toBe('earlier')
    await next()
    expect(await readdir(builds)).toEqual(['Race'])
  })

  it('is told from work that goes on, in this process or in another one, until that one is killed', async () => {
    const { builds, records, workFolders, next } = await setUp()
    await workFolders.use('package', builds, going, async (work) => {
      await writeFiles(work, { 'half.pak': '' })
      await next()
      expect(await readdir(work)).toEqual(['.gitignore', 'half.pak'])
    })
    await writeFiles(builds, { 'Race/Race.exe': 'earlier' })
    const module = new URL('../src/work-folders.ts', import.meta.url).href
    const other = spawn(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '-e', OTHER_PROCESS, module, records, builds], { stdio: 'inherit' })
    const ended = once(other, 'exit')
    onTestFinished(async () => {
      other.kill('SIGKILL')
      await ended
    })
    await until(async () => (await readdir(builds, { recursive: true })).some(path => path.endsWith('half.pak')), 15_000)
    await next()
    const [work = '', ...others] = await readdir(builds)
    expect(others).toEqual([])
    expect(await readdir(join(builds, work))).toEqual(['.gitignore', 'half.pak', PREVIOUS])
    other.kill('SIGKILL')
    await ended
    await next()
    expect(await readdir(builds)).toEqual(['Race'])
    expect(await readFile(join(builds, 'Race', 'Race.exe'), 'utf8')).toBe('earlier')
  }, 20_000)

  it.each<[string, (builds: string) => Promise<void>, (builds: string) => Promise<void>]>([
    ['the disk that it wrote to is not connected', builds => rename(builds, `${builds} away`), builds => rename(`${builds} away`, builds)],
    ['the folder that it wrote to cannot be read', builds => chmod(builds, 0), builds => chmod(builds, 0o755)],
  ])('is looked for again while %s', async (_why, hide, show) => {
    const { builds, records, leave, next } = await setUp()
    await leave({ 'out/Race.exe': 'half' })
    await hide(builds)
    await next()
    expect(await readdir(records)).toEqual(['package-0a1b2c'])
    await show(builds)
    await next()
    expect(await readdir(builds)).toEqual([])
  })

  it('leaves no record when it ended before it had a folder', async () => {
    const { builds, records, next } = await setUp()
    const lock = `${ENDED}\n`
    await writeFiles(records, { 'package-000001': builds, 'package-000001.lock': lock, 'new-project-000002.lock': lock, 'notes.txt': 'not a record' })
    await next()
    expect(await readdir(records)).toEqual(['notes.txt'])
  })
})

describe('the end of the plugin', () => {
  /** Work that writes into its folder and then waits for the signal, or for good. */
  const busy = (heeds: boolean, started: PromiseWithResolvers<undefined>) => async (work: string, signal: AbortSignal): Promise<void> => {
    await writeFiles(work, { 'out/Race.exe': 'half' })
    started.resolve(undefined)
    await new Promise((_resolve, reject) => { if (heeds) signal.addEventListener('abort', () => { reject(signal.reason as Error) }) })
  }

  it('ends the work, waits until its folder is gone, and refuses more', async () => {
    const { builds, records, workFolders } = await setUp()
    const started = Promise.withResolvers<undefined>()
    const ended = expect(workFolders.use('package', builds, going, busy(true, started))).rejects
      .toMatchObject({ code: 'UNREAL_UNAVAILABLE', message: 'The Unreal plugin stopped.' })
    await started.promise
    expect(await readdir(builds)).toHaveLength(1)
    await workFolders.dispose()
    expect(await readdir(builds)).toEqual([])
    expect(await readdir(records)).toEqual([])
    await ended
    await expect(workFolders.use('new-project', builds, going, () => Promise.resolve())).rejects.toThrow('The Unreal plugin stopped.')
  })

  it('waits no longer than a closing app can, and leaves the folder to the next work', async () => {
    const { builds, records } = await setUp()
    const workFolders = new WorkFolders(records, 50)
    const started = Promise.withResolvers<undefined>()
    void workFolders.use('package', builds, going, busy(false, started))
    await started.promise
    await workFolders.dispose()
    expect(await readdir(builds)).toHaveLength(1)
  })
})
