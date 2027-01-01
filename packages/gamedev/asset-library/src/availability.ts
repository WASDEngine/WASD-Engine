/**
 * Whether the signed-in account may use the Asset Library, which decides whether the plugin offers its tools and the
 * window its library: asked of the site at the start, at each change of the account, after an answer that refuses the
 * account, and again every while, since the library opens to more accounts without an update of the app.
 * @module @deepseek-ai/dsh-asset-library/src/availability
 */
import { setTimeout as delay } from 'node:timers/promises'
import type { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import { AssetLibraryError } from './errors.ts'
import type { LibrarySite } from './site.ts'
import type { LibraryCatalog } from './types.ts'

/** How often the site is asked. */
export interface AvailabilityOptions {
  /** Milliseconds from an answer to the next question. */
  readonly refreshMs: number
  /** Milliseconds from a question without an answer to the next one. */
  readonly retryMs: number
  /** Receives the first of a run of failures, which end with the next answer. */
  readonly report: (error: Error) => void
}

/** What the site last said of the signed-in account. */
export class LibraryAvailability {
  /** The filters and reports of the library while it is open to the account; undefined while it is not. */
  private open: LibraryCatalog | undefined
  /** Receives each change. */
  readonly watchers = new Set<() => void>()
  /** Ends the wait for the next question, or the question that is under way. */
  private round = new AbortController()

  /**
   * @param site - the site.
   * @param options - how often it is asked.
   */
  constructor(private readonly site: Pick<LibrarySite, 'catalog'>, private readonly options: AvailabilityOptions) {}

  /** The library's filters and reports while it is open to the account; undefined while it is not. */
  get catalog(): LibraryCatalog | undefined {
    return this.open
  }

  /** Ask the site now. */
  ask(): void {
    this.round.abort()
  }

  /**
   * Keep asking for the account's sake until `signal` aborts, after which the library counts as closed.
   * @param account - the account plugin.
   * @param signal - the end.
   * @returns once both the questions and the watch of the account ended.
   */
  async follow(account: DeepSeekAccount, signal: AbortSignal): Promise<void> {
    await Promise.all([this.watchAccount(account, signal), this.keepAsking(signal)])
    this.set(undefined)
  }

  /** Ask at each change of who is signed in, and of the site they belong to. */
  private async watchAccount(account: DeepSeekAccount, signal: AbortSignal): Promise<void> {
    let followed: string | undefined
    try {
      for await (const _update of account.watch(signal, true)) {
        const session = await account.getPlatformSession()
        const current = JSON.stringify(session === null ? null : [session.origin, session.userId])
        if (followed !== undefined && current !== followed) this.ask()
        followed = current
      }
    } catch (error) {
      if (!signal.aborted) this.options.report(error as Error)
    }
  }

  private async keepAsking(signal: AbortSignal): Promise<void> {
    let failing = false
    while (!signal.aborted) {
      this.round = new AbortController()
      const ended = AbortSignal.any([signal, this.round.signal])
      try {
        const catalog = await this.site.catalog(ended)
        if (ended.aborted) continue
        failing = false
        this.set(catalog)
      } catch (error) {
        if (ended.aborted) continue
        // A site that cannot be reached for a while changes nothing of what the account may do; a refused sign-in does.
        if (error instanceof AssetLibraryError && error.code === 'LIBRARY_ACCOUNT') this.set(undefined)
        if (!failing) this.options.report(error as Error)
        failing = true
      }
      // Only `ended` cuts the wait short, for the next question or for the end.
      await delay(failing ? this.options.retryMs : this.options.refreshMs, undefined, { signal: ended }).catch(() => undefined)
    }
  }

  private set(catalog: LibraryCatalog | undefined): void {
    if (JSON.stringify(catalog) === JSON.stringify(this.open)) return
    this.open = catalog
    for (const watcher of [...this.watchers]) watcher()
  }
}
