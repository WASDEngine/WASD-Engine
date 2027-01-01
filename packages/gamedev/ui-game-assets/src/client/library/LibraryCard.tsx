/**
 * One asset among the results: its small picture, that of a sound with a play button over it, its title, and its
 * category. The whole card opens the asset.
 */
import type { ReactNode } from 'react'
import { IconCheckOutlineRegular, IconWarningOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LibraryAsset } from '@deepseek-ai/dsh-asset-library/types'
import { clockText, TENTHS_BELOW } from './clock.ts'
import { LibraryCredit } from './LibraryCredit.tsx'
import { LibraryPicture } from './LibraryPicture.tsx'
import { faultText, nameOf, type Translate } from './names.ts'
import type { PlayerState } from './player.ts'
import { PlayGlyph } from './PlayGlyph.tsx'
import css from './LibraryCard.module.css'

/** Props of {@link LibraryCard}. */
export interface LibraryCardProps {
  readonly asset: LibraryAsset
  /** What plays, when it is this asset. */
  readonly playing: PlayerState | undefined
  /** Whether the asset was added to the project here. */
  readonly added: boolean
  readonly onOpen: (asset: LibraryAsset) => void
  readonly onPlay: (asset: LibraryAsset) => void
  readonly onPause: () => void
  readonly t: Translate
}

/** The play button of a sound, over its card, with how far it played. */
function PlayButton({ asset, playing, onPlay, onPause, t }: Pick<LibraryCardProps, 'asset' | 'playing' | 'onPlay' | 'onPause' | 't'>): ReactNode {
  const runs = playing?.status === 'playing' || playing?.status === 'loading'
  const length = playing === undefined || playing.length === 0 ? asset.measures.seconds : playing.length
  return (
    <span className={css.sound}>
      <button
        type="button"
        className={css.play}
        aria-label={t(runs ? 'library.pause' : 'library.play', { name: asset.title })}
        aria-busy={playing?.status === 'loading'}
        onClick={() => { if (runs) onPause(); else onPlay(asset) }}
      >
        <PlayGlyph status={playing?.status} size={22} />
      </button>
      {playing !== undefined && length !== undefined && length > 0 && (
        <span className={css.track} aria-hidden="true">
          <span className={css.played} style={{ inlineSize: `${String(Math.min(100, playing.position / length * 100))}%` }} />
        </span>
      )}
    </span>
  )
}

/** The line under the title: the category, after the length of what is heard, or that it could not be played. */
function aboutLine(asset: LibraryAsset, heard: boolean, playing: PlayerState | undefined, t: Translate): string {
  if (playing?.status === 'failed') return t('library.notPlayed')
  const category = nameOf('category', asset.category, t)
  const { seconds } = asset.measures
  return heard && seconds !== undefined ? `${clockText(seconds, seconds < TENTHS_BELOW)} · ${category}` : category
}

/**
 * Render an asset's card.
 * @param props - the asset, what plays of it, whether it was added, and what its buttons do.
 * @returns the card.
 */
export function LibraryCard({ asset, playing, added, onOpen, onPlay, onPause, t }: LibraryCardProps): ReactNode {
  const heard = asset.kind === 'sound_effect' || asset.kind === 'music'
  const faults = asset.faults.map(fault => faultText(fault, t)).join(', ')
  return (
    <div className={css.card}>
      <button type="button" className={css.face} data-library-asset={asset.id} title={asset.title} onClick={() => { onOpen(asset) }}>
        <span className={css.tile}><LibraryPicture asset={asset} /></span>
        <span className={css.name}>{asset.title}</span>
        <span className={css.about}>{aboutLine(asset, heard, playing, t)}</span>
      </button>
      {heard && <PlayButton asset={asset} playing={playing} onPlay={onPlay} onPause={onPause} t={t} />}
      <span className={css.marks}>
        {faults !== '' && <span className={css.fault} role="img" aria-label={faults} title={faults}><IconWarningOutlineRegular size={14} /></span>}
        {added && (
          <span className={css.added} role="img" aria-label={t('library.inProject')} title={t('library.inProject')}>
            <IconCheckOutlineRegular size={14} />
          </span>
        )}
      </span>
      {asset.credit !== undefined && <LibraryCredit credit={asset.credit} className={css.credit} t={t} />}
    </div>
  )
}
