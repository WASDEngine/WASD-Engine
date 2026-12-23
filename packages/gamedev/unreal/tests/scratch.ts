/** Temporary folders of the Unreal specs. */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { onTestFinished } from 'vitest'

/**
 * Create a temporary folder that the running test removes when it ends.
 * @returns the absolute folder, without symbolic links.
 */
export async function scratch(): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'dsh-unreal-')))
  onTestFinished(() => rm(folder, { recursive: true, force: true, maxRetries: 3 }))
  return folder
}

/** Files by their paths relative to a folder: the text of each, or its bytes. */
export type Files = Readonly<Record<string, string | Uint8Array>>

/**
 * Write files below a folder.
 * @param folder - absolute folder.
 * @param files - the files.
 */
export async function writeFiles(folder: string, files: Files): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), content)
  }
}

/**
 * A text file as Unreal writes one that holds a character beyond ASCII.
 * @param text - its text.
 * @returns its bytes: UTF-16 after a byte order mark.
 */
export function utf16(text: string): Uint8Array {
  return Buffer.from(`\uFEFF${text}`, 'utf16le')
}

/**
 * Wait until a condition holds.
 * @param condition - polled condition.
 * @param timeoutMs - deadline.
 */
export async function until(condition: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!await condition()) {
    if (Date.now() > deadline) throw new Error('the condition did not hold in time')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

/** A signal that never aborts. */
export const going: AbortSignal = new AbortController().signal
