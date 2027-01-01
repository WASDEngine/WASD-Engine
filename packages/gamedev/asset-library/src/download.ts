/**
 * Save assets of the library into game projects. An asset is one finished file, checked against the library's SHA-256
 * and written whole or not at all. It takes the name that the library gives it, from its title, with a number after it
 * where another file has that name, or exactly the name that the caller wants. The project's record
 * ({@link LIBRARY_RECORD_PATH}) then names the file with its asset and the credit that the asset needs: a release tells
 * the library which assets its game holds, and a person reads there where a file came from. A piece of music with a
 * credit also goes into the project's music record, by which everything that shows or plays the game's music credits it.
 * Nothing here goes on the list of the files that WASD Engine's tools made (`MadeHereFiles`): what is built with an
 * asset of someone else's never becomes a library asset of this account.
 * @module @deepseek-ai/dsh-asset-library/src/download
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import {
  kilobytes, MusicRecords, ProjectRecord, saveBody, statOf, writeAssetFiles, type AssetFileStatus,
} from '@deepseek-ai/dsh-game-mcp/kit'
import { AssetLibraryError, LIBRARY_ERRORS } from './errors.ts'
import type { LibraryAsker, LibraryDownloadFile, LibrarySite } from './site.ts'
import type { LibraryAsset } from './types.ts'

/** Path of the record of a game project's library assets in the project's folder. */
export const LIBRARY_RECORD_PATH = '.wasdengine/library.json'

/** Most assets that a project's record keeps; one more drops the earliest. */
const MAX_RECORDED_ASSETS = 5000

/** Most files of one name in a folder, by their numbers. */
const MAX_NUMBER = 1000

/** What a project's record keeps of an asset's file. */
interface UsedAsset {
  /** The asset's id in the library. */
  readonly id: string
  readonly title: string
  /** Who has to be credited for it, and the page that the credit links. */
  readonly credit?: { readonly name: string; readonly url: string }
}

/** What a caller wants saved. */
export interface SaveRequest {
  /** The asset's id. */
  readonly id: string
  /** Absolute folder, which is made when it is missing. */
  readonly directory: string
  /** The file's name without its extension; undefined for the library's name, numbered where another file has it. */
  readonly name?: string | undefined
  /** Whether the file replaces another one that has its name. */
  readonly replace: boolean
  /** Who takes the asset, and for which search. */
  readonly asker: LibraryAsker
}

/** An asset's file in its place. */
export interface SavedAsset {
  readonly asset: LibraryAsset
  /** Absolute path of the file. */
  readonly path: string
  /** Its type by its name's extension, such as `glb`. */
  readonly fileType: string
  readonly bytes: number
  /** `unchanged` when the same file was there already. */
  readonly status: AssetFileStatus
  /** Whether the record of a game project names it: not outside every project, nor when the record cannot be written. */
  readonly recorded: boolean
}

/** How {@link LibraryDownloads} saves. */
export interface LibraryDownloadsOptions {
  readonly site: Pick<LibrarySite, 'download' | 'files'>
  /** Largest file in bytes. */
  readonly maxBytes: number
  /** Receives the failure of a project's record, which no download fails for. */
  readonly report: (error: unknown) => void
}

async function sha256Of(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** The credit of a record's entry, when it is one. */
function creditOf(value: unknown): UsedAsset['credit'] {
  if (typeof value !== 'object' || value === null) return undefined
  const { name, url } = value as { readonly name?: unknown; readonly url?: unknown }
  return typeof name === 'string' && typeof url === 'string' ? { name, url } : undefined
}

/** Every download of one plugin: those of Sessions, of connected agents, and of the window. */
export class LibraryDownloads {
  /** The folders that running downloads made, each with how many of them hold it. */
  private readonly folders = new Map<string, number>()
  /** The files that running downloads write, in lowercase, whose names no other one takes. */
  private readonly writing = new Set<string>()
  private readonly assets: ProjectRecord<UsedAsset>
  private readonly music: MusicRecords

  /** @param options - the site, the largest file, and where the failures of records go. */
  constructor(private readonly options: LibraryDownloadsOptions) {
    this.assets = new ProjectRecord<UsedAsset>({
      file: 'library.json',
      field: 'assets',
      most: MAX_RECORDED_ASSETS,
      details: ({ id, title, credit }) => {
        if (typeof id !== 'string' || typeof title !== 'string') return undefined
        const credited = creditOf(credit)
        return { id, title, ...credited === undefined ? {} : { credit: credited } }
      },
      report: options.report,
    })
    this.music = new MusicRecords(options.report)
  }

  /**
   * Save an asset into a folder, and record it with the game project that the folder belongs to.
   * @param request - the asset, the folder, and the file's name.
   * @param signal - cancellation.
   * @returns the asset and its file.
   * @throws AssetLibraryError when the library does not give the asset out, when it is too large or arrives damaged,
   * when its name is taken, or when the disk fails; nothing was saved then.
   */
  async save(request: SaveRequest, signal: AbortSignal): Promise<SavedAsset> {
    const { site, maxBytes } = this.options
    const { asset, file } = await site.download(request.id, request.asker, signal)
    if (file.bytes > maxBytes) {
      throw new AssetLibraryError(`${asset.title} is ${kilobytes(file.bytes)}, more than the ${kilobytes(maxBytes)} that one download may be.`, 'LIBRARY_TOO_LARGE')
    }
    const saved = await this.write(request, file, signal)
    const recorded = await this.assets.put(saved.path, {
      id: asset.id, title: asset.title, ...asset.credit === undefined ? {} : { credit: { name: asset.credit.name, url: asset.credit.url } },
    })
    if (asset.kind === 'music' && asset.credit !== undefined) await this.music.record(saved.path, asset.credit.model)
    else if (asset.kind === 'music' || asset.kind === 'sound_effect') await this.music.forget(saved.path)
    return { asset, ...saved, recorded }
  }

  /**
   * The library's assets that a game project still holds, by its record.
   * @param project - absolute folder of the project.
   * @returns the ids of the assets whose recorded file is there, each once.
   */
  async held(project: string): Promise<string[]> {
    const recorded = await this.assets.read(project)
    const there = await Promise.all(recorded.map(async entry => (await statOf(join(project, ...entry.path.split('/'))))?.isFile() === true))
    return [...new Set(recorded.filter((_, index) => there[index]).map(entry => entry.id))]
  }

  /** Write an asset's file under the first name that it may have. */
  private async write(
    request: SaveRequest, file: LibraryDownloadFile, signal: AbortSignal,
  ): Promise<Omit<SavedAsset, 'asset' | 'recorded'>> {
    const { directory, name, replace } = request
    const extension = `.${file.type}`
    const wanted = name ?? file.name
    const stem = wanted.toLowerCase().endsWith(extension) ? wanted.slice(0, -extension.length) : wanted
    const numbered = name === undefined && !replace
    for (let number = 1; number <= (numbered ? MAX_NUMBER : 1); number += 1) {
      const path = `${stem}${number === 1 ? '' : `-${String(number)}`}${extension}`
      const target = join(directory, path)
      const key = target.toLowerCase()
      if (this.writing.has(key)) continue
      this.writing.add(key)
      try {
        if (numbered && !await this.free(target, file, signal)) continue
        const [written] = await writeAssetFiles([{
          path,
          bytes: file.bytes,
          same: async (existing, ended) => await sha256Of(existing, ended) === file.sha256,
          write: (temporary, ended) => this.fetchInto(temporary, path, file, ended),
        }], directory, { replace, folders: this.folders, errors: LIBRARY_ERRORS, signal })
        return { path: target, fileType: file.type, bytes: file.bytes, status: written?.status ?? 'downloaded' }
      } catch (error) {
        // Another program took the name while the file arrived: the next number is this one's.
        if (!numbered || !(error instanceof AssetLibraryError) || error.code !== 'LIBRARY_ALREADY_EXISTS') throw error
      } finally {
        this.writing.delete(key)
      }
    }
    throw LIBRARY_ERRORS.exists(numbered
      ? `${directory} holds ${String(MAX_NUMBER)} files named ${stem}; pass another name.`
      : `Another call is writing ${stem}${extension} in ${directory} now; pass another name.`)
  }

  /** Whether an asset's file may go to a path: nothing is there, or the same file. */
  private async free(target: string, file: LibraryDownloadFile, signal: AbortSignal): Promise<boolean> {
    const stats = await statOf(target)
    if (stats === undefined) return true
    return stats.isFile() && stats.size === file.bytes && await sha256Of(target, signal) === file.sha256
  }

  /** Stream an asset's file into a temporary path beside its target and check it. */
  private async fetchInto(temporary: string, path: string, file: LibraryDownloadFile, signal: AbortSignal): Promise<void> {
    const response = await (await this.options.site.files()).request(new URL(file.url), '*/*', path, signal)
    const damaged = (how: string): AssetLibraryError =>
      new AssetLibraryError(`${path} arrived damaged: ${how}; nothing was saved. Try again.`, 'LIBRARY_DOWNLOAD_CORRUPT')
    const tooLong = (): Error => damaged(`it has more than its ${String(file.bytes)} bytes`)
    const { bytes, digest } = await saveBody(response, temporary, 'sha256', file.bytes, tooLong, signal)
    if (bytes !== file.bytes) throw damaged(`it has ${String(bytes)} of its ${String(file.bytes)} bytes`)
    if (digest !== file.sha256) throw damaged('its SHA-256 digest is not the library\'s')
  }
}
