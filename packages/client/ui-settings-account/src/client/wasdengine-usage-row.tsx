/**
 * WASD Engine's AI usage row at the sidebar foot (fork-owned; `wasdengine/FORK.md` lists the fork changes): while the
 * account service reports the allowance, the last footer row, right above the account row, shows how much of the
 * plan's monthly AI usage is left, in Settings › Account's words: a ring of the exact share left, the whole percent
 * left, and the day the usage refreshes, or that a Free account's credits do not, or on the Unlimited tier that the
 * account has no monthly limit. It names no dollar amount. The row links the website's account page, which shows the
 * same usage with the plan; the Desktop app's window-open handler opens it in the default browser, and the Web UI in a
 * new tab. In the collapsed rail the row is the ring alone, with the words in its tooltip.
 */
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { AccountAllowance } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import { allowancePercent, refreshLabel } from './wasdengine-allowance.tsx'
import css from './wasdengine-usage-row.module.css'

/** The account stream the row reads, from the account settings plugin's own snapshot. */
export interface WasdengineUsageRowInjected {
  hooks: { account: HostObservable<AccountSnapshot> }
}

/** Props of {@link WasdengineUsageRow}: the sidebar foot's column state, the account stream, and the account copy. */
export type WasdengineUsageRowProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'settings.account'> & InjectFace<WasdengineUsageRowInjected>

/**
 * The allowance the row shows: the last balance read's, while an account is signed in; absent while signed out, while
 * the balance loads, after a failed read, and when the service reports no allowance. The reference stays the same until
 * another read lands.
 * @param snapshot - the account stream's snapshot.
 * @returns the allowance, or undefined.
 */
function signedInAllowance(snapshot: AccountSnapshot): AccountAllowance | undefined {
  const balance = snapshot.details?.balance
  return snapshot.view?.status === 'credential-stored' && balance?.status === 'ready' ? balance.allowance : undefined
}

/**
 * The website's account page, which shows the plan and its AI usage: `/account` on the account service's origin, which
 * the Host derives its usage link from.
 * @param usageUrl - the Host's usage link.
 * @returns the account page's address.
 */
export function accountPageUrl(usageUrl: string): string {
  return new URL('/account', usageUrl).href
}

/**
 * A ring of the share of the AI usage left, in the brand mark's purple, which starts at the top and runs clockwise;
 * once nothing is left, the empty track turns amber. The Unlimited tier's ring is full.
 * @param props.allowance - what the account service reported.
 * @param props.size - rendered edge in pixels.
 * @returns the decorative ring svg.
 */
function UsageRing({ allowance, size }: { readonly allowance: AccountAllowance; readonly size: number }) {
  const share = allowance.unlimited === true ? 1 : allowance.remainingShare
  const center = size / 2
  const radius = center - 1.5
  return (
    <svg className={css.ring} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true"
      data-empty={share === 0 ? '' : undefined}>
      <circle className={css.track} cx={center} cy={center} r={radius} />
      {share > 0 && <circle className={css.arc} cx={center} cy={center} r={radius} pathLength={100}
        strokeDasharray={`${share * 100} 100`} transform={`rotate(-90 ${center} ${center})`} />}
    </svg>
  )
}

/**
 * Render the AI usage row: in the wide sidebar the ring, "AI usage left" with the percent, and the refresh day under
 * them; in the rail the ring alone. Nothing renders until a balance read reports the allowance.
 * @param props - composed slot props.
 * @returns the link to the account page, or null.
 */
export function WasdengineUsageRow({ wide, useAccount, t }: WasdengineUsageRowProps) {
  const allowance = useAccount(signedInAllowance)
  const usageUrl = useAccount(snapshot => snapshot.view?.links.usageUrl)
  if (allowance === undefined || usageUrl === undefined) return null
  const percent = allowancePercent(allowance, t)
  const refresh = allowance.unlimited === true ? t('allowanceNoLimit') : refreshLabel(allowance.refreshesAt, t)
  const summary = t('usageRowSummary', { percent, refresh })
  return (
    <Tooltip label={wide ? t('usageRowOpen') : summary} delayMs={500}>
      <a className={css.link} data-collapsed={!wide} href={accountPageUrl(usageUrl)} target="_blank"
        rel="noopener noreferrer" aria-label={summary}>
        <UsageRing allowance={allowance} size={wide ? 16 : 18} />
        {wide && (
          <span className={css.text}>
            <span className={css.header}>
              <span className={css.label}>{t('balance')}</span>
              <span className={css.value}>{percent}</span>
            </span>
            <span className={css.refresh}>{refresh}</span>
          </span>
        )}
      </a>
    </Tooltip>
  )
}
