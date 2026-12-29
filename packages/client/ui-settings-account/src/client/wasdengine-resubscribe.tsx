/**
 * WASD Engine's card at the sidebar foot that takes a cancelled plan up again (fork-owned; `wasdengine/FORK.md` lists the
 * fork changes). It shows right above the AI usage row while the account service reports a plan that the account
 * cancelled, also after that plan ended, and one press of its button is all it takes. While the plan still runs, the
 * press makes it renew again, and nothing is charged before the day it would have ended. Once it ended, the press starts
 * it anew and charges the saved card at once, so the card then always shows that, and its button names the price. Each
 * press sends what the card said, and the service does that or nothing.
 *
 * The spinner stays until the balance was read again, so the card never shows what the press has changed. A banner at the
 * top of the window then says when the plan renews next. When no saved card could be charged, the service's plans page
 * opens in the browser, and the card links it and reads the account again each time the app regains focus. After a press
 * that failed, or that page, a balance read that reports a plan that renews brings the banner too, but one that reports
 * a plan that is still set to end, as while its payment is due, does not. In the collapsed rail
 * the card is a sparkle that opens the sidebar and never presses the button.
 */
import { useCallback, useId, type MouseEvent, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  Button, IconLoadingOutlineRegular, IconSparkleMedium, Toast, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `shell.overlay` slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the `useMediaQuery` standard prop merge.
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { AccountCancelledPlan, AccountResubscribed, AccountUserId } from '@deepseek-ai/dsh-deepseek-account/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { AccountSnapshot } from './AccountSection.tsx'
import { accountId, dollars, PLAN_NAMES, refreshDay, signedInAllowance } from './wasdengine-allowance.tsx'
import { SHORT_WINDOW, TOOLTIP_WIDTH } from './wasdengine-promotion-card.tsx'
import type { QuestionStep } from './wasdengine-question-card.tsx'
import cardCss from './wasdengine-promotion-card.module.css'
import rechargeCss from './wasdengine-recharge-card.module.css'
import resetCss from './wasdengine-usage-reset.module.css'
import css from './wasdengine-resubscribe.module.css'

type Translate = PropsLocale<'settings.account'>['t']

/** Id of the banner in `shell.overlay`. */
export const RESUBSCRIBED_ID = 'wasdengine-resubscribed'

/** What the last press of the button came to, while the card says so: `none` before the first and after one that worked. */
export type ResubscribeRequest =
  | { readonly step: 'none' | 'running' | 'failed' | 'changed' }
  | {
    /** No saved card could be charged, and a page of the service starts the plan. */
    readonly step: 'page'
    readonly url: string
  }

/** The plan that the account took up again, while the banner says so. */
export interface ResubscribedNotice {
  /** Counts the banners, so that each has its own time on screen. */
  readonly id: number
  readonly plan: AccountCancelledPlan['plan']
  /** When the plan renews next, as an ISO 8601 timestamp; absent while the service does not know. */
  readonly renewsAt?: string
}

/** What the card and the banner show. */
export interface ResubscribeState {
  readonly request: ResubscribeRequest
  /** Null while no banner shows. */
  readonly notice: ResubscribedNotice | null
}

/** The one button of a window that takes the account's cancelled plan up again. */
export interface Resubscribe {
  /** What the card and the banner show. */
  readonly state: HostObservable<ResubscribeState>
  /**
   * Take the plan up again; does nothing while another press is on its way.
   * @param shown - the plan as the card described it when the button was pressed.
   */
  readonly press: (shown: AccountCancelledPlan) => Promise<void>
  /** Take the banner down. */
  readonly dismiss: () => void
  /**
   * Follow the account: forget the last press once the account signs out, changes, or has no cancelled plan any more, and
   * read the account again when the window regains focus after a press sent the user to a page.
   * @returns the disposer, which also takes the banner down.
   */
  readonly follow: () => () => void
}

const IDLE: ResubscribeState = { request: { step: 'none' }, notice: null }

/**
 * @param account - the account settings plugin's account stream.
 * @param send - take the plan up again at the account service and read the balance again, before it settles, also when the
 * request failed; returns what became of the plan, or null when the account is absent or changed.
 * @param refreshAccount - read the account again.
 * @returns the button's state, which follows no account yet.
 */
export function createResubscribe(
  account: HostObservable<AccountSnapshot>,
  send: (shown: AccountCancelledPlan) => Promise<AccountResubscribed | null>,
  refreshAccount: () => Promise<void>,
): Resubscribe {
  const state = createSnapshotStore<ResubscribeState>(IDLE)
  let notices = 0
  /** The account whose press or banner the state is about; undefined while its profile was not read. */
  let presser: AccountUserId | undefined
  const show = (request: ResubscribeRequest): void => { state.set({ ...state.getSnapshot(), request }) }
  const welcome = (plan: ResubscribedNotice['plan'], renewsAt: string | undefined): void => {
    notices += 1
    state.set({ request: { step: 'none' }, notice: { id: notices, plan, ...(renewsAt === undefined ? {} : { renewsAt }) } })
  }
  const update = (): void => {
    const current = state.getSnapshot()
    if (current.request.step === 'none' && current.notice === null) return
    const snapshot = account.getSnapshot()
    const id = accountId(snapshot)
    // A sign-out and the next sign-in can arrive as one state, whose profile alone tells them apart.
    const switched = id !== undefined && presser !== undefined && id !== presser
    if (switched || snapshot.view?.status !== 'credential-stored') {
      state.set(IDLE)
      return
    }
    const allowance = signedInAllowance(snapshot)
    const { step } = current.request
    // While the balance loads, after a failed read, and while the card still offers the plan, it says what it said.
    if (allowance === undefined || allowance.cancelledPlan !== undefined || step === 'none' || step === 'running') return
    const { plan, planEndsAt, refreshesAt } = allowance
    const renews = plan !== undefined && plan !== 'free' && planEndsAt === undefined
    // The page started the plan, or only the answer to the press was lost.
    if ((step === 'page' || step === 'failed') && renews) welcome(plan, refreshesAt)
    else show({ step: 'none' })
  }
  return {
    state,
    press: async (shown) => {
      if (state.getSnapshot().request.step === 'running') return
      presser = accountId(account.getSnapshot())
      const running: ResubscribeRequest = { step: 'running' }
      show(running)
      const done = await send(shown).catch(() => 'failed' as const)
      // The account signed out or changed meanwhile.
      if (state.getSnapshot().request !== running) return
      if (done === null) show({ step: 'none' })
      else if (done === 'failed') show({ step: 'failed' })
      else if (done.outcome === 'changed') show({ step: 'changed' })
      else if (done.outcome === 'page') {
        show({ step: 'page', url: done.url })
        window.open(done.url, '_blank', 'noopener,noreferrer')
      } else welcome(done.plan, done.renewsAt)
      // The balance that was read while the press ran may say more than its answer.
      update()
    },
    dismiss: () => { state.set({ ...state.getSnapshot(), notice: null }) },
    follow: () => {
      const unfollow = account.subscribe(update)
      const focused = (): void => { if (state.getSnapshot().request.step === 'page') void refreshAccount() }
      window.addEventListener('focus', focused)
      return () => {
        window.removeEventListener('focus', focused)
        unfollow()
        state.set(IDLE)
      }
    },
  }
}

/** The account, the button's state, and the question's card, which the card reads, and what its buttons do. */
export interface WasdengineResubscribeCardInjected {
  readonly hooks: {
    readonly account: HostObservable<AccountSnapshot>
    readonly questionCard: HostObservable<QuestionStep | null>
    readonly resubscribe: HostObservable<ResubscribeState>
  }
  /**
   * Take the cancelled plan up again.
   * @param shown - the plan as the card describes it.
   */
  readonly takeUpAgain: (shown: AccountCancelledPlan) => void
  /** Open the sidebar from the collapsed rail, where the card has no room. */
  readonly openSidebar: () => void
}

/** Props of {@link WasdengineResubscribeCard}: the sidebar foot's column state, the injected face, and the account copy. */
export type WasdengineResubscribeCardProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'settings.account'> & InjectFace<WasdengineResubscribeCardInjected>

/** What the card says of a cancelled plan. */
interface CardWords {
  readonly title: string
  readonly text: string
  readonly button: string
}

/**
 * @param cancelled - the plan that the account cancelled.
 * @param t - the account copy.
 * @returns when the plan ends, or that it has ended; what taking it up again charges, and when; and the button's label.
 */
function cardWords({ plan: id, ended, monthlyCents, endsAt }: AccountCancelledPlan, t: Translate): CardWords {
  const plan = PLAN_NAMES[id]
  if (ended) {
    const price = dollars(monthlyCents)
    return { title: t('resubscribeEnded', { plan }), text: t('resubscribeCharges', { price }), button: t('resubscribeFor', { price }) }
  }
  const button = t('resubscribe')
  if (endsAt === undefined) return { title: t('resubscribeCancelled', { plan }), text: t('resubscribeFreeToday'), button }
  return { title: t('resubscribeEnds', { plan, date: refreshDay(endsAt) }), text: t('resubscribeFreeUntil'), button }
}

/**
 * What the last press came to, unless it worked.
 * @param props - the press, and the account copy.
 * @returns the line above the button, or null.
 */
function RequestNote({ request, t }: { readonly request: ResubscribeRequest; readonly t: Translate }): ReactNode {
  switch (request.step) {
    case 'none':
    case 'running': return null
    case 'failed': return <p className={rechargeCss.warning} role="alert">{t('resubscribeFailed')}</p>
    case 'changed': return <p className={rechargeCss.warning} role="alert">{t('resubscribeChanged')}</p>
    case 'page': return (
      <p className={rechargeCss.text} role="status">
        {t('resubscribePage')} <a href={request.url} target="_blank" rel="noreferrer">{t('autoRechargeCardOpen')}</a>
      </p>
    )
    default: return assertNever(request, 'ResubscribeRequest')
  }
}

/**
 * Render the card while the account has a plan that it cancelled: in the wide sidebar the card, and in the rail a sparkle
 * that opens the sidebar. In a short window, and beside a question, the button's tooltip has the sentence under the
 * title, except the one that says that the press charges the card.
 * @param props - composed slot props.
 * @returns the card, the rail's button, or null.
 */
export function WasdengineResubscribeCard({
  wide, useMediaQuery, useAccount, useQuestionCard, useResubscribe, takeUpAgain, openSidebar, t,
}: WasdengineResubscribeCardProps): ReactNode {
  const titleId = useId()
  const textId = useId()
  const short = useMediaQuery(SHORT_WINDOW)
  const cancelled = useAccount(snapshot => signedInAllowance(snapshot)?.cancelledPlan)
  const asked = useQuestionCard(card => card !== null)
  const request = useResubscribe(state => state.request)
  // A double click presses once, also when what the card says changes between its clicks.
  const press = useCallback((event: MouseEvent): void => {
    if (cancelled !== undefined && event.detail <= 1) takeUpAgain(cancelled)
  }, [cancelled, takeUpAgain])
  if (cancelled === undefined) return null
  const { title, text, button } = cardWords(cancelled, t)
  if (!wide) return (
    <Tooltip label={`${title}\n${text}`} delayMs={500} maxWidth={TOOLTIP_WIDTH}>
      <button type="button" className={`${cardCss.railUse} ${css.rail}`} aria-label={t('resubscribe')} onClick={openSidebar}
        data-wasdengine-resubscribe={request.step}>
        <IconSparkleMedium size={18} />
      </button>
    </Tooltip>
  )
  const compact = !cancelled.ended && (short || asked)
  const running = request.step === 'running'
  return (
    <div className={rechargeCss.card} role="group" aria-labelledby={titleId} data-wasdengine-resubscribe={request.step}>
      <span id={titleId} className={css.title}>{title}</span>
      <p id={textId} className={compact ? cardCss.visuallyHidden : rechargeCss.text}>{text}</p>
      <RequestNote request={request} t={t} />
      <Tooltip label={text} delayMs={500} maxWidth={TOOLTIP_WIDTH} disabled={!compact}>
        <Button variant="primary" size="sm" className={css.use} aria-label={button} aria-describedby={textId}
          aria-busy={running || undefined} aria-disabled={running || undefined} onClick={press}>
          <span className={resetCss.action}>
            <span className={resetCss.label}>{button}</span>
            {running && <IconLoadingOutlineRegular className={resetCss.spinner} />}
          </span>
        </Button>
      </Tooltip>
    </div>
  )
}

/** The button's state and the banner's dismissal, which the `shell.overlay` entry reads. */
export interface WasdengineResubscribedInjected {
  readonly hooks: { readonly resubscribe: HostObservable<ResubscribeState> }
  readonly dismiss: () => void
}

/** Props of {@link WasdengineResubscribed}: the button's state, the banner's dismissal, and the account copy. */
export type WasdengineResubscribedProps =
  PropsRuntime<'shell.overlay'> & PropsLocale<'settings.account'> & InjectFace<WasdengineResubscribedInjected>

/**
 * Show the banner while the `shell.overlay` seat exists, and keep the button's state on the account.
 * @param ctx - the account settings plugin's Client context.
 * @param resubscribe - the button's state, which stays usable after the disposer ran and before another call.
 * @returns the disposer that withdraws the banner.
 */
export function wasdengineResubscribed(ctx: Context, resubscribe: Resubscribe): () => void {
  return ctx.slots.inject('shell.overlay', () => {
    const withdraw = ctx.slots.register({
      name: 'shell.overlay', id: RESUBSCRIBED_ID, locale: 'settings.account',
      inject: (): WasdengineResubscribedInjected => ({ hooks: { resubscribe: resubscribe.state }, dismiss: resubscribe.dismiss }),
    }, WasdengineResubscribed)
    const unfollow = resubscribe.follow()
    return () => {
      unfollow()
      withdraw()
    }
  })
}

/**
 * Render the banner that welcomes the account back and says when its plan renews next, until it has faded.
 * @param props - composed slot props.
 * @returns the banner, portaled to the page's body, or null.
 */
export function WasdengineResubscribed({ useResubscribe, dismiss, t }: WasdengineResubscribedProps): ReactNode {
  const notice = useResubscribe(state => state.notice)
  if (notice === null) return null
  const { id, renewsAt } = notice
  const plan = PLAN_NAMES[notice.plan]
  return <Toast key={id} tone="success" onDone={dismiss}
    text={renewsAt === undefined ? t('resubscribed', { plan }) : t('resubscribedUntil', { plan, date: refreshDay(renewsAt) })} />
}
