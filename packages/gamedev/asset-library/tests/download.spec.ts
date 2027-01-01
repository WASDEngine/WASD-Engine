/**
 * Saving assets: the names that files get, also when other files or other downloads have them, what the disk and a
 * damaged file leave behind, and the assets that a project still holds.
 */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AssetLibraryHttp } from '@deepseek-ai/dsh-game-mcp/kit'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LibraryDownloads } from '../src/download.ts'
import { LIBRARY_ERRORS } from '../src/errors.ts'
import type { LibraryDownload } from '../src/site.ts'

const SIGNAL = new AbortController().signal
const ASKER = { byAgent: true, searchId: undefined }

let project: string
/** What the file storage sends. */
let sent: Buffer
/** The failures that the project's records reported. */
let reported: unknown[]

beforeEach(async () => {
  project = join(await mkdtemp(join(tmpdir(), 'dsh-library-download-')), 'game')
  await mkdir(project)
  await writeFile(join(project, 'project.godot'), '')
  reported = []
})

afterEach(async () => {
  await rm(join(project, '..'), { recursive: true, force: true })
})

/** What a song of ACE Music's needs. */
const CREDIT = { name: 'ACE Music', url: 'https://acemusic.ai/', model: 'ace-music-v1-flash' }

/** The answer of the site for an asset whose file holds its id: a barrel, or a song, which may need a credit. */
function answer(id: string): LibraryDownload {
  const data = Buffer.from(id)
  const song = id.endsWith('song')
  return {
    asset: {
      id, kind: song ? 'music' : 'model', title: 'Old Barrel', summary: 'A barrel.', category: 'container', styles: [], themes: [], colors: [], shelf: 'good', faults: [], level: 'unknown', measures: {}, downloads: 0,
      ...id === 'ace song' ? { credit: CREDIT } : {},
    },
    file: {
      url: 'https://files.example.com/barrel', type: song ? 'mp3' : 'glb', bytes: data.byteLength, name: `old-barrel.${song ? 'mp3' : 'glb'}`, sha256: createHash('sha256').update(data).digest('hex'),
    },
  }
}

/** How the downloads of a spec go: what may be as large as it is, and what happens before a file's bytes arrive. */
interface Going {
  readonly maxBytes?: number
  readonly gate?: Promise<void>
  readonly sending?: () => Promise<void>
}

/** Downloads of assets by their id, whose file is the id itself unless `sent` says otherwise. */
function downloads(options: Going = {}): LibraryDownloads {
  const http = new AssetLibraryHttp({
    library: 'The Asset Library', api: new URL('https://files.example.com'), domains: [], userAgent: 'test', errors: LIBRARY_ERRORS,
    fetch: async () => {
      await options.gate
      await options.sending?.()
      return new Response(new Uint8Array(sent))
    },
  })
  return new LibraryDownloads({
    site: { download: async id => answer(id), files: async () => http },
    maxBytes: options.maxBytes ?? 1000,
    report: (error) => { reported.push(error) },
  })
}

describe('LibraryDownloads', () => {
  it('numbers a file whose name another one has, and leaves the same file as it is', async () => {
    const directory = join(project, 'art')
    const saves = downloads()
    const save = async (id: string): Promise<[string, string]> => {
      sent = Buffer.from(id)
      const { path, status } = await saves.save({ id, directory, replace: false, asker: ASKER }, SIGNAL)
      return [path.slice(directory.length + 1), status]
    }
    expect(await save('first')).toEqual(['old-barrel.glb', 'downloaded'])
    expect(await save('second')).toEqual(['old-barrel-2.glb', 'downloaded'])
    expect(await save('first')).toEqual(['old-barrel.glb', 'unchanged'])
    expect(await save('second')).toEqual(['old-barrel-2.glb', 'unchanged'])
    await mkdir(join(directory, 'old-barrel-3.glb'))
    expect(await save('third')).toEqual(['old-barrel-4.glb', 'downloaded'])
    expect(await readFile(join(directory, 'old-barrel.glb'), 'utf8')).toBe('first')
    expect((await readdir(directory)).sort()).toEqual(['old-barrel-2.glb', 'old-barrel-3.glb', 'old-barrel-4.glb', 'old-barrel.glb'])
  })

  it('gives downloads that run at once a name each', async () => {
    let open = (): void => {}
    const saves = downloads({ gate: new Promise((resolve) => { open = resolve }) })
    sent = Buffer.from('same')
    const both = [1, 2, 3].map(() => saves.save({ id: 'same', directory: project, replace: false, asker: ASKER }, SIGNAL))
    setTimeout(open, 30)
    expect((await Promise.all(both)).map(({ path }) => path.slice(project.length + 1)).sort()).toEqual(['old-barrel-2.glb', 'old-barrel-3.glb', 'old-barrel.glb'])
    // The next one finds the first of them in place.
    expect(await saves.save({ id: 'same', directory: project, replace: false, asker: ASKER }, SIGNAL)).toMatchObject({ path: join(project, 'old-barrel.glb'), status: 'unchanged' })
  })

  it('takes the next number when another program takes the name while the file arrives, and keeps what it put there', async () => {
    const files = ['old-barrel.glb', 'old-barrel-2.glb']
    const saves = downloads({
      sending: async () => {
        const name = files.shift()
        if (name !== undefined) await writeFile(join(project, name), 'theirs')
      },
    })
    sent = Buffer.from('mine')
    expect(await saves.save({ id: 'mine', directory: project, replace: false, asker: ASKER }, SIGNAL)).toMatchObject({ path: join(project, 'old-barrel-3.glb'), status: 'downloaded' })
    expect(await Promise.all(['old-barrel.glb', 'old-barrel-2.glb', 'old-barrel-3.glb'].map(name => readFile(join(project, name), 'utf8')))).toEqual(['theirs', 'theirs', 'mine'])
    // A name that the caller wants takes no number.
    files.push('crate.glb')
    await expect(saves.save({ id: 'mine', directory: project, name: 'crate', replace: false, asker: ASKER }, SIGNAL)).rejects.toMatchObject({ code: 'LIBRARY_ALREADY_EXISTS' })
    expect(await readFile(join(project, 'crate.glb'), 'utf8')).toBe('theirs')
  })

  it('saves nothing of a file that is damaged, cut short, too long, or too large', async () => {
    const saves = downloads()
    const save = (id: string): Promise<unknown> => saves.save({ id, directory: join(project, 'art'), replace: false, asker: ASKER }, SIGNAL)
    for (const [bytes, how] of [
      ['ship!', 'its SHA-256 digest is not the library\'s'], ['shi', 'it has 3 of its 5 bytes'], ['a longer ship', 'it has more than its 5 bytes'],
    ] as const) {
      sent = Buffer.from(bytes)
      await expect(save('ships'), bytes).rejects.toMatchObject({ code: 'LIBRARY_DOWNLOAD_CORRUPT', message: `old-barrel.glb arrived damaged: ${how}; nothing was saved. Try again.` })
    }
    await expect(downloads({ maxBytes: 4 }).save({ id: 'ships', directory: project, replace: false, asker: ASKER }, SIGNAL)).rejects.toMatchObject({
      code: 'LIBRARY_TOO_LARGE',
    })
    expect(await readdir(project)).toEqual(['project.godot'])
  })

  it('names the ids of the assets whose recorded file a project still holds, each once', async () => {
    const saves = downloads()
    for (const [id, name] of [['kept', 'a'], ['kept', 'b'], ['gone', 'c']] as const) {
      sent = Buffer.from(id)
      await saves.save({ id, directory: join(project, 'art'), name, replace: false, asker: ASKER }, SIGNAL)
    }
    await rm(join(project, 'art', 'c.glb'))
    expect(await saves.held(project)).toEqual(['kept'])
    // A record that someone edited by hand keeps what can be read of it.
    const record = join(project, '.wasdengine', 'library.json')
    const { assets } = JSON.parse(await readFile(record, 'utf8')) as { assets: object[] }
    await writeFile(record, JSON.stringify({ format: 1, assets: [...assets, { path: 'art/a.glb' }, 7, { path: 'art/b.glb', id: 'other', title: 'Other', credit: 'me' }] }))
    expect(await saves.held(project)).toEqual(['kept', 'other'])
    expect(await saves.held(join(project, '..'))).toEqual([])
    expect(reported).toEqual([])
  })

  it('still saves a file whose record cannot be written, and reports why', async () => {
    await writeFile(join(project, '.wasdengine'), 'a file where the folder goes')
    sent = Buffer.from('plain')
    const saved = await downloads().save({ id: 'plain', directory: project, replace: false, asker: ASKER }, SIGNAL)
    expect(saved.recorded).toBe(false)
    expect(await readFile(saved.path, 'utf8')).toBe('plain')
    expect(reported).toHaveLength(1)
  })

  it('records an asset with a project that has an id and no game yet, and nothing outside every project', async () => {
    const saves = downloads()
    const fresh = join(project, '..', 'fresh')
    await mkdir(join(fresh, '.wasdengine'), { recursive: true })
    await writeFile(join(fresh, '.wasdengine', 'project.json'), '{}')
    sent = Buffer.from('early')
    expect(await saves.save({ id: 'early', directory: join(fresh, 'art'), replace: false, asker: ASKER }, SIGNAL)).toMatchObject({ recorded: true })
    expect(await saves.held(fresh)).toEqual(['early'])
    expect(await saves.save({ id: 'early', directory: join(project, '..', 'loose'), replace: false, asker: ASKER }, SIGNAL)).toMatchObject({ recorded: false })
  })

  it('takes the credit of a piece out of the music record once a file without one replaces it', async () => {
    const saves = downloads()
    const record = join(project, '.wasdengine', 'music.json')
    const pieces = async (): Promise<unknown> => (JSON.parse(await readFile(record, 'utf8')) as { pieces: unknown }).pieces
    const take = async (id: string, name: string): Promise<void> => {
      sent = Buffer.from(id)
      await saves.save({ id, directory: project, name, replace: true, asker: ASKER }, SIGNAL)
    }
    await take('song', 'menu')
    await expect(pieces()).rejects.toMatchObject({ code: 'ENOENT' })
    await take('ace song', 'menu')
    await take('ace song', 'fight')
    expect(await pieces()).toEqual([{ path: 'menu.mp3', model: CREDIT.model }, { path: 'fight.mp3', model: CREDIT.model }])
    await take('song', 'menu')
    expect(await pieces()).toEqual([{ path: 'fight.mp3', model: CREDIT.model }])
  })
})
