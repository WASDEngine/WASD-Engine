/**
 * The cutout of a flat key color and the fitting of the art to an exact size, on drawn fixtures: soft edges without a
 * fringe of the key, a stray border row that does not widen the trim, the notes for art that holds the key color,
 * touches an edge, or sits on a background that is not flat or not the key color asked for, and the margins; and the
 * notes as a call's result says them.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'
import { cutOut, defaultMargin, isAskedKey, KEY_IN_ART_NOTE_SHARE, type Cutout } from '../src/cutout.ts'
import { fitCutout, rgbPixels } from '../src/files.ts'
import { callTool, compose, text, type Composition } from './composition.ts'
import { drawnImage, fakeImage, itemPrompt } from './fixtures.ts'

const SIZE = 512
const DISC = `<circle cx="256" cy="256" r="${String(SIZE * 0.3)}" fill="#c81e28"/>`
const KEY = { r: 255, g: 0, b: 255 }
/** The disc on a background that runs from the key color to blue, which is not one flat color. */
const GRADIENT = '<defs><linearGradient id="g"><stop offset="0" stop-color="#ff00ff"/><stop offset="1" stop-color="#2040ff"/></linearGradient></defs>'
  + `<rect width="${String(SIZE)}" height="${String(SIZE)}" fill="url(#g)"/>${DISC}`

let composition: Composition | undefined

afterEach(async () => {
  await composition?.cleanup()
  composition = undefined
})

/** The cutout of shapes drawn on a background. */
async function cutoutOf(shapes: string, background = '#ff00ff'): Promise<Cutout | undefined> {
  const data = await drawnImage(SIZE, SIZE, shapes, background)
  return cutOut(await rgbPixels({ data, format: 'png', width: SIZE, height: SIZE }))
}

/** Every pixel of RGBA data, with its alpha and largest channel difference from the key. */
function pixels(data: Buffer): Array<{ readonly alpha: number; readonly fromKey: number }> {
  const all = []
  for (let at = 0; at < data.length; at += 4) {
    const channel = (offset: number, key: number): number => Math.abs((data[at + offset] ?? 0) - key)
    const fromKey = Math.max(channel(0, KEY.r), channel(1, KEY.g), channel(2, KEY.b))
    all.push({ alpha: data[at + 3] ?? 0, fromKey })
  }
  return all
}

describe('cutOut', () => {
  it('makes a flat key color transparent with soft edges, leaving no visible pixel close to the key', async () => {
    const cut = await cutoutOf(DISC)
    expect(cut).toBeDefined()
    if (cut === undefined) return
    expect(cut.key).toEqual(KEY)
    expect(cut.box).toEqual({ left: 102, top: 102, width: 308, height: 308 })
    expect(cut.fill).toBeCloseTo(Math.PI / 4, 1)
    expect([cut.keyInArt, cut.cutOff]).toEqual([0, []])
    const all = pixels(cut.data)
    expect(all.filter(pixel => pixel.alpha > 0 && pixel.fromKey < 0.22 * 255)).toEqual([])
    expect(all.some(pixel => pixel.alpha > 0 && pixel.alpha < 255)).toBe(true)
    expect([all[0]?.alpha, all[256 * SIZE + 256]?.alpha]).toEqual([0, 255])
  })

  it('ignores a stray row of another shade along an edge, so the trim keeps to the art', async () => {
    const plain = await cutoutOf(DISC)
    const stray = await cutoutOf(`${DISC}<rect x="0" y="${String(SIZE - 1)}" width="${String(SIZE)}" height="1" fill="#c000c0"/>`)
    expect(stray?.box).toEqual(plain?.box)
    expect(stray?.cutOff).toEqual([])
    expect(pixels(stray?.data ?? Buffer.alloc(0)).slice(-SIZE).every(pixel => pixel.alpha === 0)).toBe(true)
  })

  it('keeps art that holds a color close to the key, and measures how much of it does', async () => {
    const cut = await cutoutOf(`${DISC}<circle cx="256" cy="256" r="${String(SIZE * 0.15)}" fill="#d900d9"/>`)
    expect(cut?.keyInArt).toBeGreaterThan(KEY_IN_ART_NOTE_SHARE)
    expect(cut?.box).toEqual({ left: 102, top: 102, width: 308, height: 308 })
    expect(pixels(cut?.data ?? Buffer.alloc(0))[256 * SIZE + 256]?.alpha).toBe(255)
  })

  it('names the sides that the art touches', async () => {
    const cut = await cutoutOf('<circle cx="256" cy="400" r="120" fill="#c81e28"/>')
    expect(cut?.cutOff).toEqual(['bottom'])
  })

  it('takes a background within 0.22 of 255 in each channel of the key color asked for as that key color', () => {
    expect(isAskedKey({ r: 240, g: 16, b: 240 }, '#ff00ff')).toBe(true)
    expect(isAskedKey({ r: 255, g: 56, b: 255 }, '#ff00ff')).toBe(true)
    expect(isAskedKey({ r: 255, g: 57, b: 255 }, '#ff00ff')).toBe(false)
    expect(isAskedKey({ r: 255, g: 255, b: 255 }, '#ff00ff')).toBe(false)
    expect(isAskedKey({ r: 0, g: 250, b: 0 }, '#00ff00')).toBe(true)
  })

  it('finds no flat key on a background that changes color, and no art on a background alone', async () => {
    expect(await cutoutOf(GRADIENT)).toBeUndefined()
    const empty = await cutoutOf('')
    expect(empty?.box).toBeUndefined()
  })
})

describe('fitting cut-out art', () => {
  it('fits the art inside a size that is not square, with no margin when the call passes 0', async () => {
    const cut = await cutoutOf(DISC)
    if (cut?.box === undefined) throw new Error('the disc was not cut out')
    const fitted = await fitCutout(cut, cut.box, 300, 200, 0, 'png')
    expect([fitted.width, fitted.height]).toEqual([300, 200])
    const { data } = await sharp(fitted.data).raw().toBuffer({ resolveWithObject: true })
    const alphaAt = (x: number, y: number): number => data[(y * 300 + x) * 4 + 3] ?? 0
    expect([alphaAt(150, 0), alphaAt(150, 199), alphaAt(150, 100)].every(alpha => alpha > 0)).toBe(true)
    expect(Array.from({ length: 200 }, (_, y) => alphaAt(49, y)).every(alpha => alpha === 0)).toBe(true)
    const margin = await fitCutout(cut, cut.box, 256, 256, defaultMargin(256, 256, cut.fill), 'webp')
    const meta = await sharp(margin.data).metadata()
    expect([meta.format, meta.width, meta.height, meta.hasAlpha]).toEqual(['webp', 256, 256, true])
  })

  it('leaves 4% to 8% of the smaller side around the art, more for art that fills its rectangle', () => {
    expect(defaultMargin(256, 256, Math.PI / 4)).toBe(20)
    expect(defaultMargin(256, 256, 0.2)).toBe(10)
    expect(defaultMargin(512, 256, 1)).toBe(20)
  })
})

describe('the notes of a cutout in a call\'s result', () => {
  it('saves an image whose background is not flat as generated, and says so', async () => {
    const current = composition = await compose()
    current.api.image = await fakeImage(await drawnImage(SIZE, SIZE, GRADIENT))
    const result = await callTool(current, 'image_generate', { prompt: 'a gem', path: 'gem.png', transparent: true, width: 128, height: 128 })
    expect(result.isError, text(result)).toBe(false)
    const raw = (result.value as { raw?: { path: string } }).raw?.path ?? ''
    expect(text(result)).toMatch(/^Saved a 512×512 image \(Nano Banana 2\.1, 1K, 1:1\) to gem\.png \(\d+ KB\)\. /u)
    expect(text(result).endsWith(' Check: the background is not one flat color, so it was not removed. Make it again. '
      + `The image as generated is kept 7 days in ${raw}.`)).toBe(true)
    expect(await readFile(join(current.work, 'gem.png'))).toEqual(current.api.image.data)
  })

  it('saves an image whose flat background is not the key color as generated, and names the color it is', async () => {
    const current = composition = await compose()
    current.api.image = await fakeImage(await drawnImage(SIZE, SIZE, DISC, '#ffffff'))
    const result = await callTool(current, 'image_generate', { prompt: 'a gem', path: 'gem.png', transparent: true })
    expect(result.isError, text(result)).toBe(false)
    expect(result.value).toMatchObject({ key: '#ff00ff', removed: false })
    expect(text(result)).toContain(' Check: the background is #ffffff, not the key color #ff00ff, so it was not removed. Make it again.')
    expect(await readFile(join(current.work, 'gem.png'))).toEqual(current.api.image.data)
  })

  it('removes the key color the call asks for, also when the background is a little off it', async () => {
    const current = composition = await compose()
    current.api.image = await fakeImage(await drawnImage(SIZE, SIZE, DISC, '#10f010'))
    const result = await callTool(current, 'image_generate', { prompt: 'a gem', path: 'gem.png', transparent: true, key_color: '#00ff00' })
    expect(result.isError, text(result)).toBe(false)
    expect(result.value).toMatchObject({ key: '#00ff00', removed: true })
    const { data } = await sharp(join(current.work, 'gem.png')).raw().toBuffer({ resolveWithObject: true })
    expect(data[3]).toBe(0)
  })

  it('lists the images to check in a set, and where the images as generated are kept', async () => {
    const current = composition = await compose()
    const plain = await fakeImage(await drawnImage(SIZE, SIZE, DISC))
    const holding = await fakeImage(await drawnImage(SIZE, SIZE, `${DISC}<circle cx="256" cy="256" r="${String(SIZE * 0.15)}" fill="#d900d9"/>`))
    const edge = await fakeImage(await drawnImage(SIZE, SIZE, '<circle cx="256" cy="400" r="120" fill="#c81e28"/>'))
    current.api.answer = request => ({ image: { 'a berry': holding, 'a pie': edge }[itemPrompt(request)] ?? plain })
    const result = await callTool(current, 'image_generate', {
      folder: 'icons', transparent: true, width: 64, height: 64,
      items: [{ path: 'coin.png', prompt: 'a coin' }, { path: 'berry.png', prompt: 'a berry' }, { path: 'pie.png', prompt: 'a pie' }],
    })
    expect(result.isError, text(result)).toBe(false)
    const raw = (result.value as { raw?: { path: string } }).raw?.path ?? ''
    const lines = text(result).split('\n')
    expect(lines[0]).toMatch(/ Each had its #ff00ff background removed and its art fitted to 64×64\.$/u)
    expect(lines.slice(1, 5)).toEqual([
      'In icons: 1 coin.png, 2 berry.png, 3 pie.png',
      'Check:',
      expect.stringMatching(new RegExp('^2 berry\\.png: \\d+% of the art is close to the key color, so the cutout may have eaten into it\\. '
        + 'Look at it, or make it again with another key_color\\.$', 'u')),
      '3 pie.png: the art is cut off at the bottom edge of the generated image.',
    ])
    expect(lines[5]?.endsWith(`, numbered as above. The images as generated are kept 7 days in ${raw}.`)).toBe(true)
  })

  it('marks an image of a set whose background was not removed as generated, apart from what the tool did to the others', async () => {
    const current = composition = await compose()
    const plain = await fakeImage(await drawnImage(SIZE, SIZE, DISC))
    const uneven = await fakeImage(await drawnImage(SIZE, SIZE, GRADIENT))
    current.api.answer = request => ({ image: itemPrompt(request) === 'a gem' ? uneven : plain })
    const result = await callTool(current, 'image_generate', {
      folder: 'icons', transparent: true, width: 64, height: 64,
      items: [{ path: 'coin.png', prompt: 'a coin' }, { path: 'gem.png', prompt: 'a gem' }],
    })
    expect(result.isError, text(result)).toBe(false)
    const lines = text(result).split('\n')
    expect(lines[0]).toMatch(/ Each had its #ff00ff background removed and its art fitted to 64×64, except those marked as generated\.$/u)
    expect(lines.slice(1, 4)).toEqual([
      'In icons: 1 coin.png, 2 gem.png (as generated)',
      'Check:',
      '2 gem.png: the background is not one flat color, so it was not removed. Make it again.',
    ])
    const sizes = await Promise.all(['coin.png', 'gem.png'].map(async name => (await sharp(join(current.work, 'icons', name)).metadata()).width))
    expect(sizes).toEqual([64, SIZE])
  })
})
