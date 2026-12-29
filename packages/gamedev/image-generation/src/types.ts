/**
 * Types of the image generation plugin: the shapes, sizes, and file types of the images, the images a generation sends,
 * the image it returns with the model that made it, the metadata of a result, and the colors a call names.
 * @module @deepseek-ai/dsh-image-generation/src/types
 */

/** The image shapes the tool offers, width to height. */
export type ImageAspectRatio = '1:1' | '2:3' | '3:2' | '3:4' | '4:3' | '4:5' | '5:4' | '9:16' | '16:9' | '21:9' | '1:4' | '4:1' | '1:8' | '8:1'

/** The resolutions the tool offers: about 1, 4, and 16 megapixels. */
export type ImageSize = '1K' | '2K' | '4K'

/** The file types the plugin sends and writes. */
export type ImageFormat = 'png' | 'jpeg' | 'webp'

/** The width and height of an image in pixels. */
export interface PixelSize {
  readonly width: number
  readonly height: number
}

/** One image a generation sends: a PNG, JPEG, or WebP file the WASD Engine API takes. */
export interface SentImage {
  readonly mimeType: `image/${ImageFormat}`
  readonly data: Buffer
  /** Width in pixels, upright. */
  readonly width: number
  /** Height in pixels, upright. */
  readonly height: number
}

/** One generated image, as the WASD Engine API returned it. */
export interface GeneratedImage {
  readonly data: Buffer
  readonly format: ImageFormat
  readonly width: number
  readonly height: number
  /** Id of the model that made it, as WASD Engine named it, such as `gemini-nano-banana-3`. */
  readonly model: string
}

/**
 * The presentation metadata of an `image_generate` result, which the Session log keeps with the result and a game's
 * credits, from `@deepseek-ai/dsh-wasd-plugins`, read: the id of each model that made an image of the call, once, as
 * {@link GeneratedImage.model}.
 */
export type ImageResultMeta = { readonly models: string[] }

/** A color, each channel from 0 to 255. */
export interface Rgb {
  readonly r: number
  readonly g: number
  readonly b: number
}
