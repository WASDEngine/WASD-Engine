/**
 * WASD Engine's out-of-usage tile (fork-owned; `wasdengine/FORK.md` lists the fork changes). A turn that the gateway
 * refused because the signed-in account's AI usage is used up (`ACCOUNT_QUOTA`) ends in the transcript with this tile,
 * where the agent's reply would be, in place of Chat's failure row, and its Failed status gives way to
 * {@link WasdengineUsageStatus}. While the account service reports the usage used up, the tile says why, a Free
 * account's free AI credits, which do not refresh, or the usage until the day it refreshes, and how to get more: a Free
 * account upgrades to Pro, through the offer of Pro that the account's A/B test makes when the service sends one
 * ({@link UsageTileOffer}); a Pro or Max plan upgrades or turns on auto recharge; the top plan turns on auto recharge. A
 * failed auto recharge charge's reason shows under the text. On Desktop the plans page opens in the app's account page
 * view, which reads the account again once it closes; an offer's page, and on the Web every page, opens in the
 * browser, and the app reads the account again each time it regains focus. The tile cannot be dismissed; once the
 * account has usage again, it shrinks to one line that says why the turn stopped. {@link WasdengineQuotaHandoff} takes
 * down the refused turn's quota notice while the account reads as used up, so upstream's quota Modal does not show.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button, IconSparkleRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { QuotaNoticeOwnerProps, TurnFailureOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountAllowance } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import { AccountQuotaNotice, type AccountQuotaNoticeInjected } from './AccountQuotaNotice.tsx'
import type { PlatformPages } from './platform-pages.ts'
import css from './wasdengine-usage-tile.module.css'

type Translate = PropsLocale<'settings.account'>['t']

/** The offer of Pro that a Free account's A/B test makes, worded for the tile. */
export interface UsageTileOffer {
  /** The button's label, such as "Try Pro for free". */
  readonly label: string
  /**
   * The offer's terms, shown under the text, such as "Free for 14 days, then $10 a month. Cancel anytime."; absent when
   * the label says all.
   */
  readonly terms?: string
  /** The account service's page that opens the offer's checkout, opened in the browser. */
  readonly url: string
}

/** Injected share of the tile's `conversation.chat.turn-failure.row` entry. */
export interface WasdengineUsageTileInjected {
  readonly hooks: {
    readonly account: HostObservable<AccountSnapshot>
  }
  /** Desktop only: show the plans page in the app's account page view, which reads the account again once it closes. */
  readonly openPlatformPage?: PlatformPages['open']
  /** Read the account again. */
  readonly refreshAccount: () => Promise<void>
  /**
   * The offer of Pro that the account's A/B test makes, worded in the account copy; absent, or returning undefined,
   * while the service sends none, and the button opens the plans page.
   */
  readonly offerOf?: (allowance: AccountAllowance, t: Translate) => UsageTileOffer | undefined
}

/** Injected share of the `shell.quota-notice` entry that leaves the account quota notice to the tile. */
export interface WasdengineQuotaHandoffInjected extends AccountQuotaNoticeInjected {
  /** Read the account again. */
  readonly refreshAccount: () => Promise<void>
}

type UsageTileProps = PropsRuntime<'conversation.chat.turn-failure.row'>
  & { matched: TurnFailureOwnerProps }
  & PropsLocale<'settings.account'>
  & InjectFace<WasdengineUsageTileInjected>

type UsageStatusProps = PropsRuntime<'conversation.chat.turn-failure.status'>
  & { matched: TurnFailureOwnerProps }
  & PropsLocale<'settings.account'>

type QuotaHandoffProps = PropsRuntime<'shell.quota-notice'>
  & { matched: QuotaNoticeOwnerProps }
  & PropsLocale<'settings.account'>
  & InjectFace<WasdengineQuotaHandoffInjected>

/**
 * The allowance the tile speaks of: the signed-in account's, while its AI usage is used up and it is not Unlimited.
 * @param snapshot - the account state.
 * @returns the allowance, or undefined while the tile has nothing to show.
 */
export function usedUpAllowance(snapshot: AccountSnapshot): AccountAllowance | undefined {
  if (snapshot.view?.status !== 'credential-stored') return undefined
  const balance = snapshot.details?.balance
  const allowance = balance?.status === 'ready' ? balance.allowance : undefined
  return allowance?.usedUp === true && allowance.unlimited !== true ? allowance : undefined
}

/**
 * Whether the account service reports the signed-in account's allowance, so the tile, not the quota Modal, speaks of
 * a used-up account.
 * @param snapshot - the account state.
 * @returns true while the last balance read carried an allowance.
 */
export function reportsAllowance(snapshot: AccountSnapshot): boolean {
  const balance = snapshot.details?.balance
  return snapshot.view?.status === 'credential-stored' && balance?.status === 'ready' && balance.allowance !== undefined
}

/** What the tile offers: Pro to a Free account, a bigger plan or auto recharge to a Pro or Max plan, auto recharge to the top plan. */
type TileOffer = 'pro' | 'upgrade' | 'recharge'

/** The tile's words for one offer. */
interface TileCopy {
  /** The title while the usage has no refresh day. */
  readonly title: string
  readonly body: string
  /** The button's label where no Pro offer names its own. */
  readonly label: string
}

const OFFER_COPY: Readonly<Record<TileOffer, (t: Translate) => TileCopy>> = {
  pro: t => ({ title: t('usageTileCreditsTitle'), body: t('usageTileFreeBody'), label: t('usageTileUpgradePro') }),
  upgrade: t => ({ title: t('usageTileTitle'), body: t('usageTilePaidBody'), label: t('usageTileUpgrade') }),
  recharge: t => ({ title: t('usageTileTitle'), body: t('usageTileTopBody'), label: t('usageTilePlans') }),
}

/**
 * @param plan - the account's plan, as the service reports it.
 * @returns what the tile offers that plan.
 */
function offerFor(plan: AccountAllowance['plan']): TileOffer {
  switch (plan) {
    case 'free': return 'pro'
    case 'pro':
    case 'max': return 'upgrade'
    // The top plan, which no bigger plan follows, and a plan this app does not name.
    default: return 'recharge'
  }
}

/**
 * The day the usage refreshes, in UTC as the service counts it, in the page language.
 * @param refreshesAt - the reported refresh time.
 * @returns the formatted month and day.
 */
function refreshDay(refreshesAt: string): string {
  const day = new Intl.DateTimeFormat(document.documentElement.lang || undefined, { month: 'long', day: 'numeric', timeZone: 'UTC' })
  return day.format(new Date(refreshesAt))
}

/**
 * @param props - the account state, the account operations, and the account copy.
 * @returns the tile while the account's AI usage is used up, or else the line that says why the turn stopped.
 */
export function WasdengineUsageTile({
  useAccount, openPlatformPage, refreshAccount, offerOf, t,
}: UsageTileProps) {
  const allowance = useAccount(usedUpAllowance)
  const plansUrl = useAccount(snapshot => snapshot.view?.links.topUpUrl)
  const titleId = useId()
  const releasePage = useRef<(() => void) | undefined>(undefined)
  // A page opened in the browser: the app reads the account each time it regains focus, until the usage is back.
  const [awaitingReturn, setAwaitingReturn] = useState(false)
  const usedUp = allowance !== undefined
  useEffect(() => () => { releasePage.current?.(); releasePage.current = undefined }, [])
  useEffect(() => { if (!usedUp) setAwaitingReturn(false) }, [usedUp])
  useEffect(() => {
    if (!awaitingReturn) return undefined
    const read = (): void => { void refreshAccount() }
    window.addEventListener('focus', read)
    return () => { window.removeEventListener('focus', read) }
  }, [awaitingReturn, refreshAccount])
  const offer = allowance === undefined ? undefined : offerFor(allowance.plan)
  const proOffer = allowance !== undefined && offer === 'pro' ? offerOf?.(allowance, t) : undefined
  const offerUrl = proOffer?.url
  // An offer's page opens in the browser; the plans page opens in the app's account page view on Desktop, else in the browser.
  const open = useCallback((): void => {
    if (offerUrl === undefined && openPlatformPage !== undefined) {
      releasePage.current?.()
      releasePage.current = openPlatformPage('top-up', () => { releasePage.current = undefined })
      return
    }
    const url = offerUrl ?? plansUrl
    if (url === undefined || url === '') return
    window.open(url, '_blank', 'noopener,noreferrer')
    setAwaitingReturn(true)
  }, [offerUrl, openPlatformPage, plansUrl])
  if (allowance === undefined || offer === undefined) {
    return (
      <p className={css.stopped} data-wasdengine-usage-tile="stopped">
        <IconSparkleRegular size={16} className={css.stoppedGlyph} />
        <span>{t('usageTileStopped')}</span>
      </p>
    )
  }
  const opens = offerUrl !== undefined || openPlatformPage !== undefined || (plansUrl !== undefined && plansUrl !== '')
  const copy = OFFER_COPY[offer](t)
  const title = allowance.refreshesAt === undefined
    ? copy.title
    : t('usageTileUntilTitle', { date: refreshDay(allowance.refreshesAt) })
  const failure = allowance.autoRecharge?.failure
  return (
    <section className={css.card} aria-labelledby={titleId} data-wasdengine-usage-tile={offer}>
      <IconSparkleRegular size={16} className={css.glyph} />
      <div className={css.text}>
        <p id={titleId} className={css.title}>{title}</p>
        <p className={css.body}>{copy.body}</p>
        {proOffer?.terms !== undefined && <p className={css.terms}>{proOffer.terms}</p>}
        {failure !== undefined && <p className={css.failure}>{t('autoRechargeFailed', { reason: failure })}</p>}
      </div>
      {opens && (
        <div className={css.actions}>
          <Button variant="primary" size="sm" onClick={open}>{proOffer?.label ?? copy.label}</Button>
        </div>
      )}
    </section>
  )
}

/**
 * The status of a turn that the gateway refused because the account's AI usage is used up, in place of Chat's Failed
 * status: nothing to see, since the tile below says why, and an announcement of why the turn stopped.
 * @param props - the account copy.
 * @returns the announcement.
 */
export function WasdengineUsageStatus({ t }: UsageStatusProps) {
  return <span className={css.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">{t('usageTileStopped')}</span>
}

/**
 * The account quota notice, as WASD Engine shows it: the gateway refused a turn because the account's AI usage is
 * used up, so the account is read again, and the tile that ends the refused turn in the transcript says why and offers
 * more. While the account reads as used up the notice is taken down at once; when the read shows usage left, as a stale
 * refusal or an account service that disagrees with the gateway would, upstream's quota Modal shows as well. An account
 * whose service reports no allowance gets upstream's quota Modal at once.
 * @param props - the claimed notice, the account state and operations, and the account copy.
 * @returns nothing while the tile speaks for the notice, or upstream's quota Modal.
 */
export function WasdengineQuotaHandoff(props: QuotaHandoffProps) {
  const { matched, useAccount } = props
  const reports = useAccount(reportsAllowance)
  const usedUp = useAccount(snapshot => usedUpAllowance(snapshot) !== undefined)
  const [read, setRead] = useState(false)
  // The injected operation may be a new function on every render; the notice reads the account once, on arrival.
  const refreshAccount = useRef(props.refreshAccount)
  const dismiss = useRef(matched.dismiss)
  dismiss.current = matched.dismiss
  useEffect(() => {
    let live = true
    const settle = (): void => { if (live) setRead(true) }
    void refreshAccount.current().then(settle, settle)
    return () => { live = false }
  }, [])
  useEffect(() => { if (usedUp) dismiss.current() }, [usedUp])
  if (reports && (usedUp || !read)) return null
  return <AccountQuotaNotice {...props} />
}
