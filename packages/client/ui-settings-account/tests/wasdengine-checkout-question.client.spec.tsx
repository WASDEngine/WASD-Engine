// @vitest-environment jsdom
/**
 * WASD Engine's question at the sidebar foot what stopped an account at a checkout (fork-owned drift spec;
 * `wasdengine/FORK.md` lists the fork changes): a balance read that carries the question shows its card, once per visit
 * and window. Each answer goes to the account service with the visit, and leads to what the service says: thanks that
 * close by themselves, Pro's first month at another price, one month only, or another way to pay with the reason the
 * card was declined, each with a button that opens the service's page. Something else asks for the user's own words
 * first. A failed answer can be sent again, closing the question tells the service so, and the card goes once the
 * account signs out, changes, or has a plan. In the rail the card is a button that opens the sidebar. Every language has
 * the words, and in the shipped Web client the card shows alone, in the promotion card's place.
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
  AccountAllowance, AccountCheckoutFollowUp, AccountCheckoutOffer, AccountCheckoutQuestion, AccountCheckoutVisitId, AccountDetails,
  AccountProOffer, AccountPromotionId, AccountUsageResetId, AccountUserId, AccountView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_CHECKOUT_QUESTION_MESSAGES } from '../src/client/locales/wasdengine-checkout-question.ts'
import {
  CHECKOUT_ANSWERS, createCheckoutQuestion, offersPage, WasdengineCheckoutQuestion, type CheckoutAnswer, type CheckoutCard,
  type WasdengineCheckoutQuestionInjected,
} from '../src/client/wasdengine-checkout-question.tsx'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import { CLOSED_PROMOTIONS_STORAGE_KEY } from '../src/client/wasdengine-promotion-card.tsx'
import { QUESTION_THANKS_MS, QUESTION_WORDS_LIMIT } from '../src/client/wasdengine-question-card.tsx'
import css from '../src/client/wasdengine-question-card.module.css'
import {
  CHECKOUT_QUESTION_ID, CHECKOUT_QUESTION_ORDER, PROMOTION_CARD_ORDER, wasdengineSidebarCheckoutQuestion,
} from '../src/client/wasdengine-sidebar-usage.ts'

afterEach(() => {
  cleanup()
  localStorage.removeItem(CLOSED_PROMOTIONS_STORAGE_KEY)
  document.documentElement.lang = ''
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
const VISIT = 'visit-1' as AccountCheckoutVisitId
const url = 'https://wasdengine.example/upgrade?plan=pro_offer'
const half: AccountProOffer = { url, monthlyCents: 1000, kind: 'first-month-percent-off', percentOff: 50 }
const dollar: AccountCheckoutOffer = { url, plan: 'pro', monthlyCents: 1000, kind: 'first-month-price', firstMonthCents: 100 }
const question: AccountCheckoutQuestion = { visit: VISIT, plan: 'pro' }
const stored: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' },
}

/** @param more - what else the service reports. @returns a Free account's allowance with 80% left and the Pro offer. */
function free(more: Partial<AccountAllowance> = {}): AccountAllowance {
  return { remainingPercent: 80, remainingShare: 0.8, plan: 'free', proOffer: half, ...more }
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
  return {
    view, avatar: undefined, failed: false,
    details: {
      ...(balance === undefined ? {} : { balance }),
      ...(id === undefined ? {} : {
        profile: { status: 'ready', value: { id: id as AccountUserId, name: '', email: '', avatarUrl: null } as never },
      }),
    },
  }
}

/** Follow an account with stand-ins for the service and for what happens once the question is settled. */
function follow(initial: AccountSnapshot) {
  const stream = createSnapshotStore<AccountSnapshot>(initial)
  const send = vi.fn<Parameters<typeof createCheckoutQuestion>[1]>(() => Promise.resolve({ outcome: 'kept' }))
  const settled = vi.fn()
  const checkout = createCheckoutQuestion(stream, send, settled)
  const unfollow = checkout.follow()
  return { stream, send, settled, checkout, unfollow, card: () => checkout.card.getSnapshot() }
}

describe('WASD Engine checkout question', () => {
  it('asks what the balance read brings, and stays while the account loads or a read fails', () => {
    const f = follow(account())
    expect(f.card()).toBeNull()
    f.stream.set(account(ready(free({ checkoutQuestion: question }))))
    const asked = f.card()
    expect(asked).toEqual({ account: undefined, question, step: 'ask', request: 'none' })
    for (const state of [account(), account({ status: 'failed' }), account(ready(free({ checkoutQuestion: { ...question } })))]) {
      f.stream.set(state)
      expect(f.card()).toBe(asked)
    }
    // Another visit asks again, and a service that no longer asks takes the card down.
    f.stream.set(account(ready(free({ checkoutQuestion: { visit: 'visit-2' as AccountCheckoutVisitId, plan: 'max' } }))))
    expect(f.card()).toMatchObject({ question: { visit: 'visit-2', plan: 'max' }, step: 'ask' })
    f.stream.set(account(ready(free())))
    expect(f.card()).toBeNull()
    expect(f.send).not.toHaveBeenCalled()
  })

  it('sends an answer with the visit, and shows what it leads to until the account has a plan', async () => {
    const f = follow(account(ready(free({ checkoutQuestion: question })), '1'))
    let settle = (_followUp: AccountCheckoutFollowUp): void => {}
    f.send.mockReturnValueOnce(new Promise((resolve) => { settle = resolve }))
    const sent = f.checkout.answer('too_expensive')
    expect(f.card()).toMatchObject({ step: 'ask', answer: 'too_expensive', request: 'running' })
    // While it is on its way, neither another press nor a read that no longer asks changes the card.
    await f.checkout.answer('just_looking')
    f.stream.set(account(ready(free()), '1'))
    expect(f.card()).toMatchObject({ answer: 'too_expensive', request: 'running' })
    const followUp: AccountCheckoutFollowUp = { outcome: 'kept', offer: dollar }
    settle(followUp)
    await sent
    expect(f.send.mock.calls).toEqual([[VISIT, 'too_expensive', '']])
    expect(f.settled).toHaveBeenCalledOnce()
    const next = f.card()
    expect(next).toEqual({ account: '1', question, step: 'next', answer: 'too_expensive', followUp })
    expect(offersPage(next)).toBe(true)
    // A read that began before the answer still asks; the card goes on, and closing it brings no question back.
    f.stream.set(account(ready(free({ checkoutQuestion: question })), '1'))
    expect(f.card()).toBe(next)
    f.stream.set(account(ready(free({ plan: 'pro', refreshesAt: '2027-01-26T00:00:00Z' })), '1'))
    expect(f.card()).toBeNull()
    f.stream.set(account(ready(free({ checkoutQuestion: question })), '1'))
    expect(f.card()).toBeNull()
  })

  it('takes an answer again after a failure, and shows nothing once there is nothing to ask any more', async () => {
    const f = follow(account(ready(free({ checkoutQuestion: question }))))
    f.send.mockRejectedValueOnce(new Error('offline'))
    await f.checkout.answer('card_problem')
    expect(f.card()).toMatchObject({ step: 'ask', answer: 'card_problem', request: 'failed' })
    expect(f.settled).not.toHaveBeenCalled()
    f.send.mockResolvedValueOnce({ outcome: 'gone' })
    await f.checkout.answer('card_problem')
    expect([f.card(), f.settled.mock.calls.length]).toEqual([null, 1])
    // The account signed out as the answer was on its way: nothing was kept.
    const g = follow(account(ready(free({ checkoutQuestion: question }))))
    g.send.mockResolvedValueOnce(null)
    await g.checkout.answer('just_looking')
    expect([g.card(), g.settled.mock.calls.length]).toEqual([null, 0])
  })

  it('asks for the user\'s own words for something else, and goes back to the answers', async () => {
    const f = follow(account(ready(free({ checkoutQuestion: question }))))
    f.checkout.back()
    expect(f.card()).toMatchObject({ step: 'ask' })
    await f.checkout.answer('other')
    expect(f.card()).toMatchObject({ step: 'words', request: 'none' })
    await f.checkout.answer('other', '  ')
    expect(f.send).not.toHaveBeenCalled()
    f.checkout.back()
    expect(f.card()).toEqual({ account: undefined, question, step: 'ask', request: 'none' })
    await f.checkout.answer('other')
    let settle = (_followUp: AccountCheckoutFollowUp): void => {}
    f.send.mockReturnValueOnce(new Promise((resolve) => { settle = resolve }))
    const sent = f.checkout.answer('other', ' It asked for a phone number. ')
    f.checkout.back()
    expect(f.card()).toMatchObject({ step: 'words', request: 'running' })
    settle({ outcome: 'kept' })
    await sent
    expect(f.send.mock.calls).toEqual([[VISIT, 'other', 'It asked for a phone number.']])
    expect(offersPage(f.card())).toBe(false)
  })

  it('keeps the field while the user writes, whatever a balance read asks, until the account signs out', async () => {
    const f = follow(account(ready(free({ checkoutQuestion: question })), '1'))
    await f.checkout.answer('other')
    const writing = f.card()
    const another: AccountCheckoutQuestion = { visit: 'visit-2' as AccountCheckoutVisitId, plan: 'max' }
    for (const read of [free(), free({ checkoutQuestion: another })]) {
      f.stream.set(account(ready(read), '1'))
      expect(f.card()).toBe(writing)
    }
    // The words go with the visit that the card asked about; back at the answers, the last read counts again.
    f.checkout.back()
    f.stream.set(account(ready(free()), '1'))
    expect(f.card()).toBeNull()
    f.stream.set(account(ready(free({ checkoutQuestion: question })), '1'))
    await f.checkout.answer('other')
    f.stream.set(account(undefined, undefined, { ...stored, status: 'signed-out' }))
    expect(f.card()).toBeNull()
  })

  it('tells the service that the user closed the question, once, and never asks it again in this window', async () => {
    const f = follow(account(ready(free({ checkoutQuestion: question }))))
    f.send.mockRejectedValueOnce(new Error('offline'))
    f.checkout.close()
    expect(f.card()).toBeNull()
    expect(f.send.mock.calls).toEqual([[VISIT, 'closed', '']])
    expect(f.settled).toHaveBeenCalledOnce()
    f.checkout.close()
    await f.checkout.answer('just_looking')
    f.stream.set(account(ready(free({ checkoutQuestion: { ...question } }))))
    expect(f.card()).toBeNull()
    expect(f.send).toHaveBeenCalledOnce()

    // An answer that is on its way counts, and what it leads to stays closed.
    const g = follow(account(ready(free({ checkoutQuestion: question }))))
    let settle = (_followUp: AccountCheckoutFollowUp): void => {}
    g.send.mockReturnValueOnce(new Promise((resolve) => { settle = resolve }))
    const sent = g.checkout.answer('too_expensive')
    g.checkout.close()
    settle({ outcome: 'kept', offer: dollar })
    await sent
    expect([g.card(), g.send.mock.calls.length, g.settled.mock.calls.length]).toEqual([null, 1, 1])

    // Closing what an answer led to tells the service nothing more.
    const h = follow(account(ready(free({ checkoutQuestion: question }))))
    await h.checkout.answer('just_looking')
    h.checkout.close()
    expect([h.card(), h.send.mock.calls.length, h.settled.mock.calls.length]).toEqual([null, 1, 1])
  })

  it('goes once the account signs out or another one signs in, and with its follower', async () => {
    const f = follow(account(ready(free({ checkoutQuestion: question })), '1'))
    await f.checkout.answer('too_expensive')
    f.stream.set(account(undefined, '2'))
    expect(f.card()).toBeNull()
    const other: AccountCheckoutQuestion = { visit: 'visit-2' as AccountCheckoutVisitId, plan: 'pro' }
    f.stream.set(account(ready(free({ checkoutQuestion: other })), '2'))
    expect(f.card()).toMatchObject({ account: '2', question: other })
    f.stream.set(account(ready(free({ checkoutQuestion: other })), '2', { ...stored, status: 'signed-out' }))
    expect(f.card()).toBeNull()
    f.stream.set(account(ready(free({ checkoutQuestion: other })), '2'))
    expect(f.card()).not.toBeNull()
    f.unfollow()
    expect(f.card()).toBeNull()
    f.stream.set(account(ready(free({ checkoutQuestion: { ...other } })), '2'))
    expect(f.card()).toBeNull()
  })
})

/** Mount the card as the sidebar foot renders it, in a window of the height, with stand-ins for what the user does. */
function mount(card: CheckoutCard | null, { wide = true, language = 'en', height = 900 }: {
  wide?: boolean
  language?: keyof typeof branded
  height?: number
} = {}) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const face = { answerCheckout: vi.fn(), backToAnswers: vi.fn(), closeCheckout: vi.fn(), openSidebar: vi.fn() }
  const element = (current: CheckoutCard | null, column: boolean) => (
    <WasdengineCheckoutQuestion {...({} as GlobalStandardProps)} wide={column}
      useMediaQuery={query => height <= Number(/^\(max-height: (\d+)px\)$/u.exec(query)?.[1])}
      useCheckoutCard={selector => selector(current)} {...face} t={makeTranslate(branded[language])} />
  )
  const { container, rerender } = render(element(card, wide))
  return { container, ...face, show: (next: CheckoutCard | null, column = wide) => { rerender(element(next, column)) } }
}

const asking = { account: undefined, question, step: 'ask', request: 'none' } as const satisfies CheckoutCard
const words = { ...asking, step: 'words', answer: 'other' } as const satisfies CheckoutCard
/** @param answer - the user's answer. @param followUp - what the service says beside that it was kept. @returns the card after it. */
const led = (answer: CheckoutAnswer, followUp: Omit<AccountCheckoutFollowUp, 'outcome'> = {}): CheckoutCard =>
  ({ account: undefined, question, step: 'next', answer, followUp: { outcome: 'kept', ...followUp } })
/** @param card - the card's element. @returns its headline and the sentences under it. */
const said = (card: HTMLElement): (string | null)[] => [...card.querySelectorAll('span[id], p')].map(text => text.textContent)

describe('WASD Engine checkout question at the sidebar foot', () => {
  it('asks with five answers, in the order the website has them, and closes from its cross', () => {
    const { container, answerCheckout, closeCheckout } = mount(asking)
    const card = screen.getByRole('group', { name: 'What stopped you?', description: 'You looked at Pro but didn\'t sign up.' })
    expect(container.querySelector('[class*="undefined"], [class=""]')).toBeNull()
    const answers = [...card.querySelectorAll<HTMLElement>(`.${css.answer}`)]
    expect(answers.map(button => button.textContent))
      .toEqual(['Just looking', 'Too expensive', 'I don\'t want ongoing charges', 'My card didn\'t work', 'Something else'])
    for (const button of answers) fireEvent.click(button)
    expect(answerCheckout.mock.calls).toEqual(CHECKOUT_ANSWERS.map(([id]) => [id]))
    fireEvent.click(within(card).getByRole('button', { name: 'Close' }))
    expect(closeCheckout).toHaveBeenCalledOnce()
    // The card names the plan that the page was for.
    cleanup()
    mount({ ...asking, question: { visit: VISIT, plan: 'ultra' } })
    expect(screen.getByText('You looked at Ultra but didn\'t sign up.')).toBeTruthy()
  })

  it('shows which answer is on its way, and that one did not arrive', () => {
    const { container, show } = mount({ ...asking, answer: 'too_expensive', request: 'running' })
    const pressed = screen.getByRole('button', { name: 'Too expensive' })
    expect(pressed.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelectorAll('[data-icon*="loading"]')).toHaveLength(1)
    expect(pressed.querySelector('[data-icon*="loading"]')).not.toBeNull()
    expect([...container.querySelectorAll(`.${css.answer}`)].every(button => button.getAttribute('aria-disabled') === 'true')).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
    show({ ...asking, answer: 'too_expensive', request: 'failed' })
    expect(screen.getByRole('alert').textContent).toBe('Your answer didn\'t reach us. Try again.')
    expect(container.querySelector('[data-icon*="loading"], [aria-disabled]')).toBeNull()
  })

  it('takes the user\'s own words, sends them with Enter or the button, and keeps them while the sidebar is collapsed', () => {
    const { answerCheckout, backToAnswers, show } = mount(asking)
    show(words)
    const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Tell us in a few words' })
    expect(document.activeElement).toBe(field())
    expect(field().maxLength).toBe(QUESTION_WORDS_LIMIT)
    const send = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Send' })
    expect(send().disabled).toBe(true)
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(answerCheckout).not.toHaveBeenCalled()
    fireEvent.change(field(), { target: { value: 'It asked for a phone number' } })
    // A new line, and an input method that is still composing, send nothing.
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field(), { key: 'Enter', keyCode: 229 })
    expect(answerCheckout).not.toHaveBeenCalled()
    fireEvent.keyDown(field(), { key: 'Enter' })
    fireEvent.click(send())
    expect(answerCheckout.mock.calls).toEqual([['other', 'It asked for a phone number'], ['other', 'It asked for a phone number']])
    show(words, false)
    show(words, true)
    expect(field().value).toBe('It asked for a phone number')
    show({ ...words, request: 'running' })
    expect([field().readOnly, send().disabled, screen.getByRole<HTMLButtonElement>('button', { name: 'Back' }).disabled])
      .toEqual([true, true, true])
    show({ ...words, request: 'failed' })
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(backToAnswers).toHaveBeenCalledOnce()
    // Another visit's question starts with an empty field.
    show({ ...words, question: { visit: 'visit-2' as AccountCheckoutVisitId, plan: 'pro' } })
    expect(field().value).toBe('')
  })

  it.each([
    ['too_expensive', { offer: dollar },
      ['How about $1 to start?', '$1 for your first month, then $10 a month. Cancel anytime.'], 'Try Pro for $1'],
    ['too_expensive', { offer: { ...half, plan: 'pro' } },
      ['How about $5 to start?', '50% off your first month, then $10 a month. Cancel anytime.'], 'Try Pro for 50% off'],
    ['ongoing_charges', { offer: { ...half, plan: 'pro' } }, [
      'You can pay for just one month',
      'Cancel on your account page right after you pay, and Pro stays until the month ends. Auto recharge is off this time.',
    ], 'Try Pro for 50% off'],
    ['ongoing_charges', { offer: { url, plan: 'max', monthlyCents: 4000, kind: 'full-price' } }, [
      'You can pay for just one month',
      'Cancel on your account page right after you pay, and Max stays until the month ends. Auto recharge is off this time.',
    ], 'Upgrade to Max'],
    ['card_problem', { offer: { ...half, plan: 'pro' }, decline: 'funds', ways: ['Apple Pay', 'Google Pay', 'Link'] }, [
      'Try another way to pay',
      'Your bank said there wasn\'t enough available on the card. Another card often works, and so can Apple Pay, Google Pay, or Link where the page shows them.',
    ], 'Try again'],
    ['card_problem', { offer: { ...half, plan: 'pro' } }, ['Try another way to pay', 'Another card often works.'], 'Try again'],
  ] as const satisfies readonly (readonly [CheckoutAnswer, Omit<AccountCheckoutFollowUp, 'outcome'>, readonly string[], string])[])(
    'goes on from %s with %j to the service\'s page', (answer, followUp, texts, label) => {
      const opened = vi.spyOn(window, 'open').mockReturnValue(null)
      mount(led(answer, followUp))
      const card = screen.getByRole('group', { name: texts[0] })
      expect(said(card)).toEqual(texts)
      fireEvent.click(within(card).getByRole('button', { name: label }))
      expect(opened).toHaveBeenCalledExactlyOnceWith(url, '_blank', 'noopener,noreferrer')
    },
  )

  it.each([
    ['details', 'The card\'s number, date, or code didn\'t match what your bank has. Another card often works.'],
    ['confirmation', 'Your bank asked you to confirm the payment, and that didn\'t finish. Another card often works.'],
    ['declined', 'Your bank declined the card. Another card often works.'],
  ] as const)('says why the card was declined: %s', (decline, text) => {
    mount(led('card_problem', { offer: { ...half, plan: 'pro' }, decline }))
    expect(screen.getByText(text)).toBeTruthy()
  })

  it.each([
    ['just_looking', 'We\'ll leave you to it.'],
    ['too_expensive', 'It helps us get the price right.'],
    ['other', 'We read every answer.'],
  ] as const)('thanks for %s, and closes by itself', (answer, text) => {
    vi.useFakeTimers()
    const { closeCheckout, show } = mount(led(answer))
    const card = screen.getByRole('group', { name: 'Thanks for telling us' })
    expect(said(card)).toEqual(['Thanks for telling us', text])
    expect(within(card).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['Close'])
    // The time goes on in the rail, where the thanks have no room.
    show(led(answer), false)
    expect(screen.queryByRole('button')).toBeNull()
    vi.advanceTimersByTime(QUESTION_THANKS_MS - 1)
    expect(closeCheckout).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(closeCheckout).toHaveBeenCalledOnce()
  })

  it('leaves a page to go on to on screen, and its terms to the button\'s tooltip where the card does not say them', async () => {
    vi.useFakeTimers()
    const { closeCheckout } = mount(led('ongoing_charges', { offer: { ...half, plan: 'pro' } }))
    vi.advanceTimersByTime(QUESTION_THANKS_MS * 100)
    expect(closeCheckout).not.toHaveBeenCalled()
    vi.useRealTimers()
    fireEvent.focus(screen.getByRole('button', { name: 'Try Pro for 50% off' }))
    expect((await screen.findByRole('tooltip')).textContent).toBe('50% off your first month, then $10 a month. Cancel anytime.')
    cleanup()
    mount(led('too_expensive', { offer: dollar }))
    fireEvent.focus(screen.getByRole('button', { name: 'Try Pro for $1' }))
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 600) }) })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it.each([[800, true], [801, false]])('is dense and leaves its sentence to screen readers in a window %s pixels high: %s', (height, short) => {
    mount(asking, { height })
    expect(screen.getByRole('group').classList.contains(css.dense!)).toBe(short)
    expect(screen.getByText('You looked at Pro but didn\'t sign up.').className).toMatch(short ? /visuallyHidden/u : /text/u)
    cleanup()
    // What an answer led to is what the user waits for, so it stays.
    mount(led('just_looking'), { height })
    expect(screen.getByText('We\'ll leave you to it.').className).toMatch(/text/u)
  })

  it('is its drawing in the rail, as a button that opens the sidebar, with the words in its tooltip', async () => {
    const { container, openSidebar, show } = mount(asking, { wide: false })
    expect(screen.queryByRole('group')).toBeNull()
    const button = screen.getByRole('button', { name: 'What stopped you?' })
    expect(button.contains(container.querySelector('img'))).toBe(true)
    fireEvent.focus(button)
    expect((await screen.findByRole('tooltip')).textContent).toBe('What stopped you?\nYou looked at Pro but didn\'t sign up.')
    fireEvent.click(button)
    expect(openSidebar).toHaveBeenCalledOnce()
    show(led('too_expensive', { offer: dollar }))
    expect(screen.getByRole('button', { name: 'How about $1 to start?' })).toBeTruthy()
    show(null)
    expect(container.childElementCount).toBe(0)
  })

  it('keeps the keyboard on the card once the pressed answer is gone, unless the user went on to something else', () => {
    const { show } = mount(asking)
    expect(document.activeElement).toBe(document.body)
    screen.getByRole('button', { name: 'Just looking' }).focus()
    show(led('just_looking'))
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Thanks for telling us' }))
    cleanup()
    const composer = document.body.appendChild(document.createElement('textarea'))
    const other = mount(asking)
    composer.focus()
    other.show(led('just_looking'))
    expect(document.activeElement).toBe(composer)
    composer.remove()
  })

  it.each(Object.keys(branded) as (keyof typeof branded)[])('has the question\'s messages in %s, with the English placeholders', (language) => {
    const own = WASDENGINE_CHECKOUT_QUESTION_MESSAGES[language]!
    expect(Object.keys(own)).toEqual(Object.keys(WASDENGINE_CHECKOUT_QUESTION_MESSAGES.en))
    const placeholders = (message: string): string[] => (message.match(/\{\w+\}/gu) ?? []).sort()
    for (const [key, message] of Object.entries(own)) {
      const english = WASDENGINE_CHECKOUT_QUESTION_MESSAGES.en[key as keyof typeof own]
      expect(placeholders(message), key).toEqual(placeholders(english))
      if (language !== 'en' && key !== 'checkoutCardText') expect(message, key).not.toBe(english)
      expect(message, key).not.toMatch(/[$¥’]/u)
    }
    // Every card reads as plain sentences, with no placeholder left and no two spaces between them.
    const cards = [
      asking, words, led('just_looking'), led('other'), led('too_expensive', { offer: dollar }),
      led('ongoing_charges', { offer: { ...half, plan: 'pro' } }),
      led('card_problem', { offer: { ...half, plan: 'pro' }, decline: 'declined', ways: ['Apple Pay', 'Google Pay', 'Link'] }),
    ]
    for (const card of cards) {
      const { container } = mount(card, { language })
      expect(container.textContent).not.toMatch(/[{}]| {2}/u)
      cleanup()
    }
  })

  it('joins the ways to pay as a choice in the page language', () => {
    const text = (language: keyof typeof branded): string => {
      mount(led('card_problem', { offer: { ...half, plan: 'pro' }, decline: 'declined', ways: ['Apple Pay', 'Link'] }), { language })
      const shown = said(screen.getByRole('group'))[1]!
      cleanup()
      return shown
    }
    expect(text('de')).toBe('Ihre Bank hat die Karte abgelehnt. Mit einer anderen Karte klappt es oft, ebenso mit Apple Pay oder Link, wenn die Seite das anbietet.')
    expect(text('zh')).toBe('你的银行拒绝了这张卡。换一张卡通常就可以；如果页面上有 Apple Pay或Link，也可以使用。')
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
    const face: WasdengineCheckoutQuestionInjected = {
      hooks: { checkoutCard: createSnapshotStore<CheckoutCard | null>(null) },
      answerCheckout: () => {}, backToAnswers: () => {}, closeCheckout: () => {}, openSidebar: () => {},
    }
    const withdraw = wasdengineSidebarCheckoutQuestion(ctx as never, face)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({
      name: 'sidebar.footer.action', id: CHECKOUT_QUESTION_ID, order: CHECKOUT_QUESTION_ORDER, locale: 'settings.account',
    })
    expect([CHECKOUT_QUESTION_ID, CHECKOUT_QUESTION_ORDER > 0, CHECKOUT_QUESTION_ORDER < PROMOTION_CARD_ORDER])
      .toEqual(['wasdengine-checkout-question', true, true])
    expect(registration!.component).toBe(WasdengineCheckoutQuestion)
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

assembled('asks above the Pro offer and the AI usage row in place of the promotion card, and follows an answer through the account Remote', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  const { getBalance, answerCheckoutQuestion } = c.mock.remote.account
  const usageResets = {
    held: 1, next: 'reset-1' as AccountUsageResetId, usable: true,
    promotions: [{ id: '12' as AccountPromotionId, icon: 'heart' as const, title: 'Thanks for playing' }],
  }
  getBalance.mockResolvedValue(ok(ready(free({ checkoutQuestion: question, usageResets }))))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const card = await screen.findByRole('group', { name: 'What stopped you?' })
  const offer = screen.getByRole('link', { name: 'Try Pro for 50% off' }).closest('[data-slot-item]')
  const usage = screen.getByRole('link', { name: 'AI usage left: 80% · Free credits don\'t refresh' }).closest<HTMLElement>('[data-slot-item]')!
  const { entry, shown } = foot(card)
  expect(shown).toEqual([entry, offer, usage])
  // The promotion card waits, so the row has the account's reset.
  expect(screen.queryByRole('group', { name: 'Thanks for playing' })).toBeNull()
  expect(within(usage).getByRole('button', { name: 'Use reset' })).toBeTruthy()

  answerCheckoutQuestion.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
  fireEvent.click(within(card).getByRole('button', { name: 'Too expensive' }))
  expect((await within(card).findByRole('alert')).textContent).toBe('Your answer didn\'t reach us. Try again.')
  getBalance.mockResolvedValue(ok(ready(free({ proOffer: dollar, usageResets }))))
  answerCheckoutQuestion.mockResolvedValueOnce(ok({ outcome: 'kept', offer: dollar }))
  fireEvent.click(within(card).getByRole('button', { name: 'Too expensive' }))
  const next = await screen.findByRole('group', { name: 'How about $1 to start?' })
  expect(answerCheckoutQuestion.mock.calls.map(([visit, answer, own]) => [visit, answer, own]))
    .toEqual([[VISIT, 'too_expensive', ''], [VISIT, 'too_expensive', '']])
  // The card has the offer's button, so the small offer under it waits.
  expect(foot(next).shown).toEqual([entry, usage])
  fireEvent.click(within(next).getByRole('button', { name: 'Close' }))
  expect(await screen.findByRole('link', { name: 'Try Pro for $1' })).toBeTruthy()
  expect(await screen.findByRole('group', { name: 'Thanks for playing' })).toBeTruthy()
  expect(answerCheckoutQuestion).toHaveBeenCalledTimes(2)
}, 60_000)

assembled('makes an account that closed the question while its usage was low no second offer', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  const { getBalance, answerCheckoutQuestion } = c.mock.remote.account
  const low = { remainingPercent: 20, remainingShare: 0.2 }
  getBalance.mockResolvedValue(ok(ready(free({ ...low, checkoutQuestion: question }))))
  answerCheckoutQuestion.mockResolvedValue(ok({ outcome: 'kept' }))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const card = await screen.findByRole('group', { name: 'What stopped you?' })
  expect(screen.queryByRole('group', { name: /of your free AI usage is left/u })).toBeNull()
  getBalance.mockResolvedValue(ok(ready(free(low))))
  fireEvent.click(within(card).getByRole('button', { name: 'Close' }))
  await waitFor(() => { expect(answerCheckoutQuestion).toHaveBeenCalledWith(VISIT, 'closed', '', expect.objectContaining({ version: '0.0.0-test' })) })
  await waitFor(() => { expect(getBalance.mock.calls.length).toBeGreaterThan(1) })
  // Neither card is in the foot, and the small offer is.
  const offer = screen.getByRole('link', { name: 'Try Pro for 50% off' })
  const usage = screen.getByRole('link', { name: 'AI usage left: 20% · Free credits don\'t refresh' })
  expect(foot(offer).shown).toEqual([offer.closest('[data-slot-item]'), usage.closest('[data-slot-item]')])
  expect(JSON.parse(localStorage.getItem(CLOSED_PROMOTIONS_STORAGE_KEY)!)).toEqual([[expect.any(String), 'low-credits']])
}, 60_000)
