/** Body and chip title of the Asset Library's tab: its search with the results, or the asset that is open. */
import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { LibraryCatalog } from '@deepseek-ai/dsh-asset-library/types'
import type { ViewerLimits } from '../AssetsTab.tsx'
import type { NS } from '../locales.ts'
import { TAB_KIND } from '../tab-kinds.ts'
import { LibraryGlyph } from './icon.tsx'
import { LibraryAssetView, type LibraryAssetViewProps } from './LibraryAssetView.tsx'
import { LibraryBrowser } from './LibraryBrowser.tsx'
import type { PlayerState } from './player.ts'
import type { LibrarySource, LibraryState } from './source.ts'
import css from './LibraryTab.module.css'

/** Business face of the library's tab body, bound to one Session. */
export interface LibraryTabInjected {
  /** The Session's search and open asset, what plays, and what the library has; null while the account may not use it. */
  readonly hooks: {
    readonly library: HostObservable<LibraryState>
    readonly playing: HostObservable<PlayerState>
    readonly catalog: HostObservable<LibraryCatalog | null>
  }
  /** The Session's library, which the tab's controls act on. */
  readonly source: LibrarySource
  readonly read: LibraryAssetViewProps['read']
  readonly limits: ViewerLimits
}

/** Full props of the library's tab body. */
export type LibraryTabProps =
  & Pick<PropsRuntime<'sidebar.right.pane.tab'>, 'useTabInfo'>
  & InjectFace<LibraryTabInjected>
  & PropsLocale<typeof NS>

/**
 * Render the library's tab of one Session. Showing it searches unless results show whose links still work, and hiding
 * it pauses what plays.
 * @param props - the tab's state, the Session's face, and copy.
 * @returns the tab body.
 */
export function LibraryTab({
  useTabInfo, useLibrary, usePlaying, useCatalog, source, read, limits, t,
}: LibraryTabProps): ReactNode {
  const state = useLibrary(library => library)
  const playing = usePlaying(player => player)
  const catalog = useCatalog(known => known)
  const { visible, actions } = useTabInfo().tab
  const showInAssets = useCallback((path: string): void => { actions.openTab(TAB_KIND, { params: { path } }) }, [actions])
  // Signing in, or the library opening to the account, brings another catalog, after which a failed search may work.
  useEffect(() => { if (visible) source.show() }, [catalog, source, visible])
  useEffect(() => {
    if (!visible) return
    return () => { source.player.pause() }
  }, [source, visible])
  const { opened, added, reported } = state
  const id = opened?.asset.id
  const before = useRef(id)
  const moved = before.current !== id
  // The card that the reader opened stays the one to come back to, however many others of its set were opened since.
  const first = useRef(id)
  const left = moved ? first.current : undefined
  useEffect(() => {
    if (before.current === undefined || id === undefined) first.current = id
    before.current = id
  }, [id])
  return (
    <div className={css.root} data-asset-library>
      {opened === undefined
        ? <LibraryBrowser source={source} state={state} catalog={catalog} player={playing} left={left} t={t} />
        : (
          <LibraryAssetView
            key={opened.asset.id}
            source={source}
            opened={opened}
            added={added}
            reporting={reported[opened.asset.id]}
            catalog={catalog}
            playing={playing}
            read={read}
            onShow={showInAssets}
            limits={limits}
            visible={visible}
            entered={moved}
            t={t}
          />
        )}
    </div>
  )
}

/**
 * Render the tab chip title.
 * @param props - the library's copy.
 * @returns the library's glyph followed by its name.
 */
export function LibraryTabTitle({ t }: PropsLocale<typeof NS>): ReactNode {
  return (
    <>
      <LibraryGlyph />
      <span className={css.chipTitle}>{t('library.title')}</span>
    </>
  )
}
