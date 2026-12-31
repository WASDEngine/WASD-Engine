/**
 * WASD Engine's plans page, as a card above the account launcher opens it (fork-owned; `wasdengine/FORK.md` lists the
 * fork changes). When the payment for the account's plan failed, the account service says so in a card, one of its
 * notifications (`ui-account-notifications`), whose button opens the plans page, which takes the payment; the app
 * charges nothing. On Desktop the page opens in the app's account page view, which reads the account and its
 * notifications again once it closes. On the Web it opens in the browser, and the app reads both again each time it
 * regains focus, until nothing is left to pay, so that the card goes as soon as the user is back from paying.
 */
import type { AccountSectionInjected } from './AccountSection.tsx'
import { paymentDue, signedInAllowance } from './wasdengine-allowance.tsx'
import { accountKnown } from './wasdengine-usage-tile.tsx'

/** Opens the plans page, and follows what becomes of the payment that the user went there for. */
export interface PlansPage {
  /** Open the page; nothing happens while the account names none. */
  open(this: void): void
  /** Stop reading the account again for a page that is open in the browser. */
  dispose(this: void): void
}

/**
 * Make the opener of the plans page.
 * @param account - the account settings plugin's account stream, its page view, on Desktop, and its read of the account
 * and its notifications.
 * @returns the page's opener.
 */
export function createPlansPage(
  account: Pick<AccountSectionInjected, 'hooks' | 'openPlatformPage' | 'refreshAccount'>,
): PlansPage {
  const { hooks, openPlatformPage, refreshAccount } = account
  const dispose = (): void => { window.removeEventListener('focus', read) }
  const read = (): void => {
    void refreshAccount().then(() => {
      const snapshot = hooks.account.getSnapshot()
      if (accountKnown(snapshot) && !paymentDue(signedInAllowance(snapshot)?.planPayment)) dispose()
    })
  }
  return {
    open() {
      if (openPlatformPage !== undefined) {
        openPlatformPage('top-up', () => undefined)
        return
      }
      const url = hooks.account.getSnapshot().view?.links.topUpUrl
      if (url === undefined || url === '') return
      window.open(url, '_blank', 'noopener,noreferrer')
      window.addEventListener('focus', read)
    },
    dispose,
  }
}
