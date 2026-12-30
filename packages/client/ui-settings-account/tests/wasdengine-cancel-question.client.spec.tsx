// @vitest-environment jsdom
/**
 * WASD Engine's question at the sidebar foot why an account cancelled its plan (fork-owned drift spec;
 * `wasdengine/FORK.md` lists the fork changes): a balance read that carries the question shows its card, once per
 * cancellation and window. Each answer goes to the account service with the cancellation and is thanked for; what was not
 * good enough, what is missing, and something else ask for a few words first, which may stay empty. A failed answer can
 * be sent again, closing the question tells the service so, and the card goes once the account signs out, changes, or
 * takes its plan up again. In the rail the card is a button that opens the sidebar. Every language has the words, and in
 * the shipped Web client the card shows above the card that takes the plan up again, in the promotion card's place.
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
  AccountAllowance, AccountCancelFollowUp, AccountCancellationId, AccountCancelQuestion, AccountDetails, AccountPromotionId,
  AccountUsageResetId, AccountUserId, AccountView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_CANCEL_QUESTION_MESSAGES } from '../src/client/locales/wasdengine-cancel-question.ts'
import {
  CANCEL_ANSWERS, createCancelQuestion, WasdengineCancelQuestion, type CancelAnswer, type CancelCard,
  type WasdengineCancelQuestionInjected,
} from '../src/client/wasdengine-cancel-question.tsx'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import { QUESTION_THANKS_MS, QUESTION_WORDS_LIMIT } from '../src/client/wasdengine-question-card.tsx'
import css from '../src/client/wasdengine-question-card.module.css'
import {
  CANCEL_QUESTION_ID, CANCEL_QUESTION_ORDER, PROMOTION_CARD_ORDER, wasdengineSidebarCancelQuestion,
} from '../src/client/wasdengine-sidebar-usage.ts'

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
const CANCELLATION = 'cancellation-1' as AccountCancellationId
const question: AccountCancelQuestion = { cancellation: CANCELLATION, plan: 'pro' }
const stored: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' },
}

/** @param more - what else the service reports. @returns a cancelled Pro plan's allowance, which still has 60% left. */
function cancelled(more: Partial<AccountAllowance> = {}): AccountAllowance {
  const endsAt = '2027-01-15T00:00:00Z'
  return {
    remainingPercent: 60, remainingShare: 0.6, plan: 'pro', refreshesAt: endsAt, planEndsAt: endsAt,
    cancelledPlan: { plan: 'pro', ended: false, monthlyCents: 1000, endsAt }, ...more,
  }
}

/** @param allowance - what the service reports. @returns a balance read that carries it. */
function ready(allowance: AccountAllowance): AccountDetails['balance'] {
  return { status: 'ready', value: [], bonusWallets: [], allowance }
}

/**
 * @param balance - the balance read's outcome; absent while it loads.
 * @param id - the signed-in account's id; absent while its profile is not read.
 * @param view - the Host's account state.
 * @returns the account stream's snapshot.
 */
function account(balance?: AccountDetails['balance'], id?: string, view: AccountView = stored): AccountSnapshot {
  const profile = id === undefined ? {} : {
    profile: { status: 'ready' as const, value: { id: id as AccountUserId, name: null, contact: null } },
  }
  return { view, avatar: undefined, failed: false, details: { ...(balance === undefined ? {} : { balance }), ...profile } }
}

/** Follow an account with a stand-in for the service. */
function follow(initial: AccountSnapshot) {
  const stream = createSnapshotStore<AccountSnapshot>(initial)
  const send = vi.fn<Parameters<typeof createCancelQuestion>[1]>(() => Promise.resolve({ outcome: 'kept' }))
  const cancel = createCancelQuestion(stream, send)
  const unfollow = cancel.follow()
  return { stream, send, cancel, unfollow, card: () => cancel.card.getSnapshot() }
}

describe('WASD Engine cancel question', () => {
  it('asks once per cancellation what the balance read brings, and goes once the plan was taken up again', () => {
    const f = follow(account())
    expect(f.card()).toBeNull()
    f.stream.set(account(ready(cancelled({ cancelQuestion: question }))))
    const asked = f.card()
    expect(asked).toEqual({ account: undefined, question, step: 'ask', request: 'none' })
    for (const state of [account(), account({ status: 'failed' }), account(ready(cancelled({ cancelQuestion: { ...question } })))]) {
      f.stream.set(state)
      expect(f.card()).toBe(asked)
    }
    // The account took its plan up again, and cancelled it anew later.
    const { cancelledPlan: _cancelledPlan, planEndsAt: _planEndsAt, ...renewing } = cancelled()
    f.stream.set(account(ready(renewing)))
    expect(f.card()).toBeNull()
    const again: AccountCancelQuestion = { cancellation: 'cancellation-2' as AccountCancellationId, plan: 'max' }
    f.stream.set(account(ready(cancelled({ cancelQuestion: again }))))
    expect(f.card()).toMatchObject({ question: again, step: 'ask' })
    expect(f.send).not.toHaveBeenCalled()
  })

  it('sends an answer with the cancellation, and thanks for it although the service no longer asks', async () => {
    const f = follow(account(ready(cancelled({ cancelQuestion: question })), '1'))
    let settle = (_followUp: AccountCancelFollowUp): void => {}
    f.send.mockReturnValueOnce(new Promise((resolve) => { settle = resolve }))
    const sent = f.cancel.answer('one_month')
    expect(f.card()).toMatchObject({ step: 'ask', answer: 'one_month', request: 'running' })
    // While it is on its way, neither another press nor a read that no longer asks changes the card.
    await f.cancel.answer('too_expensive')
    f.stream.set(account(ready(cancelled()), '1'))
    expect(f.card()).toMatchObject({ answer: 'one_month', request: 'running' })
    settle({ outcome: 'kept' })
    await sent
    expect(f.send.mock.calls).toEqual([[CANCELLATION, 'one_month', '']])
    const thanks = f.card()
    expect(thanks).toEqual({ account: '1', question, step: 'next', answer: 'one_month', followUp: { outcome: 'kept' } })
    // A read that began before the answer still asks; the thanks stay, and closing them brings no question back.
    f.stream.set(account(ready(cancelled({ cancelQuestion: question })), '1'))
    expect(f.card()).toBe(thanks)
    f.cancel.close()
    f.stream.set(account(ready(cancelled({ cancelQuestion: { ...question } })), '1'))
    expect([f.card(), f.send.mock.calls.length]).toEqual([null, 1])
  })

  it('takes an answer again after a failure, and shows nothing for a cancellation that the service does not have', async () => {
    const f = follow(account(ready(cancelled({ cancelQuestion: question }))))
    f.send.mockRejectedValueOnce(new Error('offline'))
    await f.cancel.answer('runs_out')
    expect(f.card()).toMatchObject({ step: 'ask', answer: 'runs_out', request: 'failed' })
    f.send.mockResolvedValueOnce({ outcome: 'gone' })
    await f.cancel.answer('runs_out')
    expect([f.card(), f.send.mock.calls.length]).toEqual([null, 2])
  })

  it('asks for a few words after the answers that need them, and takes those answers without words too', async () => {
    for (const [answer] of CANCEL_ANSWERS) {
      const f = follow(account(ready(cancelled({ cancelQuestion: question }))))
      await f.cancel.answer(answer)
      const asks = ['quality', 'missing', 'other'].includes(answer)
      expect([answer, f.card()?.step, f.send.mock.calls.length]).toEqual([answer, asks ? 'words' : 'next', asks ? 0 : 1])
      if (!asks) continue
      f.cancel.back()
      expect(f.card()).toEqual({ account: undefined, question, step: 'ask', request: 'none' })
      await f.cancel.answer(answer)
      await f.cancel.answer(answer, '  ')
      expect([f.card()?.step, f.send.mock.calls]).toEqual(['next', [[CANCELLATION, answer, '']]])
      const g = follow(account(ready(cancelled({ cancelQuestion: question }))))
      await g.cancel.answer(answer)
      await g.cancel.answer(answer, ' No split screen. ')
      expect([g.card()?.step, g.send.mock.calls]).toEqual(['next', [[CANCELLATION, answer, 'No split screen.']]])
    }
  })

  it('tells the service that the user closed the question, and never asks it again in this window', () => {
    const f = follow(account(ready(cancelled({ cancelQuestion: question }))))
    f.send.mockRejectedValueOnce(new Error('offline'))
    f.cancel.close()
    f.stream.set(account(ready(cancelled({ cancelQuestion: { ...question } }))))
    expect([f.card(), f.send.mock.calls]).toEqual([null, [[CANCELLATION, 'closed', '']]])
  })

  it('goes once the account signs out or another one signs in, and with its follower', () => {
    const asked = ready(cancelled({ cancelQuestion: question }))
    const f = follow(account(asked, '1'))
    f.stream.set(account(undefined, '2'))
    expect(f.card()).toBeNull()
    f.stream.set(account(asked, '1'))
    expect(f.card()).toMatchObject({ account: '1' })
    f.stream.set(account(asked, '1', { ...stored, status: 'signed-out' }))
    expect(f.card()).toBeNull()
    f.stream.set(account(asked, '1'))
    f.unfollow()
    expect(f.card()).toBeNull()
    f.stream.set(account(ready(cancelled({ cancelQuestion: { ...question } })), '1'))
    expect(f.card()).toBeNull()
  })
})

/** Mount the card as the sidebar foot renders it, in a window of the height, with stand-ins for what the user does. */
function mount(card: CancelCard | null, { wide = true, language = 'en', height = 1000 }: {
  wide?: boolean
  language?: keyof typeof branded
  height?: number
} = {}) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const face = { answerCancel: vi.fn(), backToAnswers: vi.fn(), closeCancel: vi.fn(), openSidebar: vi.fn() }
  const element = (current: CancelCard | null, column: boolean) => (
    <WasdengineCancelQuestion {...({} as GlobalStandardProps)} wide={column}
      useMediaQuery={query => height <= Number(/^\(max-height: (\d+)px\)$/u.exec(query)?.[1])}
      useCancelCard={selector => selector(current)} {...face} t={makeTranslate(branded[language])} />
  )
  const { container, rerender } = render(element(card, wide))
  return { container, ...face, show: (next: CancelCard | null, column = wide) => { rerender(element(next, column)) } }
}

const asking = { account: undefined, question, step: 'ask', request: 'none' } as const satisfies CancelCard
/** @param answer - an answer that asks for a few words. @returns the card with the field for them. */
const words = (answer: CancelAnswer) => ({ ...asking, step: 'words', answer }) as const satisfies CancelCard
/** @param answer - the user's answer. @returns the card that thanks for it. */
const thanked = (answer: CancelAnswer): CancelCard =>
  ({ account: undefined, question, step: 'next', answer, followUp: { outcome: 'kept' } })

describe('WASD Engine cancel question at the sidebar foot', () => {
  it('asks with seven answers, in the order the website has them, and closes from its cross', () => {
    const { container, answerCancel, closeCancel } = mount(asking)
    const card = screen.getByRole('group', { name: 'Why did you cancel?', description: 'Your answer helps us make WASD Engine better.' })
    expect(container.querySelector('[class*="undefined"], [class=""]')).toBeNull()
    const answers = [...card.querySelectorAll<HTMLElement>(`.${css.answer}`)]
    expect(answers.map(button => button.textContent)).toEqual([
      'Just wanted to try it for a month', 'Too expensive', 'Not using it enough', 'AI usage runs out too fast',
      'Results weren\'t good enough', 'Missing something I need', 'Something else',
    ])
    for (const button of answers) fireEvent.click(button)
    expect(answerCancel.mock.calls).toEqual(CANCEL_ANSWERS.map(([id]) => [id]))
    fireEvent.click(within(card).getByRole('button', { name: 'Close' }))
    expect(closeCancel).toHaveBeenCalledOnce()
  })

  it('shows which answer is on its way, and that one did not arrive', () => {
    const { container, show } = mount({ ...asking, answer: 'one_month', request: 'running' })
    const pressed = screen.getByRole('button', { name: 'Just wanted to try it for a month' })
    expect(pressed.getAttribute('aria-busy')).toBe('true')
    expect([...container.querySelectorAll(`.${css.answer}`)].every(button => button.getAttribute('aria-disabled') === 'true')).toBe(true)
    show({ ...asking, answer: 'one_month', request: 'failed' })
    expect(screen.getByRole('alert').textContent).toBe('Your answer didn\'t reach us. Try again.')
    expect(container.querySelector('[data-icon*="loading"], [aria-disabled]')).toBeNull()
  })

  it.each([
    ['quality', 'What went wrong?'],
    ['missing', 'What\'s missing?'],
    ['other', 'What\'s the reason?'],
  ] as const)('asks for a few words after %s, which may stay empty', (answer, label) => {
    const { answerCancel, backToAnswers } = mount(words(answer))
    const card = screen.getByRole('group', { name: 'Why did you cancel?' })
    const field = within(card).getByRole<HTMLTextAreaElement>('textbox', { name: label })
    expect([field.placeholder, field.maxLength, document.activeElement === field]).toEqual([label, QUESTION_WORDS_LIMIT, true])
    fireEvent.click(within(card).getByRole('button', { name: 'Send' }))
    fireEvent.change(field, { target: { value: 'No split screen' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(answerCancel.mock.calls).toEqual([[answer, ''], [answer, 'No split screen']])
    fireEvent.click(within(card).getByRole('button', { name: 'Back' }))
    expect(backToAnswers).toHaveBeenCalledOnce()
  })

  it('thanks for an answer, and closes by itself', () => {
    vi.useFakeTimers()
    const { closeCancel, show } = mount(thanked('one_month'))
    const card = screen.getByRole('group', { name: 'Thanks for telling us', description: 'We read every answer.' })
    expect(within(card).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['Close'])
    // The time goes on in the rail, where the thanks have no room.
    show(thanked('one_month'), false)
    expect(screen.queryByRole('button')).toBeNull()
    vi.advanceTimersByTime(QUESTION_THANKS_MS - 1)
    expect(closeCancel).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(closeCancel).toHaveBeenCalledOnce()
  })

  it.each([[900, true], [901, false]])('is dense and leaves its sentence to screen readers in a window %s pixels high: %s', (height, short) => {
    mount(asking, { height })
    expect(screen.getByRole('group').classList.contains(css.dense!)).toBe(short)
    expect(screen.getByText('Your answer helps us make WASD Engine better.').className).toMatch(short ? /visuallyHidden/u : /text/u)
  })

  it('is its drawing in the rail, as a button that opens the sidebar, with the words in its tooltip', async () => {
    const { container, openSidebar, show } = mount(asking, { wide: false })
    expect(screen.queryByRole('group')).toBeNull()
    const button = screen.getByRole('button', { name: 'Why did you cancel?' })
    expect(button.contains(container.querySelector('img'))).toBe(true)
    fireEvent.focus(button)
    expect((await screen.findByRole('tooltip')).textContent)
      .toBe('Why did you cancel?\nYour answer helps us make WASD Engine better.')
    fireEvent.click(button)
    expect(openSidebar).toHaveBeenCalledOnce()
    show(null)
    expect(container.childElementCount).toBe(0)
  })

  it.each(Object.keys(branded) as (keyof typeof branded)[])('has the question\'s messages in %s', (language) => {
    const own = WASDENGINE_CANCEL_QUESTION_MESSAGES[language]!
    expect(Object.keys(own)).toEqual(Object.keys(WASDENGINE_CANCEL_QUESTION_MESSAGES.en))
    for (const [key, message] of Object.entries(own)) {
      if (language !== 'en') expect(message, key).not.toBe(WASDENGINE_CANCEL_QUESTION_MESSAGES.en[key as keyof typeof own])
      expect(message, key).not.toMatch(/[$¥{}’]/u)
    }
    for (const card of [asking, words('quality'), words('missing'), words('other'), thanked('other')]) {
      const { container } = mount(card, { language })
      expect(container.textContent).not.toMatch(/[{}]| {2}/u)
      cleanup()
    }
  })

  it('registers the card above the promotion card with its face, and withdraws it', () => {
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
    const face: WasdengineCancelQuestionInjected = {
      hooks: { cancelCard: createSnapshotStore<CancelCard | null>(null) },
      answerCancel: () => {}, backToAnswers: () => {}, closeCancel: () => {}, openSidebar: () => {},
    }
    const withdraw = wasdengineSidebarCancelQuestion(ctx as never, face)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({
      name: 'sidebar.footer.action', id: CANCEL_QUESTION_ID, order: CANCEL_QUESTION_ORDER, locale: 'settings.account',
    })
    expect([CANCEL_QUESTION_ID, CANCEL_QUESTION_ORDER > 0, CANCEL_QUESTION_ORDER < PROMOTION_CARD_ORDER])
      .toEqual(['wasdengine-cancel-question', true, true])
    expect(registration!.component).toBe(WasdengineCancelQuestion)
    expect((registration!.options.inject as () => unknown)()).toBe(face)
    withdraw()
    expect(registration!.disposed).toBe(true)
  })
})

const assembled = createClientTest({ roster: webApp }, { mount: true })

/** @param item - an element of the sidebar's foot. @returns its entry, and the entries of the foot that show something. */
function foot(item: HTMLElement): { entry: Element | null; shown: Element[] } {
  const entry = item.closest('[data-slot-item]')
  expect(entry?.parentElement?.getAttribute('data-slot')).toBe('sidebar.footer.action')
  return { entry, shown: [...entry?.parentElement?.children ?? []].filter(part => part.childElementCount > 0) }
}

assembled('asks above the card that takes the plan up again, in place of the promotion card, and answers through the account Remote', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  const { getBalance, answerCancelQuestion } = c.mock.remote.account
  const usageResets = {
    held: 1, next: 'reset-1' as AccountUsageResetId, usable: true,
    promotions: [{ id: '12' as AccountPromotionId, icon: 'heart' as const, title: 'Thanks for playing' }],
  }
  getBalance.mockResolvedValue(ok(ready(cancelled({ cancelQuestion: question, usageResets }))))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const card = await screen.findByRole('group', { name: 'Why did you cancel?' })
  const plan = screen.getByRole('group', { name: 'Your Pro plan ends January 15' }).closest('[data-slot-item]')
  const usage = screen.getByRole('link', { name: 'AI usage left: 60% · Until January 15' }).closest<HTMLElement>('[data-slot-item]')!
  const { entry, shown } = foot(card)
  expect(shown).toEqual([entry, plan, usage])
  // The promotion card waits, so the row has the account's reset.
  expect(within(usage).getByRole('button', { name: 'Use reset' })).toBeTruthy()

  answerCancelQuestion.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
  fireEvent.click(within(card).getByRole('button', { name: 'Just wanted to try it for a month' }))
  expect((await within(card).findByRole('alert')).textContent).toBe('Your answer didn\'t reach us. Try again.')
  getBalance.mockResolvedValue(ok(ready(cancelled({ usageResets }))))
  answerCancelQuestion.mockResolvedValueOnce(ok({ outcome: 'kept' }))
  fireEvent.click(within(card).getByRole('button', { name: 'Just wanted to try it for a month' }))
  const thanks = await screen.findByRole('group', { name: 'Thanks for telling us' })
  const client: unknown = expect.objectContaining({ version: '0.0.0-test' })
  expect(answerCancelQuestion.mock.calls).toEqual([[CANCELLATION, 'one_month', '', client], [CANCELLATION, 'one_month', '', client]])
  expect(foot(thanks).shown).toEqual([entry, plan, usage])
  fireEvent.click(within(thanks).getByRole('button', { name: 'Close' }))
  // The promotion card comes back once the question is gone.
  const promotion = await screen.findByRole('group', { name: 'Thanks for playing' })
  await waitFor(() => { expect(foot(promotion).shown).toEqual([promotion.closest('[data-slot-item]'), plan, usage]) })
  expect(answerCancelQuestion).toHaveBeenCalledTimes(2)
}, 60_000)
