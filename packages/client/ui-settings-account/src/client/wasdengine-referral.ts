/**
 * WASD Engine's referral link for the plugins that share it, such as the banner over the games (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes): the link that the account's last balance read reported, with how many
 * friends it brought. The read ends a moment after the app starts, and the account's state is read again now and then, so
 * the last link stays meanwhile, and this computer's browser storage has it at the next start: what shows it is there at
 * once and does not push the page around it down each time.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountReferral } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'

/** The browser storage key of the last referral link. */
export const REFERRAL_STORAGE_KEY = 'wasd.referral'

/** The account's referral link, as other plugins read it. */
export interface KeptReferral {
  /**
   * The link that the signed-in account's last balance read reported; null while signed out, for an account without a
   * link, and until the account's first read on this computer.
   */
  readonly link: HostObservable<AccountReferral | null>
  /**
   * Follow the account.
   * @returns the disposer.
   */
  readonly follow: () => () => void
}

/**
 * Whether a value from the browser storage is a referral link, which another version of the app may have written.
 * @param value - the stored value.
 * @returns whether it has a link's address and counts.
 */
function isReferral(value: unknown): value is AccountReferral {
  if (typeof value !== 'object' || value === null) return false
  const { url, joined, onTheWay } = value as Partial<Record<keyof AccountReferral, unknown>>
  return typeof url === 'string' && typeof joined === 'number' && (onTheWay === undefined || typeof onTheWay === 'number')
}

/**
 * Keep the referral link that the account's last balance read reported, in this browser's localStorage too. A read that
 * fails or has not ended changes nothing; one that reports no link and a sign-out forget the link.
 * @param account - the account settings plugin's account stream.
 * @returns the link.
 */
export function createKeptReferral(account: HostObservable<AccountSnapshot>): KeptReferral {
  const link = createSnapshotStore<AccountReferral | null>(null, { persist: { name: REFERRAL_STORAGE_KEY } })
  if (!isReferral(link.getSnapshot())) link.set(null)
  const keep = (next: AccountReferral | null): void => {
    const last = link.getSnapshot()
    if (next?.url !== last?.url || next?.joined !== last?.joined || next?.onTheWay !== last?.onTheWay) link.set(next)
  }
  const read = (): void => {
    const { view, details } = account.getSnapshot()
    if (view?.status === 'signed-out') keep(null)
    else if (view !== undefined && details?.balance?.status === 'ready') keep(details.balance.referral ?? null)
  }
  return {
    link,
    follow: () => {
      const unfollow = account.subscribe(read)
      read()
      return unfollow
    },
  }
}
