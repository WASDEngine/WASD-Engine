/**
 * What the image tool tells the API of an image for the account's Asset Library: what the game needs it for, and
 * whether it holds anything from outside WASD Engine. An image made from a photo does, and so does every image made
 * from that one; an image made from the tool's own images does not, and is as old as the oldest of them.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { contentDigest, FREE_FOR_EVERYONE, MadeHereFiles } from '@deepseek-ai/dsh-game-mcp/kit'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { callTool, compose, text, type Composition } from './composition.ts'
import { fakeImage, itemPrompt, noiseImage, solidImage, type FakeRequest } from './fixtures.ts'

const HOUR_MS = 60 * 60 * 1000

let composition: Composition | undefined

afterEach(async () => {
  vi.useRealTimers()
  await composition?.cleanup()
  composition = undefined
})

/** Compose the plugin with a list of its own, and an API that answers each request with another image. */
async function composed(): Promise<{ readonly current: Composition; readonly list: MadeHereFiles }> {
  const folder = await mkdtemp(join(tmpdir(), 'dsh-image-generation-list-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const madeHereFile = join(folder, 'files-made-here.txt')
  const current = composition = await compose({ madeHereFile })
  const images = await Promise.all(Array.from({ length: 8 }, async () => await fakeImage(await noiseImage(64, 64))))
  current.api.answer = () => {
    const image = images.shift()
    return image === undefined ? undefined : { image }
  }
  return { current, list: new MadeHereFiles(madeHereFile) }
}

async function make(current: Composition, args: Record<string, unknown>): Promise<FakeRequest> {
  const result = await callTool(current, 'image_generate', args)
  expect(result.isError, text(result)).toBe(false)
  return current.api.requests.at(-1) as FakeRequest
}

/** How many seconds ago the oldest part of a request's image was made, as the request says. */
function age(request: FakeRequest | undefined): number {
  expect(request?.madeHere).toMatch(/^\d+$/u)
  return Number(request?.madeHere)
}

describe('an image made from others', () => {
  it('holds nothing from outside when the tool made each of them, and is as old as the oldest', async () => {
    const { current } = await composed()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 3 * HOUR_MS })
    expect(age(await make(current, { prompt: 'a hero', path: 'hero.png' }))).toBeLessThanOrEqual(1)
    vi.setSystemTime(Date.now() + HOUR_MS)
    await make(current, { prompt: 'a tree', path: 'tree.png' })
    vi.setSystemTime(Date.now() + HOUR_MS)
    // Converted from the PNG file that the API returned, so the list knows the saved file as well.
    expect(Math.round(age(await make(current, { prompt: 'the tree in winter', path: 'winter.jpg', images: ['tree.png'] })) / 60)).toBe(60)
    expect(Math.round(age(await make(current, { prompt: 'both', path: 'both.png', images: ['winter.jpg', 'hero.png'] })) / 60)).toBe(120)
  })

  it('holds something from outside when one of them does, and so does every image made from it', async () => {
    const { current } = await composed()
    await writeFile(join(current.work, 'photo.png'), await solidImage(64, 64))
    await make(current, { prompt: 'a hero', path: 'hero.png' })
    expect((await make(current, { prompt: 'the hero at my house', path: 'home.png', images: ['hero.png', 'photo.png'] })).madeHere).toBeUndefined()
    expect((await make(current, { prompt: 'the same at night', path: 'night.png', images: ['home.png'] })).madeHere).toBeUndefined()
    // The hero alone is still an image that the tool made from nothing.
    expect(age(await make(current, { prompt: 'the hero in armor', path: 'armor.png', images: ['hero.png'] }))).toBeLessThanOrEqual(2)
  })

  it('holds something from outside once a file that the tool made has changed', async () => {
    const { current } = await composed()
    await make(current, { prompt: 'a hero', path: 'hero.png' })
    await writeFile(join(current.work, 'hero.png'), await solidImage(64, 64))
    expect((await make(current, { prompt: 'the hero in armor', path: 'armor.png', images: ['hero.png'] })).madeHere).toBeUndefined()
  })

  it('may be made from an image that is free for everyone, which makes it no older', async () => {
    const { current, list } = await composed()
    const bark = await solidImage(64, 64)
    await writeFile(join(current.work, 'bark.png'), bark)
    await list.add([contentDigest(bark)], FREE_FOR_EVERYONE)
    expect(age(await make(current, { prompt: 'painted bark', path: 'painted.png', images: ['bark.png'] }))).toBeLessThanOrEqual(1)
  })

  it('goes with the first image of its match_first set', async () => {
    const { current } = await composed()
    await writeFile(join(current.work, 'photo.png'), await solidImage(64, 64))
    const items = [{ path: 'one.png', prompt: 'one' }, { path: 'two.png', prompt: 'two' }]
    await make(current, { folder: 'clean', match_first: true, items })
    expect(current.api.requests.map(request => age(request) <= 2)).toEqual([true, true])
    current.api.requests.length = 0
    // Only the first image is made from the photo, and the second from the first.
    await make(current, { folder: 'house', match_first: true, items: [{ ...items[0], images: ['photo.png'] }, items[1]] })
    expect(current.api.requests.map(request => request.madeHere)).toEqual([undefined, undefined])
    current.api.requests.length = 0
    // Without match_first, each image stands for itself.
    await make(current, { folder: 'mixed', items: [{ ...items[0], images: ['photo.png'] }, items[1]] })
    const clean = current.api.requests.map(request => [itemPrompt(request), request.madeHere !== undefined])
    expect(Object.fromEntries(clean)).toEqual({ one: false, two: true })
  })
})

describe('without a list', () => {
  it('counts every image made from another as holding something from outside', async () => {
    const current = composition = await compose()
    await make(current, { prompt: 'a hero', path: 'hero.png' })
    expect(age(current.api.requests[0])).toBeLessThanOrEqual(1)
    expect((await make(current, { prompt: 'the hero in armor', path: 'armor.png', images: ['hero.png'] })).madeHere).toBeUndefined()
  })

  it('refuses a list whose path is relative', async () => {
    await expect(compose({ madeHereFile: 'files.txt' })).rejects.toThrow('madeHereFile must be an absolute path, got "files.txt".')
  })
})

describe('what the game needs an image for', () => {
  it('goes to the API with each image that a call names it for, on one line and cut to 300 characters', async () => {
    const { current } = await composed()
    expect((await make(current, { prompt: 'a potion', path: 'potion.png', purpose: ' Icon of the healing potion\n in the inventory. ' })).body.purpose)
      .toBe('Icon of the healing potion in the inventory.')
    expect((await make(current, { prompt: 'a potion', path: 'potion.png', purpose: '🧪'.repeat(301), replace: true })).body.purpose).toBe('🧪'.repeat(300))
    for (const purpose of [{}, { purpose: '' }, { purpose: ' \n ' }]) {
      expect((await make(current, { prompt: 'a potion', path: 'potion.png', ...purpose, replace: true })).body).not.toHaveProperty('purpose')
    }
    current.api.requests.length = 0
    await make(current, { items: [{ path: 'gem.png', prompt: 'a gem', purpose: 'Loot in the first cave.' }, { path: 'key.png', prompt: 'a key' }] })
    expect(Object.fromEntries(current.api.requests.map(request => [itemPrompt(request), request.body.purpose])))
      .toEqual({ 'a gem': 'Loot in the first cave.', 'a key': undefined })
  })
})
