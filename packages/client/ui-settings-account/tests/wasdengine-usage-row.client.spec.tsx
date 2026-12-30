// @vitest-environment jsdom
/**
 * WASD Engine's AI usage row at the sidebar foot (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes):
 * while a balance read reports the allowance, the row shows a gauge of the share left around the AI sparkle, in the
 * account avatar's 24px circle, the percent left, and the day the usage refreshes, or that a Free account's credits do not, or on the
 * Unlimited tier an infinity sign over Unlimited and its words, with no dollar amount, and links the website's account
 * page in a new browsing context; the rail shows the visual alone, named by its tooltip. While the account holds usage
 * resets, a line under the link counts them, says until which day the next one works, if it expires, and has the button
 * that asks to use one, which only says why while there is nothing to reset; the rail has that button alone. The line
 * leaves the account's only reset to the promotion card while that shows.
 * Without an allowance, signed out, loading, or after a failed read, it renders nothing. Every language has its
 * messages.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AccountAllowance, AccountDetails, AccountPromotion, AccountPromotionId, AccountUsageResetId,
  AccountUsageResets, AccountView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_ACCOUNT_MESSAGES } from '../src/client/locales/wasdengine.ts'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import type { QuestionStep } from '../src/client/wasdengine-question-card.tsx'
import { accountPageUrl, WasdengineUsageRow } from '../src/client/wasdengine-usage-row.tsx'
import css from '../src/client/wasdengine-usage-row.module.css'

afterEach(() => { cleanup(); document.documentElement.lang = ''; vi.useRealTimers() })

const dictionaries = { en, zh, ja, es, fr, de, ru, pt }
const branded = brandAccountDictionaries(dictionaries)
/** The reset that is used next, as the service names it. */
const RESET = 'reset-1' as AccountUsageResetId
const refreshesAt = '2026-12-01T00:00:00+00:00'
const signedIn: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'http://localhost:8081/usage', topUpUrl: 'http://localhost:8081/top_up' },
}

function mount(
  balance: AccountDetails['balance'] | undefined,
  { wide = true, language = 'en', view = signedIn, closed = [], card = null, askUsageReset = () => {} }: {
    wide?: boolean
    language?: keyof typeof branded
    view?: AccountView
    /** The promotions whose card the user closed. */
    closed?: readonly AccountPromotionId[]
    /** The card about the account's last checkout. */
    card?: QuestionStep | null
    askUsageReset?: () => void
  } = {},
) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const snapshot: AccountSnapshot = {
    view, details: balance === undefined ? {} : { balance }, avatar: undefined, failed: false,
  }
  const globals = {} as GlobalStandardProps
  return render(<WasdengineUsageRow {...globals} wide={wide} useAccount={selector => selector(snapshot)}
    useQuestionCard={selector => selector(card)} useClosedPromotions={selector => selector(closed)} askUsageReset={askUsageReset}
    t={makeTranslate(branded[language])} />).container
}

const allowance = (remainingPercent: number, remainingShare: number): AccountAllowance =>
  ({ remainingPercent, remainingShare, refreshesAt })
const ready = (left?: AccountAllowance): AccountDetails['balance'] =>
  ({ status: 'ready', value: [], bonusWallets: [], ...(left === undefined ? {} : { allowance: left }) })

describe('WASD Engine AI usage row at the sidebar foot', () => {
  it('shows the percent left and the refresh day beside a gauge of the share left, and links the account page', () => {
    const container = mount(ready(allowance(38, 0.383)))
    const link = screen.getByRole('link', { name: 'AI usage left: 38% · Refreshes December 1' })
    expect(link.getAttribute('href')).toBe('http://localhost:8081/account')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    expect(link.getAttribute('data-collapsed')).toBe('false')
    expect(container.querySelector(`.${css.label}`)?.textContent).toBe('AI usage left')
    expect(container.querySelector(`.${css.value}`)?.textContent).toBe('38%')
    expect(container.querySelector(`.${css.refresh}`)?.textContent).toBe('Refreshes December 1')
    const visual = container.querySelector(`.${css.visual}`)
    expect([visual?.getAttribute('aria-hidden'), visual?.hasAttribute('data-empty')]).toEqual(['true', false])
    expect(visual?.querySelector('svg')?.getAttribute('width')).toBe('24')
    expect(visual?.querySelector('[data-icon="dsw-icon-sparkle-medium"]')?.getAttribute('height')).toBe('12')
    expect(container.querySelector(`.${css.arc}`)?.getAttribute('stroke-dasharray')).toBe('38.3 100')
    expect(container.textContent).not.toMatch(/[$¥]/u)
  })

  it('shows the gauge alone in the rail and keeps the words in the link\'s name', () => {
    const container = mount(ready(allowance(38, 0.383)), { wide: false })
    const link = screen.getByRole('link', { name: 'AI usage left: 38% · Refreshes December 1' })
    expect(link.getAttribute('data-collapsed')).toBe('true')
    expect(link.textContent).toBe('')
    expect(container.querySelector(`.${css.visual} svg`)?.getAttribute('width')).toBe('24')
  })

  it('says less than 1% while anything is left, and 0% with an amber gauge and no arc once nothing is', () => {
    let container = mount(ready(allowance(0, 0.005)))
    expect(container.querySelector(`.${css.value}`)?.textContent).toBe('Less than 1%')
    expect(container.querySelector(`.${css.arc}`)?.getAttribute('stroke-dasharray')).toBe('0.5 100')
    cleanup()
    container = mount(ready(allowance(0, 0)))
    expect(container.querySelector(`.${css.value}`)?.textContent).toBe('0%')
    expect(container.querySelector(`.${css.visual}`)?.getAttribute('data-empty')).toBe('')
    expect(container.querySelector(`.${css.arc}`)).toBeNull()
  })

  it('says how much the credits come to under the refresh day, and is no warning while any are left', () => {
    let container = mount(ready({ ...allowance(0, 0), creditsPercent: 100 }))
    const lines = () => [...container.querySelectorAll(`.${css.refresh}`)].map(line => line.textContent)
    expect(lines()).toEqual(['Refreshes December 1', 'Credits: 100% of a month\'s AI usage'])
    expect(container.querySelector(`.${css.visual}`)?.hasAttribute('data-empty')).toBe(false)
    expect(container.querySelector(`.${css.arc}`)).toBeNull()
    expect(container.textContent).not.toMatch(/[$¥]/u)
    cleanup()
    // They show beside usage that is left too, as after a purchase before it ran out.
    container = mount(ready({ ...allowance(18, 0.18), creditsPercent: 0 }))
    expect(lines()).toEqual(['Refreshes December 1', 'Credits: less than 1% of a month\'s AI usage'])
    cleanup()
    mount(ready({ ...allowance(18, 0.18), creditsPercent: 25 }), { wide: false })
    const name = 'AI usage left: 18% · Refreshes December 1 · Credits: 25% of a month\'s AI usage'
    expect(screen.getByRole('link', { name })).toBeTruthy()
    cleanup()
    container = mount(ready({ ...allowance(100, 1), unlimited: true, creditsPercent: 25 }))
    expect(lines()).toEqual(['No monthly limit on AI usage'])
  })

  it('says a Free account\'s credits do not refresh, and heads the Unlimited tier\'s row Unlimited beside an infinity sign', () => {
    let container = mount(ready({ remainingPercent: 80, remainingShare: 0.8, plan: 'free' }))
    expect(screen.getByRole('link', { name: 'AI usage left: 80% · Free credits don\'t refresh' })).toBeTruthy()
    expect(container.textContent).not.toContain('Refreshes')
    cleanup()
    mount(ready({ remainingPercent: 0, remainingShare: 0, plan: 'free', usedUp: true, freeCreditRefused: true }))
    expect(screen.getByRole('link', { name: 'AI usage left: 0% · Another account got this computer\'s free credits' })).toBeTruthy()
    cleanup()
    container = mount(ready({ remainingPercent: 100, remainingShare: 1, refreshesAt, unlimited: true }))
    expect(screen.getByRole('link', { name: 'AI usage left: Unlimited · No monthly limit on AI usage' })).toBeTruthy()
    expect(container.querySelector(`.${css.label}`)?.textContent).toBe('Unlimited')
    expect(container.querySelector(`.${css.value}`)).toBeNull()
    expect(container.querySelector(`.${css.refresh}`)?.textContent).toBe('No monthly limit on AI usage')
    expect(container.querySelector(`.${css.visual}`)?.hasAttribute('data-unlimited')).toBe(true)
    expect(container.querySelector(`.${css.infinity}`)).not.toBeNull()
    expect(container.querySelector(`.${css.track}`)).toBeNull()
    expect(container.querySelector('[data-icon]')).toBeNull()
  })

  it('formats the percent and the day in the page language', () => {
    mount(ready(allowance(38, 0.383)), { language: 'de' })
    expect(screen.getByRole('link', { name: /^Verbleibende KI-Nutzung: 38\s% · Wird am 1\. Dezember erneuert$/u })).toBeTruthy()
    cleanup()
    mount(ready(allowance(0, 0.005)), { language: 'zh' })
    expect(screen.getByRole('link', { name: '剩余 AI 用量：不到 1% · 将于12月1日刷新' })).toBeTruthy()
  })

  it('counts the usage resets under the link and asks to use one from their button', () => {
    const askUsageReset = vi.fn()
    const container = mount(ready({ ...allowance(38, 0.383), usageResets: { held: 2, next: RESET, usable: true } }), { askUsageReset })
    expect(container.querySelector(`.${css.held}`)?.textContent).toBe('2 usage resets')
    const use = screen.getByRole('button', { name: 'Use reset' })
    expect([use.textContent, use.hasAttribute('aria-disabled')]).toEqual(['Use', false])
    expect(document.getElementById(use.getAttribute('aria-describedby')!)?.textContent).toBe('Set this month\'s AI usage back to 100%.')
    // The button is beside the link, not in it, so using a reset opens no page.
    expect(screen.getByRole('link').contains(use)).toBe(false)
    expect(askUsageReset).not.toHaveBeenCalled()
    fireEvent.click(use)
    expect(askUsageReset).toHaveBeenCalledOnce()
    cleanup()
    const credits = mount(ready({ remainingPercent: 20, remainingShare: 0.2, plan: 'free', usageResets: { held: 1, next: RESET, usable: true } }))
    expect(credits.querySelector(`.${css.held}`)?.textContent).toBe('1 usage reset')
    expect(screen.getByText('Fill your AI credits back up to 100%.')).toBeTruthy()
  })

  it.each([true, false])('says why there is nothing to reset yet instead of asking: wide %s', async (wide) => {
    const askUsageReset = vi.fn()
    mount(ready({ ...allowance(100, 1), usageResets: { held: 1, next: RESET, usable: false } }), { wide, askUsageReset })
    const use = screen.getByRole('button', { name: 'Use reset' })
    expect(use.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(use)
    expect(askUsageReset).not.toHaveBeenCalled()
    expect((await screen.findByRole('tooltip')).textContent)
      .toBe('You have 100% of this month\'s AI usage left, so there\'s nothing to reset yet.')
  })

  it('shows the usage resets as their button\'s icon in the rail, and nothing of them while the account holds none', () => {
    const askUsageReset = vi.fn()
    const container = mount(
      ready({ ...allowance(38, 0.383), usageResets: { held: 2, next: RESET, usable: true } }), { wide: false, askUsageReset },
    )
    expect(container.querySelector(`.${css.held}`)).toBeNull()
    const use = screen.getByRole('button', { name: 'Use reset' })
    expect([use.textContent, use.querySelector('[data-icon]')?.getAttribute('width')]).toEqual(['', '18'])
    fireEvent.click(use)
    expect(askUsageReset).toHaveBeenCalledOnce()
    cleanup()
    mount(ready(allowance(38, 0.383)))
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('says until which day the reset used next works, with the year once that day is far off', () => {
    vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z'), toFake: ['Date'] })
    const expires = (usageResets: AccountUsageResets, language: keyof typeof branded = 'en'): string | undefined => {
      const container = mount(ready({ ...allowance(38, 0.383), usageResets }), { language })
      const text = container.querySelector(`.${css.expires}`)?.textContent
      cleanup()
      return text
    }
    expect(expires({ held: 1, next: RESET, usable: true, expiresOn: '2027-01-31' })).toBe('Expires January 31')
    expect(expires({ held: 2, next: RESET, usable: true, expiresOn: '2027-01-31' })).toBe('Next one expires January 31')
    expect(expires({ held: 1, next: RESET, usable: true, expiresOn: '2027-12-31' })).toBe('Expires December 31, 2027')
    expect(expires({ held: 1, next: RESET, usable: true, expiresOn: '2027-01-31' }, 'de')).toBe('Gültig bis 31. Januar')
    expect(expires({ held: 2, next: RESET, usable: true })).toBeUndefined()
  })

  it('has the day in the tooltip and the description of the rail\'s button', async () => {
    mount(ready({ ...allowance(38, 0.383), usageResets: { held: 1, next: RESET, usable: true, expiresOn: '2027-01-31' } }), { wide: false })
    const use = screen.getByRole('button', { name: 'Use reset', description: 'Set this month\'s AI usage back to 100%. · Expires January 31' })
    fireEvent.focus(use)
    expect((await screen.findByRole('tooltip')).textContent).toBe('Use reset · Expires January 31')
  })

  it.each([true, false])('leaves the only reset to the promotion card while that shows, until the user closes it: wide %s', (wide) => {
    const id = '12' as AccountPromotionId
    const christmas: AccountPromotion = { id, icon: 'christmas', title: 'Merry Christmas!' }
    const offers = (
      usageResets: AccountUsageResets, closed: readonly AccountPromotionId[] = [], card: QuestionStep | null = null,
    ): boolean => {
      mount(ready({ ...allowance(38, 0.383), usageResets }), { wide, closed, card })
      const offered = screen.queryByRole('button', { name: 'Use reset' }) !== null
      cleanup()
      return offered
    }
    expect(offers({ held: 1, next: RESET, usable: true, promotions: [christmas] })).toBe(false)
    expect(offers({ held: 1, next: RESET, usable: true, promotions: [christmas] }, ['11' as AccountPromotionId])).toBe(false)
    expect(offers({ held: 1, next: RESET, usable: true, promotions: [christmas] }, [id])).toBe(true)
    // The promotion card waits while a card shows that asks the account a question.
    expect(offers({ held: 1, next: RESET, usable: true, promotions: [christmas] }, [], { step: 'ask' })).toBe(true)
    // The card tells of one reset; the row counts them all.
    expect(offers({ held: 2, next: RESET, usable: true, promotions: [christmas] })).toBe(true)
  })

  it('renders nothing while signed out, while the balance loads, after a failed read, or without an allowance', () => {
    const signedOut: AccountView = { ...signedIn, status: 'signed-out' }
    for (const [balance, view] of [
      [ready(allowance(38, 0.383)), signedOut], [undefined, signedIn], [{ status: 'failed' }, signedIn], [ready(), signedIn],
    ] as const) {
      expect(mount(balance, { view }).childElementCount).toBe(0)
      cleanup()
    }
  })

  it('finds the account page on the usage link\'s origin', () => {
    expect(accountPageUrl('https://app.wasdengine.com/usage')).toBe('https://app.wasdengine.com/account')
    expect(accountPageUrl('http://127.0.0.1:8000/usage?x=1')).toBe('http://127.0.0.1:8000/account')
  })

  it.each(Object.keys(dictionaries))('has the row\'s messages in %s', (id) => {
    const messages = branded[id as keyof typeof branded]
    expect(messages.usageRowSummary).toContain('{percent}')
    expect(messages.usageRowSummary).toContain('{refresh}')
    expect(messages.usageRowOpen).toBeTruthy()
    expect(Object.keys(WASDENGINE_ACCOUNT_MESSAGES[id]!)).toEqual(Object.keys(WASDENGINE_ACCOUNT_MESSAGES.en))
  })
})
