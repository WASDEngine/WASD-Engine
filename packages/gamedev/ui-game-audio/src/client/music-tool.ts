/**
 * The ElevenLabs plugin's music tool as the Session log records it: the tool's name, the id of ACE Music v1 Flash in the
 * `model` of a music result's metadata (`MusicResultMeta` of `@deepseek-ai/dsh-elevenlabs`), and ACE Music's address,
 * which every credit links to.
 */

/** The tool whose calls the music row renders and whose pieces the turn line counts. */
export const MUSIC_TOOL = 'elevenlabs_music'

/** The id of ACE Music v1 Flash in the `model` of a music result's metadata. */
export const ACE_MUSIC_MODEL = 'ace-music-v1-flash'

/** ACE Music's address, which every credit links to. */
export const ACE_MUSIC_URL = 'https://acemusic.ai'

/**
 * Whether a result's metadata, as the Session log kept it, names ACE Music v1 Flash.
 * @param meta - the metadata, read without trusting its type.
 * @returns whether ACE Music composed the piece.
 */
export function composedByAceMusic(meta: unknown): boolean {
  return typeof meta === 'object' && meta !== null && 'model' in meta && meta.model === ACE_MUSIC_MODEL
}
