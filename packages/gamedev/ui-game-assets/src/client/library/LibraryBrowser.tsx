/**
 * The library's search: a field, the filters, and the cards of what was found. The results of the search before stay,
 * dimmed, until a new one has its first answer.
 */
import clsx from 'clsx'
import {
  useCallback, useEffect, useLayoutEffect, useRef, type ChangeEvent, type CompositionEvent, type KeyboardEvent, type ReactNode,
} from 'react'
import {
  Button, IconCloseFillRegular, IconSearchOutlineRegular, Input, StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LibraryCatalog } from '@deepseek-ai/dsh-asset-library/types'
import { LibraryGlyph } from './icon.tsx'
import { LibraryFilters } from './LibraryFilters.tsx'
import { LibraryGhosts, LibraryGrid } from './LibraryGrid.tsx'
import { LibraryProblem } from './LibraryProblem.tsx'
import type { Translate } from './names.ts'
import type { PlayerState } from './player.ts'
import type { LibraryFindings, LibrarySource, LibraryState } from './source.ts'
import css from './LibraryBrowser.module.css'

/** Props of {@link LibraryBrowser}. */
export interface LibraryBrowserProps {
  readonly source: LibrarySource
  readonly state: LibraryState
  /** What the library has; null while the account may not use it. */
  readonly catalog: LibraryCatalog | null
  readonly player: PlayerState
  /** The asset whose view was just left, whose card takes the focus back. */
  readonly left: string | undefined
  readonly t: Translate
}

/** The end of the results: the button for more, or why there are no more yet. */
function More({ found, onMore, t }: { readonly found: LibraryFindings; readonly onMore: () => void; readonly t: Translate }): ReactNode {
  if (!found.hasMore || found.widening) return null
  return (
    <div className={css.more}>
      {found.more === 'failed' && <p className={css.moreFailed} role="alert">{t('library.moreFailed')}</p>}
      <Button size="sm" variant="outline" disabled={found.more === 'loading'} aria-busy={found.more === 'loading'} onClick={onMore}>
        {found.more === 'failed' ? t('action.retry') : t('library.more')}
      </Button>
    </div>
  )
}

/** What was found, or what stands in its place. */
function Results({ source, state, player, t }: Pick<LibraryBrowserProps, 'source' | 'state' | 'player' | 't'>): ReactNode {
  const { found, added } = state
  const retry = useCallback((): void => { source.retry() }, [source])
  const more = useCallback((): void => { void source.more() }, [source])
  if (found?.status === 'failed') return <LibraryProblem problem={found.problem ?? 'unreachable'} onRetry={retry} t={t} />
  if (found === undefined || (found.status === 'searching' && found.assets.length === 0)) return <LibraryGhosts label={t('library.searching')} />
  if (found.assets.length === 0) {
    return found.widening
      ? <div className={css.centered} role="status"><StateDot state="ongoing" /><p className={css.message}>{t('library.widening')}</p></div>
      : (
        <div className={css.centered} role="status">
          <LibraryGlyph size={28} className={css.emptyGlyph} />
          <p className={css.title}>{t('library.none.title')}</p>
          <p className={css.message}>{t('library.none.description')}</p>
        </div>
      )
  }
  const searching = found.status === 'searching'
  return (
    <>
      <LibraryGrid source={source} assets={found.assets} label={t('library.results')} stale={searching} playing={player} added={added} t={t} />
      {!searching && <More found={found} onMore={more} t={t} />}
    </>
  )
}

/**
 * Render the library's search. It keeps how far down its results are scrolled, and gives the focus back to the card
 * whose asset was open.
 * @param props - the library's state, what plays, and copy.
 * @returns the search and its results.
 */
export function LibraryBrowser({ source, state, catalog, player, left, t }: LibraryBrowserProps): ReactNode {
  const { text, found } = state
  const field = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const busy = found?.status === 'searching' || found?.widening === true
  useLayoutEffect(() => {
    if (results.current !== null) results.current.scrollTop = source.scrolled
  }, [source])
  const returning = useRef(left)
  useEffect(() => {
    const cards = results.current?.querySelectorAll<HTMLElement>('[data-library-asset]') ?? []
    const card = Array.from(cards).find(({ dataset }) => dataset['libraryAsset'] === returning.current)
    returning.current = undefined
    card?.focus({ preventScroll: true })
  }, [])
  // The results of another search start at their top.
  const search = found?.search
  const shown = useRef(search)
  useLayoutEffect(() => {
    if (shown.current === search) return
    shown.current = search
    if (results.current !== null) results.current.scrollTop = 0
  }, [search])
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    source.setText(event.target.value, event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing)
  }, [source])
  const compose = useCallback((event: CompositionEvent<HTMLInputElement>): void => { source.setText(event.currentTarget.value) }, [source])
  const press = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) source.submit()
  }, [source])
  return (
    <>
      <div className={css.head} role="search">
        <div className={css.searchRow}>
          <Input
            ref={field}
            className={clsx(css.search, text !== '' && css.searchWithText)}
            icon={busy ? <StateDot state="ongoing" /> : <IconSearchOutlineRegular size={14} />}
            type="text"
            aria-label={t('library.search')}
            placeholder={t('library.search')}
            spellCheck={false}
            autoComplete="off"
            maxLength={200}
            value={text}
            onChange={change}
            onCompositionEnd={compose}
            onKeyDown={press}
          />
          {text !== '' && (
            <button type="button" className={css.clear} aria-label={t('picker.clear')} onClick={() => {
              source.setText('')
              source.submit()
              field.current?.focus()
            }}>
              <IconCloseFillRegular size={14} />
            </button>
          )}
        </div>
        <LibraryFilters source={source} filter={state.filter} catalog={catalog} t={t} />
      </div>
      <div ref={results} className={css.results} onScroll={(event) => { source.scrolled = event.currentTarget.scrollTop }}>
        <Results source={source} state={state} player={player} t={t} />
      </div>
    </>
  )
}
