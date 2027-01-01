/**
 * `GET /api/asset-library.file?asset=<id>`: the finished file of a library asset, for the window's 3D and image views.
 * The library's links lead to its file storage, from which a page may show a picture or play a sound but not read a
 * file, so the Host reads it, by the link that came with the asset when the window opened it, or by a fresh one. The
 * connection service authenticates every request, and the route is the owner's alone: a Live Share viewer reaches no
 * fetch route.
 * @module @deepseek-ai/dsh-asset-library/src/files
 */
import { AssetLibraryError, type LibraryErrorCode } from './errors.ts'
import type { LibrarySite } from './site.ts'
import type { LibraryAssetPage, LibraryFile } from './types.ts'

/** Path of the route on the connection's fetch registry. */
export const LIBRARY_FILE_ROUTE = '/api/asset-library.file'

/** Age in milliseconds up to which a link counts as working; the library's work for an hour. */
const LINK_MS = 50 * 60_000

/** Most links that are kept. */
const MAX_LINKS = 200

const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Cache-Control': 'private, no-store',
}

/** The HTTP status of each failure; 502 for one of the site or its storage. */
const STATUS: Partial<Readonly<Record<LibraryErrorCode, number>>> = {
  LIBRARY_ACCOUNT: 401, LIBRARY_CLOSED: 403, LIBRARY_LIMIT: 429, LIBRARY_ASSET_NOT_FOUND: 404,
}

function refuse(status: number, message: string): Response {
  return new Response(JSON.stringify({ message }), { status, headers: { ...HEADERS, 'Content-Type': 'application/json' } })
}

/** The files of the assets that the window opened. */
export class LibraryFiles {
  private readonly links = new Map<string, { readonly file: LibraryFile; readonly since: number }>()

  /**
   * @param site - the site.
   * @param maxBytes - largest file that the route serves, in bytes.
   */
  constructor(private readonly site: Pick<LibrarySite, 'open' | 'files'>, private readonly maxBytes: number) {}

  /**
   * Keep the link of an asset's file.
   * @param asset - the asset that the window opened.
   */
  opened(asset: LibraryAssetPage): void {
    this.links.delete(asset.id)
    this.links.set(asset.id, { file: asset.file, since: Date.now() })
    const [oldest] = this.links.keys()
    if (this.links.size > MAX_LINKS && oldest !== undefined) this.links.delete(oldest)
  }

  /**
   * Answer one request of the route.
   * @param request - `GET` with `asset`.
   * @returns the file's bytes, or a refusal with a JSON message: 400 without an asset, 413 for a file over the cap, and
   * for a failure of the library its status.
   */
  async serve(request: Request): Promise<Response> {
    const id = new URL(request.url).searchParams.get('asset')
    if (id === null || id === '') return refuse(400, 'asset must be the id of an asset.')
    try {
      const file = await this.fileOf(id, request.signal)
      if (file.bytes > this.maxBytes) return refuse(413, `The file has ${String(file.bytes)} bytes, more than the ${String(this.maxBytes)} that this shows.`)
      const response = await (await this.site.files()).request(new URL(file.url), '*/*', 'the file', request.signal)
      return new Response(response.body, { headers: { ...HEADERS, 'Content-Type': 'application/octet-stream' } })
    } catch (error) {
      if (error instanceof AssetLibraryError) return refuse(STATUS[error.code] ?? 502, error.message)
      throw error
    }
  }

  /** An asset's file with a link that still works. */
  private async fileOf(id: string, signal: AbortSignal): Promise<LibraryFile> {
    const link = this.links.get(id)
    if (link !== undefined && Date.now() - link.since < LINK_MS) return link.file
    const asset = await this.site.open(id, signal)
    this.opened(asset)
    return asset.file
  }
}
