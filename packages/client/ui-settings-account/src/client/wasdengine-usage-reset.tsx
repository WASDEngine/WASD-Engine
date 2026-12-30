/**
 * WASD Engine's dialog that uses a usage reset (fork-owned; `wasdengine/FORK.md` lists the fork changes). The sidebar's
 * AI usage row, Settings › Account, and the out-of-usage tile that ends a refused turn each offer to use one of the
 * resets the account holds, and all open this one dialog, which the window's `shell.overlay` hosts, so it and what
 * became of the reset stay on screen when the Settings page closes or the tile takes its offer down. The dialog says how
 * much AI usage is left, as the last balance read reported it, what a reset does, and until which day the next one
 * works, if it expires, and uses one only once the user confirms; Cancel, Escape, and a click outside close it, except
 * while the account service uses the reset. The question keeps to the reset that was next when it was asked, however the
 * account's resets change meanwhile, so no press uses another one. A banner at the top of the window then says what
 * became of it: the usage is back to 100%, or all of it was left already, so the account keeps the reset, or the reset
 * was used elsewhere before, or it is not available any more. A request that fails leaves the dialog open to try again,
 * unless a balance read since names another reset and reports more usage left than the account had: then the service used
 * the reset and only its answer was lost, as when a later press finds the reset used. A reset that is gone alone may have
 * expired. The dialog closes when the account signs out or another one signs in.
 */
import { useCallback, type MouseEvent, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  Button, IconLoadingOutlineRegular, IconWarningOutlineRegular, Modal, Toast,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `shell.overlay` slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {
  AccountAllowance, AccountUsageResetId, AccountUsageResetOutcome, AccountUserId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import {
  accountId, countedResets, percentFormat, refreshDay, resetsExpiry, signedInAllowance, usageEndsAt,
} from './wasdengine-allowance.tsx'
import type { WasdengineUsageResetKey } from './locales/wasdengine-usage-reset.ts'
import css from './wasdengine-usage-reset.module.css'

type Translate = PropsLocale<'settings.account'>['t']

/** Id of the dialog and its banner in `shell.overlay`. */
export const USAGE_RESET_ID = 'wasdengine-usage-reset'

/** The question whether to use a usage reset, while the dialog asks it. */
export interface UsageResetQuestion {
  /** The account whose reset it asks about; undefined while its profile was not read. */
  readonly account: AccountUserId | undefined
  /** The reset it asks about, which stays the same until the question closes. */
  readonly reset: AccountUsageResetId
  /** The allowance it speaks of. */
  readonly allowance: AccountAllowance
  /** How many resets the account held as that allowance was read. */
  readonly held: number
  /** The request to use one: not made yet, running, or failed. */
  readonly request: 'none' | 'running' | 'failed'
}

/** What became of a usage reset, while the banner says so. */
export interface UsageResetNotice {
  /** Counts the banners, so that each has its own time on screen. */
  readonly id: number
  readonly outcome: AccountUsageResetOutcome
  /** Whether the reset was for a Free account's credits instead of a plan's monthly AI usage. */
  readonly credits: boolean
}

/** What the dialog and the banner show; null for each while it is closed. */
export interface UsageResetState {
  readonly question: UsageResetQuestion | null
  readonly notice: UsageResetNotice | null
}

/** The one usage reset dialog of a window, which every place that offers a reset opens. */
export interface UsageReset {
  /** What the dialog and the banner show. */
  readonly state: HostObservable<UsageResetState>
  /**
   * Ask whether to use a reset; does nothing unless the account holds one that would change anything now, and for one
   * that the service has reported gone, which the account can name until its balance is read again.
   */
  readonly ask: () => void
  /** Close the question, unless the reset is being used. */
  readonly cancel: () => void
  /** Use the reset that the question asks about; a second call while it is being used does nothing. */
  readonly confirm: () => Promise<void>
  /** Take the banner down. */
  readonly dismiss: () => void
  /**
   * Keep the open question on the account's latest balance read, as long as that names the same reset, and close it once
   * the account signs out or another one signs in.
   * @returns the disposer, which also closes the dialog and the banner.
   */
  readonly follow: () => () => void
}

const CLOSED: UsageResetState = { question: null, notice: null }

/**
 * @param account - the account settings plugin's account stream.
 * @param resetUsage - use the usage reset it is given and read the balance again, before it settles when the request
 * failed; returns what became of the reset, or null when the account is absent or changed.
 * @returns the closed dialog.
 */
export function createUsageReset(
  account: HostObservable<AccountSnapshot>, resetUsage: (reset: AccountUsageResetId) => Promise<AccountUsageResetOutcome | null>,
): UsageReset {
  const state = createSnapshotStore<UsageResetState>(CLOSED)
  let notices = 0
  /** The last reset whose request failed, which the service may have used without its answer arriving. */
  let unanswered: AccountUsageResetId | undefined
  /** The last reset that the service reported gone. */
  let gone: AccountUsageResetId | undefined
  const show = (question: UsageResetQuestion | null): void => { state.set({ ...state.getSnapshot(), question }) }
  const settle = ({ allowance, reset }: UsageResetQuestion, outcome: AccountUsageResetOutcome): void => {
    notices += 1
    if (outcome !== 'full') gone = reset
    state.set({ question: null, notice: { id: notices, outcome, credits: allowance.refreshesAt === undefined } })
  }
  const update = (): void => {
    const { question } = state.getSnapshot()
    if (question === null) return
    const snapshot = account.getSnapshot()
    const id = accountId(snapshot)
    // A sign-out and the next sign-in can arrive as one state, whose profile alone tells them apart.
    const switched = id !== undefined && question.account !== undefined && id !== question.account
    if (switched || snapshot.view?.status !== 'credential-stored') {
      show(null)
      return
    }
    const allowance = signedInAllowance(snapshot)
    if (question.request === 'running' || allowance === undefined || allowance === question.allowance) return
    const resets = allowance.usageResets
    if (resets?.next === question.reset) {
      if (resets.usable) show({ ...question, allowance, held: resets.held })
      return
    }
    // A reset that expired since is gone too, but only a used one gives usage back, to the account that asked.
    const used = id === question.account && allowance.remainingShare > question.allowance.remainingShare
    if (question.request === 'failed' && used) settle(question, 'used')
  }
  return {
    state,
    ask: () => {
      const snapshot = account.getSnapshot()
      const allowance = signedInAllowance(snapshot)
      const resets = allowance?.usageResets
      if (allowance === undefined || resets?.usable !== true || resets.next === gone || state.getSnapshot().question !== null) return
      show({ account: accountId(snapshot), reset: resets.next, allowance, held: resets.held, request: 'none' })
    },
    cancel: () => {
      if (state.getSnapshot().question?.request !== 'running') show(null)
    },
    confirm: async () => {
      const { question } = state.getSnapshot()
      if (question === null || question.request === 'running') return
      const running: UsageResetQuestion = { ...question, request: 'running' }
      show(running)
      const { reset } = running
      const outcome = await resetUsage(reset).catch(() => 'failed' as const)
      // A question that closed meanwhile belonged to an account that has signed out.
      if (state.getSnapshot().question !== running) return
      if (outcome === null) show(null)
      else if (outcome === 'failed') {
        unanswered = reset
        show({ ...running, request: 'failed' })
        update()
      } else settle(running, outcome === 'already' && reset === unanswered ? 'used' : outcome)
    },
    dismiss: () => { state.set({ ...state.getSnapshot(), notice: null }) },
    follow: () => {
      const unfollow = account.subscribe(update)
      return () => {
        unfollow()
        state.set(CLOSED)
      }
    },
  }
}

/**
 * The account once the service has answered a request to use a reset with `used` or `full`, until the balance is read
 * again: all of the usage is left, so a reset would change nothing now.
 * @param snapshot - the account stream's snapshot.
 * @returns the snapshot with all of the usage left; the same one when it reports no reset.
 */
export function withAllUsageLeft(snapshot: AccountSnapshot): AccountSnapshot {
  const balance = snapshot.details?.balance
  if (balance?.status !== 'ready' || balance.allowance?.usageResets === undefined) return snapshot
  const { usedUp, usageResets } = balance.allowance
  const allowance: AccountAllowance = {
    ...balance.allowance, remainingPercent: 100, remainingShare: 1, usageResets: { ...usageResets, usable: false },
    ...usedUp === undefined ? {} : { usedUp: false },
  }
  return { ...snapshot, details: { ...snapshot.details, balance: { ...balance, allowance } } }
}

/** The dialog's state and what the user does with it, which the `shell.overlay` entry reads. */
export interface WasdengineUsageResetInjected {
  hooks: { reset: HostObservable<UsageResetState> }
  cancel: () => void
  confirm: () => void
  dismiss: () => void
}

/** Props of {@link WasdengineUsageReset}: the dialog's state, what the user does with it, and the account copy. */
export type WasdengineUsageResetProps =
  PropsRuntime<'shell.overlay'> & PropsLocale<'settings.account'> & InjectFace<WasdengineUsageResetInjected>

/**
 * Show the usage reset dialog and its banner while the `shell.overlay` seat exists, and keep them on the account.
 * @param ctx - the account settings plugin's Client context.
 * @param reset - the dialog, which stays usable after the disposer ran and before another call.
 * @returns the disposer that withdraws both and closes the dialog.
 */
export function wasdengineUsageReset(ctx: Context, reset: UsageReset): () => void {
  return ctx.slots.inject('shell.overlay', () => {
    const withdraw = ctx.slots.register({
      name: 'shell.overlay', id: USAGE_RESET_ID, locale: 'settings.account',
      inject: (): WasdengineUsageResetInjected => ({
        hooks: { reset: reset.state }, cancel: reset.cancel, confirm: () => { void reset.confirm() }, dismiss: reset.dismiss,
      }),
    }, WasdengineUsageReset)
    const unfollow = reset.follow()
    return () => {
      unfollow()
      withdraw()
    }
  })
}

/** The dialog's text by what becomes of the usage without a reset, and by how much of it is left. */
const QUESTION_TEXTS = {
  refreshes: { left: 'usageResetMonthLeft', underOnePercent: 'usageResetMonthUnderOnePercent', usedUp: 'usageResetMonthUsedUp' },
  endsWithPlan: { left: 'usageResetEndingLeft', underOnePercent: 'usageResetEndingUnderOnePercent', usedUp: 'usageResetEndingUsedUp' },
  credits: { left: 'usageResetCreditsLeft', underOnePercent: 'usageResetCreditsUnderOnePercent', usedUp: 'usageResetCreditsUsedUp' },
} as const satisfies Readonly<Record<string, Readonly<Record<'left' | 'underOnePercent' | 'usedUp', WasdengineUsageResetKey>>>>

/**
 * @param endsAt - when the usage ends with its plan, if that is set to end.
 * @param refreshesAt - when the usage refreshes, if it does.
 * @returns what becomes of the usage without a reset.
 */
function withoutReset(endsAt: string | undefined, refreshesAt: string | undefined): keyof typeof QUESTION_TEXTS {
  if (endsAt !== undefined) return 'endsWithPlan'
  return refreshesAt === undefined ? 'credits' : 'refreshes'
}

/**
 * How much AI usage is left, or of a Free account's credits, and what a reset does to it; of the usage of a plan that is
 * set to end, which does not refresh any more, also that the plan still ends.
 * @param allowance - the allowance the question speaks of.
 * @param t - the account copy.
 * @returns the dialog's text.
 */
function questionText(allowance: AccountAllowance, t: Translate): string {
  const { remainingPercent, remainingShare, refreshesAt } = allowance
  const endsAt = usageEndsAt(allowance)
  const day = endsAt ?? refreshesAt
  const percent = percentFormat()
  const values = {
    // The service rounds the percent down, so what reads 0 while anything is left is less than 1%.
    percent: percent.format(Math.max(remainingPercent, 1) / 100),
    full: percent.format(1),
    ...(day === undefined ? {} : { date: refreshDay(day) }),
  }
  const texts = QUESTION_TEXTS[withoutReset(endsAt, refreshesAt)]
  if (remainingShare === 0) return t(texts.usedUp, values)
  return t(remainingPercent === 0 ? texts.underOnePercent : texts.left, values)
}

/**
 * @param notice - what became of the reset.
 * @param t - the account copy.
 * @returns the banner's text.
 */
function noticeText({ outcome, credits }: UsageResetNotice, t: Translate): string {
  if (outcome === 'none') return t('usageResetGone')
  if (outcome === 'already') return t('usageResetAlready')
  const full = percentFormat().format(1)
  if (outcome === 'full') return t('usageResetKept', { full })
  return t(credits ? 'usageResetCreditsDone' : 'usageResetMonthDone', { full })
}

/**
 * The question, over Cancel, which has the first focus so that a second press of Enter uses nothing, and the button
 * that uses the reset, whose spinner takes its label's place while the service does.
 * @param props - the question, what the user does with it, and the account copy.
 * @returns the open dialog.
 */
function UsageResetDialog({ question, cancel, confirm, t }: {
  readonly question: UsageResetQuestion
  readonly cancel: () => void
  readonly confirm: () => void
  readonly t: Translate
}) {
  const running = question.request === 'running'
  const failed = question.request === 'failed'
  const action = t('usageResetUse')
  // The second click of the double click that opened the dialog can land on this button.
  const use = useCallback((event: MouseEvent): void => { if (event.detail <= 1) confirm() }, [confirm])
  const { usageResets } = question.allowance
  const expires = usageResets === undefined ? undefined : resetsExpiry(usageResets, 'usageResetExpiresOne', 'usageResetExpiresMany', t)
  return (
    <Modal open title={countedResets(question.held, 'usageResetAskOne', 'usageResetAskMany', t)} closeLabel={t('close')}
      onClose={cancel} description={questionText(question.allowance, t)}
      footer={<>
        <Button variant="outline" className={css.button} data-modal-autofocus="" aria-disabled={running || undefined} onClick={cancel}>
          {t('cancel')}
        </Button>
        <Button variant="primary" className={css.button} aria-label={action} aria-busy={running} aria-disabled={running || undefined}
          onClick={use}>
          <span className={css.action}>
            <span className={css.label}>{action}</span>
            {running && <IconLoadingOutlineRegular className={css.spinner} />}
          </span>
        </Button>
      </>}>
      {expires !== undefined || failed
        ? <>
          {expires !== undefined && <p className={css.expires}>{expires}</p>}
          {failed && <p className={css.failed} role="alert">{t('usageResetError')}</p>}
        </>
        : undefined}
    </Modal>
  )
}

/**
 * Render the question while the dialog is open, and the banner that says what became of a reset until it has faded.
 * @param props - composed slot props.
 * @returns the dialog and the banner, both portaled to the page's body.
 */
export function WasdengineUsageReset({ useReset, cancel, confirm, dismiss, t }: WasdengineUsageResetProps): ReactNode {
  const question = useReset(state => state.question)
  const notice = useReset(state => state.notice)
  return <>
    {question !== null && <UsageResetDialog question={question} cancel={cancel} confirm={confirm} t={t} />}
    {notice !== null && <Toast key={notice.id} text={noticeText(notice, t)} onDone={dismiss}
      {...(notice.outcome === 'used' ? { tone: 'success' } : { icon: <IconWarningOutlineRegular size={18} /> })} />}
  </>
}
