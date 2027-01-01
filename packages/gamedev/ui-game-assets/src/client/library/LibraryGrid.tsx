/** Cards of assets beside each other, as a search finds them and as an asset's view shows the rest of its set. */
import { useCallback, type ReactNode } from 'react'
import type { LibraryAsset } from '@deepseek-ai/dsh-asset-library/types'
import { LibraryCard } from './LibraryCard.tsx'
import type { Translate } from './names.ts'
import type { PlayerState } from './player.ts'
import type { LibrarySource, LibraryState } from './source.ts'
import css from './LibraryGrid.module.css'

/** Props of {@link LibraryGrid}. */
export interface LibraryGridProps {
  readonly source: LibrarySource
  readonly assets: readonly LibraryAsset[]
  /** What the list holds, for those who do not see it. */
  readonly label: string
  /** Whether other assets are about to take their place, which dims them. */
  readonly stale?: boolean
  /** What plays, which may be none of them. */
  readonly playing: PlayerState
  /** What was added to the project, by asset. */
  readonly added: LibraryState['added']
  readonly t: Translate
}

/** Placeholder cards of a list that has nothing to show yet. */
const GHOSTS = [0, 1, 2, 3, 4, 5, 6, 7, 8]

/**
 * Render the cards. Each opens its asset, and a sound plays from its card.
 * @param props - the assets, what plays, what was added, and copy.
 * @returns the list.
 */
export function LibraryGrid({ source, assets, label, stale = false, playing, added, t }: LibraryGridProps): ReactNode {
  const open = useCallback((asset: LibraryAsset): void => { source.open(asset) }, [source])
  const play = useCallback((asset: LibraryAsset): void => { void source.player.play(asset.id, asset.measures.looping === true) }, [source])
  const pause = useCallback((): void => { source.player.pause() }, [source])
  return (
    <ul className={css.grid} aria-label={label} aria-busy={stale} data-stale={stale ? '' : undefined}>
      {assets.map(asset => (
        <li key={asset.id} className={css.cell}>
          <LibraryCard
            asset={asset}
            playing={playing.id === asset.id ? playing : undefined}
            added={added[asset.id]?.status === 'added'}
            onOpen={open}
            onPlay={play}
            onPause={pause}
            t={t}
          />
        </li>
      ))}
    </ul>
  )
}

/**
 * Render placeholders where the cards will be.
 * @param props - what the reader waits for, for those who do not see it.
 * @returns the placeholders.
 */
export function LibraryGhosts({ label }: { readonly label: string }): ReactNode {
  return <div className={css.grid} role="status" aria-label={label}>{GHOSTS.map(ghost => <span key={ghost} className={css.ghost} />)}</div>
}
