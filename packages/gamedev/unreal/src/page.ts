/**
 * What WASD Engine adds to a browser game that Unreal Engine packaged. Every game gets what lets it start again in
 * Safari. Unreal writes a compressed copy of each large file, which web servers send in its place. The game program of
 * WASD Engine's own build is the same in every game and takes minutes to compress well, so the add-on for browsers brings
 * its copy, along with the notices of the software in it.
 * @module @deepseek-ai/dsh-unreal/src/page
 */
import { appendFile, copyFile, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress } from 'node:zlib'
import { z } from 'zod'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { exists, parseJson } from './files.ts'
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

/** The page's service worker, which keeps the game's files in the player's browser for the next visit. */
const WORKER = 'sw.js'

/**
 * The lines that WASD Engine adds to the worker. Safari 27 reads at most about 100 MB of a file at once. At a player's
 * next visit, the worker answers with the game program, which is larger, as one file from the browser's storage, and the
 * game could not start. With these lines, a response of a large file reads it in slices. They change nothing in browsers
 * with another engine than Safari's, which every browser on an iPhone or iPad has.
 */
const READ_IN_SLICES = String.raw`
// Added by WASD Engine: Safari reads at most about 100 MB of a file at once, so a response of a large file reads it in slices.
if (/AppleWebKit\//.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent)) {
  const LARGE = 64 * 1024 * 1024
  const SLICE = 8 * 1024 * 1024
  const inSlices = (file) => {
    let at = 0
    return new ReadableStream({
      async pull(controller) {
        if (at >= file.size) { controller.close(); return }
        const slice = file.slice(at, at + SLICE)
        at += slice.size
        controller.enqueue(new Uint8Array(await slice.arrayBuffer()))
      },
    })
  }
  self.Response = new Proxy(Response, {
    construct(Plain, [body, init]) {
      if (!(body instanceof Blob) || body.size <= LARGE) return new Plain(body, init)
      const response = new Plain(inSlices(body), init)
      if (body.type !== '' && !response.headers.has('Content-Type')) response.headers.set('Content-Type', body.type)
      response.blob = async () => body
      return response
    },
  })
}
`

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
 * Let a browser game start again in Safari from the files that the browser kept at an earlier visit.
 * @param folder - the absolute folder of the game, with its page at the top.
 */
export async function readStoredFilesInSlices(folder: string): Promise<void> {
  const worker = join(folder, WORKER)
  if (!await exists(worker, 'file')) return
  await appendFile(worker, READ_IN_SLICES)
  // The compressed copy, which web servers send in its place.
  const packed = `${worker}.br`
  if (await exists(packed, 'file')) await writeFile(packed, await promisify(brotliCompress)(await readFile(worker)))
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
