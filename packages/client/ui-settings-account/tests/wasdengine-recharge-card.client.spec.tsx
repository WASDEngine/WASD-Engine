// @vitest-environment jsdom
/**
 * WASD Engine's auto recharge card at the sidebar foot (fork-owned drift spec; `wasdengine/FORK.md` lists the fork
 * changes): while a signed-in account's AI usage is used up and its auto recharge is off, a card says so beside a
 * switch, off, whose description states what each recharge charges and when. The switch turns auto recharge on at once with a
 * card on file, and otherwise opens the page that saves one in the browser, links it, and reads the account when the
 * app regains focus. Once it turned auto recharge on, the card stays and says that the next message buys the credits,
 * until the account has usage again, also across a balance read that fails. A failed switch, until the account reads as
 * it asked, and a charge that failed earlier show under the switch. The card shows to nobody else, not without a price,
 * and not in the rail. Every language has the words. In the shipped Web
 * client the card is the first of the account's entries in the sidebar foot, above the Pro offer and the AI usage row.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { GlobalStandardProps, HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountAllowance, AccountAutoRecharge, AccountDetails, AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_RECHARGE_CARD_MESSAGES } from '../src/client/locales/wasdengine-recharge-card.ts'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import type { QuestionStep } from '../src/client/wasdengine-question-card.tsx'
import { WasdengineRechargeCard, type WasdengineRechargeCardInjected } from '../src/client/wasdengine-recharge-card.tsx'
import { PRO_OFFER_ORDER, RECHARGE_CARD_ID, RECHARGE_CARD_ORDER, wasdengineSidebarRechargeCard } from '../src/client/wasdengine-sidebar-usage.ts'

afterEach(() => { cleanup(); document.documentElement.lang = ''; vi.unstubAllEnvs(); vi.restoreAllMocks() })

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
const CARD_PAGE = 'https://wasdengine.example/billing/checkout?session_id=cs_1'
const OFFER_TEXT = "You're out of AI usage. Turn this on to buy more credits for $10 each time you run out."
const ON_TEXT = "It's on. Your next message buys more credits for $10."
const price = { cents: 1000, samePricePlan: 'pro' } as const
const off: AccountAutoRecharge = { enabled: false, price }
const on: AccountAutoRecharge = { enabled: true, price }
const stored: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' },
}

/** @param autoRecharge - the account's auto recharge, if it can use it. @returns a Pro plan's used-up allowance. */
function usedUp(autoRecharge?: AccountAutoRecharge): AccountAllowance {
  return {
    remainingPercent: 0, remainingShare: 0, refreshesAt: '2026-12-01T00:00:00Z', plan: 'pro', usedUp: true,
    ...(autoRecharge === undefined ? {} : { autoRecharge }),
  }
}

/** @param allowance - what the service reports. @returns a balance read that carries it. */
function ready(allowance: AccountAllowance): AccountDetails['balance'] {
  return { status: 'ready', value: [], bonusWallets: [], allowance }
}

/** @param allowance - what the service reports. @param view - the account's state. @returns the account stream's snapshot. */
function account(allowance: AccountAllowance, view: AccountView = stored): AccountSnapshot {
  return { view, details: { balance: ready(allowance) }, avatar: undefined, failed: false }
}

type SetAutoRecharge = WasdengineRechargeCardInjected['setAutoRecharge']

/** Mount the card as the sidebar foot renders it, with stand-ins for the account operations. */
function mount(
  snapshot: AccountSnapshot,
  { wide = true, language = 'en', change, questionCard = null }: {
    wide?: boolean
    language?: keyof typeof branded
    change?: SetAutoRecharge
    questionCard?: QuestionStep | null
  } = {},
) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const refreshAccount = vi.fn(() => Promise.resolve())
  const setAutoRecharge = vi.fn<SetAutoRecharge>(change ?? (enabled => Promise.resolve({ enabled })))
  const card = (current: AccountSnapshot) => (
    <WasdengineRechargeCard {...({} as GlobalStandardProps)} wide={wide} useAccount={selector => selector(current)}
      useQuestionCard={selector => selector(questionCard)} refreshAccount={refreshAccount} setAutoRecharge={setAutoRecharge}
      t={makeTranslate(branded[language])} />
  )
  const rendered = render(card(snapshot))
  /** Render the card again with the account as a later read reports it. */
  const read = (next: AccountSnapshot): void => { rendered.rerender(card(next)) }
  return { container: rendered.container, refreshAccount, setAutoRecharge, read }
}

const toggle = () => screen.getByRole('switch', { name: 'Auto recharge' })
/** Press the switch and let its request settle. */
const press = () => act(async () => { fireEvent.click(toggle()); await Promise.resolve() })

describe('WASD Engine auto recharge card at the sidebar foot', () => {
  it.each(['free', 'pro', 'max', 'ultra'] as const)('offers an out-of-usage %s account auto recharge, off, with its price', (plan) => {
    mount(account({ ...usedUp(off), plan }))
    const card = screen.getByRole('group', { name: 'Auto recharge' })
    expect(card.textContent).toBe(`Auto recharge${OFFER_TEXT}`)
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    expect(document.getElementById(toggle().getAttribute('aria-describedby')!)?.textContent).toBe(OFFER_TEXT)
  })

  it('shows to no account that has usage left, has auto recharge on or at its cap, or cannot use it, and not in the rail', () => {
    const { usedUp: _usedUp, ...unreported } = usedUp(off)
    for (const allowance of [
      unreported, { ...usedUp(off), usedUp: false }, { ...usedUp(off), unlimited: true as const },
      usedUp(on), usedUp({ ...off, capped: true }), usedUp(),
    ]) {
      expect(mount(account(allowance)).container.childElementCount).toBe(0)
      cleanup()
    }
    // The card never offers a charge without its price.
    expect(mount(account(usedUp({ enabled: false }))).container.childElementCount).toBe(0)
    cleanup()
    expect(mount(account(usedUp(off), { ...stored, status: 'signed-out' })).container.childElementCount).toBe(0)
    cleanup()
    expect(mount(account(usedUp(off)), { wide: false }).container.childElementCount).toBe(0)
    cleanup()
    for (const details of [{}, { balance: { status: 'failed' } }] as const) {
      expect(mount({ view: stored, details, avatar: undefined, failed: false }).container.childElementCount).toBe(0)
      cleanup()
    }
  })

  it('waits while the sidebar asks the account a question, and shows beside what the answer led to', () => {
    for (const step of ['ask', 'words'] as const) {
      expect(mount(account(usedUp(off)), { questionCard: { step } }).container.childElementCount).toBe(0)
      cleanup()
    }
    mount(account(usedUp(off)), { questionCard: { step: 'next' } })
    expect(screen.getByRole('group', { name: 'Auto recharge' })).toBeTruthy()
  })

  it('sends the terms that the service reports when it turns on, and none when it turns off', async () => {
    const choice = { belowCents: 300, belowMinCents: 100, belowMaxCents: 5000, chargeMinCents: 500, chargeMaxCents: 10_000 }
    const { setAutoRecharge, read } = mount(account(usedUp({ ...off, choice })))
    expect(document.getElementById(toggle().getAttribute('aria-describedby')!)?.textContent)
      .toBe("You're out of AI usage. Turn this on to buy more credits for $10 each time you have less than $3 of AI usage left.")
    await act(async () => { fireEvent.click(toggle()) })
    read(account(usedUp({ ...on, choice })))
    await act(async () => { fireEvent.click(toggle()) })
    expect(setAutoRecharge.mock.calls).toEqual([[true, { belowCents: 300, chargeCents: 1000 }], [false]])
  })

  it('turns auto recharge on with a card on file, says what comes next until the usage is back, and can turn it off again', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    let settle = (): void => {}
    const { container, setAutoRecharge, read } = mount(account(usedUp(off)), {
      change: enabled => new Promise((resolve) => { settle = () => { resolve({ enabled }) } }),
    })
    fireEvent.click(toggle())
    expect(setAutoRecharge).toHaveBeenCalledExactlyOnceWith(true)
    // While the request runs, the switch shows the state it asks for and takes no other press.
    expect([toggle().getAttribute('aria-checked'), toggle().hasAttribute('disabled')]).toEqual(['true', true])
    read(account(usedUp(on)))
    await act(async () => { settle(); await Promise.resolve() })
    expect(opened).not.toHaveBeenCalled()
    expect(screen.getByRole('group', { name: 'Auto recharge' }).textContent).toBe(`Auto recharge${ON_TEXT}`)
    expect([toggle().getAttribute('aria-checked'), toggle().hasAttribute('disabled')]).toEqual(['true', false])

    fireEvent.click(toggle())
    expect(setAutoRecharge).toHaveBeenLastCalledWith(false)
    read(account(usedUp(off)))
    await act(async () => { settle(); await Promise.resolve() })
    expect(screen.getByRole('group').textContent).toBe(`Auto recharge${OFFER_TEXT}`)

    fireEvent.click(toggle())
    read(account(usedUp(on)))
    await act(async () => { settle(); await Promise.resolve() })
    expect(screen.getByText(ON_TEXT)).toBeTruthy()
    // The next message bought credits: the card is gone, and stays away once they run out with auto recharge still on.
    read(account({ ...usedUp(on), usedUp: false }))
    expect(container.childElementCount).toBe(0)
    read(account(usedUp(on)))
    expect(container.childElementCount).toBe(0)
  })

  it('opens the page that saves a card in the browser, links it, and reads the account on return', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    const { refreshAccount, read } = mount(account(usedUp(off)), {
      change: () => Promise.resolve({ enabled: false, cardUrl: CARD_PAGE }),
    })
    await press()
    expect(opened).toHaveBeenCalledExactlyOnceWith(CARD_PAGE, '_blank', 'noopener,noreferrer')
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('status').textContent).toBe('Save a card in your browser to turn on auto recharge. Open again')
    expect(screen.getByRole('link', { name: 'Open again' }).getAttribute('href')).toBe(CARD_PAGE)
    expect(refreshAccount).not.toHaveBeenCalled()
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledOnce()
    read(account(usedUp(on)))
    expect(screen.getByRole('group').textContent).toBe(`Auto recharge${ON_TEXT}`)
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(refreshAccount).toHaveBeenCalledOnce()
  })

  it('says why an earlier charge turned auto recharge off, and that a switch could not be changed in its place', async () => {
    const { setAutoRecharge } = mount(account(usedUp({ ...off, failure: 'Your card was declined.' })), {
      change: () => Promise.reject(new Error('account auto recharge failed')),
    })
    const declined = 'Auto recharge turned off because its last charge failed: Your card was declined. Turn it on again to save another card.'
    expect(screen.getByRole('group').textContent).toBe(`Auto recharge${OFFER_TEXT}${declined}`)
    await press()
    expect(setAutoRecharge).toHaveBeenCalledExactlyOnceWith(true)
    expect(screen.getByRole('alert').textContent).toBe('Auto recharge could not be changed. Try again.')
    expect(screen.queryByText(declined)).toBeNull()
    expect(toggle().getAttribute('aria-checked')).toBe('false')
  })

  it('drops a failed switch once the account is as it asked, whichever comes first, and does not bring it back', async () => {
    let fail = (): void => {}
    const { read } = mount(account(usedUp(off)), {
      change: () => new Promise((_resolve, reject) => { fail = () => { reject(new Error('account auto recharge failed')) } }),
    })
    const settle = () => act(async () => { fail(); await Promise.resolve() })
    // The service turned it on, and only its answer was lost: the next read says so.
    await press()
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('Auto recharge could not be changed. Try again.')
    read(account(usedUp(on)))
    expect(screen.getByRole('group').textContent).toBe(`Auto recharge${ON_TEXT}`)
    // The same for turning it off, with the read before the request gives up.
    await press()
    read(account(usedUp(off)))
    await settle()
    expect(screen.getByRole('group').textContent).toBe(`Auto recharge${OFFER_TEXT}`)
    // An offer after more usage starts afresh, with why the last charge failed.
    await press()
    await settle()
    expect(screen.getByRole('alert')).toBeTruthy()
    read(account({ ...usedUp(on), usedUp: false }))
    read(account(usedUp({ ...off, failure: 'Your card was declined.' })))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(/Your card was declined\./u)).toBeTruthy()
  })

  it('comes back after a balance read that reports nothing, with the card page it opened and what the switch did', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    const { container, refreshAccount, read } = mount(account(usedUp(off)), {
      change: () => Promise.resolve({ enabled: false, cardUrl: CARD_PAGE }),
    })
    await press()
    const { allowance: _allowance, ...unread } = ready(usedUp(off)) as Extract<AccountDetails['balance'], { status: 'ready' }>
    let reads = 0
    // The read on the way back fails, the service cannot tell the allowance, or the account stream starts over.
    for (const details of [{ balance: { status: 'failed' } }, { balance: unread }, undefined] as const) {
      read({ view: stored, details, avatar: undefined, failed: false })
      expect(container.childElementCount).toBe(0)
      act(() => { window.dispatchEvent(new Event('focus')) })
      expect(refreshAccount).toHaveBeenCalledTimes(++reads)
      read(account(usedUp(off)))
      expect(screen.getByRole('link', { name: 'Open again' }).getAttribute('href')).toBe(CARD_PAGE)
    }
    read({ view: stored, details: { balance: { status: 'failed' } }, avatar: undefined, failed: false })
    read(account(usedUp(on)))
    expect(screen.getByRole('group').textContent).toBe(`Auto recharge${ON_TEXT}`)
    // Another sign-in starts afresh.
    read(account(usedUp(on), { ...stored, status: 'signed-out' }))
    read(account(usedUp(on)))
    expect(container.childElementCount).toBe(0)
  })

  it.each(Object.keys(branded))('has the card\'s messages in %s, with the price in place', (id) => {
    const language = id as keyof typeof branded
    const own = WASDENGINE_RECHARGE_CARD_MESSAGES[language]!
    expect([own.rechargeCardOffer, own.rechargeCardOn].every(message => message.includes('{price}'))).toBe(true)
    if (language !== 'en') {
      for (const [key, message] of Object.entries(WASDENGINE_RECHARGE_CARD_MESSAGES.en)) {
        expect(own[key as keyof typeof own], key).not.toBe(message)
      }
    }
    mount(account(usedUp(off)), { language })
    const text = screen.getByRole('group', { name: own.rechargeCardTitle }).textContent
    expect(text).not.toMatch(/[{}]/u)
    expect(text).toMatch(/10/u)
  })

  it('registers the card above the Pro offer with the account face, and withdraws it', () => {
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
    const stream: HostObservable<AccountSnapshot> = {
      getSnapshot: () => ({ view: undefined, details: undefined, avatar: undefined, failed: false }),
      subscribe: () => () => {},
    }
    const face: WasdengineRechargeCardInjected = {
      hooks: { account: stream, questionCard: { getSnapshot: () => null, subscribe: () => () => {} } },
      refreshAccount: () => Promise.resolve(), setAutoRecharge: () => Promise.resolve(null),
    }
    const withdraw = wasdengineSidebarRechargeCard(ctx as never, face)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({
      name: 'sidebar.footer.action', id: RECHARGE_CARD_ID, order: RECHARGE_CARD_ORDER, locale: 'settings.account',
    })
    expect([RECHARGE_CARD_ID, RECHARGE_CARD_ORDER > 0, RECHARGE_CARD_ORDER < PRO_OFFER_ORDER])
      .toEqual(['wasdengine-recharge-card', true, true])
    expect(registration!.component).toBe(WasdengineRechargeCard)
    expect((registration!.options.inject as () => unknown)()).toBe(face)
    withdraw()
    expect(registration!.disposed).toBe(true)
  })
})

const assembled = createClientTest({ roster: webApp }, { mount: true })

assembled('shows the card above the Pro offer and the AI usage row, and switches auto recharge through the account Remote', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  const { refreshesAt: _refreshesAt, ...left } = usedUp(off)
  const free: AccountAllowance = {
    ...left, plan: 'free',
    proOffer: { url: 'https://wasdengine.example/upgrade?plan=pro_offer', monthlyCents: 1000, kind: 'full-price' },
  }
  c.mock.remote.account.getBalance.mockResolvedValue(ok(ready(free)))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const card = await screen.findByRole('group', { name: 'Auto recharge' })
  const entry = card.closest('[data-slot-item]')
  expect(entry?.parentElement?.getAttribute('data-slot')).toBe('sidebar.footer.action')
  const offer = screen.getByRole('link', { name: 'Upgrade to Pro' })
  const usage = screen.getByRole('link', { name: 'AI usage left: 0% · Free credits don\'t refresh' })
  // Of the foot's entries, only the card, the offer, and the AI usage row render, in that order.
  expect([...entry?.parentElement?.children ?? []].filter(item => item.childElementCount > 0))
    .toEqual([entry, offer.closest('[data-slot-item]'), usage.closest('[data-slot-item]')])

  c.mock.remote.account.setAutoRecharge.mockResolvedValueOnce(ok({ enabled: true }))
  c.mock.remote.account.getBalance.mockResolvedValue(ok(ready({ ...free, autoRecharge: on })))
  fireEvent.click(toggle())
  expect(await screen.findByText(ON_TEXT)).toBeTruthy()
  expect(c.mock.remote.account.setAutoRecharge).toHaveBeenCalledExactlyOnceWith(true, expect.objectContaining({ version: '0.0.0-test' }))
  expect(toggle().getAttribute('aria-checked')).toBe('true')
}, 60_000)
