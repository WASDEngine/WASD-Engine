// @vitest-environment jsdom
/**
 * WASD Engine's out-of-usage tile (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): a turn the
 * gateway refused because the account's AI usage is used up ends in the transcript with the tile, in place of Chat's
 * failure row and Failed status. While the account service reports the usage used up, the tile says why, a Free
 * account's free credits, or that another account got those of this computer, or the usage until the day it
 * refreshes, and offers more, each way in a part of its own
 * with its button. A usage reset that the account holds comes first, with until which day the next one works, if it
 * expires, and its button opens the usage reset dialog; then come the offers: the next plan, for a Free account
 * through the offer that the service makes the account when there is one, with about how many images or minutes of music it
 * makes each month and its price, and auto recharge, which the top plan has alone, with what each recharge costs,
 * while the service reports it, before its button turns auto recharge on as Settings' switch does; once auto
 * recharge is on, or bought all it may this window, its part says so and offers no recharge. On Desktop the plans
 * page opens in the app's account page view; an offer's page, and on the Web every page, opens in the browser, and
 * the app reads the account again when it regains focus, until the usage is back, and after the card page also until
 * auto recharge reads as on; a read that fails ends neither. The tile has no dismiss button, and once the account
 * has usage it says only why the turn stopped. The account quota notice of a refused turn reads the account again
 * and gives way to the tile, or shows upstream's quota Modal when the account still has usage or reports no
 * allowance. The account service tells other plugins whether the usage is used up.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalStandardProps, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { QuotaNoticeOwnerProps, TurnFailureOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {
  AccountAllowance, AccountDetails, AccountUsageResetId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_USAGE_TILE_MESSAGES } from '../src/client/locales/wasdengine-usage-tile.ts'
import { createPlatformPages } from '../src/client/platform-pages.ts'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import { WasdengineUsageReset, type WasdengineUsageResetInjected } from '../src/client/wasdengine-usage-reset.tsx'
import {
  usageUsedUp, WasdengineQuotaHandoff, WasdengineUsageStatus, WasdengineUsageTile, type UsageTileOffer,
  type WasdengineUsageTileInjected,
} from '../src/client/wasdengine-usage-tile.tsx'

afterEach(() => { cleanup(); document.documentElement.lang = ''; vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
/** The reset that is used next, as the service names it. */
const RESET = 'reset-1' as AccountUsageResetId
const copy = branded.en
const PLANS = 'http://localhost:8081/top_up'
const OFFER: UsageTileOffer = {
  label: 'Try Pro for $1', terms: '$1 for your first month, then $10 a month. Cancel anytime.', url: 'http://localhost:8081/upgrade?plan=pro_offer',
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
type SetAutoRecharge = WasdengineUsageTileInjected['setAutoRecharge']

function mountTile(snapshot: AccountSnapshot, options: { desktop?: boolean; offer?: UsageTileOffer; change?: SetAutoRecharge } = {}) {
  const pages = createPlatformPages()
  const open = vi.spyOn(pages, 'open')
  const refreshAccount = vi.fn(() => Promise.resolve())
  const setAutoRecharge = vi.fn<SetAutoRecharge>(options.change ?? (enabled => Promise.resolve({ enabled })))
  const askUsageReset = vi.fn()
  const offerOf = vi.fn(() => options.offer)
  const tile = (current: AccountSnapshot) => (
    <WasdengineUsageTile {...({} as PropsRuntime<'conversation.chat.turn-failure.row'>)} matched={REFUSED}
      {...options.desktop === true ? { openPlatformPage: pages.open } : {}}
      useAccount={selector => selector(current)}
      refreshAccount={refreshAccount} setAutoRecharge={setAutoRecharge} askUsageReset={askUsageReset} offerOf={offerOf}
      t={makeTranslate(copy)} />
  )
  const rendered = render(tile(snapshot))
  /** Render the tile again with the account as a later read reports it. */
  const read = (next: AccountSnapshot): void => { rendered.rerender(tile(next)) }
  return { open, refreshAccount, setAutoRecharge, askUsageReset, offerOf, read }
}

/** What the tile shows, line by line in reading order: each button in brackets, the main one, which is solid, with a star. */
const shown = (): string[] => [...screen.getByRole('region').querySelectorAll('p, button')].map((element) => {
  if (element.tagName !== 'BUTTON') return element.textContent
  return /primary/u.test(element.className) ? `[* ${element.textContent}]` : `[${element.textContent}]`
})
const UNTIL = 'Your AI usage is used up until December 1'
const toPro = { plan: 'pro', monthlyCents: 1000, images: 160, musicMinutes: 45 } as const
const toMax = { plan: 'max', monthlyCents: 4000, images: 800, musicMinutes: 230 } as const

describe('WASD Engine out-of-usage tile', () => {
  it('tells a Free account its free credits are used up and opens the plans page in the app on Desktop', () => {
    const { open, offerOf } = mountTile(account(free), { desktop: true })
    const tile = screen.getByRole('region', { name: copy.usageTileCreditsTitle })
    expect(tile.getAttribute('data-wasdengine-usage-tile')).toBe('pro')
    expect(offerOf).toHaveBeenCalledWith(free, expect.any(Function))
    // The upgrade is the tile's only control: it has no dismiss button.
    expect(shown()).toEqual([copy.usageTileCreditsTitle, 'Pro plan', copy.usageTilePlanMore, '[* Upgrade]'])
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileUpgrade }))
    expect(open).toHaveBeenCalledWith('top-up', expect.any(Function))
  })

  it('tells a Free account that another one got this computer\'s free credits, how often it gives them, and where the rest is', () => {
    mountTile(account({ ...free, freeCreditRefused: true }), { desktop: true, offer: OFFER })
    const title = 'Another account got this computer\'s free AI credits'
    const rule = 'Each computer gets them once. To use what\'s left of them, sign in with that account.'
    expect(screen.getByRole('region', { name: title }).getAttribute('data-wasdengine-usage-tile')).toBe('pro')
    expect(shown()).toEqual([title, rule, 'Pro plan', OFFER.terms, `[* ${OFFER.label}]`])
    cleanup()
    // A usage reset that WASD Engine sent the account comes first, under the same words.
    mountTile(account({ ...free, freeCreditRefused: true, usageResets: { held: 1, next: RESET, usable: true } }))
    expect(shown().slice(0, 4)).toEqual([title, rule, 'You have 1 usage reset. Use it to fill your AI credits back up to 100%.', '[* Use reset]'])
  })

  it('shows the Pro offer that the service makes the account and opens its page in the browser, reading the account on return', () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const { open, refreshAccount } = mountTile(account(free), { desktop: true, offer: OFFER })
    expect(shown()).toEqual([copy.usageTileCreditsTitle, 'Pro plan', OFFER.terms, `[* ${OFFER.label}]`])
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
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileUpgrade }))
    expect(opened).toHaveBeenCalledWith(PLANS, '_blank', 'noopener,noreferrer')
  })

  it('tells a Pro plan the day its usage refreshes and offers a bigger plan, without the Pro offer', () => {
    const { open, offerOf } = mountTile(account(pro), { desktop: true, offer: OFFER })
    const tile = screen.getByRole('region', { name: UNTIL })
    expect(tile.getAttribute('data-wasdengine-usage-tile')).toBe('upgrade')
    expect(offerOf).not.toHaveBeenCalled()
    expect(shown()).toEqual([UNTIL, copy.usageTileBiggerPlan, copy.usageTilePlanMore, '[* Upgrade]'])
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileUpgrade }))
    expect(open).toHaveBeenCalledWith('top-up', expect.any(Function))
  })

  it('names no day on which the usage of a plan that is set to end refreshes, because it does not', () => {
    mountTile(account({ ...pro, planEndsAt: '2026-12-01T00:00:00Z' }), { desktop: true })
    expect(shown()).toEqual(['Your AI usage is used up', copy.usageTileBiggerPlan, copy.usageTilePlanMore, '[* Upgrade]'])
    cleanup()
    mountTile(account({ ...pro, planEndsAt: '2027-01-01T00:00:00Z' }), { desktop: true })
    expect(shown()[0]).toBe(UNTIL)
  })

  it('offers the top plan auto recharge, turned on from the tile, and shows why the last recharge failed', () => {
    const { plan: _plan, ...top } = pro
    const { setAutoRecharge, open } = mountTile(
      account({ ...top, autoRecharge: { enabled: false, failure: 'Your card was declined.' } }), { desktop: true },
    )
    expect(shown()).toEqual([
      UNTIL, 'Auto recharge', copy.usageTileRechargeBuys,
      'Auto recharge turned off because its last charge failed: Your card was declined. Turn it on again to save another card.',
      '[* Turn on]',
    ])
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileTurnOnRecharge }))
    expect(setAutoRecharge).toHaveBeenCalledWith(true)
    expect(open).not.toHaveBeenCalled()
  })

  it('leaves the top plan the plans page while the service reports no switch', () => {
    const { plan: _plan, ...top } = pro
    const { open } = mountTile(account(top), { desktop: true })
    expect(shown()).toEqual([UNTIL, 'Auto recharge', copy.usageTileRechargeBuys, '[* See plans]'])
    fireEvent.click(screen.getByRole('button', { name: copy.usageTilePlans }))
    expect(open).toHaveBeenCalledWith('top-up', expect.any(Function))
  })

  it('offers a Free account Pro, at its price with about what it makes, or more credits as they run out', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const cardUrl = 'http://localhost:8081/billing/checkout?session=cs_1'
    const { setAutoRecharge, refreshAccount } = mountTile(
      account({ ...free, nextPlan: toPro, autoRecharge: { enabled: false } }),
      { desktop: true, change: () => Promise.resolve({ enabled: false, cardUrl }) },
    )
    expect(shown()).toEqual([
      copy.usageTileCreditsTitle,
      'Pro plan', '$10 a month for about 160 images or 45 minutes of music. Cancel anytime.', '[* Upgrade]',
      'Auto recharge', copy.usageTileRechargeBuys, '[Turn on]',
    ])
    // Without a saved card, turning auto recharge on opens the card page in the browser, and returning reads the account.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.usageTileTurnOnRecharge })) })
    expect(setAutoRecharge).toHaveBeenCalledWith(true)
    expect(opened).toHaveBeenCalledWith(cardUrl, '_blank', 'noopener,noreferrer')
    expect(screen.getByRole('status').textContent).toContain(copy.autoRechargeCard)
    expect(screen.getByRole('link', { name: copy.autoRechargeCardOpen }).getAttribute('href')).toBe(cardUrl)
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledOnce()
  })

  it('stops reading the account on return from the card page once the usage is back, and drops the page', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    const cardUrl = 'http://localhost:8081/billing/checkout?session=cs_1'
    const usedUp = account({ ...pro, autoRecharge: { enabled: false } })
    const { refreshAccount, read } = mountTile(usedUp, { change: () => Promise.resolve({ enabled: false, cardUrl }) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.usageTileTurnOnRecharge })) })
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledOnce()
    // The usage refreshed, or the user upgraded instead, with auto recharge still off: the tile says only why the turn
    // stopped and reads nothing more.
    act(() => { read(account({ ...pro, usedUp: false, autoRecharge: { enabled: false } })) })
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledOnce()
    // When the usage runs out again, the tile offers auto recharge afresh, without the old card page.
    act(() => { read(usedUp) })
    expect(screen.queryByRole('link', { name: copy.autoRechargeCardOpen })).toBeNull()
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledOnce()
  })

  it('goes on reading the account on return after a read that failed, for the card page and the plans page', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    const cardUrl = 'http://localhost:8081/billing/checkout?session=cs_1'
    const usedUp = account({ ...pro, autoRecharge: { enabled: false } })
    const failed: AccountSnapshot = { ...usedUp, details: { balance: { status: 'failed' } } }
    for (const name of [copy.usageTileTurnOnRecharge, copy.usageTileUpgrade]) {
      const { refreshAccount, read } = mountTile(usedUp, { change: () => Promise.resolve({ enabled: false, cardUrl }) })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
      read(failed)
      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(refreshAccount, name).toHaveBeenCalledOnce()
      read(usedUp)
      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(refreshAccount, name).toHaveBeenCalledTimes(2)
      cleanup()
    }
  })

  it('words a Free account\'s Pro offer with its own terms beside what Pro makes each month', () => {
    mountTile(account({ ...free, nextPlan: toPro, autoRecharge: { enabled: false } }), { offer: OFFER })
    expect(shown()).toEqual([
      copy.usageTileCreditsTitle,
      'Pro plan', 'About 160 images or 45 minutes of music each month.', OFFER.terms, `[* ${OFFER.label}]`,
      'Auto recharge', copy.usageTileRechargeBuys, '[Turn on]',
    ])
  })

  it('words an offer of Pro at its price as the plan, and still opens the offer\'s page', () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const proOffer = { url: 'http://localhost:8081/upgrade?plan=pro_offer', monthlyCents: 1000, kind: 'full-price' } as const
    const offer = { label: copy.proOfferFullPrice, terms: '$10 a month. Cancel anytime.', url: proOffer.url }
    mountTile(account({ ...free, nextPlan: toPro, proOffer }), { desktop: true, offer })
    expect(shown()).toEqual([
      copy.usageTileCreditsTitle, 'Pro plan', '$10 a month for about 160 images or 45 minutes of music. Cancel anytime.', '[* Upgrade]',
    ])
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileUpgrade }))
    expect(opened).toHaveBeenCalledWith(proOffer.url, '_blank', 'noopener,noreferrer')
    cleanup()
    // Without what Pro makes each month, the offer's own words are all there is to say.
    mountTile(account({ ...free, proOffer }), { offer })
    expect(shown()).toEqual([copy.usageTileCreditsTitle, 'Pro plan', offer.terms, '[* Upgrade to Pro]'])
  })

  it('offers a Pro plan Max, at its price with about what it makes, or auto recharge', () => {
    document.documentElement.lang = 'de'
    mountTile(account({ ...pro, nextPlan: { ...toMax, images: 1600 }, autoRecharge: { enabled: false } }), { desktop: true })
    // Figures, prices, and days are formatted in the page language; the price keeps its sign on its line.
    expect(shown()).toEqual([
      'Your AI usage is used up until 1. Dezember',
      'Max plan', '40\u00a0$ a month for about 1.600 images or 230 minutes of music. Cancel anytime.', '[* Upgrade]',
      'Auto recharge', copy.usageTileRechargeBuys, '[Turn on]',
    ])
  })

  it('says what each recharge costs before its button turns auto recharge on, on every plan', () => {
    const price = { cents: 1000, samePricePlan: 'pro' } as const
    const costs = '$10 for more credits each time you run out.'
    for (const allowance of [{ ...free, nextPlan: toPro }, { ...pro, nextPlan: toMax }]) {
      const { setAutoRecharge } = mountTile(account({ ...allowance, autoRecharge: { enabled: false, price } }))
      expect(shown().slice(-3), allowance.plan).toEqual(['Auto recharge', costs, '[Turn on]'])
      // Assistive technology reads what the button turns on, and what it costs, with the button.
      const button = { name: copy.usageTileTurnOnRecharge, description: `Auto recharge ${costs}` }
      expect(screen.getByRole('button', button), allowance.plan).toBeTruthy()
      expect(setAutoRecharge).not.toHaveBeenCalled()
      cleanup()
    }
    const { plan: _plan, ...top } = pro
    // A saved card is charged the amount it was saved with, which the service reports.
    mountTile(account({ ...top, autoRecharge: { enabled: false, price: { cents: 2500 } } }))
    expect(shown()).toEqual([UNTIL, 'Auto recharge', '$25 for more credits each time you run out.', '[* Turn on]'])
  })

  it('turns auto recharge on with the terms that the service reports, which it says', async () => {
    const choice = { belowCents: 300, belowMinCents: 100, belowMaxCents: 5000, chargeMinCents: 500, chargeMaxCents: 10_000 }
    const { setAutoRecharge } = mountTile(account({ ...pro, autoRecharge: { enabled: false, price: { cents: 2500 }, choice } }))
    expect(shown().slice(-3))
      .toEqual(['Auto recharge', '$25 for more credits each time you have less than $3 of AI usage left.', '[Turn on]'])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.usageTileTurnOnRecharge })) })
    expect(setAutoRecharge.mock.calls).toEqual([[true, { belowCents: 300, chargeCents: 2500 }]])
  })

  it('names no price of a recharge while the service reports none, or while no recharge can follow', () => {
    const price = { cents: 1000, samePricePlan: 'pro' } as const
    for (const autoRecharge of [{ enabled: false }, { enabled: true }, { enabled: true, capped: true, price }] as const) {
      mountTile(account({ ...pro, autoRecharge }))
      expect(screen.getByRole('region').textContent, JSON.stringify(autoRecharge)).not.toContain('$')
      cleanup()
    }
  })

  it('says the next message buys more credits once auto recharge is on, and at which price, and offers no recharge', () => {
    const price = { cents: 1000, samePricePlan: 'pro' } as const
    mountTile(account({ ...pro, nextPlan: toMax, autoRecharge: { enabled: true, price } }), { desktop: true })
    expect(shown()).toEqual([
      UNTIL, 'Max plan', '$40 a month for about 800 images or 230 minutes of music. Cancel anytime.', '[* Upgrade]',
      'Auto recharge', "It's on. Your next message buys more credits for $10.",
    ])
    cleanup()
    const { plan: _plan, ...top } = pro
    mountTile(account({ ...top, autoRecharge: { enabled: true } }), { desktop: true })
    expect(shown()).toEqual([UNTIL, 'Auto recharge', copy.usageTileRechargeOn])
  })

  it('says auto recharge bought all it may this window, and offers only the upgrade', () => {
    mountTile(account({ ...pro, nextPlan: toMax, autoRecharge: { enabled: true, capped: true } }), { desktop: true })
    expect(shown()).toEqual([
      UNTIL, 'Max plan', '$40 a month for about 800 images or 230 minutes of music. Cancel anytime.', '[* Upgrade]',
      'Auto recharge', copy.usageTileRechargeCapped,
    ])
    cleanup()
    const { plan: _plan, ...top } = pro
    mountTile(account({ ...top, autoRecharge: { enabled: false, capped: true } }), { desktop: true })
    expect(shown()).toEqual([UNTIL, 'Auto recharge', copy.usageTileRechargeCapped, '[* See plans]'])
  })

  it('makes auto recharge the main button where no page offers the upgrade', () => {
    const snapshot = account({ ...pro, nextPlan: toMax, autoRecharge: { enabled: false } })
    const view = snapshot.view!
    mountTile({ ...snapshot, view: { ...view, links: { ...view.links, topUpUrl: '' } } })
    expect(shown().filter(line => line.startsWith('['))).toEqual(['[* Turn on]'])
  })

  it('says when auto recharge could not be turned on', async () => {
    mountTile(account({ ...pro, autoRecharge: { enabled: false } }), { change: () => Promise.reject(new Error('offline')) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.usageTileTurnOnRecharge })) })
    expect(screen.getByRole('alert').textContent).toBe(copy.autoRechargeError)
  })

  it('offers a usage reset first, above the offers and their prices, and asks before it uses one', () => {
    const offers = { ...pro, nextPlan: toMax, autoRecharge: { enabled: false, price: { cents: 1000, samePricePlan: 'pro' } } } as const
    const { askUsageReset, open, setAutoRecharge } = mountTile(
      account({ ...offers, usageResets: { held: 1, next: RESET, usable: true } }), { desktop: true },
    )
    expect(screen.getByRole('region', { name: UNTIL })).toBeTruthy()
    const reset = "You have 1 usage reset. Use it to set this month's AI usage back to 100%."
    expect(shown()).toEqual([
      UNTIL, reset, '[* Use reset]',
      'Max plan', '$40 a month for about 800 images or 230 minutes of music. Cancel anytime.', '[Upgrade]',
      'Auto recharge', '$10 for more credits each time you run out.', '[Turn on]',
    ])
    fireEvent.click(screen.getByRole('button', { name: copy.usageResetUse, description: reset }))
    expect(askUsageReset).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileUpgrade }))
    expect(open).toHaveBeenCalledWith('top-up', expect.any(Function))
    expect(setAutoRecharge).not.toHaveBeenCalled()
    expect(askUsageReset).toHaveBeenCalledOnce()
  })

  it('counts the resets, and speaks of a Free account\'s credits, beside its Pro offer', () => {
    document.documentElement.lang = 'de'
    mountTile(account({ ...free, nextPlan: toPro, usageResets: { held: 1200, next: RESET, usable: true } }), { offer: OFFER })
    // The count and the percent are formatted in the page language.
    expect(shown()).toEqual([
      copy.usageTileCreditsTitle,
      'You have 1.200 usage resets. Use one to fill your AI credits back up to 100\u00a0%.', '[* Use reset]',
      'Pro plan', 'About 160 images or 45 minutes of music each month.', OFFER.terms, `[${OFFER.label}]`,
    ])
    cleanup()
    document.documentElement.lang = ''
    mountTile(account({ ...free, usageResets: { held: 1, next: RESET, usable: true } }))
    expect(screen.getByText('You have 1 usage reset. Use it to fill your AI credits back up to 100%.')).toBeTruthy()
    cleanup()
    mountTile(account({ ...pro, usageResets: { held: 2, next: RESET, usable: true } }))
    expect(screen.getByText("You have 2 usage resets. Use one to set this month's AI usage back to 100%.")).toBeTruthy()
  })

  it('says until which day the reset used next works, under what it does', () => {
    vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z'), toFake: ['Date'] })
    mountTile(account({ ...free, usageResets: { held: 1, next: RESET, usable: true, expiresOn: '2027-01-31' } }))
    const does = 'You have 1 usage reset. Use it to fill your AI credits back up to 100%.'
    expect(shown().slice(0, 4)).toEqual([copy.usageTileCreditsTitle, does, 'Your reset expires on January 31.', '[* Use reset]'])
    expect(screen.getByRole('button', { name: copy.usageResetUse, description: `${does} Your reset expires on January 31.` })).toBeTruthy()
    cleanup()
    mountTile(account({ ...free, usageResets: { held: 2, next: RESET, usable: true, expiresOn: '2027-12-31' } }))
    expect(shown()[2]).toBe('Your next reset expires on December 31, 2027.')
  })

  it('says that auto recharge uses no reset while the next message would buy more credits', () => {
    const { plan: _plan, ...top } = pro
    const usageResets = { held: 1, next: RESET, usable: true }
    mountTile(account({ ...top, usageResets, autoRecharge: { enabled: true } }), { desktop: true })
    expect(shown().slice(2)).toEqual(['[* Use reset]', 'Auto recharge', copy.usageTileRechargeOn, copy.usageTileRechargeKeepsReset])
    cleanup()
    mountTile(account({ ...top, usageResets, autoRecharge: { enabled: false } }), { desktop: true })
    expect(shown().slice(2)).toEqual(['[* Use reset]', 'Auto recharge', copy.usageTileRechargeBuys, '[Turn on]'])
    cleanup()
    mountTile(account({ ...top, usageResets, autoRecharge: { enabled: true, capped: true } }), { desktop: true })
    expect(shown().slice(2)).toEqual(['[* Use reset]', 'Auto recharge', copy.usageTileRechargeCapped, '[See plans]'])
  })

  it('offers no reset that would change nothing, and none once the account has usage again', () => {
    mountTile(account({ ...pro, usageResets: { held: 1, next: RESET, usable: false } }), { desktop: true })
    expect(shown()).toEqual([UNTIL, copy.usageTileBiggerPlan, copy.usageTilePlanMore, '[* Upgrade]'])
    cleanup()
    const { read } = mountTile(account({ ...pro, usageResets: { held: 2, next: RESET, usable: true } }), { desktop: true })
    expect(shown()).toContain('[* Use reset]')
    const full: AccountAllowance = { ...pro, remainingPercent: 100, remainingShare: 1, usedUp: false }
    act(() => { read(account({ ...full, usageResets: { held: 1, next: RESET, usable: false } })) })
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(copy.usageTileStopped)).toBeTruthy()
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

  it('has its messages in every language, with the values that the English ones take', () => {
    const keys = Object.keys(WASDENGINE_USAGE_TILE_MESSAGES.en) as Array<keyof typeof WASDENGINE_USAGE_TILE_MESSAGES.en>
    const values = (message: string): string[] => (message.match(/\{\w+\}/gu) ?? []).sort()
    expect(Object.keys(WASDENGINE_USAGE_TILE_MESSAGES).sort()).toEqual(Object.keys(branded).sort())
    for (const [language, messages] of Object.entries(branded)) {
      for (const key of keys) {
        expect(values(messages[key]), `${language} ${key}`).toEqual(values(copy[key]))
        // Every amount comes from the service.
        expect(messages[key], `${language} ${key}`).not.toMatch(/[$¥]/u)
        if (language !== 'en') expect(messages[key], `${language} ${key}`).not.toBe(copy[key])
      }
      // What assistive technology calls the button contains what the button shows, for people who say it to press it.
      expect(messages.usageTileTurnOnRecharge.toLowerCase(), language).toContain(messages.usageTileTurnOn.toLowerCase())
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

describe('the usage as other plugins read it', () => {
  it('is used up for a signed-in account with none left, and unknown until its balance read settles', () => {
    expect(usageUsedUp(account(free))).toBe(true)
    expect(usageUsedUp(account(pro))).toBe(true)
    expect(usageUsedUp({ ...account(free), details: undefined })).toBeUndefined()
    expect(usageUsedUp({ ...account(free), details: {} })).toBeUndefined()
    const left: readonly AccountSnapshot[] = [
      account({ ...free, usedUp: false }), account({ ...free, unlimited: true }), account(),
      { ...account(), details: { balance: { status: 'failed' } } },
      { ...account(undefined, 'signed-out'), details: undefined }, { ...account(), view: undefined, details: undefined },
    ]
    expect(left.map(usageUsedUp)).toEqual(left.map(() => false))
  })

  it('is not used up while auto recharge buys more as the next turn starts, until it bought all it may', () => {
    for (const plan of [free, pro]) {
      expect(usageUsedUp(account({ ...plan, autoRecharge: { enabled: true } }))).toBe(false)
      expect(usageUsedUp(account({ ...plan, autoRecharge: { enabled: true, capped: true } }))).toBe(true)
      expect(usageUsedUp(account({ ...plan, autoRecharge: { enabled: false, failure: 'Your card was declined.' } }))).toBe(true)
    }
  })
})

const composition = createClientTest({ roster: webApp })

composition('tells other plugins when the account\'s AI usage is used up', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  c.mock.remote.account.getBalance.mockResolvedValue(ok(account(free).details!.balance!))
  const { usedUp } = c.ctx.accountUi
  expect(usedUp.getSnapshot()).toBe(false)
  const told: (boolean | undefined)[] = []
  const unfollow = usedUp.subscribe(() => { told.push(usedUp.getSnapshot()) })
  c.mock.streams.push('account/watch', { type: 'snapshot', state: account().view! })
  await vi.waitFor(() => { expect(usedUp.getSnapshot()).toBe(true) })
  // Unknown while the balance loads, so nothing that waits for usage shows before the read says there is none.
  expect(told).not.toContain(false)
  expect(told.at(0)).toBeUndefined()
  unfollow()
  const before = told.length
  c.mock.streams.push('account/watch', { type: 'snapshot', state: account(undefined, 'signed-out').view! })
  await vi.waitFor(() => { expect(usedUp.getSnapshot()).toBe(false) })
  expect(told).toHaveLength(before)
}, 60_000)

composition('opens the usage reset dialog from the tile', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  const held: AccountAllowance = { ...pro, usageResets: { held: 1, next: RESET, usable: true } }
  c.mock.remote.account.getBalance.mockResolvedValue(ok(account(held).details!.balance!))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: account().view! })
  await vi.waitFor(() => { expect(c.ctx.accountUi.usedUp.getSnapshot()).toBe(true) })
  const tile = c.ctx.slots.entries('conversation.chat.turn-failure.row').find(entry => entry.component === WasdengineUsageTile)!
  const dialog = c.ctx.slots.entries('shell.overlay').find(entry => entry.component === WasdengineUsageReset)!
  const { reset } = dialog.inject!().hooks as WasdengineUsageResetInjected['hooks']
  expect(reset.getSnapshot().question).toBeNull()
  const askUsageReset = tile.inject!().askUsageReset as WasdengineUsageTileInjected['askUsageReset']
  askUsageReset()
  expect(reset.getSnapshot().question).toEqual({ reset: RESET, allowance: held, held: 1, request: 'none' })
  expect(c.mock.remote.account.resetUsage).not.toHaveBeenCalled()
}, 60_000)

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
  const proOffer = { url: 'http://localhost:8081/upgrade?plan=pro_offer', monthlyCents: 1000, kind: 'first-month-price', firstMonthCents: 100 } as const
  expect(offerOf?.({ ...free, proOffer }, makeTranslate(copy)))
    .toEqual({ label: 'Try Pro for $1', terms: '$1 for your first month, then $10 a month. Cancel anytime.', url: proOffer.url })
  expect(offerOf?.(free, makeTranslate(copy))).toBeUndefined()
  expect(tile()[0]!.inject!().setAutoRecharge).toBeTypeOf('function')
  await c.unload('@deepseek-ai/dsh-client-ui-settings-account')
  expect(tile()).toHaveLength(0)
  expect(status()).toHaveLength(0)
  expect(handoff()).toHaveLength(0)
}, 60_000)
