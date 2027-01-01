/**
 * The numbered files that `image_generate` takes for the pictures of its sets, each held with an empty file until the
 * picture takes its place, as the shared kit's reservations hold the images' own paths.
 * @module @deepseek-ai/dsh-image-generation/src/reserve
 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { reserveNewFile, type Reservation } from '@deepseek-ai/dsh-game-mcp/kit'
import { IMAGE_ERROR, ImageGenerationError } from './errors.ts'

/** The tool whose calls hold paths with empty files, as refusals name it. */
export const MAKER = 'image_generate'

/** Most numbers tried for a new numbered file in one folder. */
const MAX_NUMBERED = 10_000

/**
 * Take a new numbered file in a folder: `<name>-<n>.jpg` with the first `n` from 1 that no file has.
 * @param folder - absolute path of the folder, made when missing.
 * @param name - the file's name before its number.
 * @returns the reservation of the new, empty file.
 * @throws ImageGenerationError with code `IMAGE_REFUSED` when every number is taken; the file system's error when the
 * folder or the file cannot be made.
 */
export async function reserveNumbered(folder: string, name: string): Promise<Reservation> {
  const createdFolder = await mkdir(folder, { recursive: true })
  for (let number = 1; number <= MAX_NUMBERED; number++) {
    try {
      return await reserveNewFile(join(folder, `${name}-${String(number)}.jpg`), createdFolder)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  throw new ImageGenerationError(`${folder} already holds ${String(MAX_NUMBERED)} pictures named ${name}; pass sheet.`, IMAGE_ERROR.refused)
}
