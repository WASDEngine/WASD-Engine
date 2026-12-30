/**
 * WASD Engine's AI usage row at the sidebar foot (fork-owned; `wasdengine/FORK.md` lists the fork changes): while the
 * account service reports the allowance, the last footer row, right above the account row, shows how much of the plan's
 * monthly AI usage is left, in Settings › Account's words: a gauge of the exact share left, the whole percent left, and
 * the day the usage refreshes, or a cancelled plan's last day, or that a Free account's credits do not or that another
 * account got the free credits of this computer, and the credits left on top of the plan's usage, so what an account
 * buys shows at once; or on the Unlimited tier an infinity sign, Unlimited, and that the account has no monthly limit.
 * It names no dollar amount. The row links the website's account page, which shows the same usage with the plan; the
 * Desktop app's window-open handler opens it in the default browser, and the Web UI in a new tab. While the account
 * holds usage resets, a line under the link says how many, and until which day the next one works, if it expires, and
 * has the button that asks whether to use one; the line leaves the account's only reset to the promotion card while
 * that shows, which it does not beside a question that the account is asked. In the collapsed rail the row is the
 * visual alone, with the words in its tooltip, and the usage resets are their button's icon.
 */
import { useId } from 'react'
import { IconRefreshOutlineMedium, IconSparkleMedium, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { AccountAllowance, AccountUsageResets } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import {
  allowancePercent, countedResets, creditsLabel, nothingLeft, refreshLabel, resetsExpiry, signedInAllowance, usageResetNote,
} from './wasdengine-allowance.tsx'
import { shownPromotion, type ClosedCardId } from './wasdengine-promotion-card.tsx'
import type { QuestionStep } from './wasdengine-question-card.tsx'
import css from './wasdengine-usage-row.module.css'

/**
 * The account stream the row reads, from the account settings plugin's own snapshot, the question's card and the closed
 * cards, which say whether the promotion card shows, and the usage reset's dialog.
 */
export interface WasdengineUsageRowInjected {
  hooks: {
    account: HostObservable<AccountSnapshot>
    questionCard: HostObservable<QuestionStep | null>
    closedPromotions: HostObservable<readonly ClosedCardId[]>
  }
  /** Open the dialog that asks whether to use one of the account's usage resets. */
  askUsageReset: () => void
}

/** Props of {@link WasdengineUsageRow}: the sidebar foot's column state, the account stream, and the account copy. */
export type WasdengineUsageRowProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'settings.account'> & InjectFace<WasdengineUsageRowInjected>

/**
 * The website's account page, which shows the plan and its AI usage: `/account` on the account service's origin, which
 * the Host derives its usage link from.
 * @param usageUrl - the Host's usage link.
 * @returns the account page's address.
 */
export function accountPageUrl(usageUrl: string): string {
  return new URL('/account', usageUrl).href
}

/** Edge of the row's visual in pixels, in the wide column and the rail: the account row's avatar's. */
const VISUAL_SIZE = 24

/** Width of the gauge's ring in pixels. */
const RING_WIDTH = 2

/** Edge of the sparkle inside the gauge in pixels. */
const SPARKLE_SIZE = 12

/** The infinity sign of the Unlimited tier's badge, 13px wide and 6px tall about the badge's center. */
const INFINITY_PATH = 'M12 12C10.8 10 9.6 9 8.3 9 6.6 9 5.5 10.3 5.5 12s1.1 3 2.8 3c1.3 0 2.5-1 3.7-3 1.2-2 2.4-3 3.7-3 1.7 0 '
  + '2.8 1.3 2.8 3s-1.1 3-2.8 3c-1.3 0-2.5-1-3.7-3Z'

/**
 * The row's visual: a disc in the account row's avatar's 24px circle, so the two rows share an axis, tinted with the
 * brand mark's purple. On a metered plan it is a gauge of the share of the AI usage left, a ring around the AI sparkle
 * that starts at the top and runs clockwise over a neutral track; once nothing is left, no credits either, the disc,
 * the track, and the sparkle turn amber. On the Unlimited tier it is an infinity sign with no ring, since a full gauge
 * would suggest a limit.
 * @param props.allowance - what the account service reported.
 * @returns the decorative visual.
 */
function UsageVisual({ allowance }: { readonly allowance: AccountAllowance }) {
  const center = VISUAL_SIZE / 2
  const unlimited = allowance.unlimited === true
  const share = allowance.remainingShare
  const radius = center - RING_WIDTH / 2
  return (
    <span className={css.visual} aria-hidden="true" data-unlimited={unlimited ? '' : undefined}
      data-empty={!unlimited && nothingLeft(allowance) ? '' : undefined}>
      <svg width={VISUAL_SIZE} height={VISUAL_SIZE} viewBox={`0 0 ${VISUAL_SIZE} ${VISUAL_SIZE}`}>
        <circle className={css.disc} cx={center} cy={center} r={unlimited ? center : radius - RING_WIDTH / 2} />
        {unlimited
          ? <path className={css.infinity} d={INFINITY_PATH} />
          : <>
            <circle className={css.track} cx={center} cy={center} r={radius} />
            {share > 0 && <circle className={css.arc} cx={center} cy={center} r={radius} pathLength={100}
              strokeDasharray={`${share * 100} 100`} transform={`rotate(-90 ${center} ${center})`} />}
          </>}
      </svg>
      {!unlimited && <IconSparkleMedium size={SPARKLE_SIZE} />}
    </span>
  )
}

/** Edge of the usage resets' icon in the rail in pixels, as the Pro offer's there. */
const RESET_ICON_SIZE = 18

/**
 * The usage resets the account holds: in the wide sidebar how many, and until which day the next one works, if it
 * expires, under the row's words, beside the button that asks whether to use one, whose tooltip says what a reset does;
 * in the rail the button alone, as an icon, with that day in its tooltip. While all of the usage is left, the button does
 * nothing but say so.
 * @param props - the allowance and its resets, the column's state, the dialog's opener, and the account copy.
 * @returns the line, or the rail's button.
 */
function UsageResets({ allowance, resets, wide, askUsageReset, t }: {
  readonly allowance: AccountAllowance
  readonly resets: AccountUsageResets
  readonly wide: boolean
  readonly askUsageReset: () => void
  readonly t: WasdengineUsageRowProps['t']
}) {
  const noteId = useId()
  const { usable } = resets
  const note = usageResetNote(allowance, usable, t)
  const action = t('usageResetUse')
  const expires = resetsExpiry(resets, 'usageResetExpires', 'usageResetNextExpires', t)
  const withDay = (first: string): string => wide || expires === undefined ? first : t('usageResetJoined', { first, second: expires })
  return (
    <div className={css.resets} data-collapsed={!wide}>
      {wide && <span className={css.held}>
        <span>{countedResets(resets.held, 'usageResetHeldOne', 'usageResetHeldMany', t)}</span>
        {expires !== undefined && <span className={css.expires}>{expires}</span>}
      </span>}
      <Tooltip label={usable && !wide ? withDay(action) : note} delayMs={500} openOnClick={!usable}>
        {/* A native disabled button gets no hover or focus events, which the tooltip needs. */}
        <button type="button" className={css.use} aria-label={action} aria-describedby={noteId}
          aria-disabled={usable ? undefined : true} onClick={usable ? askUsageReset : undefined}>
          {wide ? t('usageResetUseShort') : <IconRefreshOutlineMedium size={RESET_ICON_SIZE} />}
        </button>
      </Tooltip>
      <span id={noteId} className={css.visuallyHidden}>{withDay(note)}</span>
    </div>
  )
}

/**
 * Render the AI usage row: in the wide sidebar the gauge, "AI usage left" with the percent, and the refresh day and the
 * credits left under them, or on the Unlimited tier the infinity sign, Unlimited, and that there is no monthly limit; in
 * the rail the visual alone. The usage resets, while the account holds any that the promotion card does not offer,
 * follow the link.
 * Nothing renders until a balance read reports the allowance.
 * @param props - composed slot props.
 * @returns the link to the account page and the usage resets, or null.
 */
export function WasdengineUsageRow({
  wide, useAccount, useQuestionCard, useClosedPromotions, askUsageReset, t,
}: WasdengineUsageRowProps) {
  const allowance = useAccount(signedInAllowance)
  const usageUrl = useAccount(snapshot => snapshot.view?.links.usageUrl)
  const asked = useQuestionCard(card => card !== null)
  const closed = useClosedPromotions(ids => ids)
  if (allowance === undefined || usageUrl === undefined) return null
  const resets = allowance.usageResets
  const onCard = !asked && resets?.held === 1 && shownPromotion(resets, closed) !== undefined
  const unlimited = allowance.unlimited === true
  const percent = allowancePercent(allowance, t)
  const details = [unlimited ? t('allowanceNoLimit') : refreshLabel(allowance, t)]
  if (!unlimited && allowance.creditsPercent !== undefined) details.push(creditsLabel(allowance.creditsPercent, t))
  const summary = t('usageRowSummary', { percent, refresh: details.join(' · ') })
  return (
    <div className={css.row} data-collapsed={!wide}>
      <Tooltip label={wide ? t('usageRowOpen') : summary} delayMs={500}>
        <a className={css.link} data-collapsed={!wide} href={accountPageUrl(usageUrl)} target="_blank"
          rel="noopener noreferrer" aria-label={summary}>
          <UsageVisual allowance={allowance} />
          {wide && (
            <span className={css.text}>
              <span className={css.header}>
                <span className={css.label}>{unlimited ? percent : t('balance')}</span>
                {!unlimited && <span className={css.value}>{percent}</span>}
              </span>
              {details.map(line => <span key={line} className={css.refresh}>{line}</span>)}
            </span>
          )}
        </a>
      </Tooltip>
      {resets !== undefined && !onCard && <UsageResets allowance={allowance} resets={resets} wide={wide}
        askUsageReset={askUsageReset} t={t} />}
    </div>
  )
}
