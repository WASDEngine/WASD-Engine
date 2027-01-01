/**
 * Whether ACE Music composed any of a game project's music, which the Game tab then credits: the project's music record,
 * `.wasdengine/music.json` in the project's folder, names the model of each piece that the ElevenLabs plugin's music tool
 * or the Asset Library plugin saved in the project.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

/** Path of the record in a project's folder. */
const MUSIC_RECORD = '.wasdengine/music.json'

const MusicRecord = z.object({ format: z.literal(1), pieces: z.array(z.unknown()) })

const AceMusicPiece = z.object({ model: z.literal('ace-music-v1-flash') })

/**
 * Whether a project's music record credits a piece to ACE Music.
 * @param projectDir - absolute folder of the project.
 * @returns whether it does; false for a record that is missing, cannot be read, or has another format.
 */
export async function creditsAceMusic(projectDir: string): Promise<boolean> {
  let record: unknown
  try {
    record = JSON.parse(await readFile(join(projectDir, MUSIC_RECORD), 'utf8'))
  } catch (_unread: unknown) {
    // Most projects have no record, and one that cannot be read credits nobody.
    return false
  }
  const { success, data } = MusicRecord.safeParse(record)
  return success && data.pieces.some(piece => AceMusicPiece.safeParse(piece).success)
}
