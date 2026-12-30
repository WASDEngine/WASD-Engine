// @vitest-environment jsdom
/**
 * WASD Engine's AI usage row (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): when the account
 * service reports the allowance, Settings › Account shows the whole percent left in the balance row, a bar of the exact
 * share left, the day it refreshes, or until when a cancelled plan's works, or that a Free account's credits do not
 * refresh, and the credits left as a share of a month's usage, and no dollar amount; without it, the row keeps upstream's
 * wallets. While the account holds usage
 * resets, a row counts them, says what one does or why there is nothing to reset yet, and until which day the next one
 * works, if it expires, and asks to use one. While the account can use auto recharge, a row has its switch, which says
 * what each recharge costs before it is pressed, the only amount the page names, while the service reports it, and opens
 * the card page in the browser when a card is needed; while the account has a referral link, a row shares it with a copy
 * button. With the `usageLink` option off, the More row offers Upgrade without View usage. The registered dictionaries
 * carry WASD Engine's own messages in every language.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import type {
  AccountAllowance, AccountAutoRechargeChange, AccountCancelledPlan, AccountDetails, AccountRechargePrice, AccountReferral,
  AccountUsageResetId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { AccountSection, type AccountSectionInjected, type AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_ACCOUNT_MESSAGES } from '../src/client/locales/wasdengine.ts'
import { WASDENGINE_USAGE_TILE_MESSAGES } from '../src/client/locales/wasdengine-usage-tile.ts'
import { WASDENGINE_RECHARGE_CARD_MESSAGES } from '../src/client/locales/wasdengine-recharge-card.ts'
import { WASDENGINE_FIRST_RUN_OFFER_MESSAGES } from '../src/client/locales/wasdengine-first-run-offer.ts'
import { WASDENGINE_USAGE_RESET_MESSAGES } from '../src/client/locales/wasdengine-usage-reset.ts'
import { WASDENGINE_GAME_SERVERS_MESSAGES } from '../src/client/locales/wasdengine-game-servers.ts'
import { WASDENGINE_CHECKOUT_QUESTION_MESSAGES } from '../src/client/locales/wasdengine-checkout-question.ts'
import { WASDENGINE_CANCEL_QUESTION_MESSAGES } from '../src/client/locales/wasdengine-cancel-question.ts'
import { WASDENGINE_QUESTION_CARD_MESSAGES } from '../src/client/locales/wasdengine-question-card.ts'
import { WASDENGINE_RESUBSCRIBE_MESSAGES } from '../src/client/locales/wasdengine-resubscribe.ts'
import { WASDENGINE_LOW_CREDITS_MESSAGES } from '../src/client/locales/wasdengine-low-credits.ts'
import { brandAccountDictionaries, withWasdengineMessages } from '../src/client/wasdengine-copy.ts'
import css from '../src/client/wasdengine-allowance.module.css'

afterEach(() => { cleanup(); document.documentElement.lang = ''; vi.useRealTimers(); vi.restoreAllMocks() })

const dictionaries = { en, zh, ja, es, fr, de, ru, pt }
const branded = brandAccountDictionaries(dictionaries)
/** The reset that is used next, as the service names it. */
const RESET = 'reset-1' as AccountUsageResetId
const theme: ThemeSnapshot = {
  preference: 'light', fontSizes: { text: 14, code: 11, terminal: 13 }, fontFamilies: { text: '', code: '', terminal: '' },
  active: { id: 'light', colorScheme: 'light', tokens: {} }, themes: [], revision: 0,
}
const refreshesAt = '2026-12-01T00:00:00+00:00'

function mount(balance: AccountDetails['balance'], language: keyof typeof branded = 'en', extra: Partial<AccountSectionInjected> = {}) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const snapshot: AccountSnapshot = {
    view: { status: 'credential-stored', attempt: null, links: { usageUrl: 'http://localhost:8081/usage', topUpUrl: 'http://localhost:8081/top_up' } },
    details: { balance }, avatar: undefined, failed: false,
  }
  const operations: AccountSectionInjected = {
    hooks: {
      account: { getSnapshot: () => snapshot, subscribe: () => () => {} },
    },
    hasRunningAccountTasks: vi.fn(async () => false),
    contactUs: vi.fn(), showLogin: vi.fn(), setOnboarding: vi.fn(),
    refreshAccount: vi.fn(() => Promise.resolve()), avatarFailed: vi.fn(),
    start: vi.fn(() => Promise.resolve()), cancel: vi.fn(() => Promise.resolve()), signOut: vi.fn(() => Promise.resolve()),
    ...extra,
  }
  const globals = {} as GlobalStandardProps
  const view = render(<AccountSection {...globals} {...operations}
    useAccount={selector => selector(snapshot)} useTheme={selector => selector(theme)}
    close={() => {}} t={makeTranslate(branded[language])} />)
  return view.container
}

const allowance = (remainingPercent: number, remainingShare: number): AccountAllowance =>
  ({ remainingPercent, remainingShare, refreshesAt })
const ready = (left?: AccountAllowance): AccountDetails['balance'] =>
  ({ status: 'ready', value: [], bonusWallets: [], ...(left === undefined ? {} : { allowance: left }) })

describe('WASD Engine AI usage row', () => {
  it('shows the percent left, a bar of the share left, and the refresh day, without dollars', () => {
    const container = mount(ready(allowance(38, 0.383)))
    expect(screen.getByText(branded.en.balance).parentElement?.textContent).toBe(`${branded.en.balance}38%`)
    expect(screen.getByText('Refreshes December 1').textContent).toBeTruthy()
    const meter = container.querySelector(`.${css.meter}`)
    expect(meter?.getAttribute('aria-hidden')).toBe('true')
    expect(meter?.hasAttribute('data-empty')).toBe(false)
    expect(container.querySelector<HTMLElement>(`.${css.fill}`)?.style.width).toBe('38.3%')
    expect(container.textContent).not.toMatch(/[$¥]/u)
  })

  it('says less than 1% while anything is left, and 0% with an amber track once nothing is', () => {
    mount(ready(allowance(0, 0.005)))
    expect(screen.getByText('Less than 1%').textContent).toBeTruthy()
    cleanup()
    const container = mount(ready(allowance(0, 0)))
    expect(screen.getByText('0%').textContent).toBeTruthy()
    expect(container.querySelector(`.${css.meter}`)?.getAttribute('data-empty')).toBe('')
  })

  it('formats the percent and the day in the page language', () => {
    mount(ready(allowance(38, 0.383)), 'de')
    expect(screen.getByText(/^38\s%$/u).textContent).toBeTruthy()
    expect(screen.getByText('Wird am 1. Dezember erneuert').textContent).toBeTruthy()
    cleanup()
    mount(ready(allowance(0, 0.005)), 'zh')
    expect(screen.getByText('不到 1%').textContent).toBeTruthy()
    expect(screen.getByText('将于12月1日刷新').textContent).toBeTruthy()
  })

  it('says a Free account\'s credits do not refresh when the service reports no refresh day', () => {
    const credits: AccountAllowance = { remainingPercent: 80, remainingShare: 0.8, plan: 'free' }
    const container = mount(ready(credits))
    expect(screen.getByText(branded.en.balance).parentElement?.textContent).toBe(`${branded.en.balance}80%`)
    expect(screen.getByText('Free credits don\'t refresh').textContent).toBeTruthy()
    expect(container.textContent).not.toContain('Refreshes')
    expect(container.querySelector<HTMLElement>(`.${css.fill}`)?.style.width).toBe('80%')
    cleanup()
    mount(ready(credits), 'zh')
    expect(screen.getByText('免费额度不会刷新').textContent).toBeTruthy()
  })

  it('says why a Free account never had credits: another account got those of this computer', () => {
    const container = mount(ready({ remainingPercent: 0, remainingShare: 0, plan: 'free', usedUp: true, freeCreditRefused: true }))
    expect(screen.getByText('Another account got this computer\'s free credits').textContent).toBeTruthy()
    expect(container.textContent).not.toContain('refresh')
    cleanup()
    // Usage that refreshes says when, whatever became of the free credits.
    mount(ready({ ...allowance(0, 0), freeCreditRefused: true }))
    expect(screen.getByText('Refreshes December 1').textContent).toBeTruthy()
  })

  it('says until when the usage of a cancelled plan works, once it refreshes no more before the plan ends', () => {
    const plan: AccountCancelledPlan = { plan: 'pro', ended: false, monthlyCents: 1000, endsAt: refreshesAt }
    const usage = { ...allowance(38, 0.383), plan: 'pro' } as const
    const { endsAt: _endsAt, ...undated } = plan
    for (const [cancelledPlan, line] of [
      [plan, 'Until December 1'],
      [undated, 'Until December 1'],
      [{ ...plan, endsAt: '2026-11-20T12:00:00Z' }, 'Until November 20'],
      // The usage refreshes once more before the plan ends.
      [{ ...plan, endsAt: '2027-01-01T00:00:00Z' }, 'Refreshes December 1'],
      // The plan has ended, and another one renews.
      [{ ...plan, ended: true }, 'Refreshes December 1'],
    ] as const) {
      mount(ready({ ...usage, cancelledPlan }))
      expect(screen.getByText(line), line).toBeTruthy()
      cleanup()
    }
    mount(ready({ ...usage, cancelledPlan: plan }), 'de')
    expect(screen.getByText('Bis zum 1. Dezember')).toBeTruthy()
  })

  it('shows the credits left under the refresh day, as a share of a month\'s usage', () => {
    const container = mount(ready({ ...allowance(0, 0), creditsPercent: 250 }))
    expect(screen.getByText('Credits: 250% of a month\'s AI usage').textContent).toBeTruthy()
    expect(container.textContent).not.toMatch(/[$¥]/u)
    cleanup()
    mount(ready({ ...allowance(0, 0), creditsPercent: 0 }))
    expect(screen.getByText('Credits: less than 1% of a month\'s AI usage').textContent).toBeTruthy()
    cleanup()
    mount(ready(allowance(38, 0.383)))
    expect(screen.queryByText(/^Credits/u)).toBeNull()
    cleanup()
    mount(ready({ ...allowance(0, 0), creditsPercent: 250 }), 'de')
    expect(screen.getByText(/^Guthaben: 250\s% der monatlichen KI-Nutzung$/u).textContent).toBeTruthy()
  })

  it('reads Unlimited with no bar on the Unlimited tier', () => {
    const container = mount(ready({ ...allowance(100, 1), unlimited: true }))
    expect(screen.getByText(branded.en.balance).parentElement?.textContent).toBe(`${branded.en.balance}Unlimited`)
    expect(screen.getByText('No monthly limit on AI usage').textContent).toBeTruthy()
    expect(container.querySelector(`.${css.meter}`)).toBeNull()
    expect(container.textContent).not.toContain('Refreshes')
    cleanup()
    mount(ready({ ...allowance(100, 1), unlimited: true }), 'ja')
    expect(screen.getByText('無制限').textContent).toBeTruthy()
  })

  it('keeps the wallets of a service that reports no allowance', () => {
    const container = mount({ status: 'ready', value: [{ currency: 'USD', balance: '2.00' }], bonusWallets: [] })
    expect(screen.getByText('$2.00').textContent).toBeTruthy()
    expect(container.querySelector(`.${css.meter}`)).toBeNull()
  })
})

describe('WASD Engine usage resets', () => {
  const month = 'Set this month\'s AI usage back to 100%.'
  const autoRecharge = 'Auto recharge won\'t use a reset for you.'

  it('counts the resets under the usage, says what one does, and asks to use one', () => {
    const askUsageReset = vi.fn()
    mount(ready({ ...allowance(38, 0.383), usageResets: { held: 2, next: RESET, usable: true } }), 'en', { askUsageReset })
    expect(screen.getByText('You have 2 usage resets')).toBeTruthy()
    expect(screen.getByText(month)).toBeTruthy()
    expect(askUsageReset).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Use reset' }))
    expect(askUsageReset).toHaveBeenCalledOnce()
    cleanup()
    mount(ready({ remainingPercent: 20, remainingShare: 0.2, plan: 'free', usageResets: { held: 1, next: RESET, usable: true } }), 'en', { askUsageReset })
    expect(screen.getByText('You have 1 usage reset')).toBeTruthy()
    expect(screen.getByText('Fill your AI credits back up to 100%.')).toBeTruthy()
  })

  it('turns the button off and says why while all of the usage is left', () => {
    const askUsageReset = vi.fn()
    const full = { remainingPercent: 100, remainingShare: 1, usageResets: { held: 1, next: RESET, usable: false } }
    for (const [reported, reason] of [
      [{ ...full, refreshesAt }, 'You have 100% of this month\'s AI usage left, so there\'s nothing to reset yet.'],
      [{ ...full, plan: 'free' }, 'You have 100% of your AI credits left, so there\'s nothing to reset yet.'],
    ] as const) {
      mount(ready(reported), 'en', { askUsageReset })
      expect(screen.getByText(reason)).toBeTruthy()
      const use = screen.getByRole<HTMLButtonElement>('button', { name: 'Use reset' })
      expect(use.disabled).toBe(true)
      fireEvent.click(use)
      cleanup()
    }
    expect(askUsageReset).not.toHaveBeenCalled()
  })

  it('says that auto recharge uses no reset only while it is on', () => {
    const recharging = (enabled: boolean) =>
      ready({ ...allowance(0, 0), usageResets: { held: 1, next: RESET, usable: true }, autoRecharge: { enabled } })
    mount(recharging(true), 'en', { askUsageReset: vi.fn() })
    expect(screen.getByText(autoRecharge)).toBeTruthy()
    cleanup()
    mount(recharging(false), 'en', { askUsageReset: vi.fn() })
    expect(screen.getByText(month)).toBeTruthy()
    expect(screen.queryByText(autoRecharge)).toBeNull()
  })

  it('formats the count and the percent in the page language, with no amount', () => {
    const container = mount(ready({ ...allowance(38, 0.383), usageResets: { held: 1200, next: RESET, usable: true } }), 'de', { askUsageReset: vi.fn() })
    const own = WASDENGINE_USAGE_RESET_MESSAGES.de!
    expect(screen.getByText(own.usageResetTitleMany.replace('{count}', '1.200'))).toBeTruthy()
    expect(screen.getByText(/100\s%/u)).toBeTruthy()
    expect(screen.getByRole('button', { name: own.usageResetUse })).toBeTruthy()
    expect(container.textContent).not.toMatch(/[$¥]/u)
  })

  it('says until which day the reset used next works, with the year once that day is far off', () => {
    vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z'), toFake: ['Date'] })
    for (const [usageResets, expires] of [
      [{ held: 1, next: RESET, usable: true, expiresOn: '2027-01-31' }, 'Expires January 31'],
      [{ held: 1, next: RESET, usable: true, expiresOn: '2027-12-31' }, 'Expires December 31, 2027'],
      [{ held: 3, next: RESET, usable: true, expiresOn: '2027-01-31' }, 'Next one expires January 31'],
    ] as const) {
      mount(ready({ ...allowance(38, 0.383), usageResets }), 'en', { askUsageReset: vi.fn() })
      expect(screen.getByText(expires)).toBeTruthy()
      expect(screen.getByText(month)).toBeTruthy()
      cleanup()
    }
    mount(ready({ ...allowance(38, 0.383), usageResets: { held: 1, next: RESET, usable: true } }), 'en', { askUsageReset: vi.fn() })
    expect(screen.queryByText(/expires/iu)).toBeNull()
  })

  it('shows no row while the account holds none, or where nothing can use one', () => {
    mount(ready(allowance(38, 0.383)), 'en', { askUsageReset: vi.fn() })
    expect(screen.queryByRole('button', { name: 'Use reset' })).toBeNull()
    cleanup()
    mount(ready({ ...allowance(38, 0.383), usageResets: { held: 1, next: RESET, usable: true } }))
    expect(screen.queryByText(/usage reset/u)).toBeNull()
  })
})

describe('WASD Engine auto recharge switch', () => {
  const recharging = (enabled: boolean, failure?: string): AccountDetails['balance'] => ready({
    ...allowance(0, 0), autoRecharge: { enabled, ...(failure === undefined ? {} : { failure }) },
  })
  const priced = (price: AccountRechargePrice, enabled = false): AccountDetails['balance'] =>
    ready({ ...allowance(0, 0), autoRecharge: { enabled, price } })
  const label = 'Auto recharge when you run low.'
  /** The line that describes the switch, which a screen reader reads with it. */
  const costLine = () => {
    const id = screen.getByRole('switch').getAttribute('aria-describedby')
    return id === null ? null : document.getElementById(id)
  }

  it('shows the switch, worded as the plans page words it, only while the account can use it', () => {
    const setAutoRecharge = vi.fn<(enabled: boolean) => Promise<AccountAutoRechargeChange | null>>()
    mount(recharging(true), 'en', { setAutoRecharge })
    expect(screen.getByText(label).textContent).toBeTruthy()
    expect(screen.getByRole('switch', { name: label }).getAttribute('aria-checked')).toBe('true')
    cleanup()
    mount(ready(allowance(38, 0.383)), 'en', { setAutoRecharge })
    expect(screen.queryByRole('switch')).toBeNull()
    cleanup()
    mount(recharging(false))
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('says what each recharge costs before it is pressed, worded as the plans page words it', () => {
    const setAutoRecharge = vi.fn<(enabled: boolean) => Promise<AccountAutoRechargeChange | null>>()
    const each = 'Your card is charged each time you run out, until you turn this off.'
    const container = mount(priced({ cents: 1000, samePricePlan: 'pro' }), 'en', { setAutoRecharge })
    expect(screen.getByRole('switch', { name: label }).getAttribute('aria-checked')).toBe('false')
    expect(costLine()?.textContent).toBe(`Each recharge costs $10, the price of a month of Pro. ${each}`)
    // It stands under the switch's label, in the switch's own row.
    expect(container.querySelector(`.${css.recharge}`)?.contains(costLine())).toBe(true)
    expect(setAutoRecharge).not.toHaveBeenCalled()
    cleanup()
    // The charges go on while it is on, so the line stays.
    mount(priced({ cents: 1000, samePricePlan: 'pro' }, true), 'en', { setAutoRecharge })
    expect(costLine()?.textContent).toBe(`Each recharge costs $10, the price of a month of Pro. ${each}`)
    cleanup()
    // A saved card is charged the amount it was saved with, which the service reports, whatever a plan costs.
    mount(priced({ cents: 2500 }), 'en', { setAutoRecharge })
    expect(costLine()?.textContent).toBe(`Each recharge costs $25. ${each}`)
    cleanup()
    mount(priced({ cents: 4000, samePricePlan: 'max' }), 'en', { setAutoRecharge })
    expect(costLine()?.textContent).toBe(`Each recharge costs $40, the price of a month of Max. ${each}`)
  })

  it('formats the price in the page language', () => {
    const line = (language: keyof typeof branded) => {
      mount(priced({ cents: 1000, samePricePlan: 'pro' }), language, { setAutoRecharge: vi.fn() })
      const text = costLine()?.textContent
      cleanup()
      return text
    }
    expect(line('de')).toMatch(/^Jede Aufladung kostet 10\s\$, so viel wie ein Monat Pro\. /u)
    expect(line('zh')).toMatch(/^每次充值扣款 US\$10，与 Pro 一个月的价格相同。/u)
  })

  it('shows the switch alone while the service reports no price', () => {
    const container = mount(recharging(false), 'en', { setAutoRecharge: vi.fn() })
    expect(costLine()).toBeNull()
    expect(container.querySelector(`.${css.recharge}`)?.textContent).toBe(label)
  })

  it('turns auto recharge off at once, and shows the requested state while the call runs', async () => {
    const call = Promise.withResolvers<AccountAutoRechargeChange | null>()
    const setAutoRecharge = vi.fn(() => call.promise)
    mount(recharging(true), 'en', { setAutoRecharge })
    const toggle = screen.getByRole('switch', { name: label })
    fireEvent.click(toggle)
    expect(setAutoRecharge).toHaveBeenCalledExactlyOnceWith(false)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(toggle.hasAttribute('disabled')).toBe(true)
    await act(async () => { call.resolve({ enabled: false }); await call.promise })
    expect(toggle.hasAttribute('disabled')).toBe(false)
    expect(screen.queryByText(/Save a card/u)).toBeNull()
  })

  it('opens the card page in the browser, links it, and reads the account again when the app regains focus', async () => {
    const card = 'https://wasdengine.example/billing/checkout?session_id=cs_test_1'
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const refreshAccount = vi.fn(() => Promise.resolve())
    const setAutoRecharge = vi.fn(() => Promise.resolve<AccountAutoRechargeChange | null>({ enabled: false, cardUrl: card }))
    mount(recharging(false), 'en', { setAutoRecharge, refreshAccount })
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: label })) })
    expect(open).toHaveBeenCalledExactlyOnceWith(card, '_blank', 'noopener,noreferrer')
    const note = screen.getByText(/^Save a card in your browser/u)
    expect([note.textContent, note.getAttribute('role')]).toEqual(['Save a card in your browser to turn on auto recharge. Open again', 'status'])
    expect(screen.getByRole('link', { name: 'Open again' }).getAttribute('href')).toBe(card)
    expect(screen.getByRole('switch', { name: label }).getAttribute('aria-checked')).toBe('false')
    window.dispatchEvent(new Event('focus'))
    expect(refreshAccount).toHaveBeenCalledOnce()
  })

  /** Mount the section with the switch off; `read` shows the balance that a later read reports. */
  function mountOff(setAutoRecharge: (enabled: boolean) => Promise<AccountAutoRechargeChange | null>) {
    const refreshAccount = vi.fn(() => Promise.resolve())
    let balance = recharging(false)
    const snapshot = (): AccountSnapshot => ({
      view: { status: 'credential-stored', attempt: null, links: { usageUrl: 'http://localhost:8081/usage', topUpUrl: 'http://localhost:8081/top_up' } },
      details: { balance }, avatar: undefined, failed: false,
    })
    const props = {
      hooks: {
        account: { getSnapshot: snapshot, subscribe: () => () => {} },
      },
      hasRunningAccountTasks: vi.fn(async () => false), contactUs: vi.fn(), showLogin: vi.fn(), setOnboarding: vi.fn(),
      refreshAccount, avatarFailed: vi.fn(),
      start: vi.fn(() => Promise.resolve()), cancel: vi.fn(() => Promise.resolve()), signOut: vi.fn(() => Promise.resolve()),
      setAutoRecharge,
    } satisfies AccountSectionInjected
    const globals = {} as GlobalStandardProps
    const section = () => <AccountSection {...globals} {...props} useAccount={selector => selector(snapshot())}
      useTheme={selector => selector(theme)} close={() => {}} t={makeTranslate(branded.en)} />
    const view = render(section())
    const read = (next: AccountDetails['balance']): void => { balance = next; view.rerender(section()) }
    return { refreshAccount, read }
  }

  it('drops the card link once a read reports auto recharge on', async () => {
    const card = 'https://wasdengine.example/billing/checkout?session_id=cs_test_1'
    vi.spyOn(window, 'open').mockReturnValue(null)
    const { refreshAccount, read } = mountOff(() => Promise.resolve({ enabled: false, cardUrl: card }))
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: label })) })
    expect(screen.getByText(/^Save a card in your browser/u)).toBeTruthy()
    read(recharging(true))
    expect(screen.queryByText(/Save a card/u)).toBeNull()
    expect(screen.getByRole('switch', { name: label }).getAttribute('aria-checked')).toBe('true')
    window.dispatchEvent(new Event('focus'))
    expect(refreshAccount).not.toHaveBeenCalled()
  })

  it('says why a failed charge turned auto recharge off, and reports a switch that failed', async () => {
    const setAutoRecharge = vi.fn(() => Promise.reject(new Error('account auto recharge failed')))
    mount(recharging(false, 'Your card was declined.'), 'en', { setAutoRecharge })
    expect(screen.getByText(/^Auto recharge turned off/u).textContent).toBe(
      'Auto recharge turned off because its last charge failed: Your card was declined. Turn it on again to save another card.')
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: label })) })
    expect(screen.getByRole('alert').textContent).toBe('Auto recharge could not be changed. Try again.')
    expect(screen.getByRole('switch', { name: label }).getAttribute('aria-checked')).toBe('false')
  })

  it('drops a switch that failed once a read reports auto recharge as it asked', async () => {
    const { read } = mountOff(() => Promise.reject(new Error('account auto recharge failed')))
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: label })) })
    expect(screen.getByRole('alert').textContent).toBe('Auto recharge could not be changed. Try again.')
    read(recharging(true))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('switch', { name: label }).getAttribute('aria-checked')).toBe('true')
  })

  describe('with the sliders that choose when it charges and how much', () => {
    const CHOICE = { belowCents: 100, belowMinCents: 100, belowMaxCents: 10_000, chargeMinCents: 500, chargeMaxCents: 10_000 }
    const chosen = (enabled: boolean, cents = 1000, choice: Partial<typeof CHOICE> = {}): AccountDetails['balance'] => ready({
      ...allowance(50, 0.5),
      autoRecharge: { enabled, price: { cents, ...(cents === 1000 ? { samePricePlan: 'pro' } : {}) }, choice: { ...CHOICE, ...choice } },
    })
    const change = () => vi.fn<(enabled: boolean, terms?: object) => Promise<AccountAutoRechargeChange | null>>()
      .mockResolvedValue({ enabled: true })
    const below = () => screen.getByRole<HTMLInputElement>('slider', { name: 'Recharge when you have less than' })
    const amount = () => screen.getByRole<HTMLInputElement>('slider', { name: 'Recharge amount' })
    const slide = (slider: HTMLInputElement, cents: number) => { fireEvent.change(slider, { target: { value: String(cents) } }) }
    const stands = () => [below(), amount()].map(slider => [slider.min, slider.value, slider.max].map(Number))

    it('turns auto recharge on as the sliders stand, and says what that costs first', async () => {
      const setAutoRecharge = change()
      mount(chosen(false), 'en', { setAutoRecharge })
      expect(stands()).toEqual([[100, 100, 1000], [500, 1000, 10_000]])
      const each = (kept: string) => `Your card is charged each time you have less than ${kept} of AI usage left, until you turn this off.`
      expect(costLine()?.textContent).toBe(`Each recharge costs $10, the price of a month of Pro. ${each('$1')}`)
      slide(amount(), 10_000)
      slide(below(), 700)
      expect(costLine()?.textContent).toBe(`Each recharge costs $100. ${each('$7')}`)
      expect(amount().getAttribute('aria-valuetext')).toBe('$100')
      // Off, the switch is what saves them.
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
      await act(async () => { fireEvent.click(screen.getByRole('switch', { name: label })) })
      expect(setAutoRecharge.mock.calls).toEqual([[true, { belowCents: 700, chargeCents: 10_000 }]])
    })

    it('never keeps more than one recharge adds', () => {
      mount(chosen(false, 2000, { belowCents: 1500 }), 'en', { setAutoRecharge: change() })
      expect(stands()).toEqual([[100, 1500, 2000], [500, 2000, 10_000]])
      slide(amount(), 600)
      expect(stands()).toEqual([[100, 600, 600], [500, 600, 10_000]])
    })

    it('saves or takes back what is moved while it is on', async () => {
      const setAutoRecharge = change()
      mount(chosen(true), 'en', { setAutoRecharge })
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
      slide(amount(), 4000)
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
      expect(stands()).toEqual([[100, 100, 1000], [500, 1000, 10_000]])
      expect(setAutoRecharge).not.toHaveBeenCalled()
      slide(amount(), 4000)
      setAutoRecharge.mockRejectedValueOnce(new Error('offline'))
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
      expect(screen.getByRole('alert').textContent).toBe('Auto recharge could not be changed. Try again.')
      expect(amount().value).toBe('4000')
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })) })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(setAutoRecharge.mock.lastCall).toEqual([true, { belowCents: 100, chargeCents: 4000 }])
      // Turning it off sends no terms: what is saved stays.
      await act(async () => { fireEvent.click(screen.getByRole('switch', { name: label })) })
      expect(setAutoRecharge.mock.lastCall).toEqual([false])
    })

    it('starts at $0 for a card that is charged once nothing is left', () => {
      mount(chosen(true, 1000, { belowCents: 0, belowMinCents: 0 }), 'en', { setAutoRecharge: change() })
      expect(stands()).toEqual([[0, 0, 1000], [500, 1000, 10_000]])
      expect(costLine()?.textContent).toContain('Your card is charged each time you run out, until you turn this off.')
    })

    it('names both amounts in every language', () => {
      for (const language of Object.keys(dictionaries) as (keyof typeof branded)[]) {
        mount(chosen(true), language, { setAutoRecharge: change() })
        slide(screen.getByRole('slider', { name: branded[language].autoRechargeAmount }), 2500)
        const cost = costLine()?.textContent ?? ''
        // Once each, however the language places the dollar sign, and a month may be written with a 1 of its own.
        expect(new Set(cost.match(/\d+/gu)), language).toEqual(new Set(['1', '25']))
        expect(cost, language).not.toMatch(/[{}]/u)
        for (const key of ['autoRechargeBelow', 'autoRechargeAmount'] as const) {
          expect(screen.getByRole('slider', { name: branded[language][key] }), language).toBeTruthy()
        }
        expect(screen.getAllByRole('button').map(button => button.textContent), language)
          .toEqual(expect.arrayContaining([branded[language].autoRechargeSave, branded[language].autoRechargeUndo]))
        cleanup()
      }
    })
  })

  it('names no amount in any language but what each recharge costs', () => {
    for (const language of Object.keys(dictionaries) as (keyof typeof branded)[]) {
      const container = mount(priced({ cents: 1000, samePricePlan: 'pro' }, true), language, { setAutoRecharge: vi.fn() })
      const name = screen.getByRole('switch').getAttribute('aria-label')
      expect(name, language).toBe(branded[language].autoRecharge)
      expect(name, language).not.toMatch(/[$¥\d]/u)
      // One amount: the price, never how much AI usage it buys.
      const cost = costLine()?.textContent ?? ''
      expect(cost.match(/[$¥%]/gu), language).toEqual(['$'])
      expect(container.textContent.replace(cost, ''), language).not.toMatch(/[$¥]/u)
      cleanup()
    }
  })
})

describe('WASD Engine referral row', () => {
  const link = 'https://wasdengine.example/?ref=k3x9q2mw'
  const sharing = (joined: number, left?: AccountAllowance): AccountDetails['balance'] => {
    const referral: AccountReferral = { url: link, joined }
    return { ...ready(left), referral } as AccountDetails['balance']
  }

  it('shares the link with a copy button and says it earns free credits, with no amount', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const container = mount(sharing(0, allowance(38, 0.383)))
    expect(screen.getByText('Refer friends').textContent).toBeTruthy()
    expect(screen.getByText('Earn free credits when friends join WASD Engine with your link.').textContent).toBeTruthy()
    expect(screen.getByText(link).textContent).toBe(link)
    expect(screen.queryByText(/^Friends who joined/u)).toBeNull()
    expect(container.textContent).not.toMatch(/[$¥]/u)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy link' })) })
    expect(writeText).toHaveBeenCalledExactlyOnceWith(link)
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
  })

  it('counts the friends who joined, in the page language', () => {
    mount(sharing(1200), 'de')
    expect(screen.getByText('Freunde einladen').textContent).toBeTruthy()
    expect(screen.getByText(/^Beigetretene Freunde: 1\.200$/u).textContent).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Link kopieren' })).toBeTruthy()
  })

  it('shows no row without a link', () => {
    mount(ready(allowance(38, 0.383)))
    expect(screen.queryByText('Refer friends')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull()
  })
})

describe('WASD Engine More row', () => {
  const links = () => screen.getByText(branded.en.more).nextElementSibling?.querySelectorAll('a') ?? []

  it('offers View usage beside Upgrade unless the usage link is off', () => {
    mount(ready(allowance(38, 0.383)))
    expect([...links()].map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      [branded.en.usage, 'http://localhost:8081/usage'],
      ['Upgrade', 'http://localhost:8081/top_up'],
    ])
    cleanup()
    mount(ready(allowance(38, 0.383)), 'en', { usageLink: false })
    expect([...links()].map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Upgrade', 'http://localhost:8081/top_up'],
    ])
    expect(screen.queryByRole('link', { name: branded.en.usage })).toBeNull()
  })
})

describe('WASD Engine account messages', () => {
  it.each(Object.keys(dictionaries))('registers the AI usage row messages in %s', (id) => {
    const messages = branded[id as keyof typeof branded]
    expect(WASDENGINE_ACCOUNT_MESSAGES[id], id).toBeDefined()
    expect(messages.allowanceUnderOnePercent).toContain('{percent}')
    expect(messages.allowanceRefreshes).toContain('{date}')
    expect(messages.allowanceEnds).toContain('{date}')
    expect(messages.allowanceNoRefresh).toBeTruthy()
    expect(messages.allowanceCredits).toContain('{percent}')
    expect(messages.allowanceCreditsUnderOnePercent).toContain('{percent}')
    expect(messages.referralJoined).toContain('{count}')
    for (const key of ['autoRecharge', 'referralTitle', 'referralDescription', 'referralCopy', 'referralCopied'] as const) {
      expect(messages[key], key).toBeTruthy()
    }
    // The only amounts the copy names are prices, the Pro offer's and what each recharge costs, never usage or credits.
    const own = Object.entries(WASDENGINE_ACCOUNT_MESSAGES[id]!)
    expect(own.filter(([, message]) => /[$¥]|\{amount\}/u.test(message))).toEqual([])
    expect(own.filter(([key, message]) => /\{(?:price|monthly)\}/u.test(message) && !key.startsWith('proOffer')).map(([key]) => key))
      .toEqual(['autoRechargePrice', 'autoRechargePriceBelow', 'autoRechargePriceOfPlan', 'autoRechargePriceOfPlanBelow'])
    expect(messages.autoRechargePriceOfPlan).toContain('{plan}')
    expect(messages.autoRechargePriceOfPlanBelow).toMatch(/\{plan\}.*\{below\}/u)
    expect(messages.autoRechargePriceBelow).toContain('{below}')
    expect(messages.allowanceUnlimited && messages.allowanceNoLimit).toBeTruthy()
    expect(messages.autoRechargeFailed).toContain('{reason}')
    for (const key of ['autoRechargeCard', 'autoRechargeCardOpen', 'autoRechargeError'] as const) expect(messages[key]).toBeTruthy()
  })

  it('adds the messages in English to a language without its own, and refuses a key a dictionary already has', () => {
    expect(withWasdengineMessages({ 'x-test': { balance: 'Balance' } })['x-test'])
      .toEqual({
        balance: 'Balance', ...WASDENGINE_ACCOUNT_MESSAGES.en, ...WASDENGINE_USAGE_TILE_MESSAGES.en,
        ...WASDENGINE_RECHARGE_CARD_MESSAGES.en, ...WASDENGINE_FIRST_RUN_OFFER_MESSAGES.en, ...WASDENGINE_USAGE_RESET_MESSAGES.en,
        ...WASDENGINE_GAME_SERVERS_MESSAGES.en, ...WASDENGINE_CHECKOUT_QUESTION_MESSAGES.en, ...WASDENGINE_CANCEL_QUESTION_MESSAGES.en,
        ...WASDENGINE_QUESTION_CARD_MESSAGES.en, ...WASDENGINE_RESUBSCRIBE_MESSAGES.en, ...WASDENGINE_LOW_CREDITS_MESSAGES.en,
      })
    expect(() => withWasdengineMessages({ en: { allowanceRefreshes: 'Renews {date}' } }))
      .toThrow('WASD Engine account messages: en already has a message allowanceRefreshes')
  })
})
