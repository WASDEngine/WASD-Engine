// @vitest-environment jsdom
/**
 * WASD Engine's out-of-usage tile (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): a turn the
 * gateway refused because the account's AI usage is used up ends in the transcript with the tile, in place of Chat's
 * failure row and Failed status. While the account service reports the usage used up, the tile says why, a Free
 * account's free credits, or that another account got those of this computer, or the usage until the day it
 * refreshes, and offers more, each way in a part of its own with its button. A usage reset that the account holds comes
 * first, with until which day the next one works, if it expires, and its button opens the usage reset dialog. Then an
 * account on a paid plan gets more AI usage, once, with what it makes, that the saved card is charged once, and a box,
 * unticked, that turns auto recharge on with it, on the terms under the box; and then the next plan, for a Free account
 * through the offer that the service makes the account when there is one, with about how many images or minutes of music
 * it makes each month and its price. A Free account gets no purchase and no auto recharge. While auto recharge is on, a
 * part says that the next message buys more, at which price, and nothing else is sold; once it reached its limit, the
 * tile says so and sells more once again. While the payment for the plan is open, the tile says that alone, on every plan,
 * with until when it can be made and a button that opens the plans page, and offers nothing else, even what a service
 * still reports. On Desktop the plans page opens in the app's account page view; an offer's page,
 * and on the Web every page, opens in the browser, and the app reads the account again when it regains focus, until the
 * usage is back; a read that fails does not end it. The tile has no dismiss button, and once the account has usage it says
 * only why the turn stopped. The account quota notice of a refused turn reads the account again and gives way to the tile,
 * or shows upstream's quota Modal when the account still has usage or reports no allowance. The account service tells
 * other plugins whether the usage is used up.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalStandardProps, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { QuotaNoticeOwnerProps, TurnFailureOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {
  AccountAllowance, AccountCreditsOffer, AccountDetails, AccountPlanPayment, AccountUsageResetId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_USAGE_TILE_MESSAGES } from '../src/client/locales/wasdengine-usage-tile.ts'
import { createPlatformPages } from '../src/client/platform-pages.ts'
import type { BuyMoreRequest } from '../src/client/wasdengine-buy-more.tsx'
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
function mountTile(
  snapshot: AccountSnapshot,
  options: { desktop?: boolean; offer?: UsageTileOffer; request?: BuyMoreRequest; language?: keyof typeof branded } = {},
) {
  const pages = createPlatformPages()
  const open = vi.spyOn(pages, 'open')
  const refreshAccount = vi.fn(() => Promise.resolve())
  const buyMore = vi.fn<WasdengineUsageTileInjected['buyMore']>()
  const askUsageReset = vi.fn()
  const offerOf = vi.fn(() => options.offer)
  const state = { request: options.request ?? { step: 'none' as const }, notice: null }
  const tile = (current: AccountSnapshot) => (
    <WasdengineUsageTile {...({} as PropsRuntime<'conversation.chat.turn-failure.row'>)} matched={REFUSED}
      {...options.desktop === true ? { openPlatformPage: pages.open } : {}}
      useAccount={selector => selector(current)} useBuyMore={selector => selector(state)}
      refreshAccount={refreshAccount} buyMore={buyMore} askUsageReset={askUsageReset} offerOf={offerOf}
      t={makeTranslate(branded[options.language ?? 'en'])} />
  )
  const rendered = render(tile(snapshot))
  /** Render the tile again with the account as a later read reports it. */
  const read = (next: AccountSnapshot): void => { rendered.rerender(tile(next)) }
  return { open, refreshAccount, buyMore, askUsageReset, offerOf, read }
}

/**
 * What the tile shows, line by line in reading order: each button in brackets, the main one, which is solid, with a star,
 * and the box with whether it is ticked.
 */
const shown = (): string[] => [...screen.getByRole('region').querySelectorAll('p, label, button')].map((element) => {
  if (element.tagName === 'LABEL') return `${element.querySelector('input')!.checked ? '[x]' : '[ ]'} ${element.textContent}`
  if (element.tagName !== 'BUTTON') return element.textContent
  return /primary/u.test(element.className) ? `[* ${element.textContent}]` : `[${element.textContent}]`
})
const UNTIL = 'Your AI usage is used up until December 1'
const toPro = { plan: 'pro', monthlyCents: 1000, images: 160, musicMinutes: 45 } as const
const toMax = { plan: 'max', monthlyCents: 4000, images: 800, musicMinutes: 230 } as const
/** The purchase of more AI usage, once, while auto recharge is off, and what the tile says of it. */
const once: AccountCreditsOffer = {
  cents: 1000, images: 160, musicMinutes: 45, eachTime: { belowCents: 100, chargeCents: 1000, limitCents: 2000 },
}
const MAKES = '$10 makes about 160 images or 45 minutes of music. It never expires, and your saved card is charged once.'
const PURCHASE = [
  'Need more this month?', MAKES, '[ ] Auto recharge: do this each time',
  '$10 each time you have less than $1 of AI usage left, at most $20 a month, until you turn it off in Settings.',
]
/** The same after a recharge failed, when each press opens Stripe's page. */
const PAID_ON_STRIPE = PURCHASE.with(1, MAKES.replace('your saved card is charged once', 'you pay once, on Stripe\'s page'))
const MAX = ['Max plan', '$40 a month for about 800 images or 230 minutes of music. Cancel anytime.']
/** Auto recharge that its owner limited to $20 a month, of the $100 that the service allows. */
const choice = {
  belowCents: 100, belowMinCents: 100, belowMaxCents: 5000, chargeMinCents: 500, chargeMaxCents: 10_000, limitCents: 2000,
  limitStepCents: 500, maxCharges: 10, chargedCents: 2000,
}
const recharging = { enabled: true, price: { cents: 1000, samePricePlan: 'pro' }, choice } as const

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

  it('sells the top plan more AI usage, once, and says why auto recharge turned off', () => {
    const { plan: _plan, ...top } = pro
    const { buyMore, open } = mountTile(
      account({ ...top, buyCredits: once, autoRecharge: { ...recharging, enabled: false, failure: 'Your card was declined.' } }),
      { desktop: true },
    )
    expect(screen.getByRole('region').getAttribute('data-wasdengine-usage-tile')).toBe('more')
    expect(shown()).toEqual([
      UNTIL, ...PAID_ON_STRIPE, 'Auto recharge turned off: Your card was declined.', '[* Buy for $10]',
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Buy for $10' }))
    expect(buyMore.mock.calls).toEqual([[once, false]])
    expect(open).not.toHaveBeenCalled()
  })

  it('offers the top plan nothing while the service sells it nothing', () => {
    const { plan: _plan, ...top } = pro
    mountTile(account(top), { desktop: true })
    expect(shown()).toEqual([UNTIL])
  })

  it('offers a Free account Pro alone, at its price with about what it makes', () => {
    // An older service still reports auto recharge to Free accounts, which the tile then leaves out.
    mountTile(account({ ...free, nextPlan: toPro, autoRecharge: { enabled: false } }), { desktop: true })
    expect(shown()).toEqual([
      copy.usageTileCreditsTitle,
      'Pro plan', '$10 a month for about 160 images or 45 minutes of music. Cancel anytime.', '[* Upgrade]',
    ])
  })

  it('stops reading the account on return from the plans page once the usage is back', () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    const { refreshAccount, read } = mountTile(account(pro))
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileUpgrade }))
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledOnce()
    // The user upgraded, or the usage refreshed: the tile says only why the turn stopped and reads nothing more.
    act(() => { read(account({ ...pro, usedUp: false })) })
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledOnce()
    // Nor when the usage runs out again, before another press.
    act(() => { read(account(pro)) })
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledOnce()
  })

  it('goes on reading the account on return after a read that failed', () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    const { refreshAccount, read } = mountTile(account(pro))
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileUpgrade }))
    read({ ...account(pro), details: { balance: { status: 'failed' } } })
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledOnce()
    read(account(pro))
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledTimes(2)
  })

  it('words a Free account\'s Pro offer with its own terms beside what Pro makes each month', () => {
    mountTile(account({ ...free, nextPlan: toPro }), { offer: OFFER })
    expect(shown()).toEqual([
      copy.usageTileCreditsTitle,
      'Pro plan', 'About 160 images or 45 minutes of music each month.', OFFER.terms, `[* ${OFFER.label}]`,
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

  it('sells a Pro plan more AI usage, once, before it offers Max, each at its price with about what it makes', () => {
    mountTile(account({ ...pro, nextPlan: toMax, buyCredits: once, autoRecharge: { ...recharging, enabled: false } }), { desktop: true })
    expect(shown()).toEqual([UNTIL, ...PURCHASE, '[* Buy for $10]', ...MAX, '[Upgrade]'])
    cleanup()
    document.documentElement.lang = 'de'
    mountTile(account({ ...pro, nextPlan: { ...toMax, images: 1600 }, buyCredits: { ...once, images: 1200 } }), { desktop: true })
    // Figures, prices, and days are formatted in the page language; the price keeps its sign on its line.
    expect(shown()).toEqual([
      'Your AI usage is used up until 1. Dezember',
      'Need more this month?',
      '10\u00a0$ makes about 1.200 images or 45 minutes of music. It never expires, and your saved card is charged once.',
      '[ ] Auto recharge: do this each time',
      '10\u00a0$ each time you have less than 1\u00a0$ of AI usage left, at most 20\u00a0$ a month, until you turn it off in Settings.',
      '[* Buy for 10\u00a0$]',
      'Max plan', '40\u00a0$ a month for about 1.600 images or 230 minutes of music. Cancel anytime.', '[Upgrade]',
    ])
  })

  it('turns auto recharge on with the purchase only once its box is ticked, on the terms that it says', () => {
    const eachTime = { belowCents: 0, chargeCents: 2500, limitCents: 5000 }
    const terms = '$25 each time you run out, at most $50 a month, until you turn it off in Settings.'
    const offer = { ...once, eachTime }
    const { buyMore } = mountTile(account({ ...pro, buyCredits: offer }))
    expect(shown().slice(1, 5)).toEqual(['Need more this month?', MAKES, '[ ] Auto recharge: do this each time', terms])
    const box = screen.getByRole('checkbox', { name: 'Auto recharge: do this each time' })
    // The terms belong to the box, and to the button only once the box is ticked.
    expect(screen.getByRole('group', { description: terms }).contains(box)).toBe(true)
    const button = () => screen.getByRole('button', { name: 'Buy for $10' })
    fireEvent.click(button())
    expect(screen.getByRole('button', { description: `Need more this month? ${MAKES}` })).toBe(button())
    fireEvent.click(box)
    expect(shown()).toContain('[x] Auto recharge: do this each time')
    expect(screen.getByRole('button', { description: `Need more this month? ${MAKES} ${terms}` })).toBe(button())
    fireEvent.click(button())
    fireEvent.click(box)
    fireEvent.click(button())
    expect(buyMore.mock.calls).toEqual([[offer, false], [offer, true], [offer, false]])
  })

  it('says the next message buys more once auto recharge is on, and at which price, and sells nothing beside it', () => {
    const { eachTime: _eachTime, ...single } = once
    const next = 'Your next message buys more AI usage for $10.'
    mountTile(account({ ...pro, nextPlan: toMax, buyCredits: single, autoRecharge: recharging }), { desktop: true })
    expect(shown()).toEqual([UNTIL, 'Auto recharge', next, ...MAX, '[* Upgrade]'])
    cleanup()
    const { plan: _plan, ...top } = pro
    mountTile(account({ ...top, buyCredits: single, autoRecharge: recharging }), { desktop: true })
    expect(shown()).toEqual([UNTIL, 'Auto recharge', next])
    cleanup()
    // Without a price, which only an older service leaves out, nothing says what the next message costs.
    mountTile(account({ ...top, autoRecharge: { enabled: true } }), { desktop: true })
    expect(shown()).toEqual([UNTIL])
    cleanup()
    // A Free account that has it on from a plan before keeps it, and Pro stays the only offer.
    mountTile(account({ ...free, nextPlan: toPro, autoRecharge: recharging }), { desktop: true })
    expect(shown().slice(0, 4)).toEqual([copy.usageTileCreditsTitle, 'Auto recharge', next, 'Pro plan'])
  })

  it('says that auto recharge reached the limit its owner chose, where to raise it, and sells more once', () => {
    const { eachTime: _eachTime, ...single } = once
    const capped = { ...recharging, capped: true } as const
    const reached = 'Auto recharge has reached your limit of $20 a month.'
    mountTile(account({ ...pro, nextPlan: toMax, buyCredits: single, autoRecharge: capped }), { desktop: true })
    expect(shown()).toEqual([
      UNTIL, 'Need more this month?', `${reached} You can raise it in Settings.`, MAKES, '[* Buy for $10]', ...MAX, '[Upgrade]',
    ])
    cleanup()
    // The highest limit that the service allows can be raised no more.
    const highest = { ...capped, choice: { ...choice, limitCents: 10_000, chargedCents: 10_000 } }
    mountTile(account({ ...pro, buyCredits: single, autoRecharge: highest }), { desktop: true })
    expect(shown()[2]).toBe('Auto recharge has reached your limit of $100 a month.')
    cleanup()
    // A Free account that has it on from a plan before is told in a part of its own, since it can buy nothing once.
    mountTile(account({ ...free, nextPlan: toPro, autoRecharge: capped }), { desktop: true })
    expect(shown().slice(0, 4)).toEqual([
      copy.usageTileCreditsTitle, 'Auto recharge', `${reached} You can raise it in Settings.`, 'Pro plan',
    ])
    cleanup()
    // While it is off, its limit stops nothing.
    mountTile(account({ ...pro, buyCredits: once, autoRecharge: { ...capped, enabled: false } }), { desktop: true })
    expect(shown().slice(0, 5)).toEqual([UNTIL, ...PURCHASE])
  })

  it('says to a Free account, which has no switch, that auto recharge turned off because its charge failed', () => {
    const rechargeFailure = 'Your card was declined.'
    mountTile(account({ ...free, nextPlan: toPro, rechargeFailure }), { desktop: true })
    expect(shown().slice(0, 4)).toEqual([
      copy.usageTileCreditsTitle, 'Auto recharge', `Auto recharge turned off: ${rechargeFailure}`, 'Pro plan',
    ])
    expect(screen.queryByText(/turn it on again/iu)).toBeNull()
  })

  it('names a plan without a button where no page sells it', () => {
    const snapshot = account({ ...pro, nextPlan: toMax, buyCredits: once })
    const view = snapshot.view!
    mountTile({ ...snapshot, view: { ...view, links: { ...view.links, topUpUrl: '' } } })
    expect(shown().filter(line => line.startsWith('[*') || line.startsWith('[U'))).toEqual(['[* Buy for $10]'])
    expect(shown().slice(-2)).toEqual(MAX)
  })

  it('says under the purchase what became of the last press', () => {
    const bought = account({ ...pro, buyCredits: once, autoRecharge: { ...recharging, enabled: false, failure: 'Your card was declined.' } })
    for (const [step, role, text] of [
      ['failed', 'alert', "That didn't work. Try again, and you won't be charged twice."],
      ['changed', 'alert', 'Nothing was charged. Check the price here and try again.'],
      ['pending', 'status', 'Your payment is still going through. Your AI usage arrives once it does.'],
      ['unknown', 'status', "Stripe didn't say whether your payment went through. If it did, your AI usage arrives within a few minutes. If you try again, you won't be charged twice."],
    ] as const) {
      mountTile(bought, { request: { step } })
      expect(screen.getByRole(role).textContent).toBe(text)
      // It takes the place of why an earlier charge failed.
      expect(shown(), step).toEqual([
        UNTIL, ...PAID_ON_STRIPE, text, '[* Buy for $10]', copy.usageTileBiggerPlan, copy.usageTilePlanMore, '[Upgrade]',
      ])
      cleanup()
    }
  })

  it('offers a usage reset first, above the purchase and the plan and their prices, and asks before it uses one', () => {
    const offers = { ...pro, nextPlan: toMax, buyCredits: once } as const
    const { askUsageReset, open, buyMore } = mountTile(
      account({ ...offers, usageResets: { held: 1, next: RESET, usable: true } }), { desktop: true },
    )
    expect(screen.getByRole('region', { name: UNTIL })).toBeTruthy()
    const reset = "You have 1 usage reset. Use it to set this month's AI usage back to 100%."
    expect(shown()).toEqual([UNTIL, reset, '[* Use reset]', ...PURCHASE, '[Buy for $10]', ...MAX, '[Upgrade]'])
    fireEvent.click(screen.getByRole('button', { name: copy.usageResetUse, description: reset }))
    expect(askUsageReset).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: copy.usageTileUpgrade }))
    expect(open).toHaveBeenCalledWith('top-up', expect.any(Function))
    expect(buyMore).not.toHaveBeenCalled()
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

  describe('while the payment for the plan is open', () => {
    /** The account of a plan whose payment is open, which has used the part of the month that it can use until then. */
    const owing = (planPayment: AccountPlanPayment, more: Partial<AccountAllowance> = {}): AccountSnapshot => account({
      remainingPercent: 0, remainingShare: 0, refreshesAt: '2027-01-31T10:02:00+00:00', planEndsAt: '2027-01-15T00:00:00+00:00',
      plan: planPayment.plan, usedUp: true, planPayment, ...more,
    })
    const failed: AccountPlanPayment = { state: 'failed', plan: 'max', lastDay: '2027-01-14', holdsUsage: true }
    const USED_UP = 'Your AI usage is used up'
    const REST = "The rest of this month's AI usage starts as soon as the payment goes through."

    beforeEach(() => { vi.useFakeTimers({ now: new Date('2027-01-01T12:00:00Z'), toFake: ['Date'] }) })

    it.each([['pro', 'Pro'], ['max', 'Max'], ['ultra', 'Ultra']] as const)('says so on %s, with one button, which opens the plans page', (plan, name) => {
      const { open, buyMore } = mountTile(owing({ ...failed, plan }), { desktop: true })
      expect(screen.getByRole('region', { name: USED_UP }).getAttribute('data-wasdengine-usage-tile')).toBe('payment')
      const text = `Pay by January 14 to keep ${name}. ${REST}`
      expect(shown()).toEqual([USED_UP, `Your ${name} payment didn't go through`, text, '[* Go to payment]'])
      fireEvent.click(screen.getByRole('button', { name: 'Go to payment', description: `Your ${name} payment didn't go through ${text}` }))
      expect(open.mock.calls).toEqual([['top-up', expect.any(Function)]])
      expect(buyMore).not.toHaveBeenCalled()
    })

    it('offers nothing to buy and no reset beside it, even what a service still reports', () => {
      const { offerOf } = mountTile(owing(failed, {
        nextPlan: { ...toMax, plan: 'ultra', monthlyCents: 7500 }, buyCredits: once, autoRecharge: recharging,
        usageResets: { held: 1, next: RESET, usable: true }, rechargeFailure: 'Your card was declined.',
      }), { desktop: true, offer: OFFER })
      expect(shown()).toEqual([
        USED_UP, "Your Max payment didn't go through", `Pay by January 14 to keep Max. ${REST}`, '[* Go to payment]',
      ])
      expect(offerOf).not.toHaveBeenCalled()
    })

    it('asks to confirm a payment that the bank wants confirmed', () => {
      mountTile(owing({ ...failed, state: 'confirm' }), { desktop: true })
      expect(shown()).toEqual([
        USED_UP, 'Your bank wants you to confirm your Max payment', `Confirm it by January 14 to keep Max. ${REST}`, '[* Go to payment]',
      ])
    })

    it('has no button while there is nothing to pay', () => {
      mountTile(owing({ ...failed, state: 'on-its-way' }), { desktop: true })
      expect(shown()).toEqual([USED_UP, 'Your Max payment is on its way', `Banks can take a few days. ${REST}`])
      cleanup()
      mountTile(owing({ ...failed, state: 'ending' }), { desktop: true })
      expect(shown()).toEqual([USED_UP, "We're ending your Max plan", 'You owe nothing for it.'])
    })

    it('promises no more usage where none waits for the payment, and has no button where no page takes it', () => {
      const { holdsUsage: _holdsUsage, ...rest } = failed
      mountTile(owing(rest), { desktop: true })
      expect(shown()[2]).toBe('Pay by January 14 to keep Max.')
      cleanup()
      const snapshot = owing(rest)
      const view = snapshot.view!
      mountTile({ ...snapshot, view: { ...view, links: { ...view.links, topUpUrl: '' } } })
      expect(shown().at(-1)).toBe('Pay by January 14 to keep Max.')
    })

    it('opens the plans page in the browser on the Web, and says only why the turn stopped once the payment brought the usage back', () => {
      const opened = vi.spyOn(window, 'open').mockReturnValue(null)
      const { refreshAccount, read } = mountTile(owing(failed))
      fireEvent.click(screen.getByRole('button', { name: 'Go to payment' }))
      expect(opened).toHaveBeenCalledWith(PLANS, '_blank', 'noopener,noreferrer')
      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(refreshAccount).toHaveBeenCalledOnce()
      act(() => { read(account({ remainingPercent: 90, remainingShare: 0.9, refreshesAt: '2027-01-31T10:02:00+00:00', plan: 'max' })) })
      expect(screen.queryByRole('region')).toBeNull()
      expect(screen.getByText(copy.usageTileStopped)).toBeTruthy()
      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(refreshAccount).toHaveBeenCalledOnce()
    })

    it('joins its sentences and writes the day as each language does', () => {
      for (const [language, text] of [
        ['en', `Pay by January 14 to keep Max. ${REST}`],
        ['zh', '请最迟于1月14日付款，以保留 Max 套餐。付款完成后，本月其余的 AI 用量立即可用。'],
        ['ja', 'Max を続けるには、1月14日までにお支払いください。お支払いが完了すると、今月の残りの AI 使用量をすぐに使えます。'],
        ['es', 'Paga a más tardar el 14 de enero para conservar Max. El resto del uso de IA de este mes estará disponible en cuanto se complete el pago.'],
        ['fr', "Payez au plus tard le 14 janvier pour conserver Max. Le reste de l'utilisation d'IA de ce mois sera disponible dès que le paiement aura abouti."],
        ['de', 'Zahlen Sie bis zum 14. Januar, um Max zu behalten. Die restliche KI-Nutzung dieses Monats steht Ihnen zur Verfügung, sobald die Zahlung eingeht.'],
        ['ru', 'Оплатите не позднее 14 января, чтобы сохранить Max. Остальной лимит ИИ на этот месяц станет доступен, как только платеж пройдет.'],
        ['pt', 'Pague até 14 de janeiro para manter o Max. O restante do uso de IA deste mês fica disponível assim que o pagamento for concluído.'],
      ] as const) {
        document.documentElement.lang = language
        mountTile(owing(failed), { desktop: true, language })
        expect(shown()[2], language).toBe(text)
        cleanup()
      }
    })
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

  it('says that auto recharge uses no reset while the next message would buy more', () => {
    const { plan: _plan, ...top } = pro
    const { eachTime: _eachTime, ...single } = once
    const usageResets = { held: 1, next: RESET, usable: true }
    mountTile(account({ ...top, usageResets, buyCredits: single, autoRecharge: recharging }), { desktop: true })
    expect(shown().slice(2))
      .toEqual(['[* Use reset]', 'Auto recharge', 'Your next message buys more AI usage for $10.', copy.usageTileRechargeKeepsReset])
    cleanup()
    mountTile(account({ ...top, usageResets, buyCredits: single, autoRecharge: { ...recharging, capped: true } }), { desktop: true })
    expect(shown().slice(2)).toEqual([
      '[* Use reset]', 'Need more this month?',
      'Auto recharge has reached your limit of $20 a month. You can raise it in Settings.', MAKES, '[Buy for $10]',
    ])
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
  expect(tile()[0]!.inject!().buyMore).toBeTypeOf('function')
  await c.unload('@deepseek-ai/dsh-client-ui-settings-account')
  expect(tile()).toHaveLength(0)
  expect(status()).toHaveLength(0)
  expect(handoff()).toHaveLength(0)
}, 60_000)
