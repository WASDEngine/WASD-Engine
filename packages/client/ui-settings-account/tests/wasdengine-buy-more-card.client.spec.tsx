// @vitest-environment jsdom
/**
 * WASD Engine's card at the sidebar foot that sells more AI usage, once (fork-owned drift spec; `wasdengine/FORK.md`
 * lists the fork changes): an account that the account service sells more AI usage sees it while its usage is used up,
 * unless auto recharge buys more with the next message, and, with a cross that closes it for the rest of the month,
 * already while the service says that the usage runs low. It says what the purchase makes, that the saved card is charged
 * once, and, once its box is ticked, on which terms auto recharge turns on with it; that auto recharge reached its limit;
 * and what became of the last press. It shows to nobody else, not while the account holds a usage reset that would give
 * usage back, not beside a question that the account is asked, and not in the rail. In the shipped Web client the card
 * shows above the AI usage row, buys through the account Remote, and a banner says that the usage is ready.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AccountAllowance, AccountAutoRecharge, AccountCreditsOffer, AccountDetails, AccountUsageResetId, AccountView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import {
  shownPurchase, WasdengineBuyMoreCard, type WasdengineBuyMoreCardInjected,
} from '../src/client/wasdengine-buy-more-card.tsx'
import type { BuyMoreRequest, BuyMoreState } from '../src/client/wasdengine-buy-more.tsx'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import { CLOSED_PROMOTIONS_STORAGE_KEY, type ClosedCardId } from '../src/client/wasdengine-promotion-card.tsx'
import type { QuestionStep } from '../src/client/wasdengine-question-card.tsx'
import {
  BUY_MORE_CARD_ID, BUY_MORE_CARD_ORDER, LOW_CREDITS_CARD_ORDER, RESUBSCRIBE_CARD_ORDER, wasdengineSidebarBuyMore,
} from '../src/client/wasdengine-sidebar-usage.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
  document.documentElement.lang = ''
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
type Language = keyof typeof branded
const REFRESHES = '2027-01-15T00:00:00Z'
const once: AccountCreditsOffer = {
  cents: 1000, images: 160, musicMinutes: 45, eachTime: { belowCents: 100, chargeCents: 1000, limitCents: 2000 },
}
const single: AccountCreditsOffer = { cents: 1000, images: 160, musicMinutes: 45 }
const choice = {
  belowCents: 100, belowMinCents: 100, belowMaxCents: 5000, chargeMinCents: 500, chargeMaxCents: 10_000, limitCents: 2000,
  limitStepCents: 500, maxCharges: 10, chargedCents: 2000,
}
const off: AccountAutoRecharge = { enabled: false, price: { cents: 1000, samePricePlan: 'pro' }, choice }
const on: AccountAutoRecharge = { ...off, enabled: true }
const stored: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' },
}
/** A Pro plan whose usage is used up, and one that runs low. */
const out: AccountAllowance = {
  remainingPercent: 0, remainingShare: 0, refreshesAt: REFRESHES, plan: 'pro', usedUp: true, buyCredits: once, autoRecharge: off,
}
const low: AccountAllowance = { ...out, remainingPercent: 20, remainingShare: 0.2, usedUp: false, buyCredits: { ...once, low: true } }
const CLOSED: ClosedCardId = `low-usage:${REFRESHES}`
const MAKES = '$10 makes about 160 images or 45 minutes of music. It never expires, and your saved card is charged once.'
const PAID_ON_STRIPE = '$10 makes about 160 images or 45 minutes of music. It never expires, and you pay once, on Stripe\'s page.'
const TERMS = '$10 each time you have less than $1 of AI usage left, at most $20 a month, until you turn it off in Settings.'
const EACH_TIME = 'Auto recharge: do this each time'

/** @param allowance - what the service reports. @returns a balance read that carries it. */
function ready(allowance: AccountAllowance): AccountDetails['balance'] {
  return { status: 'ready', value: [], bonusWallets: [], allowance }
}

/** @param allowance - what the service reports. @param view - the account's state. @returns the account stream's snapshot. */
function account(allowance: AccountAllowance, view: AccountView = stored): AccountSnapshot {
  return { view, details: { balance: ready(allowance) }, avatar: undefined, failed: false }
}

/** Mount the card as the sidebar foot renders it, with stand-ins for what its buttons do. */
function mount(snapshot: AccountSnapshot, { wide = true, language = 'en', question = null, closed = [], request = { step: 'none' } }: {
  wide?: boolean
  language?: Language
  question?: QuestionStep | null
  closed?: readonly ClosedCardId[]
  request?: BuyMoreRequest
} = {}) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const state: BuyMoreState = { request, notice: null }
  const face = { buyMore: vi.fn(), closePromotion: vi.fn() }
  const { container } = render(<WasdengineBuyMoreCard {...({} as GlobalStandardProps)} wide={wide}
    useAccount={selector => selector(snapshot)} useQuestionCard={selector => selector(question)}
    useClosedPromotions={selector => selector(closed)} useBuyMore={selector => selector(state)} {...face}
    t={makeTranslate(branded[language])} />)
  return { container, ...face }
}

describe('WASD Engine card that sells more AI usage at the sidebar foot', () => {
  it('sells an account that ran out more AI usage, once, and cannot be closed', () => {
    const { container, buyMore } = mount(account(out))
    const card = screen.getByRole('group', { name: "You're out of AI usage" })
    expect(card.getAttribute('data-wasdengine-buy-more')).toBe('out')
    expect(container.querySelector('[class*="undefined"], [class=""]')).toBeNull()
    expect(card.textContent).toBe(`You're out of AI usage${MAKES}${EACH_TIME}Buy for $10`)
    // The purchase is the card's only button.
    const button = within(card).getByRole('button', { name: 'Buy for $10', description: MAKES })
    expect(within(card).getAllByRole('button')).toEqual([button])
    fireEvent.click(button)
    expect(buyMore.mock.calls).toEqual([[once, false]])
  })

  it('says auto recharge\'s terms once its box is ticked, and turns it on with the purchase', () => {
    const { buyMore } = mount(account(out))
    expect(screen.queryByText(TERMS)).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: EACH_TIME }))
    fireEvent.click(screen.getByRole('button', { name: 'Buy for $10', description: `${MAKES} ${TERMS}` }))
    expect(buyMore.mock.calls).toEqual([[once, true]])
    fireEvent.click(screen.getByRole('checkbox'))
    expect(screen.queryByText(TERMS)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Buy for $10', description: MAKES }))
    expect(buyMore).toHaveBeenLastCalledWith(once, false)
  })

  it('warns an account that runs low, and closes for the rest of the month', () => {
    const { closePromotion } = mount(account(low))
    const card = screen.getByRole('group', { name: "You're running low on AI usage" })
    expect(card.getAttribute('data-wasdengine-buy-more')).toBe('low')
    expect(within(card).getByRole('button', { name: 'Buy for $10' })).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: branded.en.close }))
    expect(closePromotion.mock.calls).toEqual([[CLOSED]])
    cleanup()
    expect(mount(account(low), { closed: [CLOSED] }).container.childElementCount).toBe(0)
    cleanup()
    // The next month's usage runs low once more, and once it is used up, the card comes back all the same.
    mount(account({ ...low, refreshesAt: '2027-02-15T00:00:00Z' }), { closed: [CLOSED] })
    expect(screen.getByRole('group', { name: "You're running low on AI usage" })).toBeTruthy()
    cleanup()
    mount(account(out), { closed: [CLOSED] })
    expect(screen.getByRole('group', { name: "You're out of AI usage" })).toBeTruthy()
  })

  it('says that auto recharge reached its limit, and why it turned off', () => {
    mount(account({ ...out, buyCredits: single, autoRecharge: { ...on, capped: true } }))
    expect(screen.getByRole('group').textContent)
      .toBe(`You're out of AI usageAuto recharge has reached your limit of $20 a month. You can raise it in Settings.${MAKES}Buy for $10`)
    cleanup()
    mount(account({ ...out, autoRecharge: { ...off, failure: 'Your card was declined.' } }))
    expect(screen.getByText('Auto recharge turned off because its last charge failed: Your card was declined.').className).toMatch(/warning/u)
    // A press then charges no saved card.
    expect(screen.getByRole('button', { description: PAID_ON_STRIPE })).toBeTruthy()
  })

  it('says what became of the last press, which the tile in the chat may have made', () => {
    mount(account(out), { request: { step: 'failed' } })
    expect(screen.getByRole('alert').textContent).toBe("That didn't work. Try again, and you won't be charged twice.")
    cleanup()
    mount(account(low), { request: { step: 'running' } })
    expect(screen.getByRole('button', { name: 'Buy for $10' }).getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole<HTMLInputElement>('checkbox').disabled).toBe(true)
  })

  it('keeps away from accounts that need no purchase, that have a better way on, or that can buy none, and from the rail', () => {
    const { buyCredits: _buyCredits, ...unsold } = out
    const usageResets = { held: 1, next: 'reset-1' as AccountUsageResetId, usable: true }
    const cancelledPlan = { plan: 'pro', ended: false, monthlyCents: 1000, endsAt: REFRESHES } as const
    for (const allowance of [
      // Enough is left, or the next message buys more by itself.
      { ...low, buyCredits: once }, { ...out, buyCredits: single, autoRecharge: on },
      // A Free account, which the service offers Pro, and an Unlimited one.
      { ...unsold, plan: 'free' as const }, { ...unsold, unlimited: true as const },
      // A reset gives usage back for nothing, and a cancelled plan comes back with its own card.
      { ...out, usageResets }, { ...low, usageResets }, { ...low, cancelledPlan },
    ]) {
      expect(mount(account(allowance)).container.childElementCount, JSON.stringify(allowance)).toBe(0)
      cleanup()
    }
    expect(mount(account(out, { ...stored, status: 'signed-out' })).container.childElementCount).toBe(0)
    cleanup()
    expect(mount(account(out), { wide: false }).container.childElementCount).toBe(0)
    cleanup()
    for (const details of [{}, { balance: { status: 'failed' } }] as const) {
      expect(mount({ view: stored, details, avatar: undefined, failed: false }).container.childElementCount).toBe(0)
      cleanup()
    }
    // A reset that would change nothing now, and a cancelled plan once its usage is used up, leave the purchase.
    expect(shownPurchase({ ...out, usageResets: { ...usageResets, usable: false } }, [])).toEqual({ offer: once })
    expect(shownPurchase({ ...out, cancelledPlan }, [])).toEqual({ offer: once })
  })

  it('waits while the sidebar asks the account a question, and shows beside what the answer led to', () => {
    for (const step of ['ask', 'words'] as const) {
      expect(mount(account(out), { question: { step } }).container.childElementCount).toBe(0)
      cleanup()
    }
    mount(account(out), { question: { step: 'next' } })
    expect(screen.getByRole('group', { name: "You're out of AI usage" })).toBeTruthy()
  })

  it.each(Object.keys(branded) as Language[])('reads as plain sentences in %s, with the figures in place', (language) => {
    for (const allowance of [out, low, { ...out, buyCredits: single, autoRecharge: { ...on, capped: true } }] as const) {
      const { container } = mount(account(allowance), { language })
      const box = screen.queryByRole('checkbox')
      if (box !== null) fireEvent.click(box)
      expect(container.textContent).not.toMatch(/[{}]| {2}/u)
      expect(container.textContent).toMatch(/160/u)
      cleanup()
    }
  })

  it('registers the card above the one for a cancelled plan with the account face, and withdraws it', () => {
    const registrations: { options: Record<string, unknown>; component: unknown; disposed: boolean }[] = []
    const ctx = {
      slots: {
        inject: (_name: string, install: () => () => void) => install(),
        register: (options: Record<string, unknown>, component: unknown) => {
          const registration = { options, component, disposed: false }
          registrations.push(registration)
          return () => { registration.disposed = true }
        },
      },
    }
    const face: WasdengineBuyMoreCardInjected = {
      hooks: {
        account: createSnapshotStore<AccountSnapshot>(account(out)), questionCard: createSnapshotStore<QuestionStep | null>(null),
        closedPromotions: createSnapshotStore<readonly ClosedCardId[]>([]),
        buyMore: createSnapshotStore<BuyMoreState>({ request: { step: 'none' }, notice: null }),
      },
      buyMore: () => {}, closePromotion: () => {},
    }
    const withdraw = wasdengineSidebarBuyMore(ctx as never, face)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({
      name: 'sidebar.footer.action', id: BUY_MORE_CARD_ID, order: BUY_MORE_CARD_ORDER, locale: 'settings.account',
    })
    expect([BUY_MORE_CARD_ID, BUY_MORE_CARD_ORDER > LOW_CREDITS_CARD_ORDER, BUY_MORE_CARD_ORDER < RESUBSCRIBE_CARD_ORDER])
      .toEqual(['wasdengine-buy-more', true, true])
    expect(registration!.component).toBe(WasdengineBuyMoreCard)
    expect((registration!.options.inject as () => unknown)()).toBe(face)
    withdraw()
    expect(registration!.disposed).toBe(true)
  })
})

const assembled = createClientTest({ roster: webApp }, { mount: true })

/** @param item - an element of the sidebar's foot. @returns the entries of the foot that show something. */
function foot(item: HTMLElement): Element[] {
  const entry = item.closest('[data-slot-item]')
  expect(entry?.parentElement?.getAttribute('data-slot')).toBe('sidebar.footer.action')
  return [...entry?.parentElement?.children ?? []].filter(part => part.childElementCount > 0)
}

assembled('buys more AI usage through the account Remote above the AI usage row, and says so once the balance was read', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  const { getBalance, buyCredits } = c.mock.remote.account
  getBalance.mockResolvedValue(ok(ready(low)))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const card = await screen.findByRole('group', { name: "You're running low on AI usage" })
  const usage = screen.getByRole('link', { name: 'AI usage left: 20% · Refreshes January 15' })
  expect(foot(card)).toEqual([card.closest('[data-slot-item]'), usage.closest('[data-slot-item]')])

  // A press that failed reads the balance again, which tells whether the service did it all the same, before the card says so.
  const reads = getBalance.mock.calls.length
  buyCredits.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
  const told = Promise.withResolvers<Awaited<ReturnType<typeof getBalance>>>()
  getBalance.mockReturnValueOnce(told.promise)
  fireEvent.click(within(card).getByRole('checkbox', { name: EACH_TIME }))
  const button = within(card).getByRole('button', { name: 'Buy for $10' })
  fireEvent.click(button)
  await waitFor(() => { expect(getBalance).toHaveBeenCalledTimes(reads + 1) })
  expect(button.getAttribute('aria-busy')).toBe('true')
  expect(within(card).queryByRole('alert')).toBeNull()
  told.resolve(ok(ready(low)))
  expect((await within(card).findByRole('alert')).textContent).toBe("That didn't work. Try again, and you won't be charged twice.")

  buyCredits.mockResolvedValueOnce(ok({ outcome: 'bought', autoRecharge: true }))
  getBalance.mockResolvedValue(ok(ready({ ...low, buyCredits: single, creditsPercent: 100, autoRecharge: on })))
  fireEvent.click(button)
  expect(await screen.findByText('Your extra AI usage is ready, and auto recharge is on')).toBeTruthy()
  // The card is gone by then, and both presses were for the same purchase, on the terms that it named.
  expect(screen.queryByRole('group', { name: "You're running low on AI usage" })).toBeNull()
  const client: unknown = expect.objectContaining({ version: '0.0.0-test' })
  const purchase = { press: buyCredits.mock.calls[0]![0].press, cents: 1000, eachTime: once.eachTime }
  expect(buyCredits.mock.calls).toEqual([[purchase, client], [purchase, client]])
}, 60_000)

assembled('keeps the card closed for the month, in every window, once its cross was pressed', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  c.mock.remote.account.getBalance.mockResolvedValue(ok(ready(low)))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const card = await screen.findByRole('group', { name: "You're running low on AI usage" })
  fireEvent.click(within(card).getByRole('button', { name: branded.en.close }))
  await waitFor(() => { expect(screen.queryByRole('group', { name: "You're running low on AI usage" })).toBeNull() })
  expect(JSON.parse(localStorage.getItem(CLOSED_PROMOTIONS_STORAGE_KEY)!)).toEqual([[expect.any(String), CLOSED]])
}, 60_000)
