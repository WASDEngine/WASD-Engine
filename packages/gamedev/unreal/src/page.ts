/**
 * What WASD Engine adds to a browser game that its own build of Unreal Engine packaged. Unreal writes a compressed copy
 * of each large file, which web servers send in its place. The game program is the same in every game and takes minutes
 * to compress well, so the add-on for browsers brings its copy, along with the notices of the software in it.
 * @module @deepseek-ai/dsh-unreal/src/page
 */
import { appendFile, copyFile, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { parseJson } from './files.ts'
import type { OwnWebTarget } from './targets.ts'

/** The page that starts a browser game, at the top of its folder. */
export const WEB_PAGE = 'index.html'

/**
 * The option with which Unreal compresses a browser game's files in seconds. Its own setting for players' games makes the
 * game program's copy a sixth smaller and takes minutes for it, and the add-on brings that copy.
 */
export const QUICK_COMPRESSION_OPTION = '-ini:Engine:[/Script/WasmTargetPlatform.WasmTargetSettings]:BrotliQualityRelease=9'

/** The list of the game's files, from which its page loads them. */
const FILE_LIST = 'wasm-cache.json'

/** The file with the notices that Unreal puts into every game. */
const NOTICES = 'NOTICES.txt'

/** What the list says of each file, among others: its address, the SHA-1 of its bytes, and the bytes of its compressed copy. */
const FileList = z.array(z.looseObject({ url: z.string(), sha1: z.string(), br: z.number() }))

/** A browser game that Unreal packaged. */
export interface WebGame {
  /** The absolute folder of the game, with its page at the top. */
  readonly folder: string
  /** The project's name. */
  readonly name: string
}

/**
 * Put the add-on's copy of the game program and its notices into a browser game.
 * @param game - the game.
 * @param root - the absolute folder of WASD Engine's own build, with the add-on.
 * @param web - what the add-on brings.
 * @throws {UnrealError} `UNREAL_BUILD` when the game lacks the add-on's game program.
 */
export async function completePage(game: WebGame, root: string, web: OwnWebTarget): Promise<void> {
  const { folder, name } = game
  const list = join(folder, FILE_LIST)
  const listed = FileList.safeParse(parseJson(await readFile(list, 'utf8').catch((_missing: unknown) => '')))
  const files = listed.data ?? []
  const program = files.find(({ sha1 }) => sha1 === web.program.sha1)
  if (program === undefined) throw new UnrealError(`Packaging ${name} left out the game program from the browser game.`, UNREAL_ERROR.build)
  const packed = join(root, ...web.program.packed.split('/'))
  await copyFile(packed, join(folder, ...`${program.url}.br`.split('/')))
  program.br = (await stat(packed)).size
  await writeFile(list, `${JSON.stringify(files)}\n`)
  await appendFile(join(folder, NOTICES), await readFile(join(root, ...web.notices.split('/'))))
}
