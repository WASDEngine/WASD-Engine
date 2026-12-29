/**
 * The refer friends banner over the games of a user who builds with another agent, while the account has a referral
 * link: the link with its copy button, how it earns free credits in three steps, and beside them the user's camp at
 * night, where a friend's figure stands in its place once it joined, and faded while it is on the way. The banner says
 * how many friends there are and never who, and that they earn free credits and never how much. The website's account
 * page has the same banner, so the drawings (`assets/refer`) and the places are the website's: change both together.
 * Only the camp's fire and stars differ, which rest here after about ten seconds: the games stay open for hours, and a
 * drawing that moves for ever keeps the processor busy.
 */
import { useId, type ReactNode } from 'react'
import { IconCheckOutlineMedium, IconCopyOutlineMedium, useClipboardCopy } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AccountReferral } from '@deepseek-ai/dsh-client-ui-settings-account/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import camp from './assets/refer/camp.svg'
import friend1 from './assets/refer/friend-1.svg'
import friend2 from './assets/refer/friend-2.svg'
import friend3 from './assets/refer/friend-3.svg'
import friend4 from './assets/refer/friend-4.svg'
import friend5 from './assets/refer/friend-5.svg'
import freePlace from './assets/refer/place.svg'
import type { NS } from './locales.ts'
import css from './ReferFriends.module.css'

type Translate = PropsLocale<typeof NS>['t']

/** What stands in a place of the camp: a friend who joined, one on the way, or nobody. */
export type CampPlace = 'joined' | 'coming' | 'free'

/**
 * The camp's places, the first to fill first: the figure of the friend there, and the middle of the place's ring, in
 * percent of the camp's width and height.
 */
const PLACES = [
  { figure: friend1, left: 62.89, top: 69.45 },
  { figure: friend2, left: 28.76, top: 57.79 },
  { figure: friend3, left: 71.24, top: 57.79 },
  { figure: friend4, left: 42.74, top: 43.62 },
  { figure: friend5, left: 57.26, top: 43.62 },
] as const

/**
 * What stands in each of the camp's places: the friends who joined, then those on the way, then nobody.
 * @param referral - the account's referral link with its counts.
 * @returns one state for each place, the first to fill first.
 */
export function campPlaces({ joined, onTheWay = 0 }: AccountReferral): readonly CampPlace[] {
  return PLACES.map((_, index) => {
    if (index < joined) return 'joined'
    return index < joined + onTheWay ? 'coming' : 'free'
  })
}

/**
 * The line under the camp, which counts what its figures show. The copy has no plural forms, so one friend and more than
 * one have a message each.
 * @param referral - the account's referral link with its counts.
 * @param t - copy.
 * @returns the friends who joined and those on the way, or, without any, that there is room for them.
 */
export function campCaption({ joined, onTheWay = 0 }: AccountReferral, t: Translate): string {
  const count = (value: number): string => new Intl.NumberFormat(document.documentElement.lang || undefined).format(value)
  if (joined === 0 && onTheWay === 0) return t('refer.room')
  if (joined === 0) return onTheWay === 1 ? t('refer.comingOne') : t('refer.comingMany', { count: count(onTheWay) })
  const came = joined === 1 ? t('refer.joinedOne') : t('refer.joinedMany', { count: count(joined) })
  return onTheWay === 0 ? came : t('refer.joinedAndComing', { joined: came, count: count(onTheWay) })
}

/** The outline of a step's icon, in the 24px box of its strokes. */
const STEP_ICONS = {
  /** A paper plane. */
  share: <path d="M21 3 3 10.2l7.2 3.6L13.8 21 21 3Zm-10.8 10.8L21 3" />,
  /** A screen with a check mark. */
  join: <path d="M4.5 4h15A1.5 1.5 0 0 1 21 5.5v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 15.5v-10A1.5 1.5 0 0 1 4.5 4ZM8 21h8M12 17v4M9 10.4l2.1 2.1L15 8.6" />,
  /** A cut gem. */
  earn: <path d="M6.5 4h11L21.5 9.5 12 20.5 2.5 9.5 6.5 4ZM2.5 9.5h19M12 20.5 8.2 9.5 10.4 4M12 20.5l3.8-11L13.6 4" />,
} as const satisfies Readonly<Record<string, ReactNode>>

/** A step of how the link earns free credits: its icon, what happens, and what to know about it. */
function Step({ icon, name, note }: { readonly icon: keyof typeof STEP_ICONS; readonly name: string; readonly note: string }) {
  return <li className={css.step}>
    <span className={css.stepIcon} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        {STEP_ICONS[icon]}
      </svg>
    </span>
    <p><strong>{name}</strong> {note}</p>
  </li>
}

/**
 * Render the banner.
 * @param props.referral - the account's referral link, with how many friends joined through it and are on the way.
 * @param props.t - copy.
 * @returns the banner.
 */
export function ReferFriends({ referral, t }: { readonly referral: AccountReferral; readonly t: Translate }) {
  const { copied, onCopy } = useClipboardCopy(referral.url)
  const titleId = useId()
  const places = campPlaces(referral)
  return <div className={css.frame}>
    <section className={css.banner} aria-labelledby={titleId}>
      <div className={css.head}>
        <h2 id={titleId} className={css.title}>{t('refer.title')}</h2>
        <p className={css.lead}>{t('refer.lead')}</p>
      </div>
      <div className={css.link}>
        <code className={css.linkText}>{referral.url}</code>
        <button type="button" className={css.copy} data-copied={copied ? '' : undefined} onClick={onCopy}>
          {copied ? <IconCheckOutlineMedium size={16} /> : <IconCopyOutlineMedium size={16} />}
          <span className={css.copyLabels}>
            <span aria-hidden={copied}>{t('refer.copy')}</span>
            <span aria-hidden={!copied}>{t('refer.copied')}</span>
          </span>
        </button>
      </div>
      <ol className={css.steps}>
        <Step icon="share" name={t('refer.share')} note={t('refer.shareNote')} />
        <Step icon="join" name={t('refer.join')} note={t('refer.joinNote')} />
        <Step icon="earn" name={t('refer.earn')} note={t('refer.earnNote')} />
      </ol>
      <div className={css.camp}>
        <div className={css.picture} aria-hidden="true">
          <img className={css.ground} src={camp} alt="" width={640} height={440} draggable={false} />
          {PLACES.map((place, index) => ({ ...place, state: places[index] }))
            // The figures in front, lower in the picture, are drawn over the ones behind.
            .toSorted((a, b) => a.top - b.top)
            .map(({ figure, left, top, state }) => <img key={figure} className={css.place} data-stands={state}
              src={state === 'free' ? freePlace : figure} alt="" width={64} height={76} draggable={false}
              style={{ left: `${left}%`, top: `${top}%` }} />)}
        </div>
        <p className={css.caption}>{campCaption(referral, t)}</p>
      </div>
    </section>
  </div>
}
