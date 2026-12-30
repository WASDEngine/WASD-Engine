// @vitest-environment jsdom
/**
 * WASD Engine's card at the sidebar foot that takes a cancelled plan up again (fork-owned drift spec;
 * `wasdengine/FORK.md` lists the fork changes): while the account service reports a cancelled plan, the card says when it
 * ends, or that it has ended, and what one press of its button charges, and when. The press sends just that, once, also
 * for a double click. A banner then says when the plan renews next; a press that failed, one that would have done
 * something else, and one whose card could not be charged say so on the card, the last with the page that opened in the
 * browser, after which the app reads the account again as it regains focus. A sentence that says that the card is charged
 * always shows; the other gives way to the button's tooltip in a short window and beside a question. In the rail the card
 * opens the sidebar and presses nothing. Every language has the words, and in the shipped Web client the card shows right
 * above the AI usage row, which says until when the usage works.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AccountAllowance, AccountCancelledPlan, AccountDetails, AccountResubscribed, AccountUserId, AccountView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_RESUBSCRIBE_MESSAGES } from '../src/client/locales/wasdengine-resubscribe.ts'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import type { QuestionStep } from '../src/client/wasdengine-question-card.tsx'
import {
  createResubscribe, RESUBSCRIBED_ID, WasdengineResubscribeCard, WasdengineResubscribed, wasdengineResubscribed,
  type ResubscribedNotice, type ResubscribeRequest, type ResubscribeState, type WasdengineResubscribeCardInjected,
  type WasdengineResubscribedInjected,
} from '../src/client/wasdengine-resubscribe.tsx'
import {
  BUY_MORE_CARD_ORDER, PRO_OFFER_ORDER, RESUBSCRIBE_CARD_ID, RESUBSCRIBE_CARD_ORDER, wasdengineSidebarResubscribe,
} from '../src/client/wasdengine-sidebar-usage.ts'

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
const PAGE = 'https://wasdengine.example/upgrade?plan=pro'
const ENDS = '2027-01-15T00:00:00Z'
const NEXT = '2027-02-20T00:00:00Z'
const stored: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' },
}
/** A cancelled plan that still runs, and one that has ended. */
const running: AccountCancelledPlan = { plan: 'pro', ended: false, monthlyCents: 1000, endsAt: ENDS }
const over: AccountCancelledPlan = { plan: 'max', ended: true, monthlyCents: 4000, endsAt: ENDS }
/** One whose last day the service does not know. */
const undated: AccountCancelledPlan = { plan: 'ultra', ended: false, monthlyCents: 20_000 }

/** @param plan - the cancelled plan. @returns the allowance that the service reports with it. */
function cancelled(plan: AccountCancelledPlan = running): AccountAllowance {
  return plan.ended
    ? { remainingPercent: 0, remainingShare: 0, plan: 'free', usedUp: true, cancelledPlan: plan }
    : { remainingPercent: 60, remainingShare: 0.6, plan: plan.plan, refreshesAt: ENDS, planEndsAt: ENDS, cancelledPlan: plan }
}

/** The allowance of an account whose plan renews. */
const renewing: AccountAllowance = { remainingPercent: 60, remainingShare: 0.6, plan: 'pro', refreshesAt: NEXT }
/** The allowance of an account whose plan is still set to end and cannot be taken up again, as while a payment is due. */
const ending: AccountAllowance = { ...renewing, planEndsAt: NEXT }
/** The allowance of an account without a plan, such as one that another computer's app shows no more. */
const free: AccountAllowance = { remainingPercent: 0, remainingShare: 0, plan: 'free', usedUp: true }

/** @param allowance - what the service reports. @returns a balance read that carries it. */
function ready(allowance: AccountAllowance): AccountDetails['balance'] {
  return { status: 'ready', value: [], bonusWallets: [], allowance }
}

/**
 * @param allowance - what the service reports; absent while the balance loads, null after a failed read.
 * @param id - the signed-in account's id; absent while its profile is not read.
 * @param view - the Host's account state.
 * @returns the account stream's snapshot.
 */
function account(allowance?: AccountAllowance | null, id?: string, view: AccountView = stored): AccountSnapshot {
  const balance = allowance === null ? { status: 'failed' as const } : allowance && ready(allowance)
  const profile = id === undefined ? {} : {
    profile: { status: 'ready' as const, value: { id: id as AccountUserId, name: null, contact: null } },
  }
  return { view, avatar: undefined, failed: false, details: { ...(balance === undefined ? {} : { balance }), ...profile } }
}

/** Follow an account with the button's state, whose requests the test answers, and count the account's reads. */
function follow(initial: AccountSnapshot) {
  const stream = createSnapshotStore<AccountSnapshot>(initial)
  const send = vi.fn<Parameters<typeof createResubscribe>[1]>()
  const refreshAccount = vi.fn(() => Promise.resolve())
  const resubscribe = createResubscribe(stream, send, refreshAccount)
  const unfollow = resubscribe.follow()
  return {
    resubscribe, send, refreshAccount, unfollow,
    account: (next: AccountSnapshot) => { stream.set(next) },
    request: () => resubscribe.state.getSnapshot().request,
    notice: () => resubscribe.state.getSnapshot().notice,
    /** Press the button, let the test read the balance meanwhile, and answer the request. */
    press: async (shown: AccountCancelledPlan, answer: AccountResubscribed | null | 'lost', meanwhile: () => void = () => {}) => {
      const request = Promise.withResolvers<AccountResubscribed | null>()
      send.mockReturnValueOnce(request.promise)
      const pressed = resubscribe.press(shown)
      meanwhile()
      if (answer === 'lost') request.reject(new Error('disconnected'))
      else request.resolve(answer)
      await pressed
    },
  }
}

describe('WASD Engine resubscribe', () => {
  it('sends what the card said, once however often it is pressed, and welcomes the account back', async () => {
    const f = follow(account(cancelled()))
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, null])
    await f.press(running, { outcome: 'renews', plan: 'pro', renewsAt: ENDS }, () => {
      expect(f.request()).toEqual({ step: 'running' })
      void f.resubscribe.press(running)
      // The balance is read before the answer is told, so the card is gone by then.
      f.account(account(renewing))
      expect([f.request(), f.notice()]).toEqual([{ step: 'running' }, null])
    })
    expect(f.send.mock.calls).toEqual([[running]])
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, { id: 1, plan: 'pro', renewsAt: ENDS }])
    // The banner outlives the reads that follow, until it has faded.
    f.account(account(renewing))
    expect(f.notice()?.id).toBe(1)
    f.resubscribe.dismiss()
    expect(f.notice()).toBeNull()
    // The plan that ended starts anew, and each banner has its own time on screen.
    f.account(account(cancelled(over)))
    await f.press(over, { outcome: 'started', plan: 'max' })
    expect(f.notice()).toEqual({ id: 2, plan: 'max' })
    await f.press(over, { outcome: 'already', plan: 'max', renewsAt: NEXT })
    expect(f.notice()).toEqual({ id: 3, plan: 'max', renewsAt: NEXT })
  })

  it('says that nothing happened when the plan had changed, until the card is about nothing any more', async () => {
    const f = follow(account(cancelled()))
    await f.press(running, { outcome: 'changed' }, () => { f.account(account(cancelled(over))) })
    expect(f.request()).toEqual({ step: 'changed' })
    for (const state of [account(), account(null), account(cancelled(over))]) {
      f.account(state)
      expect(f.request()).toEqual({ step: 'changed' })
    }
    // The other window took the plan up again, which this one has nothing to say about.
    f.account(account(renewing))
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, null])
  })

  it.each([
    ['before', renewing, { id: 1, plan: 'pro', renewsAt: NEXT }],
    ['after', renewing, { id: 1, plan: 'pro', renewsAt: NEXT }],
    ['before', ending, null],
    ['after', ending, null],
    ['after', free, null],
  ] as const)('offers another press after a lost answer, unless a read %s its failure shows what came of it: %j', async (when, read, notice) => {
    const f = follow(account(cancelled()))
    await f.press(running, 'lost', () => { if (when === 'before') f.account(account(read)) })
    if (when === 'after') {
      expect([f.request(), f.notice()]).toEqual([{ step: 'failed' }, null])
      f.account(account(read))
    }
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, notice])
  })

  it('opens the page of a card that could not be charged, and reads the account again on return until its plan runs', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const f = follow(account(cancelled(over)))
    fireEvent.focus(window)
    expect(f.refreshAccount).not.toHaveBeenCalled()
    await f.press(over, { outcome: 'page', url: PAGE })
    expect(f.request()).toEqual({ step: 'page', url: PAGE })
    expect(opened).toHaveBeenCalledExactlyOnceWith(PAGE, '_blank', 'noopener,noreferrer')
    fireEvent.focus(window)
    expect(f.refreshAccount).toHaveBeenCalledOnce()
    f.account(account({ ...renewing, plan: 'max' }))
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, { id: 1, plan: 'max', renewsAt: NEXT }])
    fireEvent.focus(window)
    expect(f.refreshAccount).toHaveBeenCalledOnce()
  })

  it('forgets the press once the account signs out or changes, and with its follower', async () => {
    const signedOut: AccountView = { ...stored, status: 'signed-out' }
    for (const other of [account(undefined, '1', signedOut), account(cancelled(), '2')]) {
      const f = follow(account(cancelled(), '1'))
      await f.press(running, { outcome: 'renews', plan: 'pro' }, () => { f.account(other) })
      expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, null])
      f.account(account(cancelled(), '1'))
      await f.press(running, { outcome: 'renews', plan: 'pro' })
      expect(f.notice()).not.toBeNull()
      f.account(other)
      expect(f.notice()).toBeNull()
    }
    // A request that the account settings plugin refused, because the account signed out, says nothing.
    const g = follow(account(cancelled(), '1'))
    await g.press(running, null)
    expect([g.request(), g.notice()]).toEqual([{ step: 'none' }, null])
    await g.press(running, { outcome: 'page', url: PAGE }, () => { vi.spyOn(window, 'open').mockReturnValue(null) })
    g.unfollow()
    expect(g.request()).toEqual({ step: 'none' })
    fireEvent.focus(window)
    expect(g.refreshAccount).not.toHaveBeenCalled()
  })

  it('registers the banner in the shell overlay, and forgets the press as it is withdrawn', async () => {
    const registrations: {
      options: { name: string; id?: string; locale?: string; inject?: () => WasdengineResubscribedInjected }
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
    const resubscribe = createResubscribe(
      createSnapshotStore<AccountSnapshot>(account(cancelled())), () => Promise.resolve({ outcome: 'renews', plan: 'pro' }),
      () => Promise.resolve(),
    )
    const withdraw = wasdengineResubscribed(ctx as never, resubscribe)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({ name: 'shell.overlay', id: RESUBSCRIBED_ID, locale: 'settings.account' })
    expect(RESUBSCRIBED_ID).toBe('wasdengine-resubscribed')
    expect(registration!.component).toBe(WasdengineResubscribed)
    expect(registration!.options.inject!().hooks.resubscribe).toBe(resubscribe.state)
    await resubscribe.press(running)
    expect(resubscribe.state.getSnapshot().notice).not.toBeNull()
    withdraw()
    expect(registration!.disposed).toBe(true)
    expect(resubscribe.state.getSnapshot()).toEqual({ request: { step: 'none' }, notice: null })
  })
})

/** Mount the card as the sidebar foot renders it, in a window of the height, with stand-ins for what its buttons do. */
function mount(snapshot: AccountSnapshot, { wide = true, language = 'en', height = 900, question = null, request = { step: 'none' } }: {
  wide?: boolean
  language?: keyof typeof branded
  height?: number
  question?: QuestionStep | null
  request?: ResubscribeRequest
} = {}) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const state: ResubscribeState = { request, notice: null }
  const face = { takeUpAgain: vi.fn(), openSidebar: vi.fn() }
  const { container } = render(<WasdengineResubscribeCard {...({} as GlobalStandardProps)} wide={wide}
    useMediaQuery={query => height <= Number(/^\(max-height: (\d+)px\)$/u.exec(query)?.[1])}
    useAccount={selector => selector(snapshot)} useQuestionCard={selector => selector(question)}
    useResubscribe={selector => selector(state)} {...face} t={makeTranslate(branded[language])} />)
  return { container, ...face }
}

describe('WASD Engine resubscribe card at the sidebar foot', () => {
  it.each([
    [running, 'Your Pro plan ends January 15', 'Resubscribe now, and nothing is charged until then.', 'Resubscribe'],
    [undated, 'Your Ultra plan is cancelled', 'Resubscribe now, and nothing is charged today.', 'Resubscribe'],
    [over, 'Your Max plan has ended', '$40 a month. Resubscribing charges your saved card right away.', 'Resubscribe for $40'],
  ] as const satisfies readonly (readonly [AccountCancelledPlan, string, string, string])[])(
    'says when the plan ends and what the press charges, and sends it: %j', (plan, title, text, label) => {
      const { container, takeUpAgain } = mount(account(cancelled(plan)))
      const card = screen.getByRole('group', { name: title })
      expect(container.querySelector('[class*="undefined"], [class=""]')).toBeNull()
      expect(within(card).getByText(text).className).toMatch(/text/u)
      // The card's only button; nothing closes it.
      const button = within(card).getByRole('button', { name: label, description: text })
      expect(within(card).getAllByRole('button')).toEqual([button])
      expect(within(card).queryByRole('alert')).toBeNull()
      // A double click presses once.
      fireEvent.click(button, { detail: 1 })
      fireEvent.click(button, { detail: 2 })
      expect(takeUpAgain.mock.calls).toEqual([[plan]])
      // The keyboard's press of a button counts no clicks.
      fireEvent.click(button, { detail: 0 })
      expect(takeUpAgain).toHaveBeenCalledTimes(2)
    },
  )

  it.each([[800, null, true], [801, null, false], [900, { step: 'ask' }, true]] as const)(
    'leaves its sentence to the button\'s tooltip in a window %s pixels high beside %j: %s, but never the charge', async (height, question, compact) => {
      const text = 'Resubscribe now, and nothing is charged until then.'
      mount(account(cancelled()), { height, question })
      expect(screen.getByText(text).className).toMatch(compact ? /visuallyHidden/u : /text/u)
      fireEvent.focus(screen.getByRole('button', { name: 'Resubscribe' }))
      if (compact) expect((await screen.findByRole('tooltip')).textContent).toBe(text)
      else {
        await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 600) }) })
        expect(screen.queryByRole('tooltip')).toBeNull()
      }
      cleanup()
      mount(account(cancelled(over)), { height, question })
      expect(screen.getByText('$40 a month. Resubscribing charges your saved card right away.').className).toMatch(/text/u)
    },
  )

  it('shows that the press is on its way, and what became of one that did not work', () => {
    const { container } = mount(account(cancelled()), { request: { step: 'running' } })
    const pressed = screen.getByRole<HTMLButtonElement>('button', { name: 'Resubscribe' })
    // A natively disabled button loses the keyboard focus, which the pressed one has.
    expect([pressed.getAttribute('aria-busy'), pressed.getAttribute('aria-disabled'), pressed.disabled]).toEqual(['true', 'true', false])
    expect(container.querySelectorAll('[data-icon*="loading"]')).toHaveLength(1)
    cleanup()
    for (const [step, text] of [
      ['failed', 'Resubscribing didn\'t work. Try again.'],
      ['changed', 'Your plan changed since you last looked, so nothing was charged.'],
    ] as const) {
      mount(account(cancelled()), { request: { step } })
      expect(screen.getByRole('alert').textContent).toBe(text)
      const button = screen.getByRole('button', { name: 'Resubscribe' })
      expect([button.getAttribute('aria-disabled'), button.querySelector('[data-icon]')]).toEqual([null, null])
      cleanup()
    }
    mount(account(cancelled(over)), { request: { step: 'page', url: PAGE } })
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('Your saved card couldn\'t be charged. Finish in your browser. Open again')
    const link = within(status).getByRole('link', { name: 'Open again' })
    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([PAGE, '_blank', 'noreferrer'])
  })

  it('is a sparkle in the rail that opens the sidebar and charges nothing, with the words in its tooltip', async () => {
    const { takeUpAgain, openSidebar } = mount(account(cancelled(over)), { wide: false })
    expect(screen.queryByRole('group')).toBeNull()
    const button = screen.getByRole('button', { name: 'Resubscribe' })
    expect(button.querySelector('svg, [data-icon]')).not.toBeNull()
    fireEvent.focus(button)
    expect((await screen.findByRole('tooltip')).textContent)
      .toBe('Your Max plan has ended\n$40 a month. Resubscribing charges your saved card right away.')
    fireEvent.click(button)
    expect([openSidebar.mock.calls.length, takeUpAgain.mock.calls.length]).toEqual([1, 0])
  })

  it.each([true, false])('renders nothing for a plan that renews, without a plan, while the balance loads, and signed out: wide %s', (wide) => {
    const signedOut: AccountView = { ...stored, status: 'signed-out' }
    for (const snapshot of [account(renewing), account(free), account(), account(null), account(cancelled(), undefined, signedOut)]) {
      expect(mount(snapshot, { wide }).container.childElementCount).toBe(0)
      cleanup()
    }
  })

  /** Mount the banner. @returns what its end does. */
  function banner(notice: ResubscribedNotice | null, language: keyof typeof branded = 'en') {
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
    const dismiss = vi.fn()
    render(<WasdengineResubscribed {...({} as GlobalStandardProps)} dismiss={dismiss}
      useResubscribe={selector => selector({ request: { step: 'none' }, notice })} t={makeTranslate(branded[language])} />)
    return dismiss
  }

  it.each([
    [{ id: 1, plan: 'pro', renewsAt: ENDS }, 'Welcome back! Your Pro plan renews on January 15'],
    [{ id: 1, plan: 'max' }, 'Welcome back! Your Max plan is active again'],
  ] as const satisfies readonly (readonly [ResubscribedNotice, string])[])('welcomes the account back in a banner that fades: %j', (notice, text) => {
    vi.useFakeTimers()
    const dismiss = banner(notice)
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(text)
    expect(alert.querySelector('[data-icon="dsw-icon-check-circle-outline-regular"]')).not.toBeNull()
    act(() => { vi.runAllTimers() })
    expect(dismiss).toHaveBeenCalledOnce()
    cleanup()
    banner(null)
    expect(document.body.textContent).toBe('')
  })

  it.each(Object.keys(branded) as (keyof typeof branded)[])('has the card\'s messages in %s, with the English placeholders', (language) => {
    const own = WASDENGINE_RESUBSCRIBE_MESSAGES[language]!
    expect(Object.keys(own)).toEqual(Object.keys(WASDENGINE_RESUBSCRIBE_MESSAGES.en))
    const placeholders = (message: string): string[] => (message.match(/\{\w+\}/gu) ?? []).sort()
    for (const [key, message] of Object.entries(own)) {
      const english = WASDENGINE_RESUBSCRIBE_MESSAGES.en[key as keyof typeof own]
      expect(placeholders(message), key).toEqual(placeholders(english))
      if (language !== 'en') expect(message, key).not.toBe(english)
      expect(message, key).not.toMatch(/[$¥’]/u)
    }
    // Every card reads as plain sentences, with no placeholder left; only the price has an amount.
    for (const plan of [running, undated, over]) {
      const { container } = mount(account(cancelled(plan)), { language })
      expect(container.textContent).not.toMatch(/[{}]| {2}/u)
      expect(/40/u.test(container.textContent)).toBe(plan.ended)
      cleanup()
    }
    for (const notice of [{ id: 1, plan: 'pro', renewsAt: ENDS }, { id: 2, plan: 'pro' }] as const) {
      banner(notice, language)
      expect(screen.getByRole('alert').textContent).not.toMatch(/[{}]| {2}/u)
      cleanup()
    }
  })

  it('registers the card right above the AI usage row, where the Pro offer is of other accounts, and withdraws it', () => {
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
    const face: WasdengineResubscribeCardInjected = {
      hooks: {
        account: createSnapshotStore<AccountSnapshot>(account()), questionCard: createSnapshotStore<QuestionStep | null>(null),
        resubscribe: createSnapshotStore<ResubscribeState>({ request: { step: 'none' }, notice: null }),
      },
      takeUpAgain: () => {}, openSidebar: () => {},
    }
    const withdraw = wasdengineSidebarResubscribe(ctx as never, face)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({
      name: 'sidebar.footer.action', id: RESUBSCRIBE_CARD_ID, order: RESUBSCRIBE_CARD_ORDER, locale: 'settings.account',
    })
    expect([RESUBSCRIBE_CARD_ID, RESUBSCRIBE_CARD_ORDER > BUY_MORE_CARD_ORDER, RESUBSCRIBE_CARD_ORDER < PRO_OFFER_ORDER])
      .toEqual(['wasdengine-resubscribe', true, true])
    expect(registration!.component).toBe(WasdengineResubscribeCard)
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

assembled('takes the plan up again through the account Remote right above the AI usage row, and says so once the balance was read', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  const { getBalance, resubscribe } = c.mock.remote.account
  getBalance.mockResolvedValue(ok(ready(cancelled())))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const card = await screen.findByRole('group', { name: 'Your Pro plan ends January 15' })
  const usage = screen.getByRole('link', { name: 'AI usage left: 60% · Until January 15' })
  expect(foot(card)).toEqual([card.closest('[data-slot-item]'), usage.closest('[data-slot-item]')])

  // A press that failed reads the balance again, which tells whether the service did it all the same, before the card says so.
  const reads = getBalance.mock.calls.length
  resubscribe.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
  const told = Promise.withResolvers<Awaited<ReturnType<typeof getBalance>>>()
  getBalance.mockReturnValueOnce(told.promise)
  const button = within(card).getByRole('button', { name: 'Resubscribe' })
  fireEvent.click(button)
  await waitFor(() => { expect(getBalance).toHaveBeenCalledTimes(reads + 1) })
  expect(button.getAttribute('aria-busy')).toBe('true')
  expect(within(card).queryByRole('alert')).toBeNull()
  told.resolve(ok(ready(cancelled())))
  expect((await within(card).findByRole('alert')).textContent).toBe('Resubscribing didn\'t work. Try again.')
  expect(resubscribe).toHaveBeenCalledExactlyOnceWith(running, expect.objectContaining({ version: '0.0.0-test' }))

  resubscribe.mockResolvedValueOnce(ok({ outcome: 'renews', plan: 'pro', renewsAt: ENDS }))
  const { cancelledPlan: _cancelledPlan, planEndsAt: _planEndsAt, ...renews } = cancelled()
  getBalance.mockResolvedValue(ok(ready(renews)))
  fireEvent.click(button)
  expect(await screen.findByText('Welcome back! Your Pro plan renews on January 15')).toBeTruthy()
  // The card is gone by then, and the usage refreshes again.
  expect(screen.queryByRole('group', { name: 'Your Pro plan ends January 15' })).toBeNull()
  expect(screen.getByRole('link', { name: 'AI usage left: 60% · Refreshes January 15' })).toBeTruthy()
  expect(resubscribe).toHaveBeenCalledTimes(2)
}, 60_000)
