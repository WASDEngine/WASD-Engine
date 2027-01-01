/**
 * A call's hold on the files it writes: an empty file at each new path, given up with the folders it made when the
 * call did not write it, kept once another writer changed it, and given up in the reverse of the order taken, every
 * release running when one of them fails.
 */
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { releaseAll, reservePath, type Reservation } from '../src/kit.ts'

const MAKER = 'thing_make'

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-reserve-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

it('holds a new path with an empty file, and gives it up with the folders it made', async () => {
  const work = await folder()
  const path = join(work, 'art', 'items', 'coin.png')
  const held = await reservePath(path, 'art/items/coin.png', false, MAKER)
  expect(held.replaced).toBe(false)
  expect(await readdir(join(work, 'art', 'items'))).toEqual(['coin.png'])
  await expect(reservePath(path, 'art/items/coin.png', false, MAKER)).rejects
    .toThrow('art/items/coin.png already exists as an empty file, which another thing_make call may still be making')
  await releaseAll([held])
  expect(await readdir(work)).toEqual([])
})

it('keeps a file that another writer changed, and the folders that hold it', async () => {
  const work = await folder()
  const path = join(work, 'art', 'coin.png')
  const held = await reservePath(path, 'art/coin.png', false, MAKER)
  await writeFile(path, 'written')
  await releaseAll([held])
  expect(await readdir(join(work, 'art'))).toEqual(['coin.png'])
})

it('leaves the file that a call may replace alone until the finished one takes its place', async () => {
  const work = await folder()
  const path = join(work, 'coin.png')
  await writeFile(path, 'earlier')
  await expect(reservePath(path, 'coin.png', false, MAKER)).rejects.toThrow('coin.png already exists. Pass replace: true')
  const held = await reservePath(path, 'coin.png', true, MAKER)
  expect(held.replaced).toBe(true)
  await releaseAll([held])
  expect(await readdir(work)).toEqual(['coin.png'])
})

it('gives up reservations last first, and runs every release when one fails', async () => {
  const released: number[] = []
  const reservation = (number: number): Reservation => ({
    path: `/held/${String(number)}`,
    replaced: false,
    release: async () => {
      released.push(number)
      if (number === 2) throw new Error('EPERM: operation not permitted')
    },
  })
  await expect(releaseAll([1, 2, 3].map(reservation))).resolves.toBeUndefined()
  expect(released).toEqual([3, 2, 1])
})
