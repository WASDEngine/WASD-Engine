/**
 * The pictures that the library's tools show their caller: one numbered sheet with the small pictures of a search's
 * results, so that an agent sees ten assets at the cost of one image, and one asset's own picture.
 * @module @deepseek-ai/dsh-asset-library/src/pictures
 */
import type sharp from 'sharp'
import { drawSheet, sheetGrid, type AssetLibraryHttp, type PreviewImage, type SheetLimits } from '@deepseek-ai/dsh-game-mcp/kit'
import { createLazyRequire } from '@deepseek-ai/dsh-lazy-require'
import type { LibraryAsset, LibraryAssetPage } from './types.ts'

const requireSharp = createLazyRequire<typeof sharp>('sharp', import.meta.url)

/** The limits of a sheet: what models read without scaling it down. */
const SHEET_LIMITS: SheetLimits = { maxEdge: 1568, maxPixels: 1_150_000 }

/** Side in pixels of the library's small pictures, and so of a sheet's largest cell. */
const SMALL_EDGE = 256

/** Longest side in pixels of one image's picture. */
const PREVIEW_EDGE = 768

/** Largest image file in bytes that is loaded for its picture; a larger one shows its small picture. */
const MAX_PREVIEW_FILE_BYTES = 8 * 1024 * 1024

/** Most pixels that an image decodes to. */
const MAX_INPUT_PIXELS = 12_000 * 12_000

/**
 * Whether an asset is something to look at.
 * @param asset - the asset.
 * @returns whether it has a picture that shows it, which that of a sound or of music does not.
 */
export function isSeen(asset: LibraryAsset): boolean {
  return asset.picture !== undefined && asset.kind !== 'sound_effect' && asset.kind !== 'music'
}

/** The small picture of a search's result, with the result's number. */
export interface NumberedPicture {
  readonly number: number
  /** Link to the picture. */
  readonly url: string
}

/**
 * Draw the sheet of a search's results: each small picture under its result's number. A picture that cannot be loaded
 * leaves its cell empty.
 * @param files - the fetcher of the library's pictures.
 * @param pictures - the pictures in the results' order, at least one.
 * @param signal - cancellation.
 * @returns the sheet.
 * @throws the first picture's failure when none could be loaded.
 */
export async function drawResults(
  files: AssetLibraryHttp, pictures: readonly NumberedPicture[], signal: AbortSignal,
): Promise<PreviewImage> {
  const loaded = await Promise.allSettled(pictures.map(({ url }) => files.image(url, signal)))
  signal.throwIfAborted()
  const failed = loaded.filter(picture => picture.status === 'rejected')
  if (failed.length === loaded.length) throw failed[0]?.reason as Error
  const cells = loaded.map((picture, index) => ({
    number: pictures[index]?.number, image: picture.status === 'fulfilled' ? picture.value.data : undefined,
  }))
  const { data } = await drawSheet(requireSharp(), cells, sheetGrid(cells.length, 1, SHEET_LIMITS, { maxCell: SMALL_EDGE }))
  return { data, mediaType: 'image/jpeg' }
}

/**
 * The picture of one asset: what was made in Blender from several sides, and an image itself, at most
 * {@link PREVIEW_EDGE} pixels large, with a checkerboard where it is transparent.
 * @param files - the fetcher of the library's pictures.
 * @param asset - an asset that {@link isSeen}.
 * @param signal - cancellation.
 * @returns the picture.
 * @throws the failure of the request, or of an image that cannot be decoded.
 */
export async function drawAsset(files: AssetLibraryHttp, asset: LibraryAssetPage, signal: AbortSignal): Promise<PreviewImage> {
  if (asset.largePicture !== undefined) return await files.image(asset.largePicture, signal)
  const small = asset.file.bytes > MAX_PREVIEW_FILE_BYTES ? asset.picture : undefined
  const image = await files.image(small ?? asset.file.url, signal)
  const { autoOrient: { width, height } } = await requireSharp()(image.data, { limitInputPixels: MAX_INPUT_PIXELS }).metadata()
  const limits = { maxEdge: PREVIEW_EDGE, maxPixels: PREVIEW_EDGE * PREVIEW_EDGE }
  const grid = sheetGrid(1, width / height, limits, { gap: 0, maxCell: Math.max(width, height) })
  const { data } = await drawSheet(requireSharp(), [{ image: image.data }], grid)
  return { data, mediaType: 'image/jpeg' }
}
