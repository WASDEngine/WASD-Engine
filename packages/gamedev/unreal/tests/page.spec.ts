/** What WASD Engine adds to a browser game: what lets it start again in Safari, and what the add-on brings. */
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { brotliDecompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { completePage, readStoredFilesInSlices } from '../src/page.ts'
import type { OwnWebTarget } from '../src/targets.ts'
import { scratch, writeFiles, type Files } from './scratch.ts'

const PROGRAM = 'Game/Binaries/Wasm/UnrealGame-Wasm-Shipping.wasm'
const PACKED = 'Engine/Binaries/Wasm/UnrealGame-Wasm-Shipping.wasm.br'
const SHA1 = 'ab'.repeat(20)
const WEB: OwnWebTarget = { sdk: 'EmscriptenStandIn', notices: 'targets/web/NOTICES.txt', program: { packed: PACKED, sha1: SHA1 } }
/** The list as Unreal writes it, whose entries say more than this package reads. */
const LIST = [
  { url: 'Game/Content/Paks/Game.pak', size: 9, sha1: 'cd'.repeat(20), br: 0 },
  { url: 'Engine/Shaders.bin', size: 90, sha1: 'ef'.repeat(20), br: 40, tier: 'deferred' },
  { url: PROGRAM, size: 700, sha1: SHA1, br: 300, code: '12'.repeat(20) },
]
const STAGED: Files = { 'index.html': '<title>Game</title>', 'NOTICES.txt': 'Unreal\'s ©', [PROGRAM]: 'program', [`${PROGRAM}.br`]: 'quickly packed' }

/** Lay out a packaged game beside the build that has the add-on. */
async function setUp(files: Files): Promise<{ folder: string; root: string }> {
  const place = await scratch()
  const folder = join(place, 'game')
  const root = join(place, 'build')
  await mkdir(folder)
  await writeFiles(folder, files)
  await writeFiles(root, { [PACKED]: 'packed well', [WEB.notices]: '\n\nThis game also holds this software…\n' })
  return { folder, root }
}

const MB = 1024 * 1024
const ENGINE = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit'
const SAFARI = `${ENGINE}/605.1.15 (KHTML, like Gecko) Version/27.3 Safari/605.1.15`
const CHROME = `${ENGINE}/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36`

/** Run a game's worker in a browser of a name, and give what it makes its responses with afterwards. */
async function workerResponse(userAgent: string): Promise<typeof Response> {
  const folder = await scratch()
  await writeFiles(folder, { 'sw.js': 'self.started = true // Unreal\'s last line' })
  await readStoredFilesInSlices(folder)
  const self = { Response, started: false }
  runInNewContext(await readFile(join(folder, 'sw.js'), 'utf8'), { self, navigator: { userAgent }, Response, Blob, ReadableStream, Uint8Array })
  expect(self.started).toBe(true)
  return self.Response
}

describe('readStoredFilesInSlices', () => {
  it('has a response of a large file read it in slices in Safari, which cannot read it at once', async () => {
    const Sliced = await workerResponse(SAFARI)
    const bytes = new Uint8Array(65 * MB)
    for (let slice = 0; slice <= 8; slice += 1) bytes[slice * 8 * MB] = slice + 1
    const file = new Blob([bytes], { type: 'application/wasm' })
    const response = new Sliced(file)
    expect(response.headers.get('content-type')).toBe('application/wasm')
    const slices: Uint8Array[] = []
    for await (const slice of response.body!) slices.push(slice)
    expect(slices.map(slice => slice.byteLength / MB)).toEqual([8, 8, 8, 8, 8, 8, 8, 8, 1])
    expect(Buffer.concat(slices).equals(bytes)).toBe(true)
    // The worker takes the file itself back out of a response, to read parts of it.
    expect(await new Sliced(file).blob()).toBe(file)
    expect(new Sliced(file, { headers: { 'Content-Type': 'text/plain' } }).headers.get('content-type')).toBe('text/plain')
    expect(new Sliced(new Blob([bytes])).headers.get('content-type')).toBeNull()
  })

  it('leaves every other response as it is, and other browsers alone', async () => {
    const Sliced = await workerResponse(SAFARI)
    expect(await new Sliced(new Blob(['small'])).text()).toBe('small')
    expect(await new Sliced('text', { status: 201 }).text()).toBe('text')
    expect(new Sliced(null, { status: 204 })).toMatchObject({ status: 204, body: null })
    expect(new Response('from the network')).toBeInstanceOf(Sliced)
    expect(await workerResponse(CHROME)).toBe(Response)
  })

  it('compresses the worker again where Unreal did, and leaves a page without a worker alone', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'game/sw.js': 'worker', 'game/sw.js.br': 'its compressed copy', 'other/index.html': 'page' })
    await readStoredFilesInSlices(join(folder, 'game'))
    const worker = await readFile(join(folder, 'game', 'sw.js'), 'utf8')
    expect(worker).toMatch(/^worker\n\/\/ Added by WASD Engine: /u)
    expect(brotliDecompressSync(await readFile(join(folder, 'game', 'sw.js.br'))).toString()).toBe(worker)
    await readStoredFilesInSlices(join(folder, 'other'))
    expect(await readdir(join(folder, 'other'))).toEqual(['index.html'])
  })
})

describe('completePage', () => {
  it('puts in the add-on\'s copy of the game program, with its size in the list, and the notices after Unreal\'s', async () => {
    const { folder, root } = await setUp({ ...STAGED, 'wasm-cache.json': JSON.stringify(LIST) })
    await completePage({ folder, name: 'Game' }, root, WEB)
    expect(await readFile(join(folder, ...PROGRAM.split('/')), 'utf8')).toBe('program')
    expect(await readFile(join(folder, ...`${PROGRAM}.br`.split('/')), 'utf8')).toBe('packed well')
    expect(JSON.parse(await readFile(join(folder, 'wasm-cache.json'), 'utf8'))).toEqual([LIST[0], LIST[1], { ...LIST[2], br: 11 }])
    expect(await readFile(join(folder, 'NOTICES.txt'), 'utf8')).toBe('Unreal\'s ©\n\nThis game also holds this software…\n')
    expect((await readdir(folder)).sort()).toEqual(['Game', 'NOTICES.txt', 'index.html', 'wasm-cache.json'])
  })

  it.each([
    ['lacks the list', {}],
    ['has a list that is cut off', { 'wasm-cache.json': '[{"url": "Game' }],
    ['lists another program', { 'wasm-cache.json': JSON.stringify([LIST[0], { ...LIST[2], sha1: '34'.repeat(20) }]) }],
  ])('refuses a game that %s, and changes nothing', async (_what, files) => {
    const { folder, root } = await setUp({ ...STAGED, ...files })
    await expect(completePage({ folder, name: 'Game' }, root, WEB)).rejects.toMatchObject({
      code: 'UNREAL_BUILD', message: 'Packaging Game left out the game program from the browser game.',
    })
    expect(await readFile(join(folder, ...`${PROGRAM}.br`.split('/')), 'utf8')).toBe('quickly packed')
    expect(await readFile(join(folder, 'NOTICES.txt'), 'utf8')).toBe('Unreal\'s ©')
  })
})
