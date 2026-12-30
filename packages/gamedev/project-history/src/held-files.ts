/**
 * Renames that outlast another program's hold on a file: a virus scanner on Windows opens files that were just written,
 * and Windows refuses to rename a file, or a folder with it, until the scanner lets it go.
 * @module @deepseek-ai/dsh-project-history/src/held-files
 */
import { rename } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'

/** The error codes with which Windows refuses to rename what another program holds. */
const HELD_FILE_CODES: ReadonlySet<string | undefined> = new Set(['EPERM', 'EACCES', 'EBUSY'])

/**
 * Milliseconds between the attempts of a file's refused rename: 3 s in all, which the end of the app may wait for, and
 * shorter at first, since most programs let go within a second.
 */
const FILE_WAITS_MS = [100, 200, 400, 800, 1500] as const

/** The same for a folder, which a scanner that goes through its files holds longer: 10 s in all. */
const FOLDER_WAITS_MS = [...FILE_WAITS_MS, 2000, 2500, 2500] as const

/** What a rename needs of the computer. */
export interface RenameHost {
  /** Operating system, in Node's names. */
  readonly platform: NodeJS.Platform
  /** Renames a file or folder, replacing a file at the new path. */
  rename(from: string, to: string): Promise<void>
  /** Waits, and rejects once `closing` aborts. */
  wait(milliseconds: number, closing?: AbortSignal): Promise<void>
}

const COMPUTER: RenameHost = {
  platform: process.platform,
  rename,
  wait: (milliseconds, closing) => pause(milliseconds, undefined, closing === undefined ? {} : { signal: closing }),
}

async function renameHeld(from: string, to: string, waits: readonly number[], host: RenameHost, closing?: AbortSignal): Promise<void> {
  for (const milliseconds of host.platform === 'win32' ? waits : []) {
    try {
      await host.rename(from, to)
      return
    } catch (error) {
      if (!HELD_FILE_CODES.has((error as NodeJS.ErrnoException).code)) throw error
    }
    await host.wait(milliseconds, closing)
  }
  await host.rename(from, to)
}

/**
 * Rename a file, and on Windows again for about 3 s while the system refuses it, as while another program holds it.
 * @param from - its absolute path.
 * @param to - its new absolute path, where a file is replaced.
 * @param host - the computer; this one by default.
 * @throws the rename's error: that of the last attempt after such waits, and any other at once.
 */
export async function renameHeldFile(from: string, to: string, host: RenameHost = COMPUTER): Promise<void> {
  await renameHeld(from, to, FILE_WAITS_MS, host)
}

/**
 * Rename a folder, and on Windows again for about 10 s while the system refuses it, as while another program holds a
 * file in it.
 * @param from - its absolute path.
 * @param to - its new absolute path, where nothing may be.
 * @param closing - ends the waits as the app closes.
 * @param host - the computer; this one by default.
 * @throws the rename's error: that of the last attempt after such waits, and any other at once; or the reason of
 * `closing`.
 */
export async function renameHeldFolder(from: string, to: string, closing: AbortSignal, host: RenameHost = COMPUTER): Promise<void> {
  await renameHeld(from, to, FOLDER_WAITS_MS, host, closing)
}
