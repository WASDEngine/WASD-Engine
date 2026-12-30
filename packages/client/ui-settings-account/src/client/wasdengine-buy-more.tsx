/**
 * WASD Engine's purchase of more AI usage, once, for an account on a paid plan (fork-owned; `wasdengine/FORK.md` lists the
 * fork changes). The out-of-usage tile in the chat and the card at the sidebar foot sell it with the parts in this file:
 * what it makes, that it never expires and charges the saved card once, a button that names the price, and a box that also
 * turns auto recharge on, on the terms under it, and stays unticked until the user ticks it. Both show the same state, so
 * a press in one shows in the other.
 *
 * A press sends the price and the terms that it was made on, and the service charges that or nothing. Each press has an
 * identity, which the next press keeps until the account reads with the AI usage, or until the service said that it
 * charged nothing, so pressing again never pays twice for the same usage. The spinner stays until the balance was read
 * again, and a banner at the top of the window then says that the usage is ready. When no saved card could be charged,
 * the service's payment page opens in the browser, and the account is read again each time the app regains focus. While a
 * payment still goes through, or Stripe did not say whether it did, the account is also read again a few times by itself,
 * and once it reads with more credits, the banner comes too.
 */
import { useCallback, type MouseEvent, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Button, Checkbox, IconLoadingOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `shell.overlay` slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {
  AccountAllowance, AccountAutoRecharge, AccountCreditsBought, AccountCreditsOffer, AccountCreditsPurchase, AccountPurchaseId,
  AccountRechargeTerms, AccountUserId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { AccountSnapshot } from './AccountSection.tsx'
import { accountId, dollars, higherLimitHelps, inARow, pageLanguage, signedInAllowance } from './wasdengine-allowance.tsx'
import css from './wasdengine-buy-more.module.css'
import resetCss from './wasdengine-usage-reset.module.css'

type Translate = PropsLocale<'settings.account'>['t']

/** Id of the banner in `shell.overlay`. */
export const BOUGHT_MORE_ID = 'wasdengine-bought-more'

/**
 * How long after an answer that leaves it open whether the payment went through the account is read again, and how long
 * after each such read once more, in milliseconds.
 */
export const READ_AGAIN_MS = [5_000, 10_000, 30_000, 60_000, 120_000] as const

/** What the last press of the button came to, while the tile and the card say so: `none` before the first and after one that worked. */
export type BuyMoreRequest =
  | { readonly step: 'none' | 'running' | 'failed' | 'changed' | 'pending' | 'unknown' }
  | {
    /** No saved card could be charged, and a page of the service takes the payment. */
    readonly step: 'page'
    readonly url: string
  }

/** The AI usage that the account bought, while the banner says that it is ready. */
export interface BoughtMoreNotice {
  /** Counts the banners, so that each has its own time on screen. */
  readonly id: number
  /** Whether the purchase turned auto recharge on. */
  readonly autoRecharge: boolean
}

/** What the tile, the card, and the banner show. */
export interface BuyMoreState {
  readonly request: BuyMoreRequest
  /** Null while no banner shows. */
  readonly notice: BoughtMoreNotice | null
}

/** The one purchase of a window, which the tile and the card both offer. */
export interface BuyMore {
  /** What the tile, the card, and the banner show. */
  readonly state: HostObservable<BuyMoreState>
  /**
   * Buy the AI usage once; does nothing while another press is on its way.
   * @param offer - the purchase as the control described it when its button was pressed.
   * @param eachTime - whether the box beside the button was ticked, so that auto recharge turns on, on the offer's terms.
   */
  readonly press: (offer: AccountCreditsOffer, eachTime: boolean) => Promise<void>
  /** Take the banner down. */
  readonly dismiss: () => void
  /**
   * Follow the account: tell once a payment that was open brought its AI usage, and forget the last press once the
   * account signs out, changes, or is offered no purchase any more.
   * @returns the disposer, which also takes the banner down.
   */
  readonly follow: () => () => void
}

/** A purchase whose identity the next press keeps, since the account does not read with its AI usage yet. */
interface OpenPurchase {
  readonly press: AccountPurchaseId
  /** The credits that the account had at its first press, as a percent of a month's AI usage; less than 0 for none. */
  readonly credits: number
  /**
   * Whether auto recharge was off as the button was pressed, as it is while the box goes with the purchase. Once it reads
   * as on, the purchase turned it on, also when no press of this one ticked the box: the payment may be the one of an
   * earlier press whose answer was lost, from another window, or from before the app was started again.
   */
  readonly rechargeOff: boolean
  /** Whether the banner has told that its AI usage is ready. */
  readonly told: boolean
}

const IDLE: BuyMoreState = { request: { step: 'none' }, notice: null }

/** @param allowance - what the account service reported. @returns the account's credits, as {@link OpenPurchase} counts them. */
function creditsOf(allowance: AccountAllowance | undefined): number {
  return allowance?.creditsPercent ?? -1
}

/** @param allowance - what the account service reported. @returns whether the tile or the card may offer the purchase now. */
function offersMore({ buyCredits, usedUp }: AccountAllowance): boolean {
  return buyCredits !== undefined && (usedUp === true || buyCredits.low === true)
}

/**
 * @param account - the account settings plugin's account stream.
 * @param send - make the purchase at the account service and read the balance again, before it settles, also when the
 * request failed; returns what became of it, or null when the account is absent or changed.
 * @param refreshAccount - read the account again.
 * @returns the purchase's state, which follows no account yet.
 */
export function createBuyMore(
  account: HostObservable<AccountSnapshot>,
  send: (purchase: AccountCreditsPurchase) => Promise<AccountCreditsBought | null>,
  refreshAccount: () => Promise<void>,
): BuyMore {
  const state = createSnapshotStore<BuyMoreState>(IDLE)
  let notices = 0
  let open: OpenPurchase | undefined
  /** The account whose press or banner the state is about; undefined while its profile was not read. */
  let presser: AccountUserId | undefined
  let timer: number | undefined
  const readAgain = ([delay, ...later]: readonly number[]): void => {
    if (delay === undefined) return
    timer = window.setTimeout(() => {
      void refreshAccount()
      readAgain(later)
    }, delay)
  }
  const show = (request: BuyMoreRequest): void => {
    window.clearTimeout(timer)
    state.set({ ...state.getSnapshot(), request })
    if (request.step === 'pending' || request.step === 'unknown') readAgain(READ_AGAIN_MS)
  }
  const forget = (): void => {
    open = undefined
    show({ step: 'none' })
  }
  const end = (): void => {
    forget()
    state.set(IDLE)
  }
  const tell = (autoRecharge: boolean): void => {
    window.clearTimeout(timer)
    notices += 1
    state.set({ request: { step: 'none' }, notice: { id: notices, autoRecharge } })
  }
  const update = (): void => {
    const { request: { step }, notice } = state.getSnapshot()
    if (open === undefined && step === 'none' && notice === null) return
    const snapshot = account.getSnapshot()
    const id = accountId(snapshot)
    // A sign-out and the next sign-in can arrive as one state, whose profile alone tells them apart.
    const switched = id !== undefined && presser !== undefined && id !== presser
    if (switched || snapshot.view?.status !== 'credential-stored') {
      end()
      return
    }
    const allowance = signedInAllowance(snapshot)
    // While the balance loads, after a failed read, and until the press is answered, everything stays as it is.
    if (allowance === undefined || step === 'running') return
    if (open !== undefined && creditsOf(allowance) > open.credits) {
      const { rechargeOff, told } = open
      open = undefined
      // The page took the payment, it went through at last, or only the answer to the press was lost.
      if (!told) tell(rechargeOff && allowance.autoRecharge?.enabled === true)
    } else if (step !== 'none' && !offersMore(allowance)) forget()
  }
  return {
    state,
    press: async (offer, eachTime) => {
      if (state.getSnapshot().request.step === 'running') return
      const snapshot = account.getSnapshot()
      presser = accountId(snapshot)
      const asked: OpenPurchase = {
        press: open?.press ?? randomUUID() as AccountPurchaseId,
        credits: open?.credits ?? creditsOf(signedInAllowance(snapshot)),
        rechargeOff: offer.eachTime !== undefined || open?.rechargeOff === true, told: false,
      }
      open = asked
      const running: BuyMoreRequest = { step: 'running' }
      show(running)
      const terms = eachTime ? offer.eachTime : undefined
      const done = await send({ press: asked.press, cents: offer.cents, ...(terms === undefined ? {} : { eachTime: terms }) })
        .catch(() => 'failed' as const)
      // The account signed out or changed meanwhile.
      if (state.getSnapshot().request !== running) return
      if (done === null) forget()
      else if (done === 'failed') show({ step: 'failed' })
      else if (done.outcome === 'page') {
        show({ step: 'page', url: done.url })
        window.open(done.url, '_blank', 'noopener,noreferrer')
      } else if (done.outcome === 'bought') {
        // Until the balance reads with the usage, which a failed read delays, a press would find it bought already.
        open = { ...asked, told: true }
        tell(asked.rechargeOff && done.autoRecharge)
      } else {
        if (done.outcome === 'changed') open = undefined
        show({ step: done.outcome })
      }
      // The balance that was read while the press ran may say more than its answer.
      update()
    },
    dismiss: () => { state.set({ ...state.getSnapshot(), notice: null }) },
    follow: () => {
      const unfollow = account.subscribe(update)
      const focused = (): void => {
        const { step } = state.getSnapshot().request
        if (step === 'page' || step === 'pending' || step === 'unknown') void refreshAccount()
      }
      window.addEventListener('focus', focused)
      return () => {
        window.removeEventListener('focus', focused)
        unfollow()
        end()
      }
    },
  }
}

/** The purchase's state and its button, which the out-of-usage tile and the sidebar's card read. */
export interface BuyMoreInjected {
  readonly hooks: { readonly buyMore: HostObservable<BuyMoreState> }
  /** Buy the AI usage once, as {@link BuyMore.press} does. */
  readonly buyMore: (offer: AccountCreditsOffer, eachTime: boolean) => void
}

/**
 * @param offer - what the account can buy once.
 * @param recharge - the account's auto recharge, as the service reports it.
 * @param t - the account copy.
 * @returns about how many images or minutes of music the purchase makes, that it never expires, and that it charges the
 * saved card once, or, after a recharge failed, that it is paid on Stripe's page, which each press then opens.
 */
export function buyMoreText(
  { cents, images, musicMinutes }: AccountCreditsOffer, recharge: AccountAutoRecharge | undefined, t: Translate,
): string {
  const count = new Intl.NumberFormat(pageLanguage())
  const figures = { price: dollars(cents), images: count.format(images), minutes: count.format(musicMinutes) }
  return inARow([t('buyMoreMakes', figures), t(recharge?.failure === undefined ? 'buyMoreOnce' : 'buyMoreOnStripe')])
}

/**
 * @param recharge - the account's auto recharge, as the service reports it.
 * @param t - the account copy.
 * @returns that auto recharge, which is on, has charged as much this month as its owner allowed, and where to allow more
 * while that has it charge again; undefined while it still buys more by itself, while something else than its limit stops
 * it, and while it is off.
 */
export function limitReachedText(recharge: AccountAutoRecharge | undefined, t: Translate): string | undefined {
  if (recharge?.enabled !== true || recharge.capped !== true) return undefined
  const { choice, price } = recharge
  if (choice === undefined || price === undefined || choice.chargedCents + price.cents <= choice.limitCents) return undefined
  const reached = t('buyMoreLimitReached', { limit: dollars(choice.limitCents) })
  return higherLimitHelps(choice, price.cents) ? inARow([reached, t('buyMoreRaiseLimit')]) : reached
}

/** Props of {@link BuyMoreButton}. */
export interface BuyMoreButtonProps {
  /** What the button buys, as the words beside it say it. */
  readonly offer: AccountCreditsOffer
  /** Whether the box beside the button is ticked. */
  readonly eachTime: boolean
  readonly request: BuyMoreRequest
  /** Whether it is the main button where it stands. */
  readonly main: boolean
  readonly className: string | undefined
  /** The ids of the elements that say what the press does. */
  readonly describedBy: string
  readonly buyMore: BuyMoreInjected['buyMore']
  readonly t: Translate
}

/**
 * The button that buys the AI usage. A double click presses it once, and while a press is on its way a spinner takes the
 * place of its label.
 * @param props - what it buys and says, where it stands, and the last press.
 * @returns the button.
 */
export function BuyMoreButton({ offer, eachTime, request, main, className, describedBy, buyMore, t }: BuyMoreButtonProps): ReactNode {
  const press = useCallback((event: MouseEvent): void => {
    if (event.detail <= 1) buyMore(offer, eachTime)
  }, [buyMore, eachTime, offer])
  const label = t('buyMoreFor', { price: dollars(offer.cents) })
  const running = request.step === 'running'
  return (
    <Button variant={main ? 'primary' : 'outline'} size="sm" className={className} aria-label={label} aria-describedby={describedBy}
      aria-busy={running || undefined} aria-disabled={running || undefined} onClick={press}>
      <span className={resetCss.action}>
        <span className={resetCss.label}>{label}</span>
        {running && <IconLoadingOutlineRegular className={resetCss.spinner} />}
      </span>
    </Button>
  )
}

/** Props of {@link BuyMoreBox}. */
export interface BuyMoreBoxProps {
  /** The terms on which auto recharge turns on with the purchase. */
  readonly terms: AccountRechargeTerms
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
  /** Whether a press is on its way, which the box can change no more. */
  readonly disabled: boolean
  /** Whether the terms wait until the box is ticked, where there is little room. */
  readonly folded: boolean
  /** The class of the text around the box, whose size it takes. */
  readonly className: string | undefined
  /** The id of the terms, which also describe the button once the box is ticked. */
  readonly termsId: string
  readonly t: Translate
}

/**
 * The box that turns auto recharge on with the purchase, over its terms: what each recharge charges the card, when, the
 * most in a month, and where to turn it off.
 * @param props - the terms and the box's state.
 * @returns the box and the terms.
 */
export function BuyMoreBox({ terms, checked, onChange, disabled, folded, className, termsId, t }: BuyMoreBoxProps): ReactNode {
  const { belowCents, chargeCents, limitCents } = terms
  const values = { price: dollars(chargeCents), limit: dollars(limitCents) }
  const shown = checked || !folded
  return (
    <div className={`${css.box} ${className}`} role="group" aria-describedby={shown ? termsId : undefined}>
      <Checkbox checked={checked} onChange={onChange} disabled={disabled} label={t('buyMoreEachTime')} />
      <div aria-live="polite">
        {shown && <p id={termsId} className={css.terms}>
          {belowCents === 0 ? t('buyMoreTermsOut', values) : t('buyMoreTerms', { ...values, below: dollars(belowCents) })}
        </p>}
      </div>
    </div>
  )
}

/** Props of {@link BuyMoreNote}. */
export interface BuyMoreNoteProps {
  /** The account's auto recharge, as the service reports it. */
  readonly recharge: AccountAutoRecharge | undefined
  readonly request: BuyMoreRequest
  /** The class of a line that says how things stand. */
  readonly className: string | undefined
  /** The class of a line that says that something failed. */
  readonly warningClassName: string | undefined
  readonly t: Translate
}

/**
 * The one line under the purchase: what the last press came to, unless it worked, or else why an earlier charge turned
 * auto recharge off.
 * @param props - the account's auto recharge, the last press, and the classes of the line.
 * @returns the line, or null.
 */
export function BuyMoreNote({ recharge, request, className, warningClassName, t }: BuyMoreNoteProps): ReactNode {
  switch (request.step) {
    case 'none':
    case 'running': return recharge?.failure === undefined || recharge.enabled ? null
      : <p className={warningClassName}>{t('buyMoreRechargeStopped', { reason: recharge.failure })}</p>
    case 'failed': return <p className={warningClassName} role="alert">{t('buyMoreFailed')}</p>
    case 'changed': return <p className={warningClassName} role="alert">{t('buyMoreChanged')}</p>
    case 'pending': return <p className={className} role="status">{t('buyMorePending')}</p>
    case 'unknown': return <p className={className} role="status">{t('buyMoreUnknown')}</p>
    case 'page': return (
      <p className={className} role="status">
        {t('buyMorePage')} <a href={request.url} target="_blank" rel="noreferrer">{t('autoRechargeCardOpen')}</a>
      </p>
    )
    default: return assertNever(request, 'BuyMoreRequest')
  }
}

/** The purchase's state and the banner's dismissal, which the `shell.overlay` entry reads. */
export interface WasdengineBoughtMoreInjected {
  readonly hooks: { readonly buyMore: HostObservable<BuyMoreState> }
  readonly dismiss: () => void
}

/** Props of {@link WasdengineBoughtMore}: the purchase's state, the banner's dismissal, and the account copy. */
export type WasdengineBoughtMoreProps =
  PropsRuntime<'shell.overlay'> & PropsLocale<'settings.account'> & InjectFace<WasdengineBoughtMoreInjected>

/**
 * Show the banner while the `shell.overlay` seat exists, and keep the purchase's state on the account.
 * @param ctx - the account settings plugin's Client context.
 * @param buyMore - the purchase, which stays usable after the disposer ran and before another call.
 * @returns the disposer that withdraws the banner.
 */
export function wasdengineBoughtMore(ctx: Context, buyMore: BuyMore): () => void {
  return ctx.slots.inject('shell.overlay', () => {
    const withdraw = ctx.slots.register({
      name: 'shell.overlay', id: BOUGHT_MORE_ID, locale: 'settings.account',
      inject: (): WasdengineBoughtMoreInjected => ({ hooks: { buyMore: buyMore.state }, dismiss: buyMore.dismiss }),
    }, WasdengineBoughtMore)
    const unfollow = buyMore.follow()
    return () => {
      unfollow()
      withdraw()
    }
  })
}

/**
 * Render the banner that says that the AI usage is ready, and whether auto recharge is on with it, until it has faded.
 * @param props - composed slot props.
 * @returns the banner, portaled to the page's body, or null.
 */
export function WasdengineBoughtMore({ useBuyMore, dismiss, t }: WasdengineBoughtMoreProps): ReactNode {
  const notice = useBuyMore(state => state.notice)
  if (notice === null) return null
  return <Toast key={notice.id} tone="success" text={t(notice.autoRecharge ? 'buyMoreReadyAndOn' : 'buyMoreReady')} onDone={dismiss} />
}
