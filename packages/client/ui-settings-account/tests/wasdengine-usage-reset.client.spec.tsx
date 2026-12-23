// @vitest-environment jsdom
/**
 * WASD Engine's usage reset dialog (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): the sidebar's
 * AI usage row, Settings › Account, and the out-of-usage tile and the promotion card, whose own specs open it from there,
 * open one dialog in `shell.overlay`, which says how much AI usage is left, what a reset does, and until which day the
 * next one works, if it expires, uses one only once the user confirms, and then says in a banner what became of it. A
 * request that fails leaves the dialog open to try again, unless a balance read since shows that the service used the
 * reset; signing out closes it. Every language has the words. In the shipped Web client a reset used from the sidebar or
 * from Settings sets the usage that both show back to 100%.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountAllowance, AccountDetails, AccountUsageResetOutcome, AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_USAGE_RESET_MESSAGES } from '../src/client/locales/wasdengine-usage-reset.ts'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import {
  createUsageReset, USAGE_RESET_ID, WasdengineUsageReset, wasdengineUsageReset,
  type UsageResetQuestion, type UsageResetState, type WasdengineUsageResetInjected,
} from '../src/client/wasdengine-usage-reset.tsx'

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
const stored: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' },
}
const signedOut: AccountView = { ...stored, status: 'signed-out' }

/** @param remainingPercent - the whole percent left. @param held - the resets held; 0 for none. @returns a Pro plan's allowance. */
function pro(remainingPercent: number, held: number): AccountAllowance {
  return {
    remainingPercent, remainingShare: remainingPercent / 100, refreshesAt: '2027-01-03T00:00:00Z', plan: 'pro',
    ...(held === 0 ? {} : { usageResets: { held, usable: remainingPercent < 100 } }),
  }
}

/** @param allowance - a plan's allowance. @returns the same of a Free account, whose credits do not refresh. */
function free({ refreshesAt: _refreshesAt, ...allowance }: AccountAllowance): AccountAllowance {
  return { ...allowance, plan: 'free' }
}

/** @param allowance - what the service reports. @returns a balance read that carries it. */
function ready(allowance: AccountAllowance): AccountDetails['balance'] {
  return { status: 'ready', value: [], bonusWallets: [], allowance }
}

/** @param allowance - what the service reports; absent while the balance loads. @returns the account stream's snapshot. */
function account(allowance?: AccountAllowance, view: AccountView = stored): AccountSnapshot {
  return { view, details: allowance === undefined ? {} : { balance: ready(allowance) }, avatar: undefined, failed: false }
}

/**
 * Follow an account with the dialog, whose requests the test answers.
 * @param initial - the account stream's snapshot.
 * @returns the dialog, the account stream, the requests' spy, and the answer to the running request.
 */
function follow(initial: AccountSnapshot) {
  const stream = createSnapshotStore<AccountSnapshot>(initial)
  let running: { resolve: (outcome: AccountUsageResetOutcome | null) => void; reject: () => void } | undefined
  const resetUsage = vi.fn(() => new Promise<AccountUsageResetOutcome | null>((resolve, reject) => {
    running = { resolve, reject: () => { reject(new Error('disconnected')) } }
  }))
  const reset = createUsageReset(stream, resetUsage)
  const unfollow = reset.follow()
  return {
    reset, resetUsage, unfollow,
    account: (next: AccountSnapshot) => { stream.set(next) },
    question: () => reset.state.getSnapshot().question,
    notice: () => reset.state.getSnapshot().notice,
    /** Confirm the question, let the test change the account meanwhile, and answer the request. */
    use: async (answer: AccountUsageResetOutcome | null | 'lost', meanwhile: () => void = () => {}) => {
      const used = reset.confirm()
      meanwhile()
      if (answer === 'lost') running!.reject()
      else running!.resolve(answer)
      await used
    },
  }
}

describe('WASD Engine usage reset', () => {
  it('asks only about a reset that the signed-in account holds and that would change its usage', () => {
    const f = follow({ view: undefined, details: undefined, avatar: undefined, failed: false })
    for (const snapshot of [account(), account(pro(28, 1), signedOut), account(pro(28, 0)), account(pro(100, 1))]) {
      f.account(snapshot)
      f.reset.ask()
      expect(f.question()).toBeNull()
    }
    f.account(account(pro(28, 2)))
    f.reset.ask()
    expect(f.question()).toEqual({ allowance: pro(28, 2), held: 2, request: 'none' })
    f.reset.cancel()
    expect(f.question()).toBeNull()
    expect(f.resetUsage).not.toHaveBeenCalled()
  })

  it('uses one reset for one confirmed question, and stays open until the service answered', async () => {
    const f = follow(account(pro(28, 1)))
    await f.reset.confirm()
    expect(f.resetUsage).not.toHaveBeenCalled()
    f.reset.ask()
    await f.use('used', () => {
      expect(f.question()?.request).toBe('running')
      void f.reset.confirm()
      f.reset.cancel()
      f.reset.ask()
      expect(f.question()?.request).toBe('running')
      // The read that follows the request reports the reset used before the request itself settles.
      f.account(account(pro(100, 0)))
      expect(f.question()?.allowance).toEqual(pro(28, 1))
    })
    expect(f.resetUsage).toHaveBeenCalledOnce()
    expect(f.reset.state.getSnapshot()).toEqual({ question: null, notice: { id: 1, outcome: 'used', credits: false } })
    f.reset.dismiss()
    expect(f.notice()).toBeNull()
  })

  it('says what became of each reset, for a plan\'s usage and a Free account\'s credits', async () => {
    const f = follow(account(free(pro(20, 3))))
    for (const [index, outcome] of (['used', 'full', 'none'] as const).entries()) {
      f.reset.ask()
      await f.use(outcome)
      expect(f.reset.state.getSnapshot()).toEqual({ question: null, notice: { id: index + 1, outcome, credits: true } })
    }
    f.reset.dismiss()
    // The account signed out or changed while the Host asked, which it reports as null.
    f.reset.ask()
    await f.use(null)
    expect(f.reset.state.getSnapshot()).toEqual({ question: null, notice: null })
  })

  it('stays open after a request that failed, and can try again', async () => {
    const f = follow(account(pro(28, 1)))
    f.reset.ask()
    await f.use('lost')
    expect(f.reset.state.getSnapshot()).toEqual({ question: { allowance: pro(28, 1), held: 1, request: 'failed' }, notice: null })
    // Another read of the same resets, or one that reports nothing, leaves the failure in place.
    f.account(account(pro(27, 1)))
    f.account(account())
    expect(f.question()).toEqual({ allowance: pro(27, 1), held: 1, request: 'failed' })
    await f.use('used')
    expect(f.resetUsage).toHaveBeenCalledTimes(2)
    expect(f.notice()?.outcome).toBe('used')
  })

  it.each(['before', 'after'] as const)('counts a request whose answer was lost as used once a read %s its failure reports fewer resets and more usage', async (when) => {
    const f = follow(account(pro(28, 2)))
    const read = (): void => { f.account(account(pro(100, 1))) }
    f.reset.ask()
    await f.use('lost', when === 'before' ? read : undefined)
    if (when === 'after') {
      expect(f.question()?.request).toBe('failed')
      read()
    }
    expect(f.reset.state.getSnapshot()).toEqual({ question: null, notice: { id: 1, outcome: 'used', credits: false } })
  })

  it('does not count a reset that expired after a failed request as used', async () => {
    const f = follow(account(pro(28, 1)))
    f.reset.ask()
    await f.use('lost')
    // The usage is as it was, so nothing used the reset; the service answers a second try that none is left.
    f.account(account(pro(28, 0)))
    expect(f.reset.state.getSnapshot()).toEqual({ question: { allowance: pro(28, 1), held: 1, request: 'failed' }, notice: null })
    await f.use('none')
    expect(f.reset.state.getSnapshot()).toEqual({ question: null, notice: { id: 1, outcome: 'none', credits: false } })
  })

  it('speaks of the latest balance read while it asks', () => {
    const f = follow(account(pro(28, 1)))
    f.reset.ask()
    f.account(account(pro(25, 2)))
    expect(f.question()).toEqual({ allowance: pro(25, 2), held: 2, request: 'none' })
    // The last reset was used elsewhere: the question keeps its words, and the service answers that none is left.
    f.account(account(pro(100, 0)))
    expect(f.question()).toEqual({ allowance: pro(25, 2), held: 2, request: 'none' })
  })

  it('closes when the account signs out, and says nothing of a reset that was being used', async () => {
    const f = follow(account(pro(28, 1)))
    f.reset.ask()
    f.account(account(pro(28, 1), signedOut))
    expect(f.question()).toBeNull()
    f.account(account(pro(28, 1)))
    f.reset.ask()
    await f.use('used', () => { f.account(account(undefined, signedOut)) })
    expect(f.reset.state.getSnapshot()).toEqual({ question: null, notice: null })
  })

  it('registers the dialog in the shell overlay, and closes it as it is withdrawn', () => {
    const registrations: {
      options: { name: string; id?: string; locale?: string; inject?: () => WasdengineUsageResetInjected }
      component: unknown
      disposed: boolean
    }[] = []
    const ctx = {
      slots: {
        inject: (name: string, install: () => () => void) => {
          expect(name).toBe('shell.overlay')
          return install()
        },
        register: (options: (typeof registrations)[number]['options'], component: unknown) => {
          const registration = { options, component, disposed: false }
          registrations.push(registration)
          return () => { registration.disposed = true }
        },
      },
    }
    const stream = createSnapshotStore<AccountSnapshot>(account(pro(28, 1)))
    const reset = createUsageReset(stream, () => Promise.resolve('used'))
    const withdraw = wasdengineUsageReset(ctx as never, reset)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({ name: 'shell.overlay', id: USAGE_RESET_ID, locale: 'settings.account' })
    expect(USAGE_RESET_ID).toBe('wasdengine-usage-reset')
    expect(registration!.component).toBe(WasdengineUsageReset)
    expect(registration!.options.inject!().hooks.reset).toBe(reset.state)
    reset.ask()
    expect(reset.state.getSnapshot().question).not.toBeNull()
    withdraw()
    expect(registration!.disposed).toBe(true)
    expect(reset.state.getSnapshot()).toEqual({ question: null, notice: null })
    // Nothing follows the account any more, so a question asked before the next registration would not close with it.
    reset.ask()
    stream.set(account(undefined, signedOut))
    expect(reset.state.getSnapshot().question).not.toBeNull()
  })
})

/**
 * Mount the dialog as the overlay renders it.
 * @param state - the question or the notice to show.
 * @param language - the page language.
 * @returns what the user does with it.
 */
function mount(state: Partial<UsageResetState>, language: keyof typeof branded = 'en') {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const shown: UsageResetState = { question: null, notice: null, ...state }
  const actions = { cancel: vi.fn(), confirm: vi.fn(), dismiss: vi.fn() }
  render(<WasdengineUsageReset {...({} as GlobalStandardProps)} {...actions} useReset={selector => selector(shown)}
    t={makeTranslate(branded[language])} />)
  return actions
}

/** @param allowance - the allowance the question speaks of. @param request - the request's state. @returns the question. */
function question(allowance: AccountAllowance, request: UsageResetQuestion['request'] = 'none'): UsageResetQuestion {
  return { allowance, held: allowance.usageResets!.held, request }
}

describe('WASD Engine usage reset dialog', () => {
  const month = 'A reset sets it back to 100% right away, and it still refreshes on January 3.'
  const credits = 'A reset fills them back up to 100% right away.'

  it.each([
    [pro(28, 1), `You have 28% of this month's AI usage left. ${month}`],
    [{ ...pro(0, 1), remainingShare: 0.004 }, `You have less than 1% of this month's AI usage left. ${month}`],
    [pro(0, 1), `This month's AI usage is used up. ${month}`],
    [free(pro(20, 1)), `You have 20% of your AI credits left. ${credits}`],
    [{ ...free(pro(0, 1)), remainingShare: 0.004 }, `You have less than 1% of your AI credits left. ${credits}`],
    [free(pro(0, 1)), `Your AI credits are used up. ${credits}`],
  ])('says how much is left and what a reset does: %j', (allowance, text) => {
    mount({ question: question(allowance) })
    const dialog = screen.getByRole('dialog', { name: 'Use your reset?' })
    expect(within(dialog).getByText(text)).toBeTruthy()
    expect(dialog.textContent).not.toMatch(/[$¥{}]/u)
  })

  it('counts the resets once the account holds more than one, and uses one only from its button', () => {
    const actions = mount({ question: question(pro(28, 3)) })
    const dialog = screen.getByRole('dialog', { name: 'Use 1 of your 3 resets?' })
    // A second press of the Enter that opened the dialog lands on Cancel.
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(actions.cancel).toHaveBeenCalledTimes(3)
    expect(actions.confirm).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use reset' }))
    expect(actions.confirm).toHaveBeenCalledOnce()
  })

  it('shows a spinner while the reset is being used, and the failure when it was not', () => {
    mount({ question: question(pro(28, 1), 'running') })
    const use = screen.getByRole<HTMLButtonElement>('button', { name: 'Use reset' })
    expect([use.disabled, use.getAttribute('aria-busy')]).toEqual([true, 'true'])
    expect(use.querySelector('[data-icon="dsw-icon-loading-outline-regular"]')).not.toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
    cleanup()
    mount({ question: question(pro(28, 1), 'failed') })
    expect(screen.getByRole('alert').textContent).toBe('Your reset could not be used. Try again.')
    const again = screen.getByRole<HTMLButtonElement>('button', { name: 'Use reset' })
    expect([again.disabled, again.querySelector('[data-icon]')]).toEqual([false, null])
  })

  it('says until which day the reset used next works, beside a failure too', () => {
    vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z'), toFake: ['Date'] })
    const expiring = (held: number): AccountAllowance => ({ ...pro(28, held), usageResets: { held, usable: true, expiresOn: '2027-01-31' } })
    mount({ question: question(expiring(1)) })
    expect(screen.getByText('Your reset expires on January 31.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    cleanup()
    mount({ question: question(expiring(2), 'failed') })
    expect(screen.getByText('Your next reset expires on January 31.')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('Your reset could not be used. Try again.')
    cleanup()
    mount({ question: question(pro(28, 2)) })
    expect(screen.queryByText(/expires/iu)).toBeNull()
  })

  it.each([
    ['used', false, 'Your AI usage is back to 100%'],
    ['used', true, 'Your AI credits are back to 100%'],
    ['full', false, 'You already have 100% left, so your reset is still there'],
    ['none', false, 'You have no usage resets left'],
  ] as const)('says in a banner what became of a reset: %s, credits %s', (outcome, inCredits, text) => {
    vi.useFakeTimers()
    const actions = mount({ notice: { id: 1, outcome, credits: inCredits } })
    const banner = screen.getByRole('alert')
    expect(banner.textContent).toBe(text)
    expect(banner.querySelector('[data-icon="dsw-icon-check-circle-outline-regular"]') !== null).toBe(outcome === 'used')
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { vi.runAllTimers() })
    expect(actions.dismiss).toHaveBeenCalledOnce()
  })

  it('renders nothing while there is nothing to ask or say', () => {
    mount({})
    expect(document.body.textContent).toBe('')
  })

  it.each(Object.keys(branded))('has the messages in %s, with the same values in place', (id) => {
    const language = id as keyof typeof branded
    const own = WASDENGINE_USAGE_RESET_MESSAGES[language]!
    const values = (message: string): string[] => [...message.matchAll(/\{(\w+)\}/gu)].map(([, name]) => name!).sort()
    for (const [key, message] of Object.entries(WASDENGINE_USAGE_RESET_MESSAGES.en)) {
      expect(values(own[key as keyof typeof own]), key).toEqual(values(message))
      // `usageResetJoined` puts two texts side by side and has no words of its own.
      if (language !== 'en' && key !== 'usageResetJoined') expect(own[key as keyof typeof own], key).not.toBe(message)
    }
    // Usage and credits are never named in dollars.
    expect(Object.values(own).join(' ')).not.toMatch(/[$¥€]/u)
    mount({ question: question(pro(28, 2)), notice: { id: 1, outcome: 'used', credits: false } }, language)
    expect(screen.getByRole('dialog').textContent).not.toMatch(/[{}]/u)
    expect(screen.getByRole('alert').textContent).toMatch(/100/u)
  })
})

const assembled = createClientTest({ roster: webApp }, { mount: true })

assembled('uses a reset from the sidebar\'s AI usage row and from Settings, and shows the usage it sets back', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  // Settings scrolls the section that takes the focus into view, which jsdom cannot.
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  onTestFinished(() => { Reflect.deleteProperty(Element.prototype, 'scrollIntoView') })
  const c = await start()
  const { getBalance, resetUsage } = c.mock.remote.account
  getBalance.mockResolvedValue(ok(ready(pro(28, 2))))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const row = (await screen.findByRole('link', { name: 'AI usage left: 28% · Refreshes January 3' })).closest<HTMLElement>('[data-slot-item]')!
  expect(within(row).getByText('2 usage resets')).toBeTruthy()

  fireEvent.click(within(row).getByRole('button', { name: 'Use reset' }))
  const dialog = await screen.findByRole('dialog', { name: 'Use 1 of your 2 resets?' })
  expect(resetUsage).not.toHaveBeenCalled()
  // A refused request reads the balance again, which shows that the account still holds both.
  const reads = getBalance.mock.calls.length
  resetUsage.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Use reset' }))
  expect((await within(dialog).findByRole('alert')).textContent).toBe('Your reset could not be used. Try again.')
  expect(getBalance).toHaveBeenCalledTimes(reads + 1)
  expect(resetUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ version: '0.0.0-test' }))

  resetUsage.mockResolvedValueOnce(ok('used'))
  getBalance.mockResolvedValue(ok(ready(pro(100, 1))))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Use reset' }))
  expect(await screen.findByText('Your AI usage is back to 100%')).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'Use 1 of your 2 resets?' })).toBeNull()
  expect(screen.getByRole('link', { name: 'AI usage left: 100% · Refreshes January 3' })).toBeTruthy()
  expect(within(row).getByText('1 usage reset')).toBeTruthy()

  // Agents spent some usage since; the row of Settings › Account opens the same dialog.
  getBalance.mockResolvedValue(ok(ready(pro(60, 1))))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await screen.findByRole('link', { name: 'AI usage left: 60% · Refreshes January 3' })
  fireEvent.click(screen.getByRole('button', { name: 'Account menu' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }))
  const page = await screen.findByRole('region', { name: 'Account' })
  expect(within(page).getByText('You have 1 usage reset')).toBeTruthy()
  fireEvent.click(within(page).getByRole('button', { name: 'Use reset' }))
  resetUsage.mockResolvedValueOnce(ok('used'))
  getBalance.mockResolvedValue(ok(ready(pro(100, 0))))
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Use your reset?' })).getByRole('button', { name: 'Use reset' }))
  await waitFor(() => { expect(within(page).queryByText('You have 1 usage reset')).toBeNull() })
  expect(within(row).queryByRole('button', { name: 'Use reset' })).toBeNull()
  expect(resetUsage).toHaveBeenCalledTimes(3)
}, 60_000)
