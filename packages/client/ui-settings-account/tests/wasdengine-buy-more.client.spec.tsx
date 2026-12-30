// @vitest-environment jsdom
/**
 * WASD Engine's purchase of more AI usage, once (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes),
 * which the out-of-usage tile and the card at the sidebar foot share: a press sends the price that its button named, and
 * auto recharge's terms only with the box ticked, once, also for a double click. The next press keeps the identity of the
 * last one until the account reads with the AI usage, or the service said that it charged nothing, so no purchase is paid
 * twice. A banner says that the usage is ready, also when only a later read tells it, as after the payment page that
 * opens in the browser when no saved card could be charged, and names auto recharge only when it is on. While it is open
 * whether a payment went through, the account is read again by itself and as the app regains focus. The state goes with
 * the account. Every language has the words, with no amount of its own.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AccountAllowance, AccountAutoRecharge, AccountCreditsBought, AccountCreditsOffer, AccountDetails, AccountUserId, AccountView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_BUY_MORE_MESSAGES } from '../src/client/locales/wasdengine-buy-more.ts'
import {
  BOUGHT_MORE_ID, BuyMoreBox, BuyMoreButton, BuyMoreNote, buyMoreText, createBuyMore, limitReachedText, READ_AGAIN_MS,
  WasdengineBoughtMore, wasdengineBoughtMore, type BoughtMoreNotice, type BuyMoreRequest, type WasdengineBoughtMoreInjected,
} from '../src/client/wasdengine-buy-more.tsx'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
type Language = keyof typeof branded
const PAGE = 'https://wasdengine.example/billing/checkout?session_id=cs_1'
const TERMS = { belowCents: 100, chargeCents: 1000, limitCents: 2000 } as const
/** The purchase while auto recharge is off, and while it is on, when no box goes with it. */
const once: AccountCreditsOffer = { cents: 1000, images: 160, musicMinutes: 45, eachTime: TERMS }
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
/** A Pro plan whose usage is used up, one that runs low, and one that has bought more. */
const out: AccountAllowance = {
  remainingPercent: 0, remainingShare: 0, refreshesAt: '2027-01-15T00:00:00Z', plan: 'pro', usedUp: true, buyCredits: once, autoRecharge: off,
}
const low: AccountAllowance = { ...out, remainingPercent: 20, remainingShare: 0.2, usedUp: false, buyCredits: { ...once, low: true } }
const paid: AccountAllowance = { ...out, usedUp: false, creditsPercent: 100 }

/**
 * @param allowance - what the service reports; absent while the balance loads, null after a failed read.
 * @param id - the signed-in account's id; absent while its profile is not read.
 * @param view - the Host's account state.
 * @returns the account stream's snapshot.
 */
function account(allowance?: AccountAllowance | null, id?: string, view: AccountView = stored): AccountSnapshot {
  const balance: AccountDetails['balance'] | undefined = allowance === null ? { status: 'failed' }
    : allowance && { status: 'ready', value: [], bonusWallets: [], allowance }
  const profile = id === undefined ? {} : {
    profile: { status: 'ready' as const, value: { id: id as AccountUserId, name: null, contact: null } },
  }
  return { view, avatar: undefined, failed: false, details: { ...(balance === undefined ? {} : { balance }), ...profile } }
}

/** Follow an account with the purchase's state, whose requests the test answers, and count the account's reads. */
function follow(initial: AccountSnapshot) {
  const stream = createSnapshotStore<AccountSnapshot>(initial)
  const send = vi.fn<Parameters<typeof createBuyMore>[1]>()
  const refreshAccount = vi.fn(() => Promise.resolve())
  const buyMore = createBuyMore(stream, send, refreshAccount)
  const unfollow = buyMore.follow()
  return {
    buyMore, send, refreshAccount, unfollow,
    account: (next: AccountSnapshot) => { stream.set(next) },
    request: () => buyMore.state.getSnapshot().request,
    notice: () => buyMore.state.getSnapshot().notice,
    /** The identities of the presses that were sent. */
    presses: () => send.mock.calls.map(([purchase]) => purchase.press),
    /** Press the button, let the test read the balance meanwhile, and answer the request. */
    press: async (
      answer: AccountCreditsBought | null | 'lost', { eachTime = false, offer = once, meanwhile }: {
        eachTime?: boolean
        offer?: AccountCreditsOffer
        meanwhile?: () => void
      } = {},
    ) => {
      const request = Promise.withResolvers<AccountCreditsBought | null>()
      send.mockReturnValueOnce(request.promise)
      const pressed = buyMore.press(offer, eachTime)
      meanwhile?.()
      if (answer === 'lost') request.reject(new Error('disconnected'))
      else request.resolve(answer)
      await pressed
    },
  }
}

const bought = (autoRecharge = false): AccountCreditsBought => ({ outcome: 'bought', autoRecharge })

describe('WASD Engine purchase of more AI usage', () => {
  /** The identity of a press, a UUID. */
  const A_PRESS: unknown = expect.stringMatching(/^[\da-f-]{36}$/u)

  it('sends the price that the button named, once however often it is pressed, and says that the usage is ready', async () => {
    const f = follow(account(out))
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, null])
    await f.press(bought(), {
      meanwhile: () => {
        expect(f.request()).toEqual({ step: 'running' })
        void f.buyMore.press(once, true)
        // The balance is read before the answer is told, so the tile is gone by then.
        f.account(account(paid))
        expect([f.request(), f.notice()]).toEqual([{ step: 'running' }, null])
      },
    })
    expect(f.send.mock.calls).toEqual([[{ press: A_PRESS, cents: 1000 }]])
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, { id: 1, autoRecharge: false }])
    // The banner outlives the reads that follow, until it has faded.
    f.account(account(paid))
    expect(f.notice()?.id).toBe(1)
    f.buyMore.dismiss()
    expect(f.notice()).toBeNull()
    // The next purchase is another one, and its banner has its own time on screen.
    f.account(account({ ...out, creditsPercent: 0 }))
    await f.press(bought(), { meanwhile: () => { f.account(account(paid)) } })
    expect(f.notice()).toEqual({ id: 2, autoRecharge: false })
    expect(new Set(f.presses()).size).toBe(2)
  })

  it('sends auto recharge\'s terms only with the box ticked, and says that it is on only when it is', async () => {
    const f = follow(account(out))
    await f.press(bought(true), { eachTime: true, meanwhile: () => { f.account(account({ ...paid, autoRecharge: on })) } })
    expect(f.send).toHaveBeenLastCalledWith({ press: A_PRESS, cents: 1000, eachTime: TERMS })
    expect(f.notice()).toEqual({ id: 1, autoRecharge: true })
    // The account was turned off elsewhere between the two, so the service left auto recharge alone.
    const g = follow(account(out))
    await g.press(bought(false), { eachTime: true })
    expect(g.notice()).toEqual({ id: 1, autoRecharge: false })
    // It was on before, which this press has nothing to say about.
    const h = follow(account({ ...out, buyCredits: single, autoRecharge: { ...on, capped: true } }))
    await h.press(bought(true), { offer: single })
    expect(h.send).toHaveBeenLastCalledWith({ press: A_PRESS, cents: 1000 })
    expect(h.notice()).toEqual({ id: 1, autoRecharge: false })
  })

  it('keeps the press\'s identity until the usage shows, so pressing again charges nothing twice', async () => {
    const f = follow(account(out))
    await f.press('lost')
    expect([f.request(), f.notice()]).toEqual([{ step: 'failed' }, null])
    await f.press({ outcome: 'unknown', autoRecharge: false })
    await f.press({ outcome: 'pending', autoRecharge: false })
    expect(f.request()).toEqual({ step: 'pending' })
    // The read after the answer failed, so the tile still sells what was bought: the press is the same one.
    await f.press(bought(), { meanwhile: () => { f.account(account(null)) } })
    expect(f.notice()?.id).toBe(1)
    f.account(account(out))
    await f.press(bought())
    expect(new Set(f.presses()).size).toBe(1)
    // The usage shows, which says no more than the banner did, and the next press is a new one.
    f.buyMore.dismiss()
    f.account(account(paid))
    expect(f.notice()).toBeNull()
    f.account(account({ ...out, creditsPercent: 0 }))
    await f.press('lost')
    expect(new Set(f.presses()).size).toBe(2)
  })

  it.each([
    ['before', false, off, { id: 1, autoRecharge: false }],
    ['after', false, on, { id: 1, autoRecharge: true }],
    ['before', true, on, { id: 1, autoRecharge: true }],
    ['after', true, on, { id: 1, autoRecharge: true }],
    ['after', true, off, { id: 1, autoRecharge: false }],
  ] as const)('says that the usage is ready when a read %s a lost answer shows it: box %s', async (when, eachTime, autoRecharge, notice) => {
    const f = follow(account(low))
    const read = (): void => { f.account(account({ ...paid, autoRecharge })) }
    await f.press('lost', { eachTime, ...(when === 'before' ? { meanwhile: read } : {}) })
    if (when === 'after') {
      expect([f.request(), f.notice()]).toEqual([{ step: 'failed' }, null])
      read()
    }
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, notice])
  })

  it.each([
    ['its own answer', on, { id: 1, autoRecharge: true }],
    ['a later read', on, { id: 1, autoRecharge: true }],
    ['a later read', off, { id: 1, autoRecharge: false }],
  ] as const)('says that a press whose answer was lost turned auto recharge on, though the box is unticked since: %s', async (tells, autoRecharge, notice) => {
    const f = follow(account(out))
    await f.press('lost', { eachTime: true })
    // The purchase is the same one, so the service answers for the press that went through, box and all.
    const answer = tells === 'its own answer' ? bought(true) : 'lost'
    await f.press(answer)
    expect(f.send.mock.calls.map(([{ eachTime }]) => eachTime)).toEqual([TERMS, undefined])
    expect(new Set(f.presses()).size).toBe(1)
    f.account(account({ ...paid, autoRecharge }))
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, notice])
    // It says so once: the next purchase, without the box, has nothing to do with it.
    f.account(account({ ...out, buyCredits: single, creditsPercent: 0, autoRecharge }))
    await f.press(bought(autoRecharge.enabled), { offer: single })
    expect(f.notice()).toEqual({ id: 2, autoRecharge: false })
  })

  it('says that auto recharge is on when the payment was an earlier one\'s, whose box this press does not know', async () => {
    // The app was started again since the box was ticked, or another window ticked it.
    const f = follow(account(out))
    await f.press(bought(true))
    expect(f.send.mock.calls).toEqual([[{ press: A_PRESS, cents: 1000 }]])
    expect(f.notice()).toEqual({ id: 1, autoRecharge: true })
  })

  it('says that nothing was charged when the offer had changed, and starts another purchase on the next press', async () => {
    const f = follow(account(out))
    const dearer = { ...once, cents: 1500 }
    await f.press({ outcome: 'changed', autoRecharge: false }, { meanwhile: () => { f.account(account({ ...out, buyCredits: dearer })) } })
    expect([f.request(), f.notice()]).toEqual([{ step: 'changed' }, null])
    await f.press(bought(), { offer: dearer })
    expect(f.send.mock.calls.map(([{ cents }]) => cents)).toEqual([1000, 1500])
    expect(new Set(f.presses()).size).toBe(2)
  })

  it('drops what the last press came to once nothing is sold any more, but not while the account is not read', async () => {
    const f = follow(account(out))
    await f.press('lost')
    for (const state of [account(), account(null), account(low)]) {
      f.account(state)
      expect(f.request()).toEqual({ step: 'failed' })
    }
    // The usage refreshed, or a bigger plan started: there is enough left, and the service sells nothing now.
    const { buyCredits: _buyCredits, ...unsold } = { ...low, remainingPercent: 100, remainingShare: 1 }
    f.account(account({ ...unsold, buyCredits: once }))
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, null])
    f.account(account(low))
    await f.press('lost')
    f.account(account(unsold))
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, null])
    expect(new Set(f.presses()).size).toBe(2)
  })

  it('opens the payment page of a card that could not be charged, and reads the account again on return until the usage shows', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const f = follow(account(out))
    fireEvent.focus(window)
    expect(f.refreshAccount).not.toHaveBeenCalled()
    await f.press({ outcome: 'page', url: PAGE }, { eachTime: true })
    expect(f.request()).toEqual({ step: 'page', url: PAGE })
    expect(opened).toHaveBeenCalledExactlyOnceWith(PAGE, '_blank', 'noopener,noreferrer')
    fireEvent.focus(window)
    expect(f.refreshAccount).toHaveBeenCalledOnce()
    f.account(account({ ...paid, autoRecharge: on }))
    expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, { id: 1, autoRecharge: true }])
    fireEvent.focus(window)
    expect(f.refreshAccount).toHaveBeenCalledOnce()
  })

  it.each(['pending', 'unknown'] as const)('reads the account again by itself after an answer that is %s, until the usage shows', async (outcome) => {
    vi.useFakeTimers()
    const f = follow(account(out))
    await f.press({ outcome, autoRecharge: false })
    expect(f.request()).toEqual({ step: outcome })
    vi.advanceTimersByTime(READ_AGAIN_MS[0] - 1)
    expect(f.refreshAccount).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(f.refreshAccount).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(READ_AGAIN_MS[1])
    expect(f.refreshAccount).toHaveBeenCalledTimes(2)
    fireEvent.focus(window)
    expect(f.refreshAccount).toHaveBeenCalledTimes(3)
    f.account(account(paid))
    expect(f.notice()).toEqual({ id: 1, autoRecharge: false })
    vi.runAllTimers()
    fireEvent.focus(window)
    expect(f.refreshAccount).toHaveBeenCalledTimes(3)
    // It gives up after the last of them, and the app's focus still reads.
    const g = follow(account(out))
    await g.press({ outcome, autoRecharge: false })
    vi.runAllTimers()
    expect(g.refreshAccount).toHaveBeenCalledTimes(READ_AGAIN_MS.length)
    fireEvent.focus(window)
    expect(g.refreshAccount).toHaveBeenCalledTimes(READ_AGAIN_MS.length + 1)
    g.unfollow()
  })

  it('forgets the press once the account signs out or changes, and with its follower', async () => {
    const signedOut: AccountView = { ...stored, status: 'signed-out' }
    for (const other of [account(undefined, '1', signedOut), account(out, '2')]) {
      const f = follow(account(out, '1'))
      await f.press(bought(), { meanwhile: () => { f.account(other) } })
      expect([f.request(), f.notice()]).toEqual([{ step: 'none' }, null])
      f.account(account(out, '1'))
      await f.press(bought())
      expect(f.notice()).not.toBeNull()
      f.account(other)
      expect(f.notice()).toBeNull()
      // Another account's press never takes up a purchase of this one.
      expect(new Set(f.presses()).size).toBe(2)
      f.unfollow()
    }
    // A request that the account settings plugin refused, because the account signed out, says nothing.
    const g = follow(account(out, '1'))
    await g.press(null)
    expect([g.request(), g.notice()]).toEqual([{ step: 'none' }, null])
    vi.spyOn(window, 'open').mockReturnValue(null)
    await g.press({ outcome: 'page', url: PAGE })
    g.unfollow()
    expect(g.request()).toEqual({ step: 'none' })
    fireEvent.focus(window)
    expect(g.refreshAccount).not.toHaveBeenCalled()
  })

  it('registers the banner in the shell overlay, and forgets the press as it is withdrawn', async () => {
    const registrations: {
      options: { name: string; id?: string; locale?: string; inject?: () => WasdengineBoughtMoreInjected }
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
    const buyMore = createBuyMore(
      createSnapshotStore<AccountSnapshot>(account(out)), () => Promise.resolve(bought()), () => Promise.resolve(),
    )
    const withdraw = wasdengineBoughtMore(ctx as never, buyMore)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({ name: 'shell.overlay', id: BOUGHT_MORE_ID, locale: 'settings.account' })
    expect(BOUGHT_MORE_ID).toBe('wasdengine-bought-more')
    expect(registration!.component).toBe(WasdengineBoughtMore)
    expect(registration!.options.inject!().hooks.buyMore).toBe(buyMore.state)
    await buyMore.press(once, false)
    expect(buyMore.state.getSnapshot().notice).not.toBeNull()
    withdraw()
    expect(registration!.disposed).toBe(true)
    expect(buyMore.state.getSnapshot()).toEqual({ request: { step: 'none' }, notice: null })
  })
})

/** Render the purchase's parts as the tile and the card compose them. */
function mount({ offer = once, recharge = off, request = { step: 'none' }, folded = false, language = 'en' }: {
  offer?: AccountCreditsOffer
  recharge?: AccountAutoRecharge
  request?: BuyMoreRequest
  folded?: boolean
  language?: Language
} = {}) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const t = makeTranslate(branded[language])
  const buyMore = vi.fn()
  function Parts() {
    const [ticked, setTicked] = useState(false)
    return <>
      <p id="text">{buyMoreText(offer, recharge, t)}</p>
      {offer.eachTime !== undefined && <BuyMoreBox terms={offer.eachTime} checked={ticked} onChange={setTicked}
        disabled={request.step === 'running'} folded={folded} className="line" termsId="terms" t={t} />}
      <BuyMoreNote recharge={recharge} request={request} className="line" warningClassName="warning" t={t} />
      <BuyMoreButton offer={offer} eachTime={ticked} request={request} main className={undefined} describedBy="text" buyMore={buyMore} t={t} />
    </>
  }
  return { container: render(<Parts />).container, buyMore }
}

describe('the purchase as the tile and the card show it', () => {
  it('names the price on its button, and sends what stands beside it, once for a double click', () => {
    const { container, buyMore } = mount()
    expect(container.querySelector('[class*="undefined"], [class=""]')).toBeNull()
    expect(screen.getByText('$10 makes about 160 images or 45 minutes of music. It never expires, and your saved card is charged once.')).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Buy for $10' })
    fireEvent.click(button, { detail: 1 })
    fireEvent.click(button, { detail: 2 })
    expect(buyMore.mock.calls).toEqual([[once, false]])
    // The keyboard's press of a button counts no clicks.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Auto recharge: do this each time' }))
    fireEvent.click(button, { detail: 0 })
    expect(buyMore.mock.calls).toEqual([[once, false], [once, true]])
  })

  it('shows a spinner while the press is on its way, without losing the keyboard focus, and lets the box change no more', () => {
    const { container } = mount({ request: { step: 'running' } })
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Buy for $10' })
    // A natively disabled button loses the keyboard focus, which the pressed one has.
    expect([button.getAttribute('aria-busy'), button.getAttribute('aria-disabled'), button.disabled]).toEqual(['true', 'true', false])
    expect(container.querySelectorAll('[data-icon*="loading"]')).toHaveLength(1)
    expect(screen.getByRole<HTMLInputElement>('checkbox').disabled).toBe(true)
    cleanup()
    mount()
    expect(screen.getByRole('button').hasAttribute('aria-busy')).toBe(false)
    expect(screen.getByRole<HTMLInputElement>('checkbox').disabled).toBe(false)
  })

  it('says the terms under the box: at once, or, where there is little room, once it is ticked', () => {
    const terms = '$10 each time you have less than $1 of AI usage left, at most $20 a month, until you turn it off in Settings.'
    mount()
    expect(screen.getByRole('group', { description: terms })).toBeTruthy()
    cleanup()
    mount({ folded: true })
    expect(screen.queryByText(terms)).toBeNull()
    expect(screen.getByRole('group').hasAttribute('aria-describedby')).toBe(false)
    fireEvent.click(screen.getByRole('checkbox'))
    // Assistive technology reads them as they appear.
    expect(screen.getByText(terms).closest('[aria-live]')?.getAttribute('aria-live')).toBe('polite')
    expect(screen.getByRole('group', { description: terms })).toBeTruthy()
    cleanup()
    mount({ offer: { ...once, eachTime: { belowCents: 0, chargeCents: 2000, limitCents: 5000 } } })
    expect(screen.getByText('$20 each time you run out, at most $50 a month, until you turn it off in Settings.')).toBeTruthy()
    cleanup()
    // While auto recharge is on, there is nothing for the box to turn on.
    mount({ offer: single, recharge: on })
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('names Stripe\'s page in place of the saved card after a recharge failed, since each press then opens it', () => {
    const paid = '$10 makes about 160 images or 45 minutes of music. It never expires, and you pay once, on Stripe\'s page.'
    mount({ recharge: { ...off, failure: 'Your card was declined.' } })
    expect(screen.getByRole('button', { name: 'Buy for $10', description: paid })).toBeTruthy()
    cleanup()
    mount({ recharge: { ...off, failure: 'Your card was declined.' }, language: 'de' })
    expect(screen.getByRole('button').getAttribute('aria-describedby')).toBe('text')
    expect(document.getElementById('text')!.textContent).toContain('auf der Seite von Stripe.')
  })

  it('says what became of the last press, or else why an earlier charge turned auto recharge off', () => {
    const failed = { ...off, failure: 'Your card was declined.' }
    const stopped = 'Auto recharge turned off: Your card was declined.'
    for (const step of ['none', 'running'] as const) {
      mount({ recharge: failed, request: { step } })
      expect(screen.getByText(stopped).className).toBe('warning')
      cleanup()
      mount({ recharge: { ...failed, enabled: true }, request: { step } })
      expect(screen.queryByText(stopped)).toBeNull()
      cleanup()
    }
    for (const [step, role, className] of [
      ['failed', 'alert', 'warning'], ['changed', 'alert', 'warning'], ['pending', 'status', 'line'], ['unknown', 'status', 'line'],
    ] as const) {
      mount({ recharge: failed, request: { step } })
      expect(screen.getByRole(role).className, step).toBe(className)
      expect(screen.queryByText(stopped), step).toBeNull()
      cleanup()
    }
    mount({ request: { step: 'page', url: PAGE } })
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('Your saved card couldn\'t be charged. Finish in your browser. Open again')
    const link = within(status).getByRole('link', { name: 'Open again' })
    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([PAGE, '_blank', 'noreferrer'])
  })

  it('says that auto recharge reached the limit only while that is what stops it, and where to raise one that then has room', () => {
    const t = makeTranslate(branded.en)
    const capped = { ...on, capped: true } as const
    expect(limitReachedText(capped, t)).toBe('Auto recharge has reached your limit of $20 a month. You can raise it in Settings.')
    // Ten charges of $10 are the most, as the service allows, whatever the limit was lowered to since.
    const highest = { ...choice, limitCents: 10_000, chargedCents: 10_000 }
    expect(limitReachedText({ ...capped, choice: highest }, t)).toBe('Auto recharge has reached your limit of $100 a month.')
    for (const more of [{ chargedCents: 10_000 }, { noMoreCharges: true }] as const) {
      expect(limitReachedText({ ...capped, choice: { ...choice, ...more } }, t)).toBe('Auto recharge has reached your limit of $20 a month.')
    }
    // Ten smaller charges, which the limit had room for, are the most too.
    const often = { ...choice, limitCents: 10_000, chargedCents: 5000, noMoreCharges: true } as const
    for (const recharge of [
      undefined, on, { ...capped, enabled: false }, { enabled: true, capped: true }, { ...capped, choice: often },
    ] as const) {
      expect(limitReachedText(recharge, t), JSON.stringify(recharge)).toBeUndefined()
    }
  })

  /** Mount the banner. @returns what its end does. */
  function banner(notice: BoughtMoreNotice | null, language: Language = 'en') {
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
    const dismiss = vi.fn()
    render(<WasdengineBoughtMore {...({} as GlobalStandardProps)} dismiss={dismiss}
      useBuyMore={selector => selector({ request: { step: 'none' }, notice })} t={makeTranslate(branded[language])} />)
    return dismiss
  }

  it.each([
    [false, 'Your extra AI usage is ready'], [true, 'Your extra AI usage is ready, and auto recharge is on'],
  ])('says in a banner that fades that the usage is ready, with auto recharge %s', (autoRecharge, text) => {
    vi.useFakeTimers()
    const dismiss = banner({ id: 1, autoRecharge })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(text)
    expect(alert.querySelector('[data-icon="dsw-icon-check-circle-outline-regular"]')).not.toBeNull()
    act(() => { vi.runAllTimers() })
    expect(dismiss).toHaveBeenCalledOnce()
    cleanup()
    banner(null)
    expect(document.body.textContent).toBe('')
  })

  it.each(Object.keys(branded) as Language[])('has its messages in %s, with the English placeholders and no amount of their own', (language) => {
    const own = WASDENGINE_BUY_MORE_MESSAGES[language]!
    expect(Object.keys(own)).toEqual(Object.keys(WASDENGINE_BUY_MORE_MESSAGES.en))
    const placeholders = (message: string): string[] => (message.match(/\{\w+\}/gu) ?? []).sort()
    for (const [key, message] of Object.entries(own)) {
      const english = WASDENGINE_BUY_MORE_MESSAGES.en[key as keyof typeof own]
      expect(placeholders(message), key).toEqual(placeholders(english))
      if (language !== 'en') expect(message, key).not.toBe(english)
      // Every amount comes from the service.
      expect(message, key).not.toMatch(/[$¥’\d]/u)
    }
    const requests: readonly BuyMoreRequest[] = [
      ...(['none', 'running', 'failed', 'changed', 'pending', 'unknown'] as const).map(step => ({ step })), { step: 'page', url: PAGE },
    ]
    for (const belowCents of [0, 100]) {
      for (const request of requests) {
        const offer = { ...once, eachTime: { ...TERMS, belowCents } }
        const { container } = mount({ offer, recharge: { ...off, failure: 'Your card was declined.' }, request, language })
        expect(container.textContent).not.toMatch(/[{}]| {2}/u)
        cleanup()
      }
    }
    const reached = limitReachedText({ ...on, capped: true }, makeTranslate(branded[language]))!
    expect(reached).toMatch(/20/u)
    expect(reached).not.toMatch(/[{}]| {2}/u)
    for (const autoRecharge of [false, true]) {
      banner({ id: 1, autoRecharge }, language)
      expect(screen.getByRole('alert').textContent).not.toMatch(/[{}]| {2}/u)
      cleanup()
    }
  })
})
