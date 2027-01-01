/**
 * WASD Engine's Asset Library for the agent and for the window: the assets that people made with WASD Engine and
 * contributed, which the site keeps, describes, checks, and searches. While the signed-in account may use the library,
 * the `library_search`, `library_asset`, and `library_download` tools find an asset and save it into the game project,
 * and `library_report` tells the site of a bad one, for every Session and, through WASD Engine's MCP server, for other
 * agents on the computer, and a system prompt section asks to look there before an asset is made. The `assetLibrary`
 * Remote gives the window the same search, an asset's page, **Add to project**, and reports. While the account may not
 * use it, or none is signed in, nothing of it shows.
 * @module @deepseek-ai/dsh-asset-library
 */
import { isAbsolute, join } from 'node:path'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type {} from '@deepseek-ai/dsh-game-mcp'
import { downloadFolders, pathWithin, sessionPreviews, stateChanges } from '@deepseek-ai/dsh-game-mcp/kit'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type {} from '@deepseek-ai/dsh-tools'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-working-directory'
import z from '@deepseek-ai/schemastery'
import { LibraryAvailability } from './availability.ts'
import { LibraryDownloads } from './download.ts'
import { LIBRARY_ERRORS, remoteFailure } from './errors.ts'
import { LIBRARY_FILE_ROUTE, LibraryFiles } from './files.ts'
import { libraryMcpProvider } from './mcp.ts'
import { PROMPT_SECTION, SESSION_PROMPT } from './prompt.ts'
import { LibrarySite, type LibraryAccess } from './site.ts'
import { libraryToolDefinitions, SearchMemory, type LibraryToolHost } from './tools.ts'
import type { LibraryAddition, LibraryAssetPage, LibraryQuery, LibraryResults, LibraryView } from './types.ts'

export type * from './types.ts'

/** Folder of a game project that assets go into when the caller names none. */
const LIBRARY_FOLDER = join('assets', 'library')

/** Most assets that one request names as held by a game. */
const MAX_HELD = 500

/** Deployment configuration of the library. */
export interface Config {
  /** The domains whose hosts serve the library's files over HTTPS, besides the WASD Engine site itself. */
  fileDomains: string[]
  /** `User-Agent` of the requests for files. */
  userAgent: string
  /** Time limit of one search, of one look at an asset, and of one report. */
  requestTimeoutMs: number
  /** Time limit of one download. */
  downloadTimeoutMs: number
  /** Largest file that one download saves, in bytes. */
  maxDownloadBytes: number
  /** Largest file that the window's 3D and image views load, in bytes. */
  maxPreviewBytes: number
  /** Milliseconds between two questions to the site whether the account may use the library. */
  refreshMs: number
  /** Milliseconds from such a question that found no answer to the next one. */
  retryMs: number
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** WASD Engine's Asset Library. */
    assetLibrary: AssetLibrary
  }
}

/** Host owner of the library's tools, its Remote, and what a game project records of it. */
export default class AssetLibrary extends TypertRemoteService {
  static inject = ['tools', 'systemPrompt', 'workingDirectory', 'typert']
  static Config: z<Partial<Config>, Config> = z.object({
    fileDomains: z.array(z.string().pattern(/^[a-z0-9.-]+$/u)).default([]),
    userAgent: z.string().min(1).default('WASD Engine'),
    requestTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(30_000),
    downloadTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(600_000),
    maxDownloadBytes: z.natural().min(1).default(256 * 1024 * 1024),
    maxPreviewBytes: z.natural().min(1).default(256 * 1024 * 1024),
    refreshMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(30 * 60_000),
    retryMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(60_000),
  })

  private readonly site: LibrarySite
  private readonly availability: LibraryAvailability
  private readonly downloads: LibraryDownloads
  private readonly files: LibraryFiles
  /** Ends the follow streams when the plugin stops. */
  private readonly lifetime = new AbortController()

  /**
   * @param ctx - plugin context.
   * @param config - validated configuration.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'assetLibrary', { namespace: 'assetLibrary' })
    const { fileDomains, userAgent, refreshMs, retryMs } = config
    this.site = new LibrarySite({
      access: () => this.access(),
      fileDomains,
      userAgent,
      fetch: (input, init) => fetch(input, init),
      refused: () => { this.availability.ask() },
    })
    this.availability = new LibraryAvailability(this.site, {
      refreshMs, retryMs, report: (error) => { ctx.logger.warn(`asset-library: could not ask whether the library is open: ${error.message}`) },
    })
    this.downloads = new LibraryDownloads({
      site: this.site,
      maxBytes: config.maxDownloadBytes,
      report: (error) => { ctx.logger.warn(`asset-library: could not record an asset with its game: ${error instanceof Error ? error.message : String(error)}`) },
    })
    this.files = new LibraryFiles(this.site, config.maxPreviewBytes)
    ctx.effect(() => () => { this.lifetime.abort(/* plain-error: an abort reason that no caller reads. */ new Error('The Asset Library plugin stopped.')) }, 'asset-library: lifetime')
    ctx.inject(['deepseekAccount'], (inner) => {
      inner.effect(() => {
        const following = new AbortController()
        const done = this.availability.follow(inner.deepseekAccount, following.signal)
        return async () => {
          following.abort()
          await done
        }
      }, 'asset-library: the account')
    })
    this.offerTools()
    ctx.inject(['connection'], (inner) => {
      inner.effect(() => inner.connection.fetch.register({
        path: LIBRARY_FILE_ROUTE, methods: ['GET'], requestBody: 'buffered', fetch: request => this.files.serve(request),
      }), `asset-library: ${LIBRARY_FILE_ROUTE}`)
    })
  }

  /**
   * Follow for the window whether the signed-in account may use the library.
   * @param signal - stream cancellation.
   * @returns the current view, then the view after changes, until cancelled or the plugin is disposed.
   */
  @Remote({ mode: 'stream' })
  async* follow(signal: AbortSignal): AsyncIterable<LibraryView> {
    const ended = AbortSignal.any([signal, this.lifetime.signal])
    for await (const _change of stateChanges(this.availability.watchers, ended)) yield { catalog: this.availability.catalog ?? null }
  }

  /**
   * Search the library for the window.
   * @param query - what to find.
   * @param signal - cancellation.
   * @returns the results, best first.
   * @throws RemoteError one of the `asset-library/*` errors when the site gives no results.
   */
  @Remote
  async search(query: LibraryQuery, signal: AbortSignal): Promise<LibraryResults> {
    return await this.asked(signal, this.config.requestTimeoutMs, ended => this.site.search(query, {}, false, ended))
  }

  /**
   * Open one asset's page in the window.
   * @param id - the asset.
   * @param signal - cancellation.
   * @returns the asset, whose file {@link LIBRARY_FILE_ROUTE} then serves.
   * @throws RemoteError one of the `asset-library/*` errors when the site does not show the asset.
   */
  @Remote
  async open(id: string, signal: AbortSignal): Promise<LibraryAssetPage> {
    const asset = await this.asked(signal, this.config.requestTimeoutMs, ended => this.site.open(id, ended))
    this.files.opened(asset)
    return asset
  }

  /**
   * Add an asset to a game project, in its `assets/library` folder.
   * @param id - the asset.
   * @param directory - absolute path of the project's folder.
   * @param searchId - the search whose results had the asset, or null.
   * @param signal - cancellation.
   * @returns where its file is.
   * @throws Error when the folder is not an absolute path; RemoteError one of the `asset-library/*` errors when the
   * asset was not added.
   */
  @Remote
  async add(id: string, directory: string, searchId: string | null, signal: AbortSignal): Promise<LibraryAddition> {
    if (!isAbsolute(directory)) {
      throw /* plain-error: the window names its Session's folder; another value is a defect. */ new Error('directory must be an absolute path.')
    }
    const asker = { byAgent: false, searchId: searchId ?? undefined }
    const saved = await this.asked(signal, this.config.downloadTimeoutMs, ended =>
      this.downloads.save({ id, directory: join(directory, LIBRARY_FOLDER), replace: false, asker }, ended))
    return { path: pathWithin(directory, saved.path) ?? saved.path, inPlace: saved.status === 'unchanged' }
  }

  /**
   * Report what is wrong with an asset, as a person sees it.
   * @param id - the asset.
   * @param reason - why, by its id in the catalog.
   * @param note - what the person wrote about it; may be empty.
   * @param signal - cancellation.
   * @returns once the site has the report.
   * @throws RemoteError one of the `asset-library/*` errors when the site did not take it.
   */
  @Remote
  async report(id: string, reason: string, note: string, signal: AbortSignal): Promise<void> {
    await this.asked(signal, this.config.requestTimeoutMs, ended => this.site.report(id, { reason, note, byAgent: false }, ended))
  }

  /**
   * Tell the library which of its assets a game was released with. A release never waits for more than the request's
   * time limit and never fails for it.
   * @param project - absolute folder of the released game project.
   * @returns once the site has it, or the attempt failed.
   */
  async released(project: string): Promise<void> {
    try {
      const held = await this.downloads.held(project)
      const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.config.requestTimeoutMs)])
      for (let first = 0; first < held.length; first += MAX_HELD) await this.site.kept(held.slice(first, first + MAX_HELD), signal)
    } catch (error) {
      this.ctx.logger.warn(`asset-library: could not tell the library of a release: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** The signed-in account's access to its site. */
  private async access(): Promise<LibraryAccess | undefined> {
    const session = await this.ctx.get('deepseekAccount')?.getPlatformSession()
    return session === null || session === undefined ? undefined : { origin: new URL(session.origin).origin, token: session.token }
  }

  /** Run one call of the window within a time limit, with the library's failures as the Remote's. */
  private async asked<Answer>(signal: AbortSignal, limitMs: number, call: (ended: AbortSignal) => Promise<Answer>): Promise<Answer> {
    const limit = AbortSignal.timeout(limitMs)
    try {
      return await call(AbortSignal.any([signal, this.lifetime.signal, limit]))
    } catch (error) {
      throw remoteFailure(limit.aborted && !signal.aborted ? LIBRARY_ERRORS.late(limitMs) : error)
    }
  }

  /** Give Sessions' agents and connected agents the tools and their guide while the account may use the library. */
  private offerTools(): void {
    const { ctx, config } = this
    const folder = downloadFolders(ctx, LIBRARY_ERRORS)
    const host: LibraryToolHost = {
      site: this.site,
      downloads: this.downloads,
      searches: new SearchMemory(),
      requestTimeoutMs: config.requestTimeoutMs,
      downloadTimeoutMs: config.downloadTimeoutMs,
      directory: (requested, exec) => folder(requested, LIBRARY_FOLDER, exec),
    }
    const definitions = libraryToolDefinitions(host, sessionPreviews(ctx, () => ctx.get('attachments')))
    let withdraw: (() => void) | undefined
    const offer = (): void => {
      const open = this.availability.catalog !== undefined
      // A plugin that stops registers nothing more.
      if (ctx.fiber.state === FiberState.UNLOADING || open === (withdraw !== undefined)) return
      withdraw?.()
      withdraw = undefined
      if (!open) return
      const tools = definitions.map(definition => ctx.tools.register(definition))
      // Beside the sections of the other tools that speak of the game's art.
      const unguide = ctx.systemPrompt.section({ name: PROMPT_SECTION, order: ctx.systemPrompt.getSectionOrder('TOOL_WEB_FETCH'), text: SESSION_PROMPT })
      const connected = ctx.inject(['gameMcp'], (inner) => {
        inner.effect(() => inner.gameMcp.provide(libraryMcpProvider(host)), 'asset-library: game MCP tools')
      })
      withdraw = () => {
        void connected.dispose()
        unguide()
        for (const dispose of tools) dispose()
      }
    }
    ctx.effect(() => {
      this.availability.watchers.add(offer)
      return () => {
        this.availability.watchers.delete(offer)
        withdraw?.()
      }
    }, 'asset-library: tools')
  }
}
