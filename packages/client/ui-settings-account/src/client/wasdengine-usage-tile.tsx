/**
 * WASD Engine's out-of-usage tile (fork-owned; `wasdengine/FORK.md` lists the fork changes). A turn that the gateway
 * refused because the signed-in account's AI usage is used up (`ACCOUNT_QUOTA`) ends in the transcript with this tile,
 * where the agent's reply would be, in place of Chat's failure row, and its Failed status gives way to {@link
 * WasdengineUsageStatus}. While the account service reports the usage used up, the tile says why, a Free account's free
 * AI credits, which do not refresh, or that another account got those of this computer, which gives them once, with how
 * to use what is left of them, or the usage until the day it refreshes, or, once a plan was cancelled, the usage
 * without a day, and how to get more, each way in a part of its own: a heading, a sentence on what it gives and costs,
 * and its button. A usage reset that the account holds comes first, because it costs nothing: its part is the tile's
 * title with what a reset does and until which day the next one works, if it expires, its button, the tile's main one,
 * opens the usage reset dialog, and a line separates it from what costs money. Then an account on a paid plan can buy
 * more AI usage once (`wasdengine-buy-more.tsx`), the smallest step, with a box that also turns auto recharge on; the
 * part says too why auto recharge, which was on, buys nothing now. While auto recharge does buy more with the next
 * message, a part says that instead, and, while the account holds a reset, that auto recharge uses none. Last comes the
 * plan above the account's, which the top plan lacks, and which is all that a Free account is offered: Pro, through an
 * offer of it when the service makes the account one ({@link UsageTileOffer}). It names its price, and about how many
 * images or minutes of music its monthly usage makes, never the usage in dollars. While the payment for the account's
 * plan is open, on every plan, one part stands in the place of all of these ({@link paymentOf}): that the payment is
 * open, until when it can be made, that the rest of the month's usage waits for it, and a button that opens the plans
 * page, which takes it. The tile then offers nothing to buy, and it has no button while there is nothing to pay, as
 * when the payment is on its way. On Desktop the plans page opens in the app's account page view, which reads the
 * account again once it closes; an offer's page, and on the Web every page, opens in the browser, and the app reads
 * the account again each time it regains focus, until the usage is back. The tile cannot be dismissed; once the account
 * has usage again, it shrinks to one line that says why the turn stopped. {@link WasdengineQuotaHandoff} takes down the
 * refused turn's quota notice while the account reads as used up, so upstream's quota Modal does not show.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, IconSparkleRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { QuotaNoticeOwnerProps, TurnFailureOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {
  AccountAllowance, AccountCreditsOffer, AccountNextPlan, AccountPlanPayment, AccountUsageResets,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import { AccountQuotaNotice, type AccountQuotaNoticeInjected } from './AccountQuotaNotice.tsx'
import type { PlatformPages } from './platform-pages.ts'
import {
  countedResets, dollars, expiryDay, inARow, pageLanguage, paymentDue, percentFormat, PLAN_NAMES, refreshDay, resetsExpiry,
  usageEndsAt,
} from './wasdengine-allowance.tsx'
import {
  BuyMoreBox, BuyMoreButton, BuyMoreNote, buyMoreText, limitReachedText, type BuyMoreInjected, type BuyMoreRequest,
} from './wasdengine-buy-more.tsx'
import css from './wasdengine-usage-tile.module.css'

type Translate = PropsLocale<'settings.account'>['t']

/** An offer of Pro that the service makes a Free account, worded for the tile. */
export interface UsageTileOffer {
  /** The button's label, such as "Try Pro for $1". */
  readonly label: string
  /**
   * The offer's terms, a line of their own under what the plan makes, such as "$1 for your first month, then $10 a
   * month. Cancel anytime."; absent when the label says all.
   */
  readonly terms?: string
  /** The account service's page that opens the offer's checkout, opened in the browser. */
  readonly url: string
}

/** Injected share of the tile's `conversation.chat.turn-failure.row` entry. */
export interface WasdengineUsageTileInjected extends BuyMoreInjected {
  readonly hooks: BuyMoreInjected['hooks'] & {
    readonly account: HostObservable<AccountSnapshot>
  }
  /** Desktop only: show the plans page in the app's account page view, which reads the account again once it closes. */
  readonly openPlatformPage?: PlatformPages['open']
  /** Read the account again. */
  readonly refreshAccount: () => Promise<void>
  /** Open the dialog that asks whether to use one of the account's usage resets. */
  readonly askUsageReset: () => void
  /**
   * The offer of Pro that the service makes the account, worded in the account copy; absent, or returning undefined,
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
 * @returns the allowance, or undefined while they have nothing to show.
 */
export function usedUpAllowance(snapshot: AccountSnapshot): AccountAllowance | undefined {
  if (snapshot.view?.status !== 'credential-stored') return undefined
  const balance = snapshot.details?.balance
  const allowance = balance?.status === 'ready' ? balance.allowance : undefined
  return allowance?.usedUp === true && allowance.unlimited !== true ? allowance : undefined
}

/**
 * Whether the gateway refuses the signed-in account's turns because its AI usage is used up, for the plugins that hold
 * back what needs it (`accountUi.usedUp`). While auto recharge is on and below its limit, the next turn buys more AI
 * usage and runs.
 * @param snapshot - the account state.
 * @returns undefined until a signed-in account's balance read settles; false while signed out, after a failed read, on
 * an Unlimited account, and while the next turn buys more AI usage.
 */
export function usageUsedUp(snapshot: AccountSnapshot): boolean | undefined {
  if (snapshot.view?.status === 'credential-stored' && snapshot.details?.balance === undefined) return undefined
  const allowance = usedUpAllowance(snapshot)
  return allowance !== undefined && rechargeStateOf(allowance.autoRecharge) !== 'on'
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

/**
 * Whether it is known how the account stands: it is signed out, or its last balance read carried its allowance. A read
 * that failed, or that still runs after a change of the account stream, says nothing of the account, so what waits for
 * the account to change goes on waiting.
 * @param snapshot - the account state.
 * @returns false while a signed-in account's last balance read reports no allowance.
 */
export function accountKnown(snapshot: AccountSnapshot): boolean {
  return snapshot.view?.status !== 'credential-stored' || reportsAllowance(snapshot)
}

/** What the tile offers: Pro to a Free account, more AI usage or a bigger plan to Pro and Max, more AI usage to the top plan. */
type TileOffer = 'pro' | 'upgrade' | 'more'

/**
 * How auto recharge stands: off, on, at its limit for this window, or, while the account cannot turn it on or its service
 * does not report it, none.
 */
export type RechargeState = 'offer' | 'on' | 'capped' | 'none'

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
    default: return 'more'
  }
}

/**
 * @param recharge - the account's auto recharge, as the service reports it.
 * @returns how it stands; a limit reached this window holds whether auto recharge is on or off.
 */
export function rechargeStateOf(recharge: AccountAllowance['autoRecharge']): RechargeState {
  if (recharge === undefined) return 'none'
  if (recharge.capped === true) return 'capped'
  return recharge.enabled ? 'on' : 'offer'
}

/**
 * The name of the plan above the account's.
 * @param offer - what the tile offers.
 * @param next - the next plan, as the service reports it.
 * @param t - the account copy.
 * @returns the plan's name; Pro's for a Free account, and otherwise that it is a bigger one, while the service names none.
 */
function planNameOf(offer: TileOffer, next: AccountNextPlan | undefined, t: Translate): string {
  const plan = next?.plan ?? (offer === 'pro' ? 'pro' : undefined)
  return plan === undefined ? t('usageTileBiggerPlan') : t('usageTilePlan', { plan: PLAN_NAMES[plan] })
}

/**
 * What the plan above the account's costs, and about how many images, or minutes of music, its monthly AI usage makes.
 * @param words - the Pro offer whose terms are not the plan's price, worded for the tile.
 * @param next - the next plan, as the service reports it.
 * @param t - the account copy.
 * @returns one sentence; two with an offer's terms, which stay in the offer's words; the figures are formatted in the
 * page language.
 */
function planTextsOf(words: UsageTileOffer | undefined, next: AccountNextPlan | undefined, t: Translate): readonly string[] {
  const count = new Intl.NumberFormat(pageLanguage())
  const figures = next === undefined ? undefined : { images: count.format(next.images), minutes: count.format(next.musicMinutes) }
  const terms = words?.terms
  if (terms !== undefined) return figures === undefined ? [terms] : [t('usageTilePlanValue', figures), terms]
  if (next === undefined || figures === undefined) return [t('usageTilePlanMore')]
  return [t('usageTilePlanOffer', { ...figures, price: dollars(next.monthlyCents) })]
}

/**
 * What auto recharge does now, in place of a purchase: it buys more with the next message, for its price, and uses no
 * reset for that; or, while the account can buy nothing else, as on Free, that it reached its limit, or that its last
 * charge failed, which turned it off.
 * @param allowance - what the account service reported.
 * @param t - the account copy.
 * @returns the sentences, a line each; none while auto recharge is off for another reason, or only its limit stands
 * beside a purchase.
 */
function rechargeTextsOf(
  { autoRecharge, rechargeFailure, buyCredits, usageResets }: AccountAllowance, t: Translate,
): readonly string[] {
  if (rechargeFailure !== undefined) return [t('autoRechargeStopped', { reason: rechargeFailure })]
  if (rechargeStateOf(autoRecharge) !== 'on') {
    const reached = buyCredits === undefined ? limitReachedText(autoRecharge, t) : undefined
    return reached === undefined ? [] : [reached]
  }
  if (autoRecharge?.price === undefined) return []
  const next = t('buyMoreNextMessage', { price: dollars(autoRecharge.price.cents) })
  return usageResets?.usable === true ? [next, t('usageTileRechargeKeepsReset')] : [next]
}

/**
 * The tile's title: until when the usage is used up, or, without a refresh, as after a plan was cancelled, that a Free
 * account's free AI credits, or a plan's usage, are used up, or that another account got the free AI credits of this
 * computer.
 * @param allowance - what the account service reported.
 * @param offer - what the tile offers.
 * @param t - the account copy.
 * @returns the title.
 */
function titleOf(allowance: AccountAllowance, offer: TileOffer, t: Translate): string {
  const { refreshesAt, freeCreditRefused } = allowance
  if (usageEndsAt(allowance) !== undefined) return t('usageTileTitle')
  if (refreshesAt !== undefined) return t('usageTileUntilTitle', { date: refreshDay(refreshesAt) })
  if (freeCreditRefused === true) return t('usageTileTakenTitle')
  return offer === 'pro' ? t('usageTileCreditsTitle') : t('usageTileTitle')
}

/**
 * How many usage resets the account holds, that one sets the month's AI usage, or a Free account's credits, back to
 * 100%, and until which day the next one works, if it expires.
 * @param resets - the usage resets the account holds.
 * @param refreshesAt - the reported refresh time; absent on Free, whose credits do not refresh.
 * @param t - the account copy.
 * @returns the texts, a line each.
 */
function resetTextsOf(resets: AccountUsageResets, refreshesAt: string | undefined, t: Translate): readonly string[] {
  const values = { full: percentFormat().format(1) }
  const does = refreshesAt === undefined
    ? countedResets(resets.held, 'usageResetTileCreditsOne', 'usageResetTileCreditsMany', t, values)
    : countedResets(resets.held, 'usageResetTileMonthOne', 'usageResetTileMonthMany', t, values)
  const expires = resetsExpiry(resets, 'usageResetExpiresOne', 'usageResetExpiresMany', t)
  return expires === undefined ? [does] : [does, expires]
}

/**
 * What the tile says of the open payment for the account's plan: how it stands, until when it can be made or confirmed,
 * and that the rest of the month's AI usage starts with it. Never why it failed, which the plans page says as far as
 * the account may know it.
 * @param payment - the open payment, as the service reports it.
 * @param t - the account copy.
 * @returns the part's name, and its text, which is one paragraph.
 */
function paymentOf({ state, plan, lastDay, holdsUsage }: AccountPlanPayment, t: Translate): Pick<TilePartProps, 'name' | 'texts'> {
  const values = { plan: PLAN_NAMES[plan], date: expiryDay(lastDay) }
  const says = (next: string): readonly string[] => [inARow(holdsUsage === true ? [next, t('usageTilePaymentRest')] : [next])]
  switch (state) {
    case 'failed': return { name: t('usageTilePaymentFailed', values), texts: says(t('usageTilePaymentPayBy', values)) }
    case 'confirm': return { name: t('usageTilePaymentConfirm', values), texts: says(t('usageTilePaymentConfirmBy', values)) }
    case 'on-its-way': return { name: t('usageTilePaymentOnItsWay', values), texts: says(t('usageTilePaymentTakesDays')) }
    case 'ending': return { name: t('usageTilePaymentEnding', values), texts: [t('usageTilePaymentOwesNothing')] }
    default: return assertNever(state, 'AccountPlanPayment.state')
  }
}

/** The button of a part of the tile. */
interface PartButton {
  readonly label: string
  readonly press: () => void
}

/** The tile's title, which names the tile to assistive technology. */
interface TileTitle {
  readonly id: string
  readonly text: string
}

interface TilePartProps {
  /** The tile's title, in the part that carries it. */
  readonly title?: TileTitle
  /** What the part offers, in every other part. */
  readonly name?: string
  /** What it gives and costs, a line each. */
  readonly texts: readonly string[]
  readonly button?: PartButton | undefined
  /** Whether the button is the tile's main one, its only solid one. */
  readonly main: boolean
}

/** @param props - the title. @returns the tile's title line. */
function TileTitleLine({ id, text }: TileTitle) {
  return <p id={id} className={css.title}>{text}</p>
}

/**
 * One way to go on: what it is, what it gives and costs, and, beside them, its button, which they describe to assistive
 * technology.
 * @param props - the part's texts and button.
 * @returns the part.
 */
function TilePart({ title, name, texts, button, main }: TilePartProps) {
  const wordsId = useId()
  return (
    <div className={css.part}>
      <div className={css.text}>
        {title !== undefined && <TileTitleLine {...title} />}
        <div id={wordsId} className={css.words}>
          {name !== undefined && <p className={css.name}>{name}</p>}
          {texts.map(line => <p key={line} className={css.body}>{line}</p>)}
        </div>
      </div>
      {button !== undefined && (
        <Button variant={main ? 'primary' : 'outline'} size="sm" className={css.action} aria-describedby={wordsId} onClick={button.press}>
          {button.label}
        </Button>
      )}
    </div>
  )
}

/** Props of {@link PurchasePart}. */
interface PurchasePartProps {
  readonly offer: AccountCreditsOffer
  /** The account's auto recharge, as the service reports it. */
  readonly recharge: AccountAllowance['autoRecharge']
  /** What the last press of the button came to. */
  readonly request: BuyMoreRequest
  /** Whether the button is the tile's main one. */
  readonly main: boolean
  readonly buyMore: BuyMoreInjected['buyMore']
  readonly t: Translate
}

/**
 * More AI usage, bought once: what it makes and costs, the box that also turns auto recharge on, what the last press came
 * to, and the button. It says first when auto recharge, which is on, has reached its limit.
 * @param props - the purchase, the account's auto recharge, and the last press.
 * @returns the part, whose box starts unticked.
 */
function PurchasePart({ offer, recharge, request, main, buyMore, t }: PurchasePartProps): ReactNode {
  const wordsId = useId()
  const termsId = useId()
  const [ticked, setTicked] = useState(false)
  const terms = offer.eachTime
  const eachTime = ticked && terms !== undefined
  const limitReached = limitReachedText(recharge, t)
  return (
    <div className={`${css.part} ${css.tall}`}>
      <div className={css.text}>
        <div id={wordsId} className={css.words}>
          <p className={css.name}>{t('buyMoreTitle')}</p>
          {limitReached !== undefined && <p className={css.body}>{limitReached}</p>}
          <p className={css.body}>{buyMoreText(offer, recharge, t)}</p>
        </div>
        {terms !== undefined && <BuyMoreBox terms={terms} checked={ticked} onChange={setTicked}
          disabled={request.step === 'running'} folded={false} className={css.body} termsId={termsId} t={t} />}
        <BuyMoreNote recharge={recharge} request={request} className={css.body} warningClassName={css.failure} t={t} />
      </div>
      <BuyMoreButton offer={offer} eachTime={eachTime} request={request} main={main} className={css.action}
        describedBy={eachTime ? `${wordsId} ${termsId}` : wordsId} buyMore={buyMore} t={t} />
    </div>
  )
}

/**
 * @param props - the account state, the account operations, and the account copy.
 * @returns the tile while the account's AI usage is used up, or else the line that says why the turn stopped.
 */
export function WasdengineUsageTile({
  useAccount, useBuyMore, openPlatformPage, refreshAccount, buyMore, askUsageReset, offerOf, t,
}: UsageTileProps) {
  const allowance = useAccount(usedUpAllowance)
  const known = useAccount(accountKnown)
  const plansUrl = useAccount(snapshot => snapshot.view?.links.topUpUrl)
  const request = useBuyMore(state => state.request)
  const titleId = useId()
  const releasePage = useRef<(() => void) | undefined>(undefined)
  // A page opened in the browser: the app reads the account each time it regains focus, until the usage is back.
  const [awaitingReturn, setAwaitingReturn] = useState(false)
  const usedUp = allowance !== undefined
  useEffect(() => () => { releasePage.current?.(); releasePage.current = undefined }, [])
  useEffect(() => { if (known && !usedUp) setAwaitingReturn(false) }, [known, usedUp])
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
  if (allowance.planPayment !== undefined) {
    const toPay = paymentDue(allowance.planPayment) && opens
    return (
      <section className={css.card} aria-labelledby={titleId} data-wasdengine-usage-tile="payment">
        <IconSparkleRegular size={16} className={css.glyph} />
        <div className={css.parts}>
          <TileTitleLine id={titleId} text={t('usageTileTitle')} />
          <TilePart {...paymentOf(allowance.planPayment, t)} main
            button={toPay ? { label: t('usageTilePaymentGo'), press: open } : undefined} />
        </div>
      </section>
    )
  }
  const title: TileTitle = { id: titleId, text: titleOf(allowance, offer, t) }
  // Under the title, to an account whose free AI credits another account got: how often a computer gives them, and
  // where what is left of them is.
  const taken = allowance.freeCreditRefused === true ? [t('usageTileTakenText')] : []
  // A reset that the account holds is the tile's main action; one that would change nothing is not offered.
  const resets = allowance.usageResets?.usable === true ? allowance.usageResets : undefined
  const next = allowance.nextPlan
  // An offer of Pro at its price is worded as the plan itself, whose sentence says the same.
  const words = next !== undefined && allowance.proOffer?.kind === 'full-price' ? undefined : proOffer
  const upgradeButton = opens ? { label: words?.label ?? t('usageTileUpgrade'), press: open } : undefined
  // Auto recharge that is on buys more by itself, so there is nothing to press for.
  const purchase = rechargeStateOf(allowance.autoRecharge) === 'on' ? undefined : allowance.buyCredits
  const rechargeTexts = rechargeTextsOf(allowance, t)
  return (
    <section className={css.card} aria-labelledby={titleId} data-wasdengine-usage-tile={offer}>
      <IconSparkleRegular size={16} className={css.glyph} />
      <div className={css.parts}>
        {resets === undefined ? (
          <div className={css.text}>
            <TileTitleLine {...title} />
            {taken.map(line => <p key={line} className={css.body}>{line}</p>)}
          </div>
        ) : (
          <TilePart title={title} texts={[...taken, ...resetTextsOf(resets, allowance.refreshesAt, t)]} main
            button={{ label: t('usageResetUse'), press: askUsageReset }} />
        )}
        <div className={css.offers}>
          {rechargeTexts.length > 0 && <TilePart name={t('buyMoreAutoRecharge')} texts={rechargeTexts} main={false} />}
          {purchase !== undefined && <PurchasePart offer={purchase} recharge={allowance.autoRecharge} request={request}
            main={resets === undefined} buyMore={buyMore} t={t} />}
          {/* The top plan has no plan above it. */}
          {offer !== 'more' && (
            <TilePart name={planNameOf(offer, next, t)} texts={planTextsOf(words, next, t)} button={upgradeButton}
              main={resets === undefined && purchase === undefined} />
          )}
        </div>
      </div>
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
