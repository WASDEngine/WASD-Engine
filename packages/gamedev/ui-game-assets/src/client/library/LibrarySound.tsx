/** The player in the view of a sound or a piece of music: its picture with the play button, and the place in it below. */
import type { KeyboardEvent, ReactNode } from 'react'
import type { LibraryAsset } from '@deepseek-ai/dsh-asset-library/types'
import { clockText, TENTHS_BELOW } from './clock.ts'
import { LibraryPicture } from './LibraryPicture.tsx'
import type { Translate } from './names.ts'
import type { LibraryPlayer, PlayerState } from './player.ts'
import { PlayGlyph } from './PlayGlyph.tsx'
import css from './LibrarySound.module.css'

/** Props of {@link LibrarySound}. */
export interface LibrarySoundProps {
  readonly asset: LibraryAsset
  readonly player: LibraryPlayer
  /** What plays, which may be another asset. */
  readonly playing: PlayerState
  readonly t: Translate
}

/**
 * Render the player.
 * @param props - the asset, the player, what plays, and copy.
 * @returns the controls.
 */
export function LibrarySound({ asset, player, playing, t }: LibrarySoundProps): ReactNode {
  const mine = playing.id === asset.id ? playing : undefined
  const runs = mine?.status === 'playing' || mine?.status === 'loading'
  const looping = asset.measures.looping === true
  const length = mine === undefined || mine.length === 0 ? asset.measures.seconds ?? 0 : mine.length
  const position = Math.min(mine?.position ?? 0, length)
  const tenths = length < TENTHS_BELOW
  const clock = t('library.clock', { position: clockText(position, tenths), length: clockText(length, tenths) })
  // The arrow keys go as far as in the Audio tab. The field's own step would be too short to hear: it is the pointer's.
  const onKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    const step = Math.max(0.1, length / 50)
    const moves: Readonly<Record<string, number>> = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step }
    const by = moves[event.key]
    if (by === undefined) return
    event.preventDefault()
    player.seek(Math.min(length, Math.max(0, position + by)))
  }
  return (
    <div className={css.root}>
      <div className={css.cover}>
        <LibraryPicture asset={asset} />
        <button
          type="button"
          className={css.play}
          aria-label={t(runs ? 'library.pause' : 'library.play', { name: asset.title })}
          aria-busy={mine?.status === 'loading'}
          onClick={() => { if (runs) player.pause(); else void player.play(asset.id, looping) }}
        >
          <PlayGlyph status={mine?.status} size={32} />
        </button>
      </div>
      <div className={css.line}>
        <input
          type="range"
          className={css.place}
          min={0}
          max={length}
          step={0.01}
          value={position}
          disabled={mine === undefined || mine.status === 'loading' || length === 0}
          aria-label={t('library.position', { name: asset.title })}
          aria-valuetext={clock}
          onKeyDown={onKey}
          onChange={(event) => { player.seek(Number(event.target.value)) }}
        />
        <span className={css.clock}>{clock}</span>
      </div>
      {mine?.status === 'failed' && <p className={css.failed} role="alert">{t('library.notPlayed')}</p>}
    </div>
  )
}
