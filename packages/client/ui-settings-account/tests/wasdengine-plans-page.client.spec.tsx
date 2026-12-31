// @vitest-environment jsdom
/**
 * WASD Engine's plans page, as the card about an open payment for the account's plan opens it (fork-owned drift spec;
 * `wasdengine/FORK.md` lists the fork changes). On Desktop it opens in the app's account page view. On the Web it opens in
 * the browser, and the app reads the account and its notifications again each time it regains focus, until nothing is
 * left to pay; a read that fails does not end that. Only the card's own button leads there: one that names Account
 * settings opens those, and so does every card where no plans page can be opened. In the shipped client the card shows
 * above the account's name, one press opens the page, and the card is gone once the payment went through; on Desktop the
 * page's closing reads the account and its notifications again.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AccountAllowance, AccountDetails, AccountNotification, AccountNotificationId, AccountPlanPayment, AccountView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { AccountNotices, type AccountNoticesProps } from '../src/client/AccountNotices.tsx'
import { AccountPlatformHost, type AccountPlatformHostInjected } from '../src/client/AccountPlatformHost.tsx'
import type { AccountSectionInjected, AccountSnapshot } from '../src/client/AccountSection.tsx'
import type { AccountNotificationsOwnerProps } from '../src/client/account-ui.ts'
import { createPlansPage } from '../src/client/wasdengine-plans-page.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

const PLANS = 'https://wasdengine.example/top_up'
const stored: AccountView = {
  status: 'credential-stored', attempt: null, links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: PLANS },
}
const failed: AccountPlanPayment = { state: 'failed', plan: 'max', lastDay: '2027-01-14', holdsUsage: true }
const paid: AccountAllowance = { remainingPercent: 90, remainingShare: 0.9, refreshesAt: '2027-01-31T10:02:00Z', plan: 'max' }
const owing: AccountAllowance = { ...paid, remainingPercent: 4, planEndsAt: '2027-01-15T00:00:00Z', planPayment: failed }

/** @param allowance - what the service reports. @returns a balance read that carries it. */
function ready(allowance: AccountAllowance): AccountDetails['balance'] {
  return { status: 'ready', value: [], bonusWallets: [], allowance }
}

describe('WASD Engine plans page', () => {
  /** The page's opener over an account, whose state the test sets as a read would. */
  function opener(options: { desktop?: boolean; view?: AccountView } = {}) {
    let snapshot: AccountSnapshot = { view: options.view ?? stored, details: { balance: ready(owing) }, avatar: undefined, failed: false }
    let next: AccountDetails['balance'] = ready(owing)
    const openPlatformPage = vi.fn(() => () => {})
    const refreshAccount = vi.fn(async () => { await Promise.resolve(); snapshot = { ...snapshot, details: { balance: next } } })
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const page = createPlansPage({
      hooks: { account: { getSnapshot: () => snapshot, subscribe: () => () => {} } }, refreshAccount,
      ...options.desktop === true ? { openPlatformPage } : {},
    })
    /** Come back to the app, whose read of the account then reports `balance`. */
    const comeBack = async (balance: AccountDetails['balance']): Promise<number> => {
      next = balance
      window.dispatchEvent(new Event('focus'))
      await new Promise(resolve => setTimeout(resolve, 0))
      return refreshAccount.mock.calls.length
    }
    return { page, openPlatformPage, opened, comeBack }
  }

  it('opens in the app\'s account page view on Desktop, which reads the account again itself', async () => {
    const { page, openPlatformPage, opened, comeBack } = opener({ desktop: true })
    page.open()
    expect(openPlatformPage.mock.calls).toEqual([['top-up', expect.any(Function)]])
    expect(opened).not.toHaveBeenCalled()
    expect(await comeBack(ready(owing))).toBe(0)
  })

  it('opens in the browser on the Web, and reads the account on each return until nothing is left to pay', async () => {
    const { page, opened, comeBack } = opener()
    expect(await comeBack(ready(owing))).toBe(0)
    page.open()
    page.open()
    expect(opened.mock.calls).toEqual(Array(2).fill([PLANS, '_blank', 'noopener,noreferrer']))
    expect(await comeBack(ready(owing))).toBe(1)
    // A read that fails says nothing of the payment.
    expect(await comeBack({ status: 'failed' })).toBe(2)
    expect(await comeBack(ready({ ...owing, planPayment: { ...failed, state: 'confirm' } }))).toBe(3)
    expect(await comeBack(ready(paid))).toBe(4)
    expect(await comeBack(ready(owing))).toBe(4)
  })

  it('reads the account no more once the payment is on its way, or the plugin is gone', async () => {
    const { page, comeBack } = opener()
    page.open()
    expect(await comeBack(ready({ ...owing, planPayment: { ...failed, state: 'on-its-way' } }))).toBe(1)
    expect(await comeBack(ready(owing))).toBe(1)
    page.open()
    page.dispose()
    expect(await comeBack(ready(owing))).toBe(1)
  })

  it('opens nothing while the account names no page', async () => {
    const { page, opened, comeBack } = opener({ view: { ...stored, links: { ...stored.links, topUpUrl: '' } } })
    page.open()
    expect(opened).not.toHaveBeenCalled()
    expect(await comeBack(ready(owing))).toBe(0)
  })

  it('opens from the button of a card that names it, and Account settings from any other', () => {
    const openPlans = vi.fn()
    const openSettings = vi.fn()
    let openAccount: AccountNotificationsOwnerProps['openAccount'] = () => {}
    const renderSlot: AccountNoticesProps['renderSlot'] = (_name, owner) => {
      const value: object = owner
      openAccount = (value as AccountNotificationsOwnerProps).openAccount
      return null
    }
    const notices = (injected: { openPlans?: () => void }) => (
      <AccountNotices {...({} as GlobalStandardProps)} {...({} as AccountNoticesProps)} {...injected} renderSlot={renderSlot}
        openSettings={openSettings}
        useAccount={selector => selector({ view: stored, details: undefined, avatar: undefined, failed: false })} />
    )
    const { rerender } = render(notices({ openPlans }))
    openAccount('plans')
    expect([openPlans.mock.calls.length, openSettings.mock.calls.length]).toEqual([1, 0])
    openAccount('account')
    openAccount()
    expect([openPlans.mock.calls.length, openSettings.mock.calls]).toEqual([1, [['account'], ['account']]])
    rerender(notices({}))
    openAccount('plans')
    expect(openSettings).toHaveBeenCalledTimes(3)
  })
})

const composed = createClientTest({ roster: webApp })
const assembled = createClientTest({ roster: webApp }, { mount: true })

/** The card about the open payment, as the account service words it. */
const card: AccountNotification = {
  id: 'payment-1' as AccountNotificationId, createdAt: '2027-01-01T09:02:00Z', displayUntil: '2999-01-01T00:00:00Z',
  title: "Your Max plan payment didn't go through",
  body: 'Your bank declined $40. Pay with another card by January 14 to keep Max and start your full month.',
  actions: [{ label: 'Go to payment', style: 'primary', target: { type: 'app_route', name: 'plans' } }],
}

assembled('shows the card above the account\'s name, opens the plans page in one press, and takes the card off once it is paid', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  // The card reports that it was on the screen, which jsdom cannot tell.
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  // Settings scrolls its section's row into view, which jsdom cannot do either.
  Element.prototype.scrollIntoView = vi.fn()
  const opened = vi.spyOn(window, 'open').mockReturnValue(null)
  const c = await start()
  const { getBalance, getNotifications } = c.mock.remote.account
  getBalance.mockResolvedValue(ok(ready(owing)))
  getNotifications.mockResolvedValue(ok({ nextPollAfterSeconds: 3600, notifications: [card] }))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const button = await screen.findByRole('button', { name: 'Go to payment' })
  expect(screen.getByText(card.title)).toBeTruthy()
  fireEvent.click(button)
  expect(opened.mock.calls).toEqual([[PLANS, '_blank', 'noopener,noreferrer']])
  // Nothing is paid by the press, so the card stays, and Settings does not open.
  expect(screen.getByRole('button', { name: 'Go to payment' })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull()

  // Back from the payment: the service lists the card as one whose time is up, which takes it off the screen, and the
  // next one shows, whose button opens Account settings.
  getBalance.mockResolvedValue(ok(ready(paid)))
  const over = { ...card, displayUntil: '1970-01-01T00:00:00Z', title: '', body: '', actions: [] }
  const notice: AccountNotification = {
    ...card, id: 'notice-1' as AccountNotificationId, title: 'New in WASD Engine',
    actions: [{ label: 'Open your account', style: 'primary', target: { type: 'app_route', name: 'account' } }],
  }
  getNotifications.mockResolvedValue(ok({ nextPollAfterSeconds: 3600, notifications: [over, notice] }))
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => { expect(screen.queryByRole('button', { name: 'Go to payment' })).toBeNull() })
  expect(screen.queryByText(card.title)).toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: 'Open your account' }))
  expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeTruthy()
  expect(opened).toHaveBeenCalledOnce()
}, 60_000)

composed('reads the account and its notifications again once the page closes on Desktop', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  vi.stubGlobal('dshPlatform', { open: vi.fn(), setBounds: vi.fn(), close: vi.fn() })
  await c.reload('@deepseek-ai/dsh-client-ui-settings-account')
  /** What the plugin injects into the entry of `slot` that renders `component`. */
  const injectedOf = (slot: 'settings.notice' | 'shell.overlay', component: unknown): object =>
    c.ctx.slots.entries(slot).find(entry => entry.component === component)!.inject!()
  const notices = injectedOf('settings.notice', AccountNotices) as AccountSectionInjected
  const host = injectedOf('shell.overlay', AccountPlatformHost) as AccountPlatformHostInjected
  const { getBalance, getNotifications } = c.mock.remote.account
  getBalance.mockResolvedValue(ok(ready(owing)))
  getNotifications.mockResolvedValue(ok({ nextPollAfterSeconds: 3600, notifications: [card] }))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(notices.hooks.account.getSnapshot().details?.balance).toEqual(ready(owing)) })
  await vi.waitFor(() => { expect(getNotifications).toHaveBeenCalled() })
  await c.flush()
  getNotifications.mockClear()

  notices.openPlans!()
  expect(host.hooks.page.getSnapshot()).toEqual({ page: 'top-up' })
  expect(getNotifications).not.toHaveBeenCalled()
  getBalance.mockResolvedValue(ok(ready(paid)))
  host.closePage()
  await vi.waitFor(() => { expect(notices.hooks.account.getSnapshot().details?.balance).toEqual(ready(paid)) })
  await vi.waitFor(() => { expect(getNotifications).toHaveBeenCalledOnce() })
}, 60_000)
