// @vitest-environment jsdom
/**
 * WASD Engine's AI usage row (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): when the account
 * service reports the allowance, Settings › Account shows the whole percent left in the balance row, a bar of the exact
 * share left, the day it refreshes, or until when a cancelled plan's works, or that a Free account's credits do not
 * refresh, and the credits left as a share of a month's usage, and no dollar amount; without it, the row keeps upstream's
 * wallets. While the account holds usage
 * resets, a row counts them, says what one does or why there is nothing to reset yet, and until which day the next one
 * works, if it expires, and asks to use one. While the account can use auto recharge, a row has its switch over the rule
 * that it follows, which three sentences say before it is pressed: when it charges the card, how much, and the most in a
 * month, the only amounts the page names, each with what it comes to, and whether the next use of AI charges the card,
 * while the service reports them. The switch opens the card page in the browser when a card is needed. The sliders of the
 * sentences never let more AI usage be left than half a recharge, nor the most in a month be less than one or more than
 * the service allows, and saving them never turns auto recharge on. Once the month's limit is reached, the row says from
 * which day on the card is charged again, and that a higher limit has it
 * charged sooner only where it would. While the account has a referral link, a row shares it with a copy button. With the
 * `usageLink` option off, the More row offers Upgrade without View usage. The registered dictionaries carry WASD Engine's
 * own messages in every language.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import type {
  AccountAllowance, AccountAutoRechargeChange, AccountDetails, AccountRechargeChoice, AccountRechargePrice, AccountRechargeTerms,
  AccountReferral, AccountUsageResetId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { AccountSection, type AccountSectionInjected, type AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_ACCOUNT_MESSAGES } from '../src/client/locales/wasdengine.ts'
import { WASDENGINE_USAGE_TILE_MESSAGES } from '../src/client/locales/wasdengine-usage-tile.ts'
import { WASDENGINE_BUY_MORE_MESSAGES } from '../src/client/locales/wasdengine-buy-more.ts'
import { WASDENGINE_FIRST_RUN_OFFER_MESSAGES } from '../src/client/locales/wasdengine-first-run-offer.ts'
import { WASDENGINE_USAGE_RESET_MESSAGES } from '../src/client/locales/wasdengine-usage-reset.ts'
import { WASDENGINE_GAME_SERVERS_MESSAGES } from '../src/client/locales/wasdengine-game-servers.ts'
import { WASDENGINE_CHECKOUT_QUESTION_MESSAGES } from '../src/client/locales/wasdengine-checkout-question.ts'
import { WASDENGINE_CANCEL_QUESTION_MESSAGES } from '../src/client/locales/wasdengine-cancel-question.ts'
import { WASDENGINE_QUESTION_CARD_MESSAGES } from '../src/client/locales/wasdengine-question-card.ts'
import { WASDENGINE_RESUBSCRIBE_MESSAGES } from '../src/client/locales/wasdengine-resubscribe.ts'
import { WASDENGINE_ASSET_LIBRARY_MESSAGES } from '../src/client/locales/wasdengine-asset-library.ts'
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
    // The account settings plugin always hands both operations of auto recharge over.
    ...extra.setAutoRecharge === undefined ? {} : { saveRechargeTerms: vi.fn() },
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

  it('says until when the usage of a plan that is set to end works, once it refreshes no more before that', () => {
    const usage = { ...allowance(38, 0.383), plan: 'pro' } as const
    for (const [planEndsAt, line] of [
      [refreshesAt, 'Until December 1'],
      ['2026-11-20T12:00:00Z', 'Until November 20'],
      // The usage refreshes once more before the plan ends.
      ['2027-01-01T00:00:00Z', 'Refreshes December 1'],
    ] as const) {
      mount(ready({ ...usage, planEndsAt }))
      expect(screen.getByText(line), line).toBeTruthy()
      cleanup()
    }
    // The plan that the account can take up again has ended, and another one renews.
    mount(ready({ ...usage, cancelledPlan: { plan: 'max', ended: true, monthlyCents: 4000, endsAt: '2026-11-20T12:00:00Z' } }))
    expect(screen.getByText('Refreshes December 1')).toBeTruthy()
    cleanup()
    mount(ready({ ...usage, planEndsAt: refreshesAt }), 'de')
    expect(screen.getByText('Bis zum 1. Dezember')).toBeTruthy()
  })

  it('shows the credits left under the refresh day, as a share of a month\'s usage', () => {
    const container = mount(ready({ ...allowance(0, 0), creditsPercent: 250 }))
    expect(screen.getByText('Credits: 250% of a month\'s AI usage').textContent).toBeTruthy()
    expect(container.textContent).not.toMatch(/[$¥]/u)
    // The account still has AI usage, so the empty bar is no warning.
    expect(container.querySelector(`.${css.meter}`)?.hasAttribute('data-empty')).toBe(false)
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
  const label = 'Auto recharge'
  /** What the switch does where the card is charged once nothing is left, as for every service without the sliders. */
  const whenOut = 'Buys more AI usage each time you run out, until you turn it off.'
  /** The lines that describe the switch, which a screen reader reads with it; undefined for one that is not on the page. */
  const described = () => (screen.getByRole('switch').getAttribute('aria-describedby') ?? '').split(' ')
    .map(id => document.getElementById(id)?.textContent)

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
    const container = mount(priced({ cents: 1000, samePricePlan: 'pro' }), 'en', { setAutoRecharge })
    expect(screen.getByRole('switch', { name: label }).getAttribute('aria-checked')).toBe('false')
    const line = `${whenOut} Each recharge costs $10, the price of a month of Pro.`
    expect(described()).toEqual([line])
    // It stands under the switch's label, in the switch's own row.
    expect(container.querySelector(`.${css.recharge}`)?.textContent).toBe(label + line)
    expect(setAutoRecharge).not.toHaveBeenCalled()
    cleanup()
    // The charges go on while it is on, so the line stays.
    mount(priced({ cents: 1000, samePricePlan: 'pro' }, true), 'en', { setAutoRecharge })
    expect(described()).toEqual([line])
    cleanup()
    // A saved card is charged the amount it was saved with, which the service reports, whatever a plan costs.
    mount(priced({ cents: 2500 }), 'en', { setAutoRecharge })
    expect(described()).toEqual([`${whenOut} Each recharge costs $25.`])
    cleanup()
    mount(priced({ cents: 4000, samePricePlan: 'max' }), 'en', { setAutoRecharge })
    expect(described()).toEqual([`${whenOut} Each recharge costs $40, the price of a month of Max.`])
  })

  it('formats the price in the page language', () => {
    const line = (language: keyof typeof branded) => {
      mount(priced({ cents: 1000, samePricePlan: 'pro' }), language, { setAutoRecharge: vi.fn() })
      const [text] = described()
      cleanup()
      return text
    }
    expect(line('de')).toMatch(/deaktivieren\. Jede Aufladung kostet 10\s\$, so viel wie ein Monat Pro\.$/u)
    expect(line('zh')).toMatch(/此开关。每次充值扣款 US\$10，与 Pro 一个月的价格相同。$/u)
  })

  it('says only what the switch does while the service reports no price', () => {
    const container = mount(recharging(false), 'en', { setAutoRecharge: vi.fn() })
    expect(described()).toEqual([whenOut])
    expect(container.querySelector(`.${css.recharge}`)?.textContent).toBe(label + whenOut)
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

  type AutoRechargeOperations = Required<Pick<AccountSectionInjected, 'setAutoRecharge' | 'saveRechargeTerms'>>
  /** Mount the section on a balance; `read` shows the one that a later read reports. */
  function mountLive(first: AccountDetails['balance'], { setAutoRecharge, saveRechargeTerms }: AutoRechargeOperations) {
    const refreshAccount = vi.fn(() => Promise.resolve())
    let balance = first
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
      setAutoRecharge, saveRechargeTerms,
    } satisfies AccountSectionInjected
    const globals = {} as GlobalStandardProps
    const section = () => <AccountSection {...globals} {...props} useAccount={selector => selector(snapshot())}
      useTheme={selector => selector(theme)} close={() => {}} t={makeTranslate(branded.en)} />
    const view = render(section())
    const read = (next: AccountDetails['balance']): void => { balance = next; view.rerender(section()) }
    return { refreshAccount, read }
  }
  /** Mount the section with the switch off. */
  const mountOff = (setAutoRecharge: AutoRechargeOperations['setAutoRecharge']) =>
    mountLive(recharging(false), { setAutoRecharge, saveRechargeTerms: vi.fn() })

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
      'Auto recharge turned off: Your card was declined. Turn it on again to save another card.')
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: label })) })
    expect(screen.getByRole('alert').textContent).toBe('Auto recharge could not be changed. Try again.')
    expect(screen.getByRole('switch', { name: label }).getAttribute('aria-checked')).toBe('false')
  })

  it('says why a failed charge turned auto recharge off where the account has no switch, as on Free, and asks for nothing', () => {
    const credits: AccountAllowance = { remainingPercent: 0, remainingShare: 0, plan: 'free', usedUp: true }
    const container = mount(ready({ ...credits, rechargeFailure: 'Your card was declined.' }), 'en', { setAutoRecharge: vi.fn() })
    const line = screen.getByText(/^Auto recharge turned off/u)
    expect([line.textContent, line.getAttribute('role')])
      .toEqual(['Auto recharge turned off: Your card was declined.', 'status'])
    expect(screen.queryByRole('switch')).toBeNull()
    expect(container.textContent).not.toContain('Turn it on')
    cleanup()
    mount(ready(credits), 'en', { setAutoRecharge: vi.fn() })
    expect(screen.queryByText(/Auto recharge/u)).toBeNull()
  })

  it('drops a switch that failed once a read reports auto recharge as it asked', async () => {
    const { read } = mountOff(() => Promise.reject(new Error('account auto recharge failed')))
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: label })) })
    expect(screen.getByRole('alert').textContent).toBe('Auto recharge could not be changed. Try again.')
    read(recharging(true))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('switch', { name: label }).getAttribute('aria-checked')).toBe('true')
  })

  describe('with the sliders that choose when it charges, how much, and the most in a month', () => {
    const whenLow = 'Buys more AI usage each time you run low, until you turn it off.'
    const CHOICE: AccountRechargeChoice = {
      belowCents: 100, belowMinCents: 100, belowMaxCents: 5000, chargeMinCents: 500, chargeMaxCents: 10_000,
      limitCents: 2000, limitStepCents: 500, maxCharges: 10, chargedCents: 0, imagesPerUsd: 16.147636, musicMinutesPerUsd: 4.666667,
    }
    const chosen = (enabled: boolean, cents = 1000, choice: Partial<AccountRechargeChoice> = {}): AccountDetails['balance'] => ready({
      ...allowance(50, 0.5),
      autoRecharge: { enabled, price: { cents, ...(cents === 1000 ? { samePricePlan: 'pro' } : {}) }, choice: { ...CHOICE, ...choice } },
    })
    const change = () => vi.fn<(enabled: boolean, terms?: AccountRechargeTerms) => Promise<AccountAutoRechargeChange | null>>()
      .mockResolvedValue({ enabled: true })
    const saving = () => vi.fn<(terms: AccountRechargeTerms) => Promise<AccountAutoRechargeChange | null>>()
      .mockResolvedValue({ enabled: true })
    // Each slider is named by its sentence, without the amount, which it says itself.
    const below = () => screen.getByRole<HTMLInputElement>('slider', { name: 'When you have less than … of AI usage left' })
    const amount = () => screen.getByRole<HTMLInputElement>('slider', { name: 'We charge your card … each time' })
    const limit = () => screen.getByRole<HTMLInputElement>('slider', { name: 'At most … a month' })
    const slide = (slider: HTMLInputElement, cents: number) => { fireEvent.change(slider, { target: { value: String(cents) } }) }
    const stands = () => [below(), amount(), limit()].map(slider => [slider.min, slider.value, slider.max].map(Number))
    /** The rule that the switch says, in its three sentences. */
    const rule = () => described().slice(1, 4)
    /** Those sentences with what is left when the card is charged, `price`, and the `most` in a month. */
    const says = (left: string, price: string, most: string) =>
      [`When you have less than ${left} of AI usage left`, `We charge your card ${price} each time`, `At most ${most} a month`]
    /** What the amounts come to, under their sliders. */
    const notes = () => [...document.querySelectorAll(`.${css.rule} .${css.note}`)].map(note => note.textContent)
    /** What the switch says under the rule: that the sliders are not saved, and what the next use of AI charges. */
    const foot = () => described().slice(4)
    const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
    const toggle = () => act(async () => { fireEvent.click(screen.getByRole('switch')) })

    it('turns auto recharge on as the sliders stand, and says what that costs first', async () => {
      const setAutoRecharge = change()
      mount(chosen(false), 'en', { setAutoRecharge })
      expect(stands()).toEqual([[100, 100, 500], [500, 1000, 10_000], [1000, 2000, 10_000]])
      expect([below().step, amount().step, limit().step]).toEqual(['100', '100', '500'])
      expect(described()).toEqual([whenLow, ...says('$1', '$10', '$20')])
      expect(notes()).toEqual(['Enough for about 16 images', 'Makes about 160 images or 45 minutes of music', 'Up to 2 recharges'])
      slide(amount(), 4000)
      expect(described()).toEqual([whenLow, ...says('$1', '$40', '$40')])
      expect(notes()).toEqual(['Enough for about 16 images', 'Makes about 640 images or 180 minutes of music', '1 recharge'])
      slide(amount(), 10_000)
      slide(below(), 700)
      slide(limit(), 30_000)
      expect(described()).toEqual([whenLow, ...says('$7', '$100', '$300')])
      expect(notes()).toEqual(['Enough for about 110 images', 'Makes about 1,600 images or 460 minutes of music', 'Up to 3 recharges'])
      expect([below(), amount(), limit()].map(slider => slider.getAttribute('aria-valuetext'))).toEqual(['$7', '$100', '$300'])
      // Off, the switch is what saves them.
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
      await toggle()
      expect(setAutoRecharge.mock.calls).toEqual([[true, { belowCents: 700, chargeCents: 10_000, limitCents: 30_000 }]])
    })

    it('says what the amounts make only while the service reports both rates, rounded down as the service rounds', () => {
      const { imagesPerUsd: _imagesPerUsd, ...oneRate } = CHOICE
      mount(ready({ ...allowance(50, 0.5), autoRecharge: { enabled: false, price: { cents: 1000 }, choice: oneRate } }), 'en', { setAutoRecharge: change() })
      expect(described()).toEqual([whenLow, ...says('$1', '$10', '$20')])
      expect(notes()).toEqual(['Up to 2 recharges'])
      cleanup()
      // As they are below 20, by fives below 100, and to two digits from there; a rate that is cut off loses no whole number.
      mount(chosen(false, 1000, { imagesPerUsd: 1.9, musicMinutesPerUsd: 9.9 }), 'en', { setAutoRecharge: change() })
      // What is left for one image alone is not worth saying.
      expect(notes()).toEqual(['Makes about 19 images or 95 minutes of music', 'Up to 2 recharges'])
      slide(amount(), 3000)
      slide(below(), 200)
      expect(notes().slice(0, 2)).toEqual(['Enough for about 3 images', 'Makes about 55 images or 290 minutes of music'])
      cleanup()
      mount(chosen(false, 3000, { limitCents: 3000, imagesPerUsd: 33.333333, musicMinutesPerUsd: 0.333333 }), 'en', { setAutoRecharge: change() })
      expect(notes()[1]).toBe('Makes about 1,000 images or 10 minutes of music')
    })

    it('charges the card at no more than half of what a recharge adds, so that one is always enough', () => {
      mount(chosen(false, 2000, { belowCents: 1000 }), 'en', { setAutoRecharge: change() })
      expect(stands().slice(0, 2)).toEqual([[100, 1000, 1000], [500, 2000, 10_000]])
      slide(amount(), 700)
      expect(stands().slice(0, 2)).toEqual([[100, 300, 300], [500, 700, 10_000]])
      // What was chosen comes back once a recharge adds enough again, until the first slider is moved itself.
      slide(amount(), 5000)
      expect(stands().slice(0, 2)).toEqual([[100, 1000, 2500], [500, 5000, 10_000]])
      slide(amount(), 10_000)
      expect(below().max).toBe('5000')
      slide(amount(), 600)
      slide(below(), 200)
      slide(amount(), 5000)
      expect(below().value).toBe('200')
    })

    it('charges at least one recharge and at most as many as the service allows in a month, by steps of $5', () => {
      mount(chosen(false), 'en', { setAutoRecharge: change() })
      slide(amount(), 700)
      expect(stands()[2]).toEqual([1000, 2000, 7000])
      // The third charge of $7 would be more than the limit.
      expect(notes()[2]).toBe('Up to 2 recharges')
      slide(limit(), 7000)
      expect(notes()[2]).toBe('Up to 10 recharges')
      // Seven charges of $7 fit no multiple of $5, so the ends are rounded up to one.
      slide(amount(), 600)
      expect(stands()[2]).toEqual([1000, 6000, 6000])
      // The limit goes along with a dearer recharge, and what was chosen comes back once it is allowed again.
      slide(amount(), 9000)
      expect(stands()[2]).toEqual([9000, 9000, 90_000])
      expect(rule()[2]).toBe('At most $90 a month')
      slide(amount(), 1000)
      expect(stands()[2]).toEqual([1000, 7000, 10_000])
      cleanup()
      mount(chosen(false, 1000, { maxCharges: 3 }), 'en', { setAutoRecharge: change() })
      expect(stands()[2]).toEqual([1000, 2000, 3000])
    })

    it('saves or takes back what is moved while it is on, and never asks to turn it on', async () => {
      const setAutoRecharge = change()
      const saveRechargeTerms = saving()
      const { read } = mountLive(chosen(true), { setAutoRecharge, saveRechargeTerms })
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
      slide(amount(), 4000)
      expect(described()).toEqual([whenLow, ...says('$1', '$40', '$40'), 'Not saved yet.'])
      await press('Undo')
      expect(stands()).toEqual([[100, 100, 500], [500, 1000, 10_000], [1000, 2000, 10_000]])
      expect(described()).toEqual([whenLow, ...says('$1', '$10', '$20')])
      expect(saveRechargeTerms).not.toHaveBeenCalled()
      slide(amount(), 4000)
      saveRechargeTerms.mockRejectedValueOnce(new Error('offline'))
      await press('Save')
      expect(screen.getByRole('alert').textContent).toBe('Auto recharge could not be changed. Try again.')
      expect(amount().value).toBe('4000')
      // The balance is read before the save settles.
      saveRechargeTerms.mockImplementationOnce(() => {
        read(chosen(true, 4000, { limitCents: 4000 }))
        return Promise.resolve({ enabled: true })
      })
      screen.getByRole('button', { name: 'Save' }).focus()
      await press('Save')
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
      expect(described()).toEqual([whenLow, ...says('$1', '$40', '$40')])
      expect(saveRechargeTerms.mock.calls).toEqual(Array(2).fill([{ belowCents: 100, chargeCents: 4000, limitCents: 4000 }]))
      expect(setAutoRecharge).not.toHaveBeenCalled()
      // The buttons are gone, and the keyboard goes on at the sliders.
      expect(document.activeElement).toBe(screen.getByRole('group', { name: label }))
      // The limit alone is a change to save too.
      slide(limit(), 6000)
      await press('Save')
      expect(saveRechargeTerms.mock.lastCall).toEqual([{ belowCents: 100, chargeCents: 4000, limitCents: 6000 }])
      // Turning it off sends no terms: what is saved stays.
      await toggle()
      expect(setAutoRecharge.mock.lastCall).toEqual([false])
    })

    it('says that a save changed nothing once auto recharge was turned off elsewhere, and keeps where the sliders stand', async () => {
      const setAutoRecharge = change()
      const saveRechargeTerms = saving()
      const { read } = mountLive(chosen(true), { setAutoRecharge, saveRechargeTerms })
      slide(amount(), 4000)
      saveRechargeTerms.mockImplementationOnce(() => { read(chosen(false)); return Promise.resolve({ enabled: false }) })
      await press('Save')
      expect(screen.getByRole('alert').textContent).toBe('Auto recharge is off now, so nothing was saved.')
      expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
      expect(stands()).toEqual([[100, 100, 2000], [500, 4000, 10_000], [4000, 4000, 40_000]])
      expect(described()).toEqual([whenLow, ...says('$1', '$40', '$40')])
      await toggle()
      expect(setAutoRecharge.mock.calls).toEqual([[true, { belowCents: 100, chargeCents: 4000, limitCents: 4000 }]])
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('says what became of the switch right under it, above the sliders, and of a save under them', async () => {
      const setAutoRecharge = change().mockRejectedValue(new Error('offline'))
      const saveRechargeTerms = saving().mockRejectedValue(new Error('offline'))
      mountLive(chosen(true), { setAutoRecharge, saveRechargeTerms })
      const aboveSliders = (line: HTMLElement) =>
        (line.compareDocumentPosition(below()) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      await toggle()
      expect(aboveSliders(screen.getByRole('alert'))).toBe(true)
      // The one that comes last is the only one.
      slide(amount(), 4000)
      await press('Save')
      expect(aboveSliders(screen.getByRole('alert'))).toBe(false)
      await toggle()
      expect(aboveSliders(screen.getByRole('alert'))).toBe(true)
      cleanup()
      const failed = chosen(false)
      if (failed.status !== 'ready' || failed.allowance?.autoRecharge === undefined) throw new Error('no auto recharge')
      mount({ ...failed, allowance: {
        ...failed.allowance, autoRecharge: { ...failed.allowance.autoRecharge, failure: 'Your card was declined.' },
      } }, 'en', { setAutoRecharge: change().mockResolvedValue({ enabled: false, cardUrl: 'https://wasdengine.example/billing/checkout' }) })
      expect(aboveSliders(screen.getByText(/^Auto recharge turned off/u))).toBe(true)
      vi.spyOn(window, 'open').mockReturnValue(null)
      await toggle()
      expect(aboveSliders(screen.getByText(/^Save a card in your browser/u))).toBe(true)
    })

    it('drops a move once the terms were changed elsewhere, also when its save fails after that', async () => {
      const saveRechargeTerms = saving()
      const { read } = mountLive(chosen(true), { setAutoRecharge: change(), saveRechargeTerms })
      slide(amount(), 4000)
      read(chosen(true, 2000, { belowCents: 500 }))
      expect(stands()).toEqual([[100, 500, 1000], [500, 2000, 10_000], [2000, 2000, 20_000]])
      // A limit that was changed elsewhere ends a move too.
      slide(amount(), 4000)
      read(chosen(true, 2000, { belowCents: 500, limitCents: 8000 }))
      expect(stands()[1]).toEqual([500, 2000, 10_000])
      read(chosen(true, 2000, { belowCents: 500 }))
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
      const request = Promise.withResolvers<AccountAutoRechargeChange | null>()
      saveRechargeTerms.mockReturnValueOnce(request.promise)
      slide(amount(), 6000)
      await press('Save')
      expect([below().disabled, screen.getByRole('switch').hasAttribute('disabled')]).toEqual([true, true])
      read(chosen(true, 6000, { belowCents: 500 }))
      await act(async () => { request.reject(new Error('offline')); await request.promise.catch(() => {}) })
      expect(screen.queryByRole('alert')).toBeNull()
      expect([below().disabled, amount().value]).toEqual([false, '6000'])
      // Nor does the move come back with the terms that it was made from.
      read(chosen(true, 2000, { belowCents: 500 }))
      expect(amount().value).toBe('2000')
    })

    it('says that the next use of AI charges the card while less than the sliders choose is left', () => {
      const next = 'your card is charged $10 the next time you use AI.'
      mount(chosen(true, 1000, { belowCents: 400, chargesFromCents: 300 }), 'en', { setAutoRecharge: change() })
      expect(foot()).toEqual([`You have less than $4 of AI usage left now. Y${next.slice(1)}`])
      slide(below(), 500)
      expect(foot()).toEqual([`Not saved yet. You have less than $5 of AI usage left now. Once you save, ${next}`])
      slide(below(), 200)
      expect(foot()).toEqual(['Not saved yet.'])
      cleanup()
      mount(chosen(false, 1000, { belowCents: 100, chargesFromCents: 300 }), 'en', { setAutoRecharge: change() })
      expect(foot()).toEqual([])
      slide(below(), 300)
      expect(foot()).toEqual([`You have less than $3 of AI usage left now. Once this is on, ${next}`])
    })

    it('says from which day on it charges again once the month\'s limit has no room, and that a higher one would help only where it does', () => {
      const from = (charged: string) => `It charged ${charged} this month, so it charges again from December 1`
      const read = { belowCents: 400, chargesFromCents: 0 }
      mount(chosen(true, 1000, { ...read, chargedCents: 2000 }), 'en', { setAutoRecharge: change() })
      expect(foot()).toEqual([`${from('$20')}, or sooner if you raise the limit.`])
      // With a limit that has room, the next use of AI charges the card once more.
      slide(limit(), 3000)
      expect(foot()).toEqual([
        'Not saved yet. You have less than $4 of AI usage left now. Once you save, your card is charged $10 the next time you use AI.',
      ])
      // Nor has it any for a dearer recharge that the limit goes along with.
      slide(amount(), 3000)
      expect(limit().value).toBe('3000')
      expect(foot()).toEqual(['Not saved yet. It charged $20 this month. Once you save, it won\'t charge again yet.'])
      cleanup()
      // The highest limit has no room either, or the card was charged as often as it ever is.
      mount(chosen(true, 1000, { ...read, chargedCents: 9500 }), 'en', { setAutoRecharge: change() })
      expect(foot()).toEqual([`${from('$95')}.`])
      cleanup()
      mount(chosen(true, 1000, { belowCents: 400, chargedCents: 5000, limitCents: 10_000, noMoreCharges: true }), 'en', { setAutoRecharge: change() })
      expect(foot()).toEqual([`${from('$50')}.`])
      cleanup()
      // A plan that began within the month does not start the limit over, so the service names a day of its own.
      const later = '2026-12-12T09:30:00Z'
      mount(chosen(true, 1000, { ...read, chargedCents: 2000, chargesAgainAt: later }), 'en', { setAutoRecharge: change() })
      expect(foot()).toEqual(['It charged $20 this month, so it charges again from December 12, or sooner if you raise the limit.'])
      cleanup()
      // So it does on Free, whose credits refresh on none.
      const paid = chosen(true, 1000, { ...read, chargedCents: 2000, chargesAgainAt: later })
      if (paid.status !== 'ready' || paid.allowance === undefined) throw new Error('no allowance')
      const { refreshesAt: _refreshesAt, ...credits } = paid.allowance
      mount({ ...paid, allowance: { ...credits, plan: 'free' } }, 'en', { setAutoRecharge: change() })
      expect(foot()).toEqual(['It charged $20 this month, so it charges again from December 12, or sooner if you raise the limit.'])
      cleanup()
      // While it is off, nothing charges the card again, and turning it on would not, which is no surprise to warn of.
      mount(chosen(false, 1000, { ...read, chargedCents: 2000 }), 'en', { setAutoRecharge: change() })
      expect(foot()).toEqual([])
    })

    it('starts at $0 for a card that is charged once nothing is left, and says so', () => {
      mount(chosen(true, 1000, { belowCents: 0, belowMinCents: 0, chargesFromCents: 0 }), 'en', { setAutoRecharge: change() })
      const out = screen.getByRole<HTMLInputElement>('slider', { name: 'When you have … of AI usage left' })
      expect([out.min, out.value, out.max]).toEqual(['0', '0', '500'])
      expect(described()).toEqual([
        whenOut, 'When you have $0 of AI usage left', ...says('', '$10', '$20').slice(1), 'Your card is charged $10 the next time you use AI.',
      ])
      // Nothing left makes nothing.
      expect(notes()).toEqual(['Makes about 160 images or 45 minutes of music', 'Up to 2 recharges'])
      slide(out, 100)
      expect(below().value).toBe('100')
      expect(described()[0]).toBe(whenLow)
    })

    it('names the amounts and what they come to in every language', () => {
      // A month may be written with a 1 of its own.
      const numbers = (lines: readonly (string | null | undefined)[]) =>
        lines.map(line => (line?.match(/\d+/gu) ?? []).filter(number => number !== '1'))
      for (const language of Object.keys(dictionaries) as (keyof typeof branded)[]) {
        const copy = branded[language]
        const balance = chosen(true, 1000, { belowCents: 200, chargesFromCents: 200, limitCents: 7500 })
        const container = mount(balance, language, { setAutoRecharge: change() })
        slide(screen.getByRole('slider', { name: copy.autoRechargeAmount.replace('{price}', '…') }), 2500)
        const [about, ...lines] = described()
        expect(about, language).toBe(copy.autoRechargeAbout)
        expect(numbers(lines), language).toEqual([['2'], ['25'], ['75'], ['2', '25']])
        expect(numbers(notes()), language).toEqual([['30'], ['400', '110'], ['3']])
        // Every amount is written as the page's language writes dollars, in a look of its own.
        expect([...container.querySelectorAll(`.${css.rule} strong`)].map(value => value.textContent), language)
          .toEqual([2, 25, 75].map(value => new Intl.NumberFormat(document.documentElement.lang, {
            style: 'currency', currency: 'USD', maximumFractionDigits: 0,
          }).format(value)))
        expect(lines[3]?.startsWith(copy.autoRechargeUnsaved), language).toBe(true)
        expect([...lines, ...notes()].join(''), language).not.toMatch(/[{}\0…]/u)
        for (const [key, place] of [['autoRechargeBelow', '{below}'], ['autoRechargeLimit', '{limit}']] as const) {
          expect(screen.getByRole('slider', { name: copy[key].replace(place, '…') }), language).toBeTruthy()
        }
        expect(screen.getAllByRole('button').map(button => button.textContent), language)
          .toEqual(expect.arrayContaining([copy.autoRechargeSave, copy.autoRechargeUndo]))
        slide(screen.getByRole('slider', { name: copy.autoRechargeLimit.replace('{limit}', '…') }), 2500)
        expect(notes()[2], language).toBe(copy.autoRechargeOnce)
        cleanup()
        for (const chargedCents of [2000, 9500]) {
          mount(chosen(true, 1000, { belowCents: 0, belowMinCents: 0, chargedCents }), language, { setAutoRecharge: change() })
          const [out, ...rest] = described()
          expect(out, language).toBe(copy.autoRechargeAboutOut)
          expect(numbers(rest.slice(0, 3)), language).toEqual([['0'], ['10'], ['20']])
          expect(rest[3], language).toContain(String(chargedCents / 100))
          expect(rest.join(''), language).not.toMatch(/[{}\0…]| {2}/u)
          cleanup()
        }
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
      const cost = described()[0] ?? ''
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
    for (const key of ['autoRecharge', 'autoRechargeAbout', 'autoRechargeAboutOut', 'autoRechargeOnce', 'referralTitle', 'referralDescription', 'referralCopy', 'referralCopied'] as const) {
      expect(messages[key], key).toBeTruthy()
    }
    // The only amounts the copy names are prices, the Pro offer's and what each recharge costs, never usage or credits.
    const own = Object.entries(WASDENGINE_ACCOUNT_MESSAGES[id]!)
    expect(own.filter(([, message]) => /[$¥]|\{amount\}/u.test(message))).toEqual([])
    expect(own.filter(([key, message]) => /\{(?:price|monthly)\}/u.test(message) && !key.startsWith('proOffer')).map(([key]) => key))
      .toEqual([
        'autoRechargePrice', 'autoRechargePriceOfPlan', 'autoRechargeAmount', 'autoRechargeNext', 'autoRechargeNextOnceOn',
        'autoRechargeNextOnceSaved',
      ])
    expect(messages.autoRechargePriceOfPlan).toContain('{plan}')
    expect(messages.autoRechargeMakes).toMatch(/\{images\}.*\{minutes\}/u)
    expect(messages.autoRechargeLeft).toContain('{images}')
    expect(messages.autoRechargeLimit).toContain('{limit}')
    expect(messages.autoRechargeTimes).toContain('{count}')
    for (const message of [messages.autoRechargeBelow, messages.autoRechargeBelowOut, messages.autoRechargeLow]) {
      expect(message).toContain('{below}')
    }
    for (const message of [messages.autoRechargeReached, messages.autoRechargeReachedRaise]) {
      expect(message).toMatch(/\{charged\}.*\{date\}/u)
    }
    // The service names the day for the saved terms alone.
    expect(messages.autoRechargeReachedOnceSaved.match(/\{\w+\}/gu)).toEqual(['{charged}'])
    expect(messages.allowanceUnlimited && messages.allowanceNoLimit).toBeTruthy()
    expect(messages.autoRechargeFailed).toContain('{reason}')
    // Without a switch to turn on again, the message ends with the reason, which is a sentence of its own.
    expect(messages.autoRechargeStopped).toMatch(/\{reason\}$/u)
    expect(messages.autoRechargeFailed.startsWith(messages.autoRechargeStopped)).toBe(true)
    for (const key of ['autoRechargeCard', 'autoRechargeCardOpen', 'autoRechargeError', 'autoRechargeOff'] as const) {
      expect(messages[key]).toBeTruthy()
    }
  })

  it('adds the messages in English to a language without its own, and refuses a key a dictionary already has', () => {
    expect(withWasdengineMessages({ 'x-test': { balance: 'Balance' } })['x-test'])
      .toEqual({
        balance: 'Balance', ...WASDENGINE_ACCOUNT_MESSAGES.en, ...WASDENGINE_USAGE_TILE_MESSAGES.en,
        ...WASDENGINE_BUY_MORE_MESSAGES.en, ...WASDENGINE_FIRST_RUN_OFFER_MESSAGES.en, ...WASDENGINE_USAGE_RESET_MESSAGES.en,
        ...WASDENGINE_GAME_SERVERS_MESSAGES.en, ...WASDENGINE_CHECKOUT_QUESTION_MESSAGES.en, ...WASDENGINE_CANCEL_QUESTION_MESSAGES.en,
        ...WASDENGINE_QUESTION_CARD_MESSAGES.en, ...WASDENGINE_RESUBSCRIBE_MESSAGES.en, ...WASDENGINE_LOW_CREDITS_MESSAGES.en,
        ...WASDENGINE_ASSET_LIBRARY_MESSAGES.en,
      })
    expect(() => withWasdengineMessages({ en: { allowanceRefreshes: 'Renews {date}' } }))
      .toThrow('WASD Engine account messages: en already has a message allowanceRefreshes')
  })
})
