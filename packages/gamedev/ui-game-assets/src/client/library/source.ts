/**
 * One Session's Asset Library outside React: what its search asks for, what was found, the asset that is open, and what
 * was added to the project and reported. A search with words asks twice: the typed words answer at once, and a second or
 * two later the site answers again with words that it added itself, which find assets that are described in other words
 * or in another language. The state lives until the Session's scope ends, so the tab shows it again when it is reopened.
 */
import type {
  LibraryAddition, LibraryAsset, LibraryAssetPage, LibraryKind, LibraryKnownLevel, LibraryQuery, LibraryResults,
} from '@deepseek-ai/dsh-asset-library/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { LibraryPlayer } from './player.ts'

/** Milliseconds that typing rests before the search starts by itself. */
export const TYPING_MS = 400

/** Assets of one page of results. */
export const PAGE_SIZE = 24

/** Age in milliseconds up to which the links of an answer count as working; the library's work for an hour. */
export const LINKS_MS = 50 * 60_000

/** Most opened assets that are kept with their links. */
const MAX_PAGES = 100

/** Why the library did not do what was asked. */
export type LibraryProblem = 'signedOut' | 'closed' | 'limit' | 'gone' | 'notSaved' | 'noProject' | 'tooLarge' | 'unreachable'

/** An answer of the library, or why there is none. */
export type LibraryAnswer<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly problem: LibraryProblem }

/** The library's calls, bound to one Session. A call whose signal aborts may reject. */
export interface LibraryCalls {
  /**
   * Search the library.
   * @param query - what to find.
   * @param signal - cancellation.
   * @returns the results, best first.
   */
  readonly search: (query: LibraryQuery, signal: AbortSignal) => Promise<LibraryAnswer<LibraryResults>>
  /**
   * Open an asset's page.
   * @param id - the asset.
   * @param signal - cancellation.
   * @returns the page, whose links work for an hour.
   */
  readonly open: (id: string, signal: AbortSignal) => Promise<LibraryAnswer<LibraryAssetPage>>
  /**
   * Add an asset to the Session's project.
   * @param id - the asset.
   * @param searchId - the search that showed it, or null.
   * @param signal - cancellation.
   * @returns where its file is.
   */
  readonly add: (id: string, searchId: string | null, signal: AbortSignal) => Promise<LibraryAnswer<LibraryAddition>>
  /**
   * Report what is wrong with an asset.
   * @param id - the asset.
   * @param reason - why, by its id in the catalog.
   * @param note - more about it; may be empty.
   * @param signal - cancellation.
   * @returns once the site has it.
   */
  readonly report: (id: string, reason: string, note: string, signal: AbortSignal) => Promise<LibraryAnswer<void>>
}

/** What the search asks for besides its words; each choice is undefined while everything shows. */
export interface LibraryFilter {
  readonly kind: LibraryKind | undefined
  /** The category, by its name in the catalog. */
  readonly category: string | undefined
  /** The style, in the site's words. */
  readonly style: string | undefined
  /** The theme, in the site's words. */
  readonly theme: string | undefined
  /** The main color, by its name in the catalog. */
  readonly color: string | undefined
  /** How good the AI model was that made the asset. */
  readonly level: LibraryKnownLevel | undefined
  /** Whether assets with a known fault show too. */
  readonly faulty: boolean
}

/** The filter that shows every asset without a known fault. */
export const UNFILTERED: LibraryFilter = {
  kind: undefined, category: undefined, style: undefined, theme: undefined, color: undefined, level: undefined, faulty: false,
}

/** What a search found. */
export interface LibraryFindings {
  /** `searching` until a search has its first answer; until then `assets` holds what the search before it found. */
  readonly status: 'searching' | 'ready' | 'failed'
  readonly assets: readonly LibraryAsset[]
  /** Which search found them, counted from 1; 0 before any did. */
  readonly search: number
  /** How many assets the search has in all. */
  readonly total: number
  /** Whether the site still adds words to the typed ones, which may find more. */
  readonly widening: boolean
  /** Whether there are assets after the shown ones. */
  readonly hasMore: boolean
  /** Where the next page stands. */
  readonly more: 'idle' | 'loading' | 'failed'
  /** Why the search failed. */
  readonly problem?: LibraryProblem
}

/** The asset that is open. */
export interface OpenedAsset {
  readonly asset: LibraryAsset
  /** Its page, once it arrived. */
  readonly page?: LibraryAssetPage
  /** Why its page did not arrive. */
  readonly problem?: LibraryProblem
}

/** Where adding an asset to the project stands. */
export type LibraryAdding =
  | { readonly status: 'adding' }
  | { readonly status: 'added'; readonly path: string; readonly inPlace: boolean }
  | { readonly status: 'failed'; readonly problem: LibraryProblem }

/** Where the report of an asset stands; `limit` once the account may report no more today. */
export type LibraryReporting = 'sending' | 'sent' | 'failed' | 'limit'

/** Everything the tab shows of a Session, except what plays. */
export interface LibraryState {
  /** What the search field says. */
  readonly text: string
  readonly filter: LibraryFilter
  /** What was found; undefined before the tab was first on screen. */
  readonly found: LibraryFindings | undefined
  readonly opened: OpenedAsset | undefined
  /** What was added to the project, by asset. */
  readonly added: Readonly<Record<string, LibraryAdding>>
  /** What was reported, by asset. */
  readonly reported: Readonly<Record<string, LibraryReporting>>
}

/** One search and how far its pages are. */
interface Search {
  /** Its number, counted from 1. */
  readonly number: number
  readonly query: Omit<LibraryQuery, 'offset'>
  readonly ended: AbortController
  readonly since: number
  /** The words that search along with the typed ones, once they are known. */
  words: readonly string[] | undefined
  /** The search as the site knows it, which a download of one of its results names. */
  searchId: string | undefined
  pages: number
}

/** Nothing found yet. */
const NOTHING: LibraryFindings = { status: 'searching', assets: [], search: 0, total: 0, widening: false, hasMore: false, more: 'idle' }

/**
 * What a filter asks for, as a search puts it.
 * @param filter - the filter.
 * @returns the query's part, without what is undefined.
 */
function limitsOf({ kind, category, style, theme, color, level, faulty }: LibraryFilter): Omit<LibraryQuery, 'text' | 'limit' | 'offset'> {
  return {
    kinds: kind === undefined ? [] : [kind],
    ...category === undefined ? {} : { category },
    ...style === undefined ? {} : { style },
    ...theme === undefined ? {} : { theme },
    ...color === undefined ? {} : { color },
    ...level === undefined ? {} : { level },
    shelf: faulty ? 'rough' : 'good',
  }
}

/**
 * The words of the search field, without the spaces that say nothing.
 * @param text - what the field says.
 * @returns the words, with one space between two.
 */
function wordsOf(text: string): string {
  return text.trim().replaceAll(/\s+/gu, ' ')
}

/** One Session's Asset Library. */
export class LibrarySource {
  /** What the tab shows: the search field, the filters, the results, the open asset, and what was added and reported. */
  readonly state: SnapshotStore<LibraryState> = createSnapshotStore<LibraryState>({
    text: '', filter: UNFILTERED, found: undefined, opened: undefined, added: {}, reported: {},
  })

  /** What plays of the library's sounds and music. */
  readonly player: LibraryPlayer
  /** How far down the results are scrolled, in pixels, for the next time they show. */
  scrolled = 0
  private readonly lifetime = new AbortController()
  private readonly pages = new Map<string, { readonly page: LibraryAssetPage; readonly since: number }>()
  private typing: ReturnType<typeof setTimeout> | undefined
  private search: Search | undefined
  /** The last text that the site added words to, with those words. */
  private widened: { readonly text: string; readonly words: readonly string[] } | undefined

  /**
   * @param calls - the library's calls, bound to the Session.
   * @param now - the clock, in milliseconds since the epoch.
   * @param warn - receives the error of a call that threw instead of answering.
   */
  constructor(private readonly calls: LibraryCalls, private readonly now: () => number, private readonly warn: (error: unknown) => void) {
    this.player = new LibraryPlayer(async (id) => {
      const answer = await this.pageOf(id)
      return answer?.ok === true ? answer.value.file.url : undefined
    })
  }

  /** The tab came on screen: search unless results show whose links still work, and load an open asset again likewise. */
  show(): void {
    const { found, opened } = this.state.getSnapshot()
    const { search } = this
    if (search === undefined || found?.status === 'failed' || (found?.status === 'ready' && this.now() - search.since > LINKS_MS)) void this.find()
    const shows = opened?.page !== undefined && this.kept(opened.asset.id) !== undefined
    const loads = opened?.page === undefined && opened?.problem === undefined
    if (opened !== undefined && !shows && !loads) void this.load(opened.asset)
  }

  /**
   * Take what the search field says, and search for it once typing rests.
   * @param text - what the field says.
   * @param composing - whether an input method still composes it; nothing is searched for until it is done.
   */
  setText(text: string, composing = false): void {
    this.update({ text })
    clearTimeout(this.typing)
    if (!composing) this.typing = setTimeout(() => { this.submit() }, TYPING_MS)
  }

  /** Search for what the field says at once, unless that is what shows. */
  submit(): void {
    clearTimeout(this.typing)
    const { text, found } = this.state.getSnapshot()
    if (found?.status !== 'failed' && this.search?.query.text === wordsOf(text)) return
    void this.find()
  }

  /**
   * Change what the search asks for besides its words, and search again.
   * @param filter - the filter.
   */
  setFilter(filter: LibraryFilter): void {
    this.update({ filter })
    void this.find()
  }

  /** Search again, as after a failure. */
  retry(): void {
    void this.find()
  }

  /** Load the next page of the results. */
  async more(): Promise<void> {
    const { search } = this
    const { found } = this.state.getSnapshot()
    if (search === undefined || found?.status !== 'ready' || !found.hasMore || found.widening || found.more === 'loading') return
    this.findings({ more: 'loading' })
    const { query, words } = search
    const answer = await this.ask(search.ended.signal, signal =>
      this.calls.search({ ...query, ...words === undefined ? {} : { words }, offset: search.pages * PAGE_SIZE }, signal))
    if (answer === undefined) return
    if (!answer.ok) {
      this.findings({ more: 'failed' })
      return
    }
    search.pages += 1
    const { assets, total } = answer.value
    const known = new Set(found.assets.map(asset => asset.id))
    this.findings({
      assets: [...found.assets, ...assets.filter(asset => !known.has(asset.id))],
      total,
      hasMore: assets.length > 0 && search.pages * PAGE_SIZE < total,
      more: 'idle',
    })
  }

  /**
   * Open an asset, or load the open one again. Its own sound plays on; another one's stops.
   * @param asset - the asset, as the results list it.
   */
  open(asset: LibraryAsset): void {
    if (this.player.state.getSnapshot().id !== asset.id) this.player.pause()
    void this.load(asset)
  }

  /** Go back from the open asset to the results, and silence it. */
  leave(): void {
    this.player.pause()
    this.update({ opened: undefined })
  }

  /**
   * Add an asset to the project, unless it is on its way.
   * @param id - the asset.
   */
  async add(id: string): Promise<void> {
    if (this.state.getSnapshot().added[id]?.status === 'adding') return
    const note = (adding: LibraryAdding): void => { this.update({ added: { ...this.state.getSnapshot().added, [id]: adding } }) }
    note({ status: 'adding' })
    const answer = await this.ask(this.lifetime.signal, signal => this.calls.add(id, this.search?.searchId ?? null, signal))
    if (answer === undefined) return
    note(answer.ok ? { status: 'added', ...answer.value } : { status: 'failed', problem: answer.problem })
  }

  /**
   * Report what is wrong with an asset, unless a report of it is on its way.
   * @param id - the asset.
   * @param reason - why, by its id in the catalog.
   * @param text - more about it; may be empty.
   */
  async report(id: string, reason: string, text: string): Promise<void> {
    if (this.state.getSnapshot().reported[id] === 'sending') return
    const note = (reporting: LibraryReporting): void => {
      this.update({ reported: { ...this.state.getSnapshot().reported, [id]: reporting } })
    }
    note('sending')
    const answer = await this.ask(this.lifetime.signal, signal => this.calls.report(id, reason, text, signal))
    if (answer === undefined) return
    if (answer.ok) note('sent')
    else note(answer.problem === 'limit' ? 'limit' : 'failed')
  }

  /** End every call and silence what plays; nothing changes the state afterwards. */
  close(): void {
    clearTimeout(this.typing)
    this.lifetime.abort()
    this.player.close()
  }

  private update(part: Partial<LibraryState>): void {
    this.state.set({ ...this.state.getSnapshot(), ...part })
  }

  private findings(part: Partial<LibraryFindings>): void {
    this.update({ found: { ...this.state.getSnapshot().found ?? NOTHING, ...part } })
  }

  /** Search for what the field and the filter say now, in place of any search under way. */
  private async find(): Promise<void> {
    clearTimeout(this.typing)
    this.search?.ended.abort()
    const { text: said, filter, found } = this.state.getSnapshot()
    const text = wordsOf(said)
    const query: Search['query'] = { text, ...limitsOf(filter), limit: PAGE_SIZE }
    // What the site added to the same words before searches along at once, so only new words are widened.
    const words = this.widened?.text === text ? this.widened.words : undefined
    const search: Search = {
      number: (this.search?.number ?? 0) + 1, query, ended: new AbortController(), since: this.now(), words, searchId: undefined, pages: 0,
    }
    this.search = search
    this.scrolled = 0
    const { signal } = search.ended
    this.update({ found: { ...NOTHING, assets: found?.assets ?? [], search: found?.search ?? 0, total: found?.total ?? 0 } })
    const typed = await this.ask(signal, ended =>
      this.calls.search({ ...query, ...words === undefined ? {} : { words }, offset: 0 }, ended))
    if (typed === undefined) return
    if (!typed.ok) {
      this.update({ found: { ...NOTHING, status: 'failed', problem: typed.problem } })
      return
    }
    const { searchId } = typed.value
    const widening = text !== '' && words === undefined && searchId !== undefined
    this.take(search, typed.value, widening)
    if (!widening) return
    const wider = await this.ask(signal, ended => this.calls.search({ ...query, addWords: true, searchId, offset: 0 }, ended))
    if (wider === undefined) return
    if (!wider.ok) {
      // The results of the typed words stay.
      this.findings({ widening: false })
      return
    }
    search.words = wider.value.words
    this.widened = { text, words: wider.value.words }
    this.take(search, wider.value, false)
  }

  /** Show the first page of a search. */
  private take(search: Search, { assets, total, searchId }: LibraryResults, widening: boolean): void {
    search.pages = 1
    search.searchId = searchId ?? search.searchId
    this.update({ found: { status: 'ready', assets, search: search.number, total, widening, hasMore: PAGE_SIZE < total, more: 'idle' } })
  }

  /** Show an asset, with its page as soon as it is there. */
  private async load(asset: LibraryAsset): Promise<void> {
    this.update({ opened: { asset } })
    const answer = await this.pageOf(asset.id)
    if (answer === undefined || this.state.getSnapshot().opened?.asset.id !== asset.id) return
    this.update({ opened: answer.ok ? { asset: answer.value, page: answer.value } : { asset, problem: answer.problem } })
  }

  /** An asset's page whose links still work, if it was opened before. */
  private kept(id: string): LibraryAssetPage | undefined {
    const kept = this.pages.get(id)
    return kept !== undefined && this.now() - kept.since <= LINKS_MS ? kept.page : undefined
  }

  /** An asset's page with links that work; undefined once the state closed. */
  private async pageOf(id: string): Promise<LibraryAnswer<LibraryAssetPage> | undefined> {
    const kept = this.kept(id)
    if (kept !== undefined) return { ok: true, value: kept }
    const answer = await this.ask(this.lifetime.signal, signal => this.calls.open(id, signal))
    if (answer?.ok !== true) return answer
    this.pages.delete(id)
    this.pages.set(id, { page: answer.value, since: this.now() })
    const [oldest] = this.pages.keys()
    if (this.pages.size > MAX_PAGES && oldest !== undefined) this.pages.delete(oldest)
    return answer
  }

  /** Make one call; undefined once its signal aborted or the state closed, when nothing waits for its answer any more. */
  private async ask<Value>(
    signal: AbortSignal, call: (ended: AbortSignal) => Promise<LibraryAnswer<Value>>,
  ): Promise<LibraryAnswer<Value> | undefined> {
    const ended = AbortSignal.any([signal, this.lifetime.signal])
    try {
      const answer = await call(ended)
      return ended.aborted ? undefined : answer
    } catch (error) {
      if (ended.aborted) return undefined
      this.warn(error)
      return { ok: false, problem: 'unreachable' }
    }
  }
}
