/**
 * What the app tells the account's Asset Library on the WASD Engine site of the place and the use of an asset: codes for
 * the file that it saves the asset to and for the game project that holds the file, and what the game needs it for.
 * What one file of a game project held one after the other is there one asset with several versions, and what the assets
 * of one project have in common tells what kind of game they are for. The file's code is the SHA-256 digest of the
 * project's id and of the file's path in the project, the project's code that of its id alone. Neither a name nor a
 * folder of this computer can be read from them, and they are the same on every computer and in every worktree that
 * holds the project.
 * @module @deepseek-ai/dsh-game-mcp/src/asset-file
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

/** The header of the file's code, in the request whose answer the app saves or whose files it uploads. */
const ASSET_FILE_HEADER = 'x-wasd-asset-file'

/** The header of the project's code, beside it. */
const ASSET_PROJECT_HEADER = 'x-wasd-asset-project'

/** The file in a project's folder that holds the project's id, as `@deepseek-ai/dsh-project-history` writes it. */
const PROJECT_FILE = join('.wasdengine', 'project.json')

const PROJECT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u

/** Most characters of an asset's purpose, which is to be one sentence. */
const MAX_PURPOSE_CHARACTERS = 300

/**
 * The headers that name the file which an asset is saved to and the game project that holds it.
 * @param path - the file's absolute path; the file need not exist.
 * @returns both headers, or none for a file in no game project that has an id; it never rejects.
 */
export async function assetFileHeaders(path: string): Promise<Readonly<Record<string, string>>> {
  for (let folder = dirname(path), below = path; folder !== below; below = folder, folder = dirname(folder)) {
    const id = await projectIdOf(folder)
    if (id === undefined) continue
    // One name for the file on every system: macOS may store it decomposed, and macOS and Windows compare it by letters
    // alone, whatever their case.
    const place = relative(folder, path).split(sep).join('/').normalize('NFC').toLowerCase()
    return { [ASSET_FILE_HEADER]: sha256(`${id}\n${place}`), [ASSET_PROJECT_HEADER]: sha256(id) }
  }
  return {}
}

/**
 * What a game needs an asset for, as the site is told it.
 * @param text - the agent's sentence, which a call may leave out.
 * @returns the sentence on one line, cut to 300 characters, or undefined without one.
 */
export function assetPurpose(text: string | undefined): string | undefined {
  const characters = Array.from((text ?? '').replace(/\s+/gu, ' ').trim())
  return characters.length === 0 ? undefined : characters.slice(0, MAX_PURPOSE_CHARACTERS).join('')
}

/** The SHA-256 digest of a text, as 64 hexadecimal digits. */
function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** The id of the game project in a folder; undefined for a folder without one, and for one whose file is damaged. */
async function projectIdOf(folder: string): Promise<string | undefined> {
  try {
    const { id } = JSON.parse(await readFile(join(folder, PROJECT_FILE), 'utf8')) as { readonly id?: unknown }
    return typeof id === 'string' && PROJECT_ID.test(id.toLowerCase()) ? id.toLowerCase() : undefined
  } catch {
    // Mostly ENOENT: most folders on the way to the project's hold no project.
    return undefined
  }
}
