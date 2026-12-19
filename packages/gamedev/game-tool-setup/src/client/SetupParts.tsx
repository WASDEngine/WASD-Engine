/** What every place that shows the set-up draws alike: the bar, its ring for a place too narrow for one, and Try again. */
import type { InjectFace, HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SetupSnapshot } from './progress.ts'
import type { Translate } from './texts.ts'
import css from './SetupParts.module.css'

/** What the plugin hands to each place that shows the set-up. */
export interface SetupInjected {
  /** The followed set-up. */
  readonly hooks: { readonly setup: HostObservable<SetupSnapshot> }
  /** Try every tool again that could not be installed; the set-up shows how it goes. */
  readonly retry: () => void
}

/** The injected props as the components receive them. */
export type SetupFace = InjectFace<SetupInjected>

/** Width of the ring in pixels. */
const RING_WIDTH = 2

/** Share of the ring that turns while no percentage is known. */
const TURNING_PERCENT = 25

/** Props of {@link SetupBar}. */
export interface SetupBarProps {
  /** How far it is filled; undefined while nothing is known, which a moving piece shows. */
  readonly percent: number | undefined
  /** What it measures, for a place whose words assistive technology does not tie to it; otherwise it is decorative. */
  readonly label?: string
}

/**
 * The bar of a download.
 * @param props - how far it is filled, and what it measures.
 * @returns the bar, as wide as its parent.
 */
export function SetupBar({ percent, label }: SetupBarProps) {
  const meaning = label === undefined
    ? { 'aria-hidden': true } as const
    : { role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent } as const
  return (
    <span className={css.bar} data-moving={percent === undefined ? '' : undefined} {...meaning}>
      <span style={percent === undefined ? undefined : { width: `${percent}%` }} />
    </span>
  )
}

/**
 * The bar bent into a ring, which fills clockwise from the top.
 * @param props - its edge in pixels, and how far it is filled; undefined while nothing is known, which a turning piece shows.
 * @returns the decorative ring.
 */
export function SetupRing({ size, percent }: { readonly size: number; readonly percent: number | undefined }) {
  const center = size / 2
  const radius = center - RING_WIDTH / 2
  return (
    <svg className={css.ring} data-moving={percent === undefined ? '' : undefined} width={size} height={size}
      viewBox={`0 0 ${size} ${size}`} strokeWidth={RING_WIDTH} aria-hidden="true">
      <circle className={css.track} cx={center} cy={center} r={radius} />
      {percent !== 0 && <circle className={css.arc} cx={center} cy={center} r={radius} pathLength={100}
        strokeDasharray={`${percent ?? TURNING_PERCENT} 100`} transform={`rotate(-90 ${center} ${center})`} />}
    </svg>
  )
}

/**
 * The action under or beside what could not be installed.
 * @param props - the action, and localized copy.
 * @returns the button, which looks like a link.
 */
export function SetupRetry({ retry, t }: { readonly retry: () => void; readonly t: Translate }) {
  return <button type="button" className={css.retry} onClick={retry}>{t('action.retry')}</button>
}
