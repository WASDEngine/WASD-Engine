/** What WASD Engine adds to a browser game: the game program's compressed copy and the notices of the add-on. */
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { completePage } from '../src/page.ts'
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
