// @vitest-environment jsdom
/**
 * WASD Engine's card at the sidebar foot that offers Pro once a Free account's AI usage runs low (fork-owned drift spec;
 * `wasdengine/FORK.md` lists the fork changes): from a quarter of the free AI usage down to the last of it, the card says
 * how much is left, that Pro gives more every month, and the offer's terms, and opens the offer's checkout. It shows to
 * no account with a plan, more or no usage left, a usable reset, a quiet offer, or a closed card, waits for the question
 * about the last checkout, and leaves the rail to the small offer. Every language has the words. In the shipped Web
 * client it takes the small offer's place until the user closes it.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AccountAllowance, AccountCheckoutVisitId, AccountDetails, AccountProOffer, AccountUsageResetId, AccountView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_LOW_CREDITS_MESSAGES } from '../src/client/locales/wasdengine-low-credits.ts'
import type { CheckoutCard } from '../src/client/wasdengine-checkout-question.tsx'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import {
  LOW_CREDITS_CARD, LOW_CREDITS_SHARE, WasdengineLowCreditsCard, type WasdengineLowCreditsCardInjected,
} from '../src/client/wasdengine-low-credits-card.tsx'
import { CLOSED_PROMOTIONS_STORAGE_KEY, type ClosedCardId } from '../src/client/wasdengine-promotion-card.tsx'
import {
  GAME_SERVERS_ROW_ORDER, LOW_CREDITS_CARD_ID, LOW_CREDITS_CARD_ORDER, RECHARGE_CARD_ORDER, wasdengineSidebarLowCreditsCard,
} from '../src/client/wasdengine-sidebar-usage.ts'

afterEach(() => {
  cleanup()
  localStorage.removeItem(CLOSED_PROMOTIONS_STORAGE_KEY)
  document.documentElement.lang = ''
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
const url = 'https://wasdengine.example/upgrade?plan=pro_offer'
const half: AccountProOffer = { url, monthlyCents: 1000, kind: 'first-month-percent-off', percentOff: 50 }
const TEXT = 'Pro gives you more every month. 50% off your first month, then $10 a month. Cancel anytime.'
const stored: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' },
}

/** @param more - what differs. @returns the allowance of a Free account with 24% left and the Pro offer. */
function low(more: Partial<AccountAllowance> = {}): AccountAllowance {
  return { remainingPercent: 24, remainingShare: 0.243, plan: 'free', proOffer: half, ...more }
}

/** @param allowance - what the service reports. @returns a balance read that carries it. */
function ready(allowance: AccountAllowance): AccountDetails['balance'] {
  return { status: 'ready', value: [], bonusWallets: [], allowance }
}

/** Mount the card as the sidebar foot renders it, in a window of the height. */
function mount(allowance: AccountAllowance | undefined, { wide = true, language = 'en', height = 900, card = null, closed = [], view = stored }: {
  wide?: boolean
  language?: keyof typeof branded
  height?: number
  card?: CheckoutCard | null
  closed?: readonly ClosedCardId[]
  view?: AccountView
} = {}) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const snapshot: AccountSnapshot = {
    view, details: allowance === undefined ? {} : { balance: ready(allowance) }, avatar: undefined, failed: false,
  }
  const close = vi.fn()
  const { container } = render(<WasdengineLowCreditsCard {...({} as GlobalStandardProps)} wide={wide}
    useMediaQuery={query => height <= Number(/^\(max-height: (\d+)px\)$/u.exec(query)?.[1])}
    useAccount={selector => selector(snapshot)} useCheckoutCard={selector => selector(card)}
    useClosedPromotions={selector => selector(closed)} closePromotion={close} t={makeTranslate(branded[language])} />)
  return { container, close }
}

describe('WASD Engine low usage card at the sidebar foot', () => {
  it('says how much is left and what Pro costs, opens the offer\'s page, and closes from its cross', () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const { container, close } = mount(low())
    const card = screen.getByRole('group', { name: '24% of your free AI usage is left' })
    expect(container.querySelector('[class*="undefined"], [class=""]')).toBeNull()
    expect(card.querySelector('p')?.textContent).toBe(TEXT)
    expect(card.querySelector('img')?.getAttribute('alt')).toBe('')
    fireEvent.click(within(card).getByRole('button', { name: 'Try Pro for 50% off', description: TEXT }))
    expect(opened).toHaveBeenCalledExactlyOnceWith(url, '_blank', 'noopener,noreferrer')
    fireEvent.click(within(card).getByRole('button', { name: 'Close' }))
    expect(close).toHaveBeenCalledExactlyOnceWith(LOW_CREDITS_CARD)
  })

  it('says less than 1% while the service rounds what is left down to none', () => {
    mount(low({ remainingPercent: 0, remainingShare: 0.004 }))
    expect(screen.getByRole('group', { name: 'Less than 1% of your free AI usage is left' })).toBeTruthy()
  })

  it('shows from a quarter left, to a Free account with an offer that no reset gives usage back to', () => {
    const shows = (...given: Parameters<typeof mount>): boolean => {
      const shown = mount(...given).container.childElementCount > 0
      cleanup()
      return shown
    }
    expect(LOW_CREDITS_SHARE).toBe(0.25)
    expect(shows(low({ remainingPercent: 25, remainingShare: 0.25 }))).toBe(true)
    const { proOffer: _proOffer, ...unoffered } = low()
    const usageResets = { held: 1, next: 'reset-1' as AccountUsageResetId, usable: true }
    for (const allowance of [
      undefined, unoffered, low({ remainingPercent: 25, remainingShare: 0.251 }), low({ remainingPercent: 0, remainingShare: 0 }),
      low({ usedUp: true }), low({ plan: 'pro' }), low({ usageResets }), low({ proOffer: { ...half, quiet: true } }),
    ]) expect(shows(allowance), JSON.stringify(allowance)).toBe(false)
    expect(shows(low({ usageResets: { ...usageResets, usable: false } }))).toBe(true)
    expect(shows(low(), { wide: false })).toBe(false)
    expect(shows(low(), { closed: [LOW_CREDITS_CARD] })).toBe(false)
    expect(shows(low(), { view: { ...stored, status: 'signed-out' } })).toBe(false)
    expect(shows(low(), {
      card: { account: undefined, question: { visit: 'visit-1' as AccountCheckoutVisitId, plan: 'pro' }, step: 'ask', request: 'none' },
    })).toBe(false)
  })

  it.each([[800, true], [801, false]])('leaves the sentences to the button\'s tooltip in a window %s pixels high: %s', async (height, short) => {
    mount(low(), { height })
    const button = screen.getByRole('button', { name: 'Try Pro for 50% off', description: TEXT })
    expect(screen.getByText(TEXT).className).toMatch(short ? /visuallyHidden/u : /text/u)
    fireEvent.focus(button)
    if (short) expect((await screen.findByRole('tooltip')).textContent).toBe(TEXT)
    else {
      await new Promise((resolve) => { setTimeout(resolve, 600) })
      expect(screen.queryByRole('tooltip')).toBeNull()
    }
  })

  it.each(Object.keys(branded) as (keyof typeof branded)[])('has the card\'s messages in %s, with the English placeholders', (language) => {
    const own = WASDENGINE_LOW_CREDITS_MESSAGES[language]!
    expect(Object.keys(own)).toEqual(Object.keys(WASDENGINE_LOW_CREDITS_MESSAGES.en))
    for (const [key, message] of Object.entries(own)) {
      const english = WASDENGINE_LOW_CREDITS_MESSAGES.en[key as keyof typeof own]
      expect(message.match(/\{\w+\}/gu), key).toEqual(english.match(/\{\w+\}/gu))
      if (language !== 'en') expect(message, key).not.toBe(english)
    }
    const { container } = mount(low(), { language })
    expect(container.textContent).toContain('24')
    expect(container.textContent).not.toMatch(/[{}]| {2}/u)
  })

  it('registers the card among the entries about the AI usage with its face, and withdraws it', () => {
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
    const face: WasdengineLowCreditsCardInjected = {
      hooks: {
        account: {
          getSnapshot: () => ({ view: undefined, details: undefined, avatar: undefined, failed: false }),
          subscribe: () => () => {},
        },
        checkoutCard: { getSnapshot: () => null, subscribe: () => () => {} },
        closedPromotions: { getSnapshot: () => [], subscribe: () => () => {} },
      },
      closePromotion: () => {},
    }
    const withdraw = wasdengineSidebarLowCreditsCard(ctx as never, face)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({
      name: 'sidebar.footer.action', id: LOW_CREDITS_CARD_ID, order: LOW_CREDITS_CARD_ORDER, locale: 'settings.account',
    })
    expect([LOW_CREDITS_CARD_ID, LOW_CREDITS_CARD_ORDER > GAME_SERVERS_ROW_ORDER, LOW_CREDITS_CARD_ORDER < RECHARGE_CARD_ORDER])
      .toEqual(['wasdengine-low-credits', true, true])
    expect(registration!.component).toBe(WasdengineLowCreditsCard)
    expect((registration!.options.inject as () => unknown)()).toBe(face)
    withdraw()
    expect(registration!.disposed).toBe(true)
  })
})

const assembled = createClientTest({ roster: webApp }, { mount: true })

assembled('takes the small offer\'s place above the AI usage row until the user closes it', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  c.mock.remote.account.getBalance.mockResolvedValue(ok(ready(low())))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const card = await screen.findByRole('group', { name: '24% of your free AI usage is left' })
  const entry = card.closest('[data-slot-item]')
  expect(entry?.parentElement?.getAttribute('data-slot')).toBe('sidebar.footer.action')
  const usage = screen.getByRole('link', { name: 'AI usage left: 24% · Free credits don\'t refresh' }).closest('[data-slot-item]')
  const shown = (): Element[] => [...entry?.parentElement?.children ?? []].filter(item => item.childElementCount > 0)
  expect(shown()).toEqual([entry, usage])
  fireEvent.click(within(card).getByRole('button', { name: 'Close' }))
  const offer = await screen.findByRole('link', { name: 'Try Pro for 50% off' })
  await waitFor(() => { expect(shown()).toEqual([offer.closest('[data-slot-item]'), usage]) })
}, 60_000)
