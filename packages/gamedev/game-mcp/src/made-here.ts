/**
 * The list of the files that WASD Engine's own tools made, or downloaded from a library whose files are free for
 * everyone. It tells whether an asset that is made from files holds something from outside, such as a photo or a model
 * that the user bought: the account's Asset Library on the WASD Engine site shares no such asset. Each line holds the
 * SHA-256 digest of a file's contents and the time when the oldest part of the file was made. A file goes on the list
 * only when every part of it is on the list or was made just then, so whatever is not on it counts as from outside. The
 * list belongs to the computer and names no account, so the site shares nothing with a part that is older than the app's
 * sign-in: another account may have made it.
 *
 * Every plugin whose tools make or download such files shares one list, which Blender's processes read and extend as
 * well: `blender/py/wasd_export_watch.py` keeps the same format and limits.
 * @module @deepseek-ai/dsh-game-mcp/src/made-here
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, mkdir, readFile, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { writeWhole } from './plugin-kit.ts'

/** Most bytes of the list, about 50,000 files, beyond which its older half goes. */
const MAX_LIST_BYTES = 4 * 1024 * 1024

/** The largest file that goes on the list, which takes about a second to read; a larger one counts as from outside. */
const MAX_LISTED_FILE_BYTES = 256 * 1024 * 1024

/** A whole line of the list: a line that a power failure cut off may hold anything. */
const LISTED = /^(?<digest>[0-9a-f]{64}) (?<since>[0-9]{1,15})$/u

/**
 * The time, in milliseconds since 1970, that the list gives a file which is free for everyone, such as a CC0 texture.
 * It is later than every other, because the oldest part of an asset decides since when the asset was in the making,
 * and such a file makes no asset older.
 */
export const FREE_FOR_EVERYONE = 9_999_999_999_999

/**
 * The digest by which the list knows a file.
 * @param data - the file's contents.
 * @returns their SHA-256 digest, as 64 hexadecimal digits.
 */
export function contentDigest(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

/** The digest of the file at a path; undefined for one that cannot be read or is larger than the list takes. */
async function fileDigest(path: string): Promise<string | undefined> {
  try {
    if ((await stat(path)).size > MAX_LISTED_FILE_BYTES) return undefined
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
    return hash.digest('hex')
  } catch {
    // The file is gone or closed to this process: it stays off the list and so counts as from outside.
    return undefined
  }
}

/** The list of the files that WASD Engine's tools made. */
export class MadeHereFiles {
  /** The additions through this object, each after the one before. */
  #added = Promise.resolve()

  /**
   * @param path - absolute path of the list, which the first addition creates; empty for no list, with which everything
   * made from files counts as holding something from outside.
   */
  constructor(private readonly path: string) {}

  /**
   * When the oldest part of an asset was made that is made now from files.
   * @param digests - the {@link contentDigest} of each file.
   * @param now - the present, in milliseconds since 1970.
   * @returns the time in milliseconds since 1970, which is `now` for an asset made from no file, or undefined when a
   * file is not on the list, so that the asset holds something from outside; it never rejects.
   */
  async oldestPart(digests: readonly string[], now: number): Promise<number | undefined> {
    if (digests.length === 0) return now
    const listed = await this.#read()
    let oldest = now
    for (const digest of digests) {
      const since = listed.get(digest)
      if (since === undefined) return undefined
      oldest = Math.min(oldest, since)
    }
    return oldest
  }

  /**
   * Put files on the list.
   * @param digests - the {@link contentDigest} of each file; one that is on the list keeps its time.
   * @param since - when the oldest part of them was made, in milliseconds since 1970, or {@link FREE_FOR_EVERYONE}.
   * @returns once they are on it; it never rejects, and files that could not be added count as from outside.
   */
  async add(digests: readonly string[], since: number): Promise<void> {
    if (this.path === '' || digests.length === 0) return
    this.#added = this.#added.then(() => this.#append(new Set(digests), since)).catch(() => {
      // The disk is full, or the folder is closed to this process: what is made from these files stays private.
    })
    await this.#added
  }

  /**
   * Put files on the list by their contents as they are now.
   * @param paths - their absolute paths; one that cannot be read, or is larger than the list takes, stays off it.
   * @param since - as in {@link add}.
   * @returns once they are on it; it never rejects.
   */
  async addFiles(paths: readonly string[], since: number): Promise<void> {
    if (this.path === '') return
    const digests: string[] = []
    for (const path of paths) digests.push(...[await fileDigest(path)].filter(digest => digest !== undefined))
    await this.add(digests, since)
  }

  /** The time of each file on the list, by its digest, oldest entry first; none for a list that cannot be read. */
  async #read(): Promise<Map<string, number>> {
    const listed = new Map<string, number>()
    if (this.path === '') return listed
    // A list that is missing or closed to this process holds nothing, so everything counts as from outside.
    const text = await readFile(this.path, 'latin1').catch(() => '')
    // The last piece is empty, or a line that another process is still writing.
    for (const line of text.split('\n').slice(0, -1)) {
      const { digest, since } = LISTED.exec(line)?.groups ?? {}
      if (digest !== undefined && since !== undefined) listed.set(digest, Number(since))
    }
    return listed
  }

  /** Append the files that are not on the list yet, whole lines in one write, and shorten a list grown too long. */
  async #append(digests: ReadonlySet<string>, since: number): Promise<void> {
    const listed = await this.#read()
    const added = [...digests].filter(digest => !listed.has(digest)).map(digest => [digest, since] as const)
    if (added.length === 0) return
    await mkdir(dirname(this.path), { recursive: true })
    await appendFile(this.path, linesOf(added))
    if ((await stat(this.path)).size <= MAX_LIST_BYTES) return
    // What another process adds between the reading and the writing is lost, and so counts as from outside.
    const all = [...listed, ...added]
    await writeWhole(this.path, Buffer.from(linesOf(all.slice(Math.floor(all.length / 2)))))
  }
}

/** Entries of the list as its lines. */
function linesOf(entries: ReadonlyArray<readonly [digest: string, since: number]>): string {
  return entries.map(([digest, since]) => `${digest} ${String(since)}\n`).join('')
}
