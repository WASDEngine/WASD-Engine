// @vitest-environment jsdom
/**
 * WASD Engine's out-of-usage tile (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): a turn the
 * gateway refused because the account's AI usage is used up ends in the transcript with the tile, in place of Chat's
 * failure row and Failed status. While the account service reports the usage used up, the tile says why, a Free
 * account's free credits or the usage until the day it refreshes, and offers more: Pro for a Free account, through the
 * offer of the account's A/B test when there is one, a bigger plan or auto recharge for Pro and Max, auto recharge for
 * the top plan. On Desktop the plans page opens in the app's account page view; an offer's page, and on the Web every
 * page, opens in the browser, and the app reads the account again when it regains focus. The tile has no dismiss
 * button, and once the account has usage it says only why the turn stopped. The account quota notice of a refused turn
 * reads the account again and gives way to the tile, or shows upstream's quota Modal when the account still has usage
 * or reports no allowance.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalStandardProps, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { QuotaNoticeOwnerProps, TurnFailureOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { AccountAllowance, AccountDetails } from '@deepseek-ai/dsh-deepseek-account/types'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_USAGE_TILE_MESSAGES } from '../src/client/locales/wasdengine-usage-tile.ts'
import { createPlatformPages } from '../src/client/platform-pages.ts'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import {
  WasdengineQuotaHandoff, WasdengineUsageStatus, WasdengineUsageTile, type UsageTileOffer, type WasdengineUsageTileInjected,
} from '../src/client/wasdengine-usage-tile.tsx'

afterEach(() => { cleanup(); document.documentElement.lang = ''; vi.restoreAllMocks() })

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
const copy = branded.en
const PLANS = 'http://localhost:8081/top_up'
const OFFER: UsageTileOffer = {
  label: 'Try Pro for free', terms: 'Free for 14 days, then $10 a month. Cancel anytime.', url: 'http://localhost:8081/upgrade?plan=pro_offer',
}
const free: AccountAllowance = { remainingPercent: 0, remainingShare: 0, plan: 'free', usedUp: true }
const pro: AccountAllowance = { remainingPercent: 0, remainingShare: 0, refreshesAt: '2026-12-01T00:00:00+00:00', plan: 'pro', usedUp: true }
/** The failure that elects the tile, as Chat offers it. */
const REFUSED: TurnFailureOwnerProps = { turn: 2, code: 'ACCOUNT_QUOTA', message: 'Usage limit reached' }

function account(allowance?: AccountAllowance, status: 'credential-stored' | 'signed-out' = 'credential-stored'): AccountSnapshot {
  const balance: AccountDetails['balance'] = { status: 'ready', value: [], bonusWallets: [], ...(allowance === undefined ? {} : { allowance }) }
  return {
    view: { status, attempt: null, links: { usageUrl: 'http://localhost:8081/usage', topUpUrl: PLANS } },
    details: { balance }, avatar: undefined, failed: false,
  }
}

/** Mount the tile as the failure seat of a refused turn renders it, with stand-ins for the account operations. */
function mountTile(snapshot: AccountSnapshot, options: { desktop?: boolean; offer?: UsageTileOffer } = {}) {
  const pages = createPlatformPages()
  const open = vi.spyOn(pages, 'open')
  const refreshAccount = vi.fn(() => Promise.resolve())
  const offerOf = vi.fn(() => options.offer)
  render(<WasdengineUsageTile {...({} as PropsRuntime<'conversation.chat.turn-failure.row'>)} matched={REFUSED}
    {...options.desktop === true ? { openPlatformPage: pages.open } : {}}
    useAccount={selector => selector(snapshot)}
    refreshAccount={refreshAccount} offerOf={offerOf} t={makeTranslate(copy)} />)
  return { open, refreshAccount, offerOf }
}

describe('WASD Engine out-of-usage tile', () => {
  it('tells a Free account its free credits are used up and opens the plans page in the app on Desktop', () => {
    const { open, offerOf } = mountTile(account(free), { desktop: true })
    const tile = screen.getByRole('region', { name: copy.usageTileCreditsTitle })
    expect(tile.textContent).toContain(copy.usageTileFreeBody)
    expect(tile.getAttribute('data-wasdengine-usage-tile')).toBe('pro')
    expect(offerOf).toHaveBeenCalledWith(free, expect.any(Function))
    // The offer's button is the tile's only control: it has no dismiss button.
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([copy.usageTileUpgradePro])
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileUpgradePro }))
    expect(open).toHaveBeenCalledWith('top-up', expect.any(Function))
  })

  it('shows the Pro offer of the account\'s A/B test and opens its page in the browser, reading the account on return', () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const { open, refreshAccount } = mountTile(account(free), { desktop: true, offer: OFFER })
    expect(screen.getByText(OFFER.terms!)).toBeTruthy()
    expect(screen.queryByRole('button', { name: copy.usageTileUpgradePro })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: OFFER.label }))
    expect(opened).toHaveBeenCalledWith(OFFER.url, '_blank', 'noopener,noreferrer')
    expect(open).not.toHaveBeenCalled()
    expect(refreshAccount).not.toHaveBeenCalled()
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledOnce()
  })

  it('opens the plans page in a new tab on the Web', () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    mountTile(account(free))
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileUpgradePro }))
    expect(opened).toHaveBeenCalledWith(PLANS, '_blank', 'noopener,noreferrer')
  })

  it('tells a Pro plan the day its usage refreshes and offers a bigger plan or auto recharge, without the Pro offer', () => {
    const { open, offerOf } = mountTile(account(pro), { desktop: true, offer: OFFER })
    const tile = screen.getByRole('region', { name: 'Your AI usage is used up until December 1' })
    expect(tile.textContent).toContain(copy.usageTilePaidBody)
    expect(tile.getAttribute('data-wasdengine-usage-tile')).toBe('upgrade')
    expect(offerOf).not.toHaveBeenCalled()
    expect(screen.queryByText(OFFER.terms!)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileUpgrade }))
    expect(open).toHaveBeenCalledWith('top-up', expect.any(Function))
  })

  it('offers the top plan auto recharge, and shows why the last recharge failed', () => {
    const { plan: _plan, ...top } = pro
    mountTile(account({ ...top, autoRecharge: { enabled: false, failure: 'Your card was declined.' } }), { desktop: true })
    const tile = screen.getByRole('region', { name: 'Your AI usage is used up until December 1' })
    expect(tile.textContent).toContain(copy.usageTileTopBody)
    expect(tile.textContent).toContain('Auto recharge turned off because its last charge failed: Your card was declined.')
    expect(screen.getByRole('button', { name: copy.usageTilePlans })).toBeTruthy()
  })

  it('says only why the turn stopped while usage is left, on Unlimited, signed out, or with no allowance reported', () => {
    mountTile(account({ ...free, usedUp: false }))
    mountTile(account({ ...free, unlimited: true }))
    mountTile(account(free, 'signed-out'))
    mountTile(account())
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getAllByText(copy.usageTileStopped)).toHaveLength(4)
  })

  it("announces why the refused turn stopped in place of Chat's Failed status", () => {
    render(<WasdengineUsageStatus {...({} as PropsRuntime<'conversation.chat.turn-failure.status'>)} matched={REFUSED}
      t={makeTranslate(copy)} />)
    expect(screen.getByRole('status').textContent).toBe(copy.usageTileStopped)
  })

  it('has its messages in every language, with the refresh day in the dated title', () => {
    expect(Object.keys(WASDENGINE_USAGE_TILE_MESSAGES).sort()).toEqual(Object.keys(branded).sort())
    for (const [language, messages] of Object.entries(branded)) {
      expect(messages.usageTileUntilTitle, language).toContain('{date}')
      if (language === 'en') continue
      for (const key of Object.keys(WASDENGINE_USAGE_TILE_MESSAGES.en) as Array<keyof typeof WASDENGINE_USAGE_TILE_MESSAGES.en>) {
        expect(messages[key], `${language} ${key}`).not.toBe(copy[key])
      }
    }
  })
})

/** Mount the account quota notice entry as the frame-wide chain renders it. */
function mountHandoff(initial: AccountSnapshot, read: AccountSnapshot = initial) {
  let snapshot = initial
  let rerender = (): void => {}
  const pages = createPlatformPages()
  const dismiss = vi.fn()
  const owner: QuotaNoticeOwnerProps = { code: 'ACCOUNT_QUOTA', message: 'Request quota exhausted.', dismiss, keepOpen: () => () => {} }
  // The read settles a tick later, as a remote read does; the test renders the new snapshot.
  const refreshAccount = vi.fn(async () => { await Promise.resolve(); snapshot = read })
  // Every render injects a new operation function, as an inject factory may.
  const element = () => (
    <WasdengineQuotaHandoff {...({} as GlobalStandardProps)} {...owner} matched={owner} openPlatformPage={pages.open}
      useAccount={selector => selector(snapshot)} usePlatformPage={selector => selector(pages.getSnapshot())}
      refreshAccount={() => refreshAccount()} t={makeTranslate(copy)} />
  )
  const rendered = render(element())
  rerender = () => { rendered.rerender(element()) }
  return { dismiss, refreshAccount, rerender }
}

describe('WASD Engine account quota notice', () => {
  it('gives way to the tile once the account reads as used up, reading the account once', async () => {
    const { dismiss, refreshAccount, rerender } = mountHandoff(account({ ...free, usedUp: false }), account(free))
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    act(() => { rerender() })
    expect(refreshAccount).toHaveBeenCalledOnce()
    expect(dismiss).toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows the quota Modal when the account still has usage after the read', async () => {
    const { dismiss } = mountHandoff(account({ ...free, usedUp: false }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(screen.getByRole('dialog', { name: copy.quotaTitle })).toBeTruthy()
    expect(dismiss).not.toHaveBeenCalled()
  })

  it('leaves an account whose service reports no allowance to the quota Modal at once', () => {
    mountHandoff(account())
    expect(screen.getByRole('dialog', { name: copy.quotaTitle })).toBeTruthy()
  })
})

const composition = createClientTest({ roster: webApp })

composition('registers the tile, with the sidebar\'s words for the Pro offer, in the failure seats of the transcript and the quota notice handoff, and removes them on unload', async ({ start }) => {
  const c = await start()
  await c.mock.streams.opened('account/watch', 1)
  const tile = () => c.ctx.slots.entries('conversation.chat.turn-failure.row').filter(entry => entry.component === WasdengineUsageTile)
  const status = () => c.ctx.slots.entries('conversation.chat.turn-failure.status')
    .filter(entry => entry.component === WasdengineUsageStatus)
  const handoff = () => c.ctx.slots.entries('shell.quota-notice').filter(entry => entry.component === WasdengineQuotaHandoff)
  expect(tile()).toHaveLength(1)
  expect(status()).toHaveLength(1)
  expect(handoff()).toHaveLength(1)
  // Both seats elect the account's quota failure only; an own key's quota keeps Chat's failure row.
  for (const entry of [tile()[0]!, status()[0]!]) {
    const select = entry.select as (owner: TurnFailureOwnerProps) => unknown
    expect(select(REFUSED)).toEqual(REFUSED)
    expect(select({ ...REFUSED, code: 'QUOTA' })).toBeNull()
    expect(select({ turn: 2, message: 'unavailable' })).toBeNull()
  }
  // The tile words a Free account's Pro offer as the sidebar's Pro button does, and has none to show without one.
  const offerOf = tile()[0]!.inject!().offerOf as WasdengineUsageTileInjected['offerOf']
  const proOffer = { url: 'http://localhost:8081/upgrade?plan=pro_offer', monthlyCents: 1000, kind: 'free-days', freeDays: 14 } as const
  expect(offerOf?.({ ...free, proOffer }, makeTranslate(copy)))
    .toEqual({ label: 'Try Pro for free', terms: 'Free for 14 days, then $10 a month. Cancel anytime.', url: proOffer.url })
  expect(offerOf?.(free, makeTranslate(copy))).toBeUndefined()
  await c.unload('@deepseek-ai/dsh-client-ui-settings-account')
  expect(tile()).toHaveLength(0)
  expect(status()).toHaveLength(0)
  expect(handoff()).toHaveLength(0)
}, 60_000)
