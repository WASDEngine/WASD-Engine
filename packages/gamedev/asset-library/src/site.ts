/**
 * The Asset Library of the WASD Engine site as this plugin calls it: `/api/v1/library`, for the signed-in account, whose
 * token goes in `x-dsh-auth-token`. Requests never follow a redirect, answers are checked against their schemas, and each
 * failure is an {@link AssetLibraryError} whose message tells an agent what to do next. The links in an answer lead to
 * the library's file storage, or to the site itself in development; {@link LibrarySite.files} fetches from both alone.
 * @module @deepseek-ai/dsh-asset-library/src/site
 */
import { AssetLibraryHttp, fetchFailureText } from '@deepseek-ai/dsh-game-mcp/kit'
import { z } from 'zod'
import { AssetLibraryError, LIBRARY_ERRORS } from './errors.ts'
import type {
  LibraryAsset, LibraryAssetPage, LibraryCatalog, LibraryFile, LibraryKind, LibraryKnownLevel, LibraryQuery, LibraryResults,
} from './types.ts'

/** Path of the library's routes on the site. */
const ROUTE = '/api/v1/library'

/** Most bytes of one JSON answer. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024

/** Every kind of asset, in display order. */
export const LIBRARY_KINDS = ['model', 'animation', 'image', 'sound_effect', 'music'] as const satisfies readonly LibraryKind[]

/** Every level of an AI model, the best first. */
export const LIBRARY_LEVELS = ['high', 'middle', 'basic'] as const satisfies readonly LibraryKnownLevel[]

/** The signed-in account's access to the site. */
export interface LibraryAccess {
  /** Origin of the site, such as `https://app.wasdengine.com`. */
  readonly origin: string
  /** The account's token. */
  readonly token: string
}

/** How the plugin reaches the site. */
export interface LibrarySiteOptions {
  /** Reads the signed-in account's access; undefined while no account is signed in. */
  readonly access: () => Promise<LibraryAccess | undefined>
  /** The domains whose hosts serve the library's files over HTTPS, besides the site itself. */
  readonly fileDomains: readonly string[]
  /** Value of the `User-Agent` header of requests for files. */
  readonly userAgent: string
  /** The fetch implementation. */
  readonly fetch: typeof fetch
  /** Called when the site says that the library is not open to the account, or refuses the account's sign-in. */
  readonly refused: () => void
}

/** The limits of a search that an agent sets for its game, which a window has no filter for. */
export interface LibraryLimits {
  /** Most triangles of a 3D model. */
  readonly maxTriangles?: number | undefined
  /** Only images that are cut out, or only assets that are no such image. */
  readonly transparent?: boolean | undefined
  /** Only sounds and animations that repeat without a seam, or only assets that do not. */
  readonly looping?: boolean | undefined
  /** Only textures that repeat without a seam, or only assets that are no such texture. */
  readonly tiling?: boolean | undefined
}

/** Who asks, and for which search: an agent's requests are counted apart from a person's. */
export interface LibraryAsker {
  /** Whether an agent asks, and not a person. */
  readonly byAgent: boolean
  /** The search whose results had the asset. */
  readonly searchId?: string | undefined
}

/** What is wrong with an asset. */
export interface LibraryReport {
  /** Why, by the reason's id in the catalog. */
  readonly reason: string
  /** What was written about it; may be empty. */
  readonly note: string
  /** Whether an agent reports it, and not a person. */
  readonly byAgent: boolean
}

/** The file that a download brings. */
export interface LibraryDownloadFile extends LibraryFile {
  /** The name to save the file by, such as `wooden-barrel.glb`. */
  readonly name: string
  /** Its SHA-256 digest, as 64 hexadecimal digits. */
  readonly sha256: string
}

/** An asset that the account downloads. */
export interface LibraryDownload {
  readonly asset: LibraryAsset
  readonly file: LibraryDownloadFile
}

const Text = z.string()
const Measure = z.number().nonnegative().exactOptional()
const Fact = z.boolean().exactOptional()

const Measures = z.object({
  triangles: Measure,
  parts: Measure,
  size: z.array(z.number()).length(3).exactOptional(),
  width: Measure,
  height: Measure,
  channels: Measure,
  loudness: z.number().exactOptional(),
  bones: Measure,
  clips: z.array(z.number()).exactOptional(),
  seconds: Measure,
  transparent: Fact,
  looping: Fact,
  tiling: Fact,
})

const AssetJson = z.object({
  id: z.uuid(),
  kind: z.enum(LIBRARY_KINDS),
  title: Text,
  summary: Text,
  category: Text,
  styles: z.array(Text),
  themes: z.array(Text),
  colors: z.array(Text),
  shelf: z.enum(['featured', 'good', 'rough']),
  faults: z.array(z.object({ fault: Text, says: Text })),
  level: z.enum([...LIBRARY_LEVELS, 'unknown']),
  measured: Measures,
  downloads: z.number(),
  picture: z.url().nullable(),
  loop: z.url().nullable(),
  credit: z.object({ name: Text, url: z.url(), model: Text }).nullable(),
})

/** The library gives out finished files alone, of these types, and never a script or a scene that holds one. */
const FileJson = z.object({
  url: z.url(), type: z.enum(['glb', 'png', 'jpg', 'webp', 'mp3', 'wav']), bytes: z.number().int().nonnegative(),
})

/** A list of assets, whose entries {@link assetsOf} reads. */
const Listed = z.array(z.unknown())

const PageJson = AssetJson.extend({
  uses: z.array(Text), words: z.array(Text), large_picture: z.url().nullable(), file: FileJson, set: Listed,
})

const DownloadJson = AssetJson.extend({
  file: FileJson.extend({
    // The name becomes a file's on this computer, so nothing in it may lead to another folder.
    name: z.string().max(120).regex(/^[a-z0-9][a-z0-9-]*\.[a-z0-9]+$/u),
    sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  }),
})

const ResultsJson = z.object({
  assets: Listed,
  total: z.number().int().nonnegative(),
  words: z.array(Text),
  search_id: z.string().nullable(),
})

const Labels = z.record(z.string(), z.array(Text))

const CatalogJson = z.object({
  available: z.boolean(),
  kinds: z.record(z.string(), Text),
  categories: z.array(z.object({ name: Text, kinds: z.array(z.string()), categories: z.array(Text) })),
  styles: Labels,
  themes: Labels,
  colors: z.array(Text),
  levels: z.record(z.string(), Text),
  reasons: z.record(z.string(), Text),
})

const ErrorJson = z.object({ error: z.object({ message: z.string(), code: z.string().optional() }) })

/** One asset of the site's, as the plugin and its Remote write it. */
function assetOf(json: z.infer<typeof AssetJson>): LibraryAsset {
  const { picture, loop, credit } = json
  return {
    id: json.id,
    kind: json.kind,
    title: json.title,
    summary: json.summary,
    category: json.category,
    styles: json.styles,
    themes: json.themes,
    colors: json.colors,
    shelf: json.shelf,
    faults: json.faults,
    level: json.level,
    measures: json.measured,
    downloads: json.downloads,
    ...picture === null ? {} : { picture },
    ...loop === null ? {} : { loop },
    ...credit === null ? {} : { credit },
  }
}

/** The assets of a list of the site's, without those of a kind that this version does not know. */
function assetsOf(listed: z.infer<typeof Listed>): LibraryAsset[] {
  return listed.flatMap((entry) => {
    const asset = AssetJson.safeParse(entry)
    return asset.success ? [assetOf(asset.data)] : []
  })
}

/** The library on the site that the signed-in account belongs to. */
export class LibrarySite {
  /** The fetcher of files for the site of the latest access, which one origin keeps. */
  private storage: { readonly origin: string; readonly http: AssetLibraryHttp } | undefined

  /** @param options - the account's access, where files come from, and the fetch implementation. */
  constructor(private readonly options: LibrarySiteOptions) {}

  /**
   * Ask whether the account may use the library, and for its filters.
   * @param signal - cancellation.
   * @returns the catalog, or undefined while no account is signed in or the library is not open to the account.
   * @throws AssetLibraryError when the site cannot be reached or refuses the account.
   */
  async catalog(signal: AbortSignal): Promise<LibraryCatalog | undefined> {
    if (await this.options.access() === undefined) return undefined
    const answer = await this.call('GET', '', undefined, CatalogJson, 'read the Asset Library', signal)
    if (!answer.available) return undefined
    return {
      kinds: LIBRARY_KINDS.filter(kind => kind in answer.kinds),
      categories: answer.categories.map(({ name, kinds, categories }) => ({
        name, kinds: LIBRARY_KINDS.filter(kind => kinds.includes(kind)), categories,
      })),
      styles: answer.styles,
      themes: answer.themes,
      colors: answer.colors,
      levels: LIBRARY_LEVELS.filter(level => level in answer.levels),
      reasons: Object.entries(answer.reasons).map(([id, name]) => ({ id, name })),
    }
  }

  /**
   * Search the library.
   * @param query - what to find.
   * @param limits - what results have to be besides, as an agent sets it.
   * @param byAgent - whether an agent searches.
   * @param signal - cancellation.
   * @returns the results, best first.
   * @throws AssetLibraryError when the site refuses the search or cannot be reached.
   */
  async search(query: LibraryQuery, limits: LibraryLimits, byAgent: boolean, signal: AbortSignal): Promise<LibraryResults> {
    // The request leaves out what is undefined, since JSON has no such value.
    const body = {
      query: query.text,
      kinds: query.kinds,
      category: query.category,
      style: query.style,
      theme: query.theme,
      color: query.color,
      level: query.level,
      shelf: query.shelf,
      max_triangles: limits.maxTriangles,
      transparent: limits.transparent,
      looping: limits.looping,
      tiling: limits.tiling,
      words: query.words ?? [],
      add_words: query.addWords,
      search_id: query.searchId,
      limit: query.limit,
      offset: query.offset,
      by_agent: byAgent,
    }
    const answer = await this.call('POST', '/search', body, ResultsJson, 'search the Asset Library', signal)
    return {
      assets: assetsOf(answer.assets),
      total: answer.total,
      words: answer.words,
      ...answer.search_id === null ? {} : { searchId: answer.search_id },
    }
  }

  /**
   * Look at one asset closely.
   * @param id - the asset.
   * @param signal - cancellation.
   * @returns the asset with what it is good for, a link to its file, and the others of its set.
   * @throws AssetLibraryError when the library has no such asset, or the site refuses or cannot be reached.
   */
  async open(id: string, signal: AbortSignal): Promise<LibraryAssetPage> {
    const page = await this.call('GET', `/assets/${encodeURIComponent(id)}`, undefined, PageJson, 'open the asset', signal)
    return {
      ...assetOf(page),
      uses: page.uses,
      words: page.words,
      ...page.large_picture === null ? {} : { largePicture: page.large_picture },
      file: page.file,
      set: assetsOf(page.set),
    }
  }

  /**
   * Take an asset, which the site counts for the account.
   * @param id - the asset.
   * @param asker - who takes it, and for which search.
   * @param signal - cancellation.
   * @returns the asset and its file with the name to save it by and its digest.
   * @throws AssetLibraryError when the library has no such asset, or the site refuses or cannot be reached.
   */
  async download(id: string, asker: LibraryAsker, signal: AbortSignal): Promise<LibraryDownload> {
    const body = { by_agent: asker.byAgent, search_id: asker.searchId }
    const answer = await this.call('POST', `/assets/${encodeURIComponent(id)}/download`, body, DownloadJson, 'download the asset', signal)
    return { asset: assetOf(answer), file: answer.file }
  }

  /**
   * Tell the site what is wrong with an asset.
   * @param id - the asset.
   * @param report - what is wrong with it.
   * @param signal - cancellation.
   * @returns once the site has it.
   * @throws AssetLibraryError when the library has no such asset, or the site refuses or cannot be reached.
   */
  async report(id: string, report: LibraryReport, signal: AbortSignal): Promise<void> {
    const body = { reason: report.reason, note: report.note, by_agent: report.byAgent }
    await this.call('POST', `/assets/${encodeURIComponent(id)}/report`, body, z.object({}), REPORTING, signal)
  }

  /**
   * Tell the site which assets a released game holds, the best sign that an asset is good.
   * @param ids - the assets.
   * @param signal - cancellation.
   * @returns once the site has it.
   * @throws AssetLibraryError when no account is signed in, or the site cannot be reached.
   */
  async kept(ids: readonly string[], signal: AbortSignal): Promise<void> {
    await this.call('POST', '/kept', { assets: ids }, z.object({}), 'count the assets of the game', signal)
  }

  /**
   * The fetcher of the library's files and pictures, which reaches the site and the file storage alone.
   * @returns the fetcher.
   * @throws AssetLibraryError while no account is signed in.
   */
  async files(): Promise<AssetLibraryHttp> {
    const { origin } = await this.access('download from the Asset Library')
    if (this.storage?.origin !== origin) {
      const { fileDomains, userAgent, fetch } = this.options
      const http = new AssetLibraryHttp({
        library: 'The Asset Library', api: new URL(origin), domains: fileDomains, userAgent, fetch, errors: LIBRARY_ERRORS,
      })
      this.storage = { origin, http }
    }
    return this.storage.http
  }

  private async access(doing: string): Promise<LibraryAccess> {
    const access = await this.options.access()
    if (access === undefined) throw new AssetLibraryError(`Sign in to WASD Engine in the app first, then ${doing}.`, 'LIBRARY_ACCOUNT')
    return access
  }

  /**
   * Call one of the library's routes.
   * @param method - the HTTP method.
   * @param path - the path below the library's routes.
   * @param body - the JSON body of a POST.
   * @param schema - what the answer holds.
   * @param doing - what the call does, which completes "could not …" and "try again to …".
   * @param signal - cancellation.
   */
  private async call<Answer>(
    method: 'GET' | 'POST', path: string, body: object | undefined, schema: z.ZodType<Answer>, doing: string, signal: AbortSignal,
  ): Promise<Answer> {
    const { origin, token } = await this.access(doing)
    let status: number
    let text: string
    try {
      const response = await this.options.fetch(new URL(`${ROUTE}${path}`, origin), {
        method,
        headers: { 'x-dsh-auth-token': token, 'accept': 'application/json', ...body === undefined ? {} : { 'content-type': 'application/json' } },
        ...body === undefined ? {} : { body: JSON.stringify(body) },
        signal,
        // A redirect would carry the token to another address.
        redirect: 'error',
      })
      status = response.status
      text = await boundedText(response)
    } catch (error) {
      signal.throwIfAborted()
      throw new AssetLibraryError(`Cannot reach WASD Engine at ${origin}: ${fetchFailureText(error)}. Try again later.`, 'LIBRARY_REQUEST_FAILED', { cause: error })
    }
    if (status < 200 || status > 299) {
      const refused = refusal(status, parsed(text), doing)
      // The catalog's own request is the question that such a refusal leads to.
      if (path !== '' && (refused.code === 'LIBRARY_CLOSED' || refused.code === 'LIBRARY_ACCOUNT')) this.options.refused()
      throw refused
    }
    const answer = schema.safeParse(parsed(text))
    if (answer.success) return answer.data
    throw new AssetLibraryError(`WASD Engine answered in an unexpected way while trying to ${doing}. Try again later.`, 'LIBRARY_REQUEST_FAILED', { cause: answer.error })
  }
}

/** Read an answer's text, up to {@link MAX_ANSWER_BYTES}. */
async function boundedText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of response.body ?? []) {
    bytes += chunk.byteLength
    // Leaving the loop cancels the body.
    if (bytes > MAX_ANSWER_BYTES) {
      throw /* plain-error: the caller names it in its coded failure. */ new Error(`the answer is larger than ${String(MAX_ANSWER_BYTES)} bytes`)
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** The JSON value of an answer; undefined for one that is not JSON, such as the page of a proxy in the site's place. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (_notJson) {
    // The caller's schema refuses the missing value and words the failure.
    return undefined
  }
}

/** What a report's call does. Its daily limit keeps no agent from an asset, as the others do. */
const REPORTING = 'report the asset'

/** What the site refused, in the site's own words where they are for the user, with what comes next. */
function refusal(status: number, body: unknown, doing: string): AssetLibraryError {
  const answer = ErrorJson.safeParse(body)
  const said = answer.success ? answer.data.error : undefined
  if (status === 401) {
    return new AssetLibraryError(`The WASD Engine sign-in has expired. Ask the user to sign in to WASD Engine again, then ${doing}.`, 'LIBRARY_ACCOUNT')
  }
  if (said !== undefined) {
    if (said.code === 'library_closed') return new AssetLibraryError(said.message, 'LIBRARY_CLOSED')
    if (said.code === 'library_limit') {
      return new AssetLibraryError(doing === REPORTING ? said.message : `${said.message} Until then, make the asset instead.`, 'LIBRARY_LIMIT')
    }
    if (status === 403) return new AssetLibraryError(said.message, 'LIBRARY_ACCOUNT')
    if (status === 404) return new AssetLibraryError(`${said.message} Find another one with library_search.`, 'LIBRARY_ASSET_NOT_FOUND')
    if (status === 400) return new AssetLibraryError(`WASD Engine refused to ${doing}: ${said.message}`, 'LIBRARY_REQUEST_FAILED')
  }
  return new AssetLibraryError(`WASD Engine could not ${doing} (HTTP ${String(status)}). Try again later.`, 'LIBRARY_REQUEST_FAILED')
}
