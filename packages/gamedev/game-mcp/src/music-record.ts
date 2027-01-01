/**
 * The record of the model that composed each piece of music that WASD Engine's tools saved in a game project, whether
 * `elevenlabs_music` made it or it came from the Asset Library, so that what shows, plays, or releases the project's
 * music later credits ACE Music for the pieces it composed: the game's credits, the Audio tab, the Game tab, and the
 * video preview. It is a {@link ProjectRecord} such as
 * `{ "format": 1, "pieces": [{ "path": "audio/music/menu.mp3", "model": "ace-music-v1-flash" }] }`, whose `model` is the
 * id that the WASD Engine API names the model by. Where macOS and Windows hold one file for two paths that differ only in
 * case, readers that match paths without case may find an earlier model beside the latest one, and credit ACE Music if
 * either is ACE Music's.
 * @module @deepseek-ai/dsh-game-mcp/src/music-record
 */
import { ProjectRecord } from './project-record.ts'

/** Path of the record in a game project's folder. */
export const MUSIC_RECORD_PATH = '.wasdengine/music.json'

/** Most pieces a record keeps; recording one more drops the earliest. */
export const MAX_RECORDED_PIECES = 1000

/** The music records that one plugin writes, shared by the Session's tools and those of connected agents. */
export class MusicRecords {
  private readonly records: ProjectRecord<{ readonly model: string }>

  /** @param report - receives the failure of a change that could not read or write a record. */
  constructor(report: (error: unknown) => void) {
    this.records = new ProjectRecord({
      file: 'music.json',
      field: 'pieces',
      most: MAX_RECORDED_PIECES,
      details: ({ model }) => typeof model === 'string' && model !== '' ? { model } : undefined,
      report,
    })
  }

  /**
   * Record the model that composed a piece of music just saved. It never fails: a piece outside every game project
   * leaves every record alone, and a record that cannot be read or written stays as it was while `report` receives the
   * failure.
   * @param path - absolute path of the piece.
   * @param model - id of the model that composed it, such as `ace-music-v1-flash`.
   * @returns once the record holds the piece, or the change failed.
   */
  async record(path: string, model: string): Promise<void> {
    await this.records.put(path, { model })
  }

  /**
   * Take a path out of the record because a file was saved there that needs no credit, so that it does not get that of a
   * piece it replaced. It never fails, as {@link record} does not.
   * @param path - absolute path of the file.
   * @returns once the record does not name the path, or the change failed.
   */
  async forget(path: string): Promise<void> {
    await this.records.remove(path)
  }
}
