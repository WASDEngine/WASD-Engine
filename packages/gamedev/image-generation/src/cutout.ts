/**
 * The cutout of a generated image's flat background, on raw RGB pixels: the key color is the median of the image's
 * outer ring; pixels close to it are background; specks and border rows of other colors become background too; edge
 * pixels get a soft alpha with the key unmixed from their color; and the result says when the cutout may have gone
 * wrong, also when the background is not the key color the call asked for. `files.ts` trims, scales, and encodes what
 * this module returns. The constants are those of the experiment
 * that ran on 46 icons that Nano Banana 2.1 drew on flat magenta: no magenta fringe, and no false note.
 * @module @deepseek-ai/dsh-image-generation/src/cutout
 */
import type { Rgb } from './types.ts'

/** Width of the ring that gives the key color, as a share of the image's smaller side. */
const RING_SHARE = 0.02

/** Share of the ring that must lie close to the key color for the background to count as flat. */
const FLAT_SHARE = 0.9

/** Largest channel difference from the key, as a share of 255, under which a pixel is background. */
const BACKGROUND_DIFFERENCE = 0.1

/** Channel difference from the key, as a share of 255, from which an edge pixel is opaque. */
const OPAQUE_DIFFERENCE = 0.22

/** Pixels from the background within which a pixel counts as an edge. */
const EDGE_BAND = 3

/** Width of the border strip, as a share of the smaller side, where a part that lies wholly inside it is stray. */
const STRIP_SHARE = 0.01

/** Share of the image under which a connected part is a stray speck. */
const SPECK_SHARE = 0.0002

/** Edge alpha under which an edge pixel becomes transparent. */
const MIN_EDGE_ALPHA = 0.05

/** Alpha above which a pixel counts as art for the trim. */
const TRIM_ALPHA = 0.03

/** Share of a side's pixels that the art may cover before the art counts as cut off there. */
const CUT_OFF_SHARE = 0.01

/** Share of the art close to the key color ({@link Cutout.keyInArt}) above which the cutout may have eaten into it. */
export const KEY_IN_ART_NOTE_SHARE = 0.05

/** RGB pixels of an image: 3 bytes a pixel, rows from the top. */
export interface RgbPixels {
  readonly data: Uint8Array
  readonly width: number
  readonly height: number
}

/** A side of an image. */
export type Side = 'left' | 'right' | 'top' | 'bottom'

/** A rectangle of pixels. */
export interface PixelBox {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** An image whose flat background was made transparent. */
export interface Cutout {
  /** RGBA pixels at the image's size. */
  readonly data: Buffer
  readonly width: number
  readonly height: number
  /** The background color found on the image's ring. */
  readonly key: Rgb
  /** The rectangle around the pixels more than 3% opaque, or undefined when the image held only its background. */
  readonly box: PixelBox | undefined
  /** How much of its rectangle the art covers, from 0 to 1, counting partly transparent pixels in part. */
  readonly fill: number
  /**
   * Share of the art, from 0 to 1, that lies more than 3 px from the background yet close to the key color: art that
   * holds the key color, which the cutout may have eaten into.
   */
  readonly keyInArt: number
  /** Sides that the art touches on more than 1% of their pixels, where it may be cut off. */
  readonly cutOff: readonly Side[]
}

/** The value of `t` mapped smoothly from 0 at `low` to 1 at `high`. */
function smoothstep(low: number, high: number, t: number): number {
  const x = Math.min(1, Math.max(0, (t - low) / (high - low)))
  return x * x * (3 - 2 * x)
}

/** The median of a histogram of `count` values. */
function median(histogram: Uint32Array, count: number): number {
  let seen = 0
  for (let value = 0; value < 256; value++) {
    seen += histogram[value] ?? 0
    if (seen * 2 >= count) return value
  }
  return 255
}

/**
 * The key color of an image: the per-channel median of its outer ring, and whether the ring is flat.
 * @param image - the pixels.
 * @returns the key, and the share of the ring close to it.
 */
function ringKey(image: RgbPixels): { readonly key: Rgb; readonly flat: number } {
  const { data, width, height } = image
  const ring = Math.max(2, Math.round(Math.min(width, height) * RING_SHARE))
  const inRing = (x: number, y: number): boolean => x < ring || x >= width - ring || y < ring || y >= height - ring
  const reds = new Uint32Array(256)
  const greens = new Uint32Array(256)
  const blues = new Uint32Array(256)
  let count = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!inRing(x, y)) continue
      const at = (y * width + x) * 3
      const r = data[at] ?? 0
      const g = data[at + 1] ?? 0
      const b = data[at + 2] ?? 0
      reds[r] = (reds[r] ?? 0) + 1
      greens[g] = (greens[g] ?? 0) + 1
      blues[b] = (blues[b] ?? 0) + 1
      count++
    }
  }
  const key: Rgb = { r: median(reds, count), g: median(greens, count), b: median(blues, count) }
  let close = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (inRing(x, y) && difference(data, (y * width + x) * 3, key) < BACKGROUND_DIFFERENCE * 255) close++
    }
  }
  return { key, flat: close / Math.max(1, count) }
}

/** The largest channel difference, 0 to 255, between the pixel at byte `at` and the key. */
function difference(data: Uint8Array, at: number, key: Rgb): number {
  return Math.max(Math.abs((data[at] ?? 0) - key.r), Math.abs((data[at + 1] ?? 0) - key.g), Math.abs((data[at + 2] ?? 0) - key.b))
}

/**
 * Make the parts that are not background, yet lie wholly in the border strip or are specks, background: a stray row of
 * another shade at an edge would otherwise widen the art's rectangle to that edge.
 * @param background - 1 for each background pixel; changed in place.
 * @param width - the image's width.
 * @param height - the image's height.
 */
function dropStrayParts(background: Uint8Array, width: number, height: number): void {
  const pixels = width * height
  const strip = Math.max(2, Math.round(Math.min(width, height) * STRIP_SHARE))
  const speck = pixels * SPECK_SHARE
  const seen = new Uint8Array(pixels)
  // One queue serves every part: a part's pixels are its first `tail` entries once its search ends.
  const queue = new Int32Array(pixels)
  for (let start = 0; start < pixels; start++) {
    if (background[start] === 1 || seen[start] === 1) continue
    let head = 0
    let tail = 0
    let inside = false
    queue[tail++] = start
    seen[start] = 1
    while (head < tail) {
      const pixel = queue[head++] ?? 0
      const x = pixel % width
      const y = (pixel - x) / width
      if (x >= strip && x < width - strip && y >= strip && y < height - strip) inside = true
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          const ny = y + dy
          if ((dx === 0 && dy === 0) || nx < 0 || ny < 0 || nx >= width || ny >= height) continue
          const neighbor = ny * width + nx
          if (background[neighbor] === 1 || seen[neighbor] === 1) continue
          seen[neighbor] = 1
          queue[tail++] = neighbor
        }
      }
    }
    if (!inside || tail < speck) {
      for (let index = 0; index < tail; index++) background[queue[index] ?? 0] = 1
    }
  }
}

/**
 * The pixels within {@link EDGE_BAND} pixels of the background, in each direction.
 * @param background - 1 for each background pixel.
 * @param width - the image's width.
 * @param height - the image's height.
 * @returns 1 for each such pixel.
 */
function nearBackground(background: Uint8Array, width: number, height: number): Uint8Array {
  const across = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    let last = -Infinity
    for (let x = 0; x < width; x++) {
      if (background[y * width + x] === 1) last = x
      across[y * width + x] = x - last <= EDGE_BAND ? 1 : 0
    }
    last = Infinity
    for (let x = width - 1; x >= 0; x--) {
      if (background[y * width + x] === 1) last = x
      if (last - x <= EDGE_BAND) across[y * width + x] = 1
    }
  }
  const near = new Uint8Array(width * height)
  for (let x = 0; x < width; x++) {
    let last = -Infinity
    for (let y = 0; y < height; y++) {
      if (across[y * width + x] === 1) last = y
      near[y * width + x] = y - last <= EDGE_BAND ? 1 : 0
    }
    last = Infinity
    for (let y = height - 1; y >= 0; y--) {
      if (across[y * width + x] === 1) last = y
      if (last - y <= EDGE_BAND) near[y * width + x] = 1
    }
  }
  return near
}

/**
 * The sides that the art touches on more than {@link CUT_OFF_SHARE} of their pixels.
 * @param background - 1 for each background pixel.
 * @param width - the image's width.
 * @param height - the image's height.
 * @returns the sides, in the order left, right, top, bottom.
 */
function touchedSides(background: Uint8Array, width: number, height: number): Side[] {
  const counts = { left: 0, right: 0, top: 0, bottom: 0 }
  for (let y = 0; y < height; y++) {
    if (background[y * width] !== 1) counts.left++
    if (background[y * width + width - 1] !== 1) counts.right++
  }
  for (let x = 0; x < width; x++) {
    if (background[x] !== 1) counts.top++
    if (background[(height - 1) * width + x] !== 1) counts.bottom++
  }
  const sides: Side[] = []
  if (counts.left > height * CUT_OFF_SHARE) sides.push('left')
  if (counts.right > height * CUT_OFF_SHARE) sides.push('right')
  if (counts.top > width * CUT_OFF_SHARE) sides.push('top')
  if (counts.bottom > width * CUT_OFF_SHARE) sides.push('bottom')
  return sides
}

/**
 * Make an image's flat background transparent. The key is the per-channel median of the outer ring, 2% of the smaller
 * side wide; a pixel whose largest channel difference from it is under 0.10 is background. Parts that are not
 * background but lie wholly in the outer 1% strip, or cover under 0.02% of the image, become background. Within 3 px
 * of the background, alpha is the smaller of a smooth step from 0.10 to 0.22 of the difference and 1 less the pixel's
 * share of the key's hue, an alpha under 0.05 becomes 0, and the key is unmixed from the color, so no fringe of the key
 * color stays.
 * @param image - the generated image's pixels.
 * @returns the cut-out image, or undefined when under 90% of the ring lies close to its median: the background is
 * not one flat color.
 */
export function cutOut(image: RgbPixels): Cutout | undefined {
  const { data, width, height } = image
  const { key, flat } = ringKey(image)
  if (flat < FLAT_SHARE) return undefined
  const pixels = width * height
  const differences = new Uint8Array(pixels)
  const background = new Uint8Array(pixels)
  for (let pixel = 0; pixel < pixels; pixel++) {
    const value = difference(data, pixel * 3, key)
    differences[pixel] = value
    if (value < BACKGROUND_DIFFERENCE * 255) background[pixel] = 1
  }
  dropStrayParts(background, width, height)
  const cutOff = touchedSides(background, width, height)
  const near = nearBackground(background, width, height)
  // The key's hue: its color less its gray. A gray key has none, and no pixel holds a share of it.
  const keyMean = (key.r + key.g + key.b) / 3
  const hue = [key.r - keyMean, key.g - keyMean, key.b - keyMean] as const
  const hueLength = hue[0] * hue[0] + hue[1] * hue[1] + hue[2] * hue[2]
  const rgba = Buffer.alloc(pixels * 4)
  let art = 0
  let artPixels = 0
  let keyInArt = 0
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let pixel = 0; pixel < pixels; pixel++) {
    const at = pixel * 3
    const out = pixel * 4
    if (background[pixel] === 1) continue
    artPixels++
    let red = data[at] ?? 0
    let green = data[at + 1] ?? 0
    let blue = data[at + 2] ?? 0
    const shade = (differences[pixel] ?? 0) / 255
    let alpha = 1
    if (near[pixel] === 1) {
      const mean = (red + green + blue) / 3
      const keyShare = hueLength === 0
        ? 0
        : Math.min(1, Math.max(0, ((red - mean) * hue[0] + (green - mean) * hue[1] + (blue - mean) * hue[2]) / hueLength))
      alpha = Math.min(smoothstep(BACKGROUND_DIFFERENCE, OPAQUE_DIFFERENCE, shade), 1 - keyShare)
      if (alpha < MIN_EDGE_ALPHA) alpha = 0
    } else if (shade < OPAQUE_DIFFERENCE) {
      keyInArt++
    }
    if (alpha > 0 && alpha < 1) {
      red = Math.min(255, Math.max(0, Math.round((red - (1 - alpha) * key.r) / alpha)))
      green = Math.min(255, Math.max(0, Math.round((green - (1 - alpha) * key.g) / alpha)))
      blue = Math.min(255, Math.max(0, Math.round((blue - (1 - alpha) * key.b) / alpha)))
    }
    rgba[out] = red
    rgba[out + 1] = green
    rgba[out + 2] = blue
    rgba[out + 3] = Math.round(alpha * 255)
    if (alpha > TRIM_ALPHA) {
      art += alpha
      const x = pixel % width
      const y = (pixel - x) / width
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      if (y > bottom) bottom = y
    }
  }
  const box = right < 0 ? undefined : { left, top, width: right - left + 1, height: bottom - top + 1 }
  return {
    data: rgba,
    width,
    height,
    key,
    box,
    fill: box === undefined ? 0 : art / (box.width * box.height),
    keyInArt: keyInArt / Math.max(1, artPixels),
    cutOff,
  }
}

/**
 * Whether the background found on an image's ring is the key color the call asked for: no channel of one differs from
 * the other's by more than 0.22 of 255, the difference from which the cutout counts a pixel as opaque art.
 * @param found - the ring's color ({@link Cutout.key}).
 * @param asked - the key color asked for, as #rrggbb.
 * @returns true when the background is the key color.
 */
export function isAskedKey(found: Rgb, asked: string): boolean {
  return [found.r, found.g, found.b].every((value, index) =>
    Math.abs(value - Number.parseInt(asked.slice(1 + 2 * index, 3 + 2 * index), 16)) <= OPAQUE_DIFFERENCE * 255)
}

/**
 * A color as results write it.
 * @param color - the color.
 * @returns it as lowercase #rrggbb.
 */
export function hexColor(color: Rgb): string {
  return `#${[color.r, color.g, color.b].map(value => value.toString(16).padStart(2, '0')).join('')}`
}

/**
 * The margin of transparent pixels around art fitted into a size: 4% of the smaller side for thin or sparse art, up
 * to 8% for compact art that fills its rectangle, so the art of a set looks even in size. A disc fitted to 256 px gets
 * 216 px; a thin blade, 236.
 * @param width - the saved file's width.
 * @param height - the saved file's height.
 * @param fill - how much of its rectangle the art covers ({@link Cutout.fill}).
 * @returns the margin in pixels.
 */
export function defaultMargin(width: number, height: number, fill: number): number {
  const side = Math.min(width, height)
  return Math.round(side * (0.04 + 0.04 * Math.min(1, Math.max(0, (fill - 0.35) / 0.45))))
}
