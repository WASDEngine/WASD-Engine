/**
 * The records that WASD Engine's plugins keep of files in a game project: JSON files in the project's `.wasdengine`
 * folder, such as the model that composed each piece of music, and the assets that came from the Asset Library. A
 * recorded file belongs to the nearest game project above it, whose folder holds `project.godot`, a `.uproject` file, or
 * the id that WASD Engine gives a project as it creates it, before the game has any file.
 * A record is a JSON object such as `{ "format": 1, "pieces": [{ "path": "audio/music/menu.mp3", … }] }`, whose entries
 * name their file by its path relative to the project's folder, with `/` separators, earliest first. A file recorded
 * again at the same path replaces its entry, and past the record's cap the earliest entries go. Paths that differ only
 * in case keep separate entries, although macOS and Windows hold one file for both. A file outside every game project is
 * not recorded, and a record that is not this format is replaced. While a change reads and writes a record, a file with
 * `.lock` after the record's name keeps every other change waiting, also those of another plugin or process.
 * @module @deepseek-ai/dsh-game-mcp/src/project-record
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathWithin, statOf, writeWhole } from './plugin-kit.ts'

/** Folder of a game project that holds its records. */
const RECORDS_FOLDER = '.wasdengine'

/** The files that each make the folder that holds them a game project: Godot's own, and the one with the project's id. */
const PROJECT_FILES = ['project.godot', join(RECORDS_FOLDER, 'project.json')]

/** Version of the records' format. */
const RECORD_FORMAT = 1

/** Milliseconds between two looks at a lock that another change holds. */
const LOCK_LOOK_MS = 10

/** Most looks at a held lock before a change fails. */
const MAX_LOCK_LOOKS = 1000

/** Age in milliseconds past which a lock is one that a process left behind as it ended: a change takes far less. */
const LOCK_LEFT_MS = 5_000

/** One recorded file: its path relative to the project's folder, `/`-separated, and what the record keeps of it. */
export type RecordedFile<Details extends object> = { readonly path: string } & Details

/** What one record is. */
export interface ProjectRecordOptions<Details extends object> {
  /** The record's file name in the project's `.wasdengine` folder, such as `music.json`. */
  readonly file: string
  /** The field of the JSON object that holds the entries, such as `pieces`. */
  readonly field: string
  /** Most entries the record keeps; one more drops the earliest. */
  readonly most: number
  /**
   * Reads what an entry of the file keeps besides its path, which another version or the user may have written; an entry
   * for which it returns undefined is left out.
   */
  readonly details: (entry: Readonly<Record<string, unknown>>) => Details | undefined
  /** Receives the failure of a change that could not read or write a record. */
  readonly report: (error: unknown) => void
}

/** Whether a folder holds a `.uproject` file, as Unreal Engine's projects do; false for one that cannot be read. */
async function holdsUnrealProject(folder: string): Promise<boolean> {
  try {
    return (await readdir(folder, { withFileTypes: true })).some(entry => entry.isFile() && entry.name.endsWith('.uproject'))
  } catch (_unreadable: unknown) {
    // A folder above the project that this user may not list holds no project of theirs.
    return false
  }
}

/** Whether a folder holds a game project; false for one that cannot be read. */
async function holdsProject(folder: string): Promise<boolean> {
  for (const name of PROJECT_FILES) {
    if ((await statOf(join(folder, name)))?.isFile() === true) return true
  }
  return await holdsUnrealProject(folder)
}

/**
 * The folder of the nearest game project above a file.
 * @param path - absolute path of the file.
 * @returns the absolute folder, or undefined when no folder above the file holds a project.
 */
async function gameProjectOf(path: string): Promise<string | undefined> {
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    if (await holdsProject(folder)) return folder
    if (dirname(folder) === folder) return undefined
  }
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Take a record's lock once no other change holds it.
 * @param lock - absolute path of the lock.
 * @throws the file system's error when the lock cannot be made, or is still held after {@link MAX_LOCK_LOOKS}.
 */
async function takeLock(lock: string): Promise<void> {
  for (let looks = 1; ; looks += 1) {
    try {
      await writeFile(lock, '', { flag: 'wx' })
      return
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      // Windows refuses a file whose removal has not ended yet with EPERM.
      const held = code === 'EEXIST' || (code === 'EPERM' && process.platform === 'win32')
      if (!held || looks === MAX_LOCK_LOOKS) throw error
    }
    const made = (await statOf(lock))?.mtimeMs
    if (made !== undefined && Date.now() - made > LOCK_LEFT_MS) await rm(lock, { force: true })
    else await delay(LOCK_LOOK_MS)
  }
}

/**
 * One kind of record, in every game project. Each record changes one file at a time, so files that two calls save in one
 * project at once both stay recorded, whichever plugins they belong to.
 */
export class ProjectRecord<Details extends object> {
  /** @param options - the record's file and entries, and where its failures go. */
  constructor(private readonly options: ProjectRecordOptions<Details>) {}

  /**
   * Read a project's record.
   * @param project - absolute folder of the game project.
   * @returns the recorded files, earliest first; none when the record is missing, is not JSON, or is not this format.
   * @throws the read's failure for a record that exists but cannot be read.
   */
  async read(project: string): Promise<Array<RecordedFile<Details>>> {
    return await this.entries(this.fileIn(project))
  }

  /**
   * Record a file just saved. It never fails: a file outside every game project leaves every record alone, and a record
   * that cannot be read or written stays as it was while `report` receives the failure.
   * @param path - absolute path of the file.
   * @param details - what the record keeps of it.
   * @returns whether the record holds the file now.
   */
  async put(path: string, details: Details): Promise<boolean> {
    return await this.changeAt(path, async (file, place) => {
      await this.change(file, place, details)
      return true
    })
  }

  /**
   * Take a file out of its project's record, as when another one replaced it of which the record says nothing. It never
   * fails, and makes no record where there is none.
   * @param path - absolute path of the file.
   * @returns whether the record held the file.
   */
  async remove(path: string): Promise<boolean> {
    return await this.changeAt(path, async (file, place) => {
      if (!(await this.entries(file)).some(entry => entry.path === place)) return false
      await this.change(file, place, undefined)
      return true
    })
  }

  /** Change the record of the project that holds a file; false outside every project, and for a change that failed. */
  private async changeAt(path: string, change: (file: string, place: string) => Promise<boolean>): Promise<boolean> {
    const project = await gameProjectOf(path)
    const place = project === undefined ? undefined : pathWithin(project, path)
    if (project === undefined || place === undefined || place === '') return false
    try {
      return await change(this.fileIn(project), place)
    } catch (error) {
      this.options.report(error)
      return false
    }
  }

  private fileIn(project: string): string {
    return join(project, RECORDS_FOLDER, this.options.file)
  }

  /** Put the file at a place into a record, in place of its earlier entry, or take that out when nothing is kept of it. */
  private async change(file: string, place: string, details: Details | undefined): Promise<void> {
    const { field, most } = this.options
    const lock = `${file}.lock`
    await mkdir(dirname(file), { recursive: true })
    await takeLock(lock)
    try {
      const others = (await this.entries(file)).filter(entry => entry.path !== place)
      const entries = [...others, ...details === undefined ? [] : [{ path: place, ...details }]].slice(-most)
      await writeWhole(file, Buffer.from(`${JSON.stringify({ format: RECORD_FORMAT, [field]: entries }, null, 2)}\n`))
    } finally {
      await rm(lock, { force: true })
    }
  }

  private async entries(file: string): Promise<Array<RecordedFile<Details>>> {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    let record: unknown
    try {
      record = JSON.parse(text)
    } catch (_notJson) {
      // A record that is not JSON names no file; the next change replaces it.
      return []
    }
    const entries = isObject(record) && record.format === RECORD_FORMAT ? record[this.options.field] : undefined
    if (!Array.isArray(entries)) return []
    return entries.flatMap((entry: unknown) => {
      if (!isObject(entry) || typeof entry.path !== 'string' || entry.path === '') return []
      const details = this.options.details(entry)
      return details === undefined ? [] : [{ path: entry.path, ...details }]
    })
  }
}
