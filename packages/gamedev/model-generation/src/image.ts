/**
 * The image that a call names, as the WASD Engine API takes it: a PNG or WebP file, which can hold the transparent
 * background around the object. Sharp loads at the first call that reads an image.
 * @module @deepseek-ai/dsh-model-generation/src/image
 */
import type sharp from 'sharp'
import type { Metadata, Sharp } from 'sharp'
import { createLazyRequire } from '@deepseek-ai/dsh-lazy-require'
import { MODEL3D_ERROR, ModelGenerationError } from './errors.ts'
import type { SentImage } from './types.ts'

const requireSharp = createLazyRequire<typeof sharp>('sharp', import.meta.url)

/** Longest side of an image the tool sends, more than the model looks at; a larger image is scaled down to it. */
const MAX_SENT_SIDE = 2048

/** Largest image file the API takes. */
const MAX_SENT_BYTES = 7 * 1024 * 1024

/** Largest file the tool reads as an image. */
export const MAX_READ_BYTES = 100 * 1024 * 1024

/** Most pixels an image the tool reads may decode to. */
const MAX_INPUT_PIXELS = 16_384 * 16_384

/** The failure of a call whose image the tool cannot send; the message completes "<file> ...". */
function unusable(name: string, message: string, options?: ErrorOptions): ModelGenerationError {
  return new ModelGenerationError(`${name} ${message}`, MODEL3D_ERROR.refused, options)
}

/** Whether a file goes to the API as it is: a PNG or WebP file, upright, one frame, and within the limits. */
function sentAsIs(meta: Metadata, file: Buffer): boolean {
  const upright = meta.orientation === undefined || meta.orientation === 1
  const small = Math.max(meta.width, meta.height) <= MAX_SENT_SIDE && file.byteLength <= MAX_SENT_BYTES
  return (meta.format === 'png' || meta.format === 'webp') && upright && (meta.pages ?? 1) === 1 && small
}

/** Encode an image for sending: as a PNG file, or as a WebP one when that is too large. */
async function encode(image: Sharp, name: string): Promise<SentImage> {
  const png = await image.clone().png({ compressionLevel: 9 }).toBuffer()
  if (png.byteLength <= MAX_SENT_BYTES) return { mimeType: 'image/png', data: png }
  const webp = await image.clone().webp({ quality: 95 }).toBuffer()
  if (webp.byteLength <= MAX_SENT_BYTES) return { mimeType: 'image/webp', data: webp }
  throw unusable(name, `is larger than ${String(MAX_SENT_BYTES / (1024 * 1024))} MB even scaled down; pass a smaller image.`)
}

/**
 * An image file fitted to what the API takes. A PNG or WebP file that is upright, one frame, at most
 * {@link MAX_SENT_SIDE} pixels on its longer side, and at most {@link MAX_SENT_BYTES} is sent unchanged; any other image
 * with an alpha channel is turned upright, scaled down to fit, and saved as PNG, or as WebP when that is still too large.
 * @param name - the file as the call names it, for the failure's message.
 * @param file - the file's bytes.
 * @returns the image to send.
 * @throws ModelGenerationError with code `MODEL3D_REFUSED` when it is not an image sharp reads, has no alpha channel, so
 * no transparent background, or cannot be made small enough.
 */
export async function fitImage(name: string, file: Buffer): Promise<SentImage> {
  const load = requireSharp()
  let meta: Metadata
  try {
    meta = await load(file, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()
  } catch (error) {
    throw unusable(name, 'is not an image file WASD Engine can read; use a PNG or WebP file.', { cause: error })
  }
  if (!meta.hasAlpha) {
    throw unusable(name, 'has no transparent background, so the model could not tell the object from what is around it. '
      + 'Make the image with image_generate and transparent: true, or cut the object out of it.')
  }
  if (sentAsIs(meta, file)) return { mimeType: meta.format === 'png' ? 'image/png' : 'image/webp', data: file }
  try {
    return await encode(load(file, { limitInputPixels: MAX_INPUT_PIXELS })
      .autoOrient()
      .resize({ width: MAX_SENT_SIDE, height: MAX_SENT_SIDE, fit: 'inside', withoutEnlargement: true }), name)
  } catch (error) {
    if (error instanceof ModelGenerationError) throw error
    throw unusable(name, 'could not be converted to an image WASD Engine can send; save it as PNG.', { cause: error })
  }
}
