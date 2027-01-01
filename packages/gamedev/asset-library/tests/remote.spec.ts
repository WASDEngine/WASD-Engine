/**
 * What the window does with the library through the plugin's Remote and its fetch route: search, look at an asset, load
 * its file, add it to a game, and report it, with the failures by the codes that the window words; and what a release
 * tells the library of a game.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LibraryQuery } from '../src/types.ts'
import { callTool, compose, type Composition } from './composition.ts'
import { IDS, MISSING } from './fixtures.ts'

const SIGNAL = new AbortController().signal
const QUERY: LibraryQuery = { text: '', kinds: [], shelf: 'good', limit: 24, offset: 0 }

let composition: Composition | undefined

afterEach(async () => {
  vi.useRealTimers()
  await composition?.cleanup()
  composition = undefined
})

async function composed(options: Parameters<typeof compose>[0] = {}): Promise<Composition> {
  composition = await compose(options)
  return composition
}

/** Ask the plugin's route for an asset's file. */
async function file(current: Composition, asset: string): Promise<{ status: number; body: Buffer; headers: Headers }> {
  const route = current.routes.get('/api/asset-library.file')
  const response = await route?.(new Request(`http://127.0.0.1/api/asset-library.file?asset=${asset}`))
  const body = Buffer.from(await response?.arrayBuffer() ?? new ArrayBuffer(0))
  return { status: response?.status ?? 0, body, headers: response?.headers ?? new Headers() }
}

describe('the Remote', () => {
  it('searches as a person: with filters, with words added by the site, and page by page', async () => {
    const { library, fake } = await composed()
    const filters = { category: 'container', style: 'low-poly', theme: 'pirates', color: 'brown', level: 'high' } as const
    const typed = await library.search({ ...QUERY, text: 'barrel', ...filters }, SIGNAL)
    expect(typed).toMatchObject({ total: 1, words: [], searchId: 'search-2', assets: [{ id: IDS.barrel, title: 'Wooden Barrel', colors: ['brown', 'gray'], measures: { triangles: 1240, parts: 3 } }] })
    const added = await library.search({ ...QUERY, text: 'barrel', addWords: true, searchId: 'search-2' }, SIGNAL)
    expect(added.words).toEqual(['keg', 'cask'])
    await library.search({ ...QUERY, text: 'barrel', words: added.words, offset: 24 }, SIGNAL)
    expect(fake.to('/search').map(request => request.body)).toEqual([
      { query: 'barrel', kinds: [], ...filters, shelf: 'good', words: [], limit: 24, offset: 0, by_agent: false },
      { query: 'barrel', kinds: [], shelf: 'good', words: [], add_words: true, search_id: 'search-2', limit: 24, offset: 0, by_agent: false },
      { query: 'barrel', kinds: [], shelf: 'good', words: ['keg', 'cask'], limit: 24, offset: 24, by_agent: false },
    ])
    expect((await library.search(QUERY, SIGNAL)).searchId).toBeUndefined()
  })

  it('opens an asset, and gives the window its file through the route', async () => {
    const current = await composed()
    const { library, fake } = current
    const page = await library.open(IDS.barrel, SIGNAL)
    expect(page).toMatchObject({ uses: ['storage in a tavern', 'cover in a fight'], words: ['cask', 'keg'], file: { type: 'glb', bytes: 3600 } })
    expect(page.set.map(other => other.title)).toEqual(['Red Fox', 'Gold Coin'])
    const served = await file(current, IDS.barrel)
    expect(served.status).toBe(200)
    expect(served.body).toEqual(fake.files.get('/files/wooden-barrel.glb')?.data)
    expect(Object.fromEntries(served.headers)).toEqual({
      'cache-control': 'private, no-store', 'content-security-policy': "sandbox; default-src 'none'", 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff',
    })
    expect(fake.to(`/assets/${IDS.barrel}`)).toHaveLength(1)
    // The links work for an hour: an older one is asked for again, and so is one of an asset that was never opened.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 51 * 60_000 })
    expect((await file(current, IDS.barrel)).status).toBe(200)
    expect(fake.to(`/assets/${IDS.barrel}`)).toHaveLength(2)
    expect((await file(current, IDS.coin)).status).toBe(200)
    expect(fake.to(`/assets/${IDS.coin}`)).toHaveLength(1)
  })

  it('refuses a file that it does not have, that is too large, or that the storage does not give', async () => {
    const current = await composed({ config: { maxPreviewBytes: 1500 } })
    const refusal = async (asset: string): Promise<[number, string]> => {
      const { status, body } = await file(current, asset)
      return [status, (JSON.parse(body.toString()) as { message: string }).message]
    }
    expect(await refusal('')).toEqual([400, 'asset must be the id of an asset.'])
    expect(await refusal(MISSING)).toEqual([404, 'This asset is not in the Asset Library any more. Find another one with library_search.'])
    expect(await refusal(IDS.barrel)).toEqual([413, 'The file has 3600 bytes, more than the 1500 that this shows.'])
    current.fake.files.delete('/files/soft-chime.wav')
    expect((await refusal(IDS.chime))[0]).toBe(502)
    current.fake.open = false
    expect(await refusal(IDS.coin)).toEqual([403, 'The Asset Library is not open to your account yet.'])
    current.account.become(null)
    expect((await refusal(IDS.coin))[0]).toBe(401)
  })

  it('adds an asset to a game, for the search that showed it', async () => {
    const { library, fake, work } = await composed()
    expect(await library.add(IDS.coin, work, 'search-9', SIGNAL)).toEqual({ path: 'assets/library/gold-coin.png', inPlace: false })
    expect(await library.add(IDS.coin, work, null, SIGNAL)).toEqual({ path: 'assets/library/gold-coin.png', inPlace: true })
    expect(fake.to(`/assets/${IDS.coin}/download`).map(request => request.body)).toEqual([{ by_agent: false, search_id: 'search-9' }, { by_agent: false }])
    await expect(library.add(IDS.coin, 'game', null, SIGNAL)).rejects.toThrow('directory must be an absolute path.')
  })

  it('reports an asset', async () => {
    const { library, fake } = await composed()
    await library.report(IDS.barrel, 'faulty', 'It has no bottom.', SIGNAL)
    expect(fake.to(`/assets/${IDS.barrel}/report`).map(request => request.body)).toEqual([{ reason: 'faulty', note: 'It has no bottom.', by_agent: false }])
  })

  it('fails with a code for each reason that the window words', async () => {
    const current = await composed()
    const { library, fake, account, work } = current
    const code = async (call: Promise<unknown>): Promise<unknown> => await call.then(() => 'fulfilled', (error: unknown) => (error as { readonly code?: unknown }).code)
    expect(await code(library.open(MISSING, SIGNAL))).toBe('asset-library/gone')
    await mkdir(join(work, 'assets'))
    await writeFile(join(work, 'assets', 'library'), 'a file where the folder goes')
    expect(await code(library.add(IDS.coin, work, null, SIGNAL))).toBe('asset-library/not-saved')
    await rm(join(work, 'assets', 'library'))
    const coin = fake.files.get('/files/gold-coin.png')
    fake.files.set('/files/gold-coin.png', { type: 'image/png', data: Buffer.from('damaged') })
    expect(await code(library.add(IDS.coin, work, null, SIGNAL))).toBe('asset-library/unreachable')
    if (coin !== undefined) fake.files.set('/files/gold-coin.png', coin)
    fake.answer = { status: 429, body: JSON.stringify({ error: { type: 'rate_limit_error', message: 'Enough for today.', code: 'library_limit' } }) }
    expect(await code(library.search(QUERY, SIGNAL))).toBe('asset-library/limit')
    fake.answer = undefined
    fake.open = false
    expect(await code(library.search(QUERY, SIGNAL))).toBe('asset-library/closed')
    account.become(null)
    expect(await code(library.search(QUERY, SIGNAL))).toBe('asset-library/signed-out')
  })

  it('gives up on a site that does not answer within the time limit, and at once when the window gives up', async () => {
    const { library, fake } = await composed({ config: { requestTimeoutMs: 60 } })
    fake.hold = new Promise(() => {})
    await expect(library.search(QUERY, SIGNAL)).rejects.toMatchObject({ code: 'asset-library/unreachable' })
    const ended = AbortSignal.abort(new Error('The window closed.'))
    await expect(library.search(QUERY, ended)).rejects.toThrow('The window closed.')
  })
})

describe('a release', () => {
  it('tells the library which of its assets the game holds, and never fails for it', async () => {
    const current = await composed()
    const { library, fake, work } = current
    await library.released(work)
    expect(fake.to('/kept')).toEqual([])
    for (const id of [IDS.coin, IDS.barrel, IDS.theme]) await callTool(current, 'library_download', { id })
    await rm(join(work, 'assets', 'library', 'gold-coin.png'))
    await library.released(work)
    expect(fake.to('/kept').map(request => request.body)).toEqual([{ assets: [IDS.barrel, IDS.theme] }])
    fake.answer = { status: 500, body: '' }
    await library.released(work)
    expect(JSON.parse(await readFile(join(work, '.wasdengine', 'library.json'), 'utf8'))).toMatchObject({ assets: [{ id: IDS.coin }, { id: IDS.barrel }, { id: IDS.theme }] })
  })
})
