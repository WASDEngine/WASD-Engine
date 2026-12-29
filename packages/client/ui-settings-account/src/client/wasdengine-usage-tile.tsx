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
 * opens the usage reset dialog, and a line separates it from what costs money. Then comes the plan above the account's,
 * Pro for a Free account, through an offer of Pro when the service makes the account one ({@link
 * UsageTileOffer}): its price, and about how many images or minutes of music its monthly usage makes, never the usage
 * in dollars. Last comes auto recharge, which the top plan has alone: what each recharge costs and when it charges the
 * card, while the service reports it, and a button that switches it as Settings' switch does, opening the card page in
 * the browser while no card is saved. Once auto recharge is on, its part says that the next message buys more credits,
 * and, while the account holds a reset, that auto recharge uses none; once it bought all it may this window, the part
 * says so and offers no recharge. A failed charge's reason shows there too. On Desktop the plans page opens in the app's
 * account page view, which reads the account again once it closes; an offer's page, and on the Web every page, opens in
 * the browser, and the app reads the account again each time it regains focus, until the usage is back, and after the
 * card page also until auto recharge reads as on or at its cap. The tile cannot be dismissed; once the account has usage
 * again, it shrinks to one line that says why the turn stopped.
 * {@link WasdengineQuotaHandoff} takes down the refused turn's quota notice while the account reads as used up, so
 * upstream's quota Modal does not show.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button, IconSparkleRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { QuotaNoticeOwnerProps, TurnFailureOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AccountAllowance, AccountAutoRecharge, AccountAutoRechargeChange, AccountNextPlan, AccountRechargeTerms, AccountUsageResets,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { AccountSnapshot } from './AccountSection.tsx'
import { AccountQuotaNotice, type AccountQuotaNoticeInjected } from './AccountQuotaNotice.tsx'
import type { PlatformPages } from './platform-pages.ts'
import {
  countedResets, dollars, pageLanguage, percentFormat, PLAN_NAMES, refreshDay, reportedTerms, resetsExpiry, usageEndsAt,
  useAutoRechargeChange,
} from './wasdengine-allowance.tsx'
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
export interface WasdengineUsageTileInjected {
  readonly hooks: {
    readonly account: HostObservable<AccountSnapshot>
  }
  /** Desktop only: show the plans page in the app's account page view, which reads the account again once it closes. */
  readonly openPlatformPage?: PlatformPages['open']
  /** Read the account again. */
  readonly refreshAccount: () => Promise<void>
  /**
   * Turn auto recharge on or off, then read the balance again.
   * @param enabled - whether auto recharge should be on.
   * @param terms - when it charges the card and how much; absent, it keeps the saved ones.
   * @returns the outcome, or null when the account is absent or changed.
   */
  readonly setAutoRecharge: (enabled: boolean, terms?: AccountRechargeTerms) => Promise<AccountAutoRechargeChange | null>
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
 * The allowance the tile and the sidebar's auto recharge card speak of: the signed-in account's, while its AI usage is
 * used up and it is not Unlimited.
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
 * back what needs it (`accountUi.usedUp`). While auto recharge is on and below its cap, the next turn buys more credits
 * and runs.
 * @param snapshot - the account state.
 * @returns undefined until a signed-in account's balance read settles; false while signed out, after a failed read, on
 * an Unlimited account, and while the next turn buys more credits.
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

/** What the tile offers: Pro to a Free account, a bigger plan or auto recharge to a Pro or Max plan, auto recharge to the top plan. */
type TileOffer = 'pro' | 'upgrade' | 'recharge'

/**
 * What the tile and the sidebar's auto recharge card say of auto recharge: they offer to turn it on, say it is on, say
 * it bought all it may this window, or, while the account cannot turn it on or its service does not report it, nothing
 * of their own.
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
    default: return 'recharge'
  }
}

/**
 * @param recharge - the account's auto recharge, as the service reports it.
 * @returns what to say of it; a cap reached this window holds whether auto recharge is on or off.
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
 * What auto recharge does and costs, so the price, and how little AI usage is left when the card is charged, are known
 * before its button is pressed, or before the next message buys credits.
 * @param state - what the tile says of auto recharge.
 * @param recharge - the account's auto recharge, as the service reports it.
 * @param t - the account copy.
 * @returns the sentence, without an amount while the service reports none.
 */
function rechargeTextOf(state: RechargeState, recharge: AccountAutoRecharge | undefined, t: Translate): string {
  const price = recharge?.price === undefined ? undefined : dollars(recharge.price.cents)
  switch (state) {
    case 'on': return price === undefined ? t('usageTileRechargeOn') : t('rechargeCardOn', { price })
    case 'capped': return t('usageTileRechargeCapped')
    case 'offer':
    case 'none': {
      if (price === undefined) return t('usageTileRechargeBuys')
      const below = recharge?.choice?.belowCents ?? 0
      return below === 0 ? t('usageTileRechargeOfferOut', { price }) : t('usageTileRechargeOffer', { price, below: dollars(below) })
    }
    default: return assertNever(state, 'RechargeState')
  }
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

/** The button of a part of the tile. */
interface PartButton {
  readonly label: string
  /** What assistive technology calls the button, which contains the label; absent while the label says it all. */
  readonly name?: string
  readonly disabled?: boolean
  readonly press: () => void
}

/** The tile's title, which names the tile to assistive technology. */
interface TileTitle {
  readonly id: string
  readonly text: string
}

/** What became of a part's button, under its texts. */
interface PartNote {
  readonly text: string
  /** Whether the note says that something failed. */
  readonly failure: boolean
  /** How assistive technology announces the note; absent for one that the tile opened with. */
  readonly role?: 'alert' | 'status'
  /** A page that the note sends the user to, after its text. */
  readonly link?: { readonly url: string; readonly label: string }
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
  /** What became of the button's last press, or why it has to be pressed again. */
  readonly notes?: readonly PartNote[]
}

/** @param props - the title. @returns the tile's title line. */
function TileTitleLine({ id, text }: TileTitle) {
  return <p id={id} className={css.title}>{text}</p>
}

/**
 * One way to go on: what it is, what it gives and costs, and, beside them, its button, which they describe to assistive
 * technology.
 * @param props - the part's texts, notes, and button.
 * @returns the part.
 */
function TilePart({ title, name, texts, button, main, notes = [] }: TilePartProps) {
  const wordsId = useId()
  return (
    <div className={css.part}>
      <div className={css.text}>
        {title !== undefined && <TileTitleLine {...title} />}
        <div id={wordsId} className={css.words}>
          {name !== undefined && <p className={css.name}>{name}</p>}
          {texts.map(line => <p key={line} className={css.body}>{line}</p>)}
        </div>
        {notes.map(({ text, failure, role, link }) => (
          <p key={text} className={failure ? css.failure : css.body} role={role}>
            {text}{link !== undefined && <> <a href={link.url} target="_blank" rel="noreferrer">{link.label}</a></>}
          </p>
        ))}
      </div>
      {button !== undefined && (
        <Button variant={main ? 'primary' : 'outline'} size="sm" className={css.action} disabled={button.disabled}
          aria-label={button.name} aria-describedby={wordsId} onClick={button.press}>
          {button.label}
        </Button>
      )}
    </div>
  )
}

/**
 * @param props - the account state, the account operations, and the account copy.
 * @returns the tile while the account's AI usage is used up, or else the line that says why the turn stopped.
 */
export function WasdengineUsageTile({
  useAccount, openPlatformPage, refreshAccount, setAutoRecharge, askUsageReset, offerOf, t,
}: UsageTileProps) {
  const allowance = useAccount(usedUpAllowance)
  const known = useAccount(accountKnown)
  const plansUrl = useAccount(snapshot => snapshot.view?.links.topUpUrl)
  const titleId = useId()
  const releasePage = useRef<(() => void) | undefined>(undefined)
  // A page opened in the browser: the app reads the account each time it regains focus, until the usage is back.
  const [awaitingReturn, setAwaitingReturn] = useState(false)
  const usedUp = allowance !== undefined
  // The tile offers auto recharge while the usage is used up and auto recharge is off and below its cap; the card page
  // it opened, and the reads on focus that follow it, end with that offer.
  const offersRecharge = allowance !== undefined && rechargeStateOf(allowance.autoRecharge) === 'offer'
  const recharge = useAutoRechargeChange(known ? offersRecharge : undefined, setAutoRecharge, refreshAccount)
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
  const changeRecharge = recharge.change
  const reported = allowance?.autoRecharge
  const turnOn = useCallback((): void => { changeRecharge(true, reportedTerms(reported)) }, [changeRecharge, reported])
  if (allowance === undefined || offer === undefined) {
    return (
      <p className={css.stopped} data-wasdengine-usage-tile="stopped">
        <IconSparkleRegular size={16} className={css.stoppedGlyph} />
        <span>{t('usageTileStopped')}</span>
      </p>
    )
  }
  const rechargeState = rechargeStateOf(allowance.autoRecharge)
  const opens = offerUrl !== undefined || openPlatformPage !== undefined || (plansUrl !== undefined && plansUrl !== '')
  const title: TileTitle = { id: titleId, text: titleOf(allowance, offer, t) }
  // Under the title, to an account whose free AI credits another account got: how often a computer gives them, and
  // where what is left of them is.
  const taken = allowance.freeCreditRefused === true ? [t('usageTileTakenText')] : []
  // A reset that the account holds is the tile's main action; one that would change nothing is not offered.
  const resets = allowance.usageResets?.usable === true ? allowance.usageResets : undefined
  const next = allowance.nextPlan
  // An offer of Pro at its price is worded as the plan itself, whose sentence says the same.
  const words = next !== undefined && allowance.proOffer?.kind === 'full-price' ? undefined : proOffer
  // The top plan has no plan above it.
  const upgrades = offer !== 'recharge'
  const upgradeButton = opens ? { label: words?.label ?? t('usageTileUpgrade'), press: open } : undefined
  const turnOnButton: PartButton = {
    label: t('usageTileTurnOn'), name: t('usageTileTurnOnRecharge'), disabled: recharge.requested !== undefined, press: turnOn,
  }
  // The top plan, whose only offer is auto recharge, gets the plans page while the tile cannot turn auto recharge on.
  const plansButton = !upgrades && opens && rechargeState !== 'on' ? { label: t('usageTilePlans'), press: open } : undefined
  const rechargeTexts = [rechargeTextOf(rechargeState, allowance.autoRecharge, t)]
  if (resets !== undefined && rechargeState === 'on') rechargeTexts.push(t('usageTileRechargeKeepsReset'))
  const failure = allowance.autoRecharge?.failure
  const rechargeNotes: PartNote[] = []
  if (failure !== undefined) rechargeNotes.push({ text: t('autoRechargeFailed', { reason: failure }), failure: true })
  if (offersRecharge && recharge.cardUrl !== undefined) {
    rechargeNotes.push({
      text: t('autoRechargeCard'), failure: false, role: 'status', link: { url: recharge.cardUrl, label: t('autoRechargeCardOpen') },
    })
  }
  if (recharge.failed) rechargeNotes.push({ text: t('autoRechargeError'), failure: true, role: 'alert' })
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
          {upgrades && (
            <TilePart name={planNameOf(offer, next, t)} texts={planTextsOf(words, next, t)} button={upgradeButton}
              main={resets === undefined} />
          )}
          {(!upgrades || rechargeState !== 'none') && (
            <TilePart name={t('rechargeCardTitle')} texts={rechargeTexts} notes={rechargeNotes}
              button={offersRecharge ? turnOnButton : plansButton} main={resets === undefined && !(upgrades && opens)} />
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
