// @vitest-environment jsdom
/**
 * WASD Engine's promotion card at the sidebar foot (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes):
 * while a signed-in account holds a usage reset that was sent for a reason, a card shows the reason's drawing, headline,
 * last day, if it expires, and sentences, with the button that asks whether to use a reset, which only says why while
 * there is nothing to reset. The words are the service's, as plain text and the same in every language; the card's own
 * are in the page language. In the rail the card is its drawing, as that button. The newest reason shows first, and the
 * next one once the user closes its card, which this computer remembers for the account, in every window. In the shipped
 * Web client the card is the first of the account's entries in the sidebar foot, and takes the account's only reset over
 * from the AI usage row until the user closes it.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GlobalStandardProps, HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AccountAllowance, AccountCheckoutVisitId, AccountDetails, AccountPromotion, AccountPromotionIcon, AccountPromotionId,
  AccountUsageResetId, AccountUsageResets, AccountUserId, AccountView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_USAGE_RESET_MESSAGES } from '../src/client/locales/wasdengine-usage-reset.ts'
import type { CheckoutCard } from '../src/client/wasdengine-checkout-question.tsx'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import {
  CLOSED_PROMOTIONS_LIMIT, CLOSED_PROMOTIONS_STORAGE_KEY, createClosedPromotions, WasdenginePromotionCard,
  type WasdenginePromotionCardInjected,
} from '../src/client/wasdengine-promotion-card.tsx'
import css from '../src/client/wasdengine-promotion-card.module.css'
import {
  GAME_SERVERS_ROW_ORDER, PROMOTION_CARD_ID, PROMOTION_CARD_ORDER, wasdengineSidebarPromotionCard,
} from '../src/client/wasdengine-sidebar-usage.ts'

beforeEach(() => {
  localStorage.removeItem(CLOSED_PROMOTIONS_STORAGE_KEY)
  // The day a card names has its year only once it is far off.
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z'), toFake: ['Date'] })
})
afterEach(() => {
  cleanup()
  localStorage.removeItem(CLOSED_PROMOTIONS_STORAGE_KEY)
  document.documentElement.lang = ''
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
/** The reset that is used next, as the service names it. */
const RESET = 'reset-1' as AccountUsageResetId
const stored: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' },
}
/** @param id - a promotion's id as the service writes it. @returns the id. */
const promotionId = (id: string): AccountPromotionId => id as AccountPromotionId
const christmas: AccountPromotion = {
  id: promotionId('12'), icon: 'christmas', title: 'Merry Christmas!', message: 'One reset for every plan, so Max and Ultra get the most.',
  expiresOn: '2027-01-31',
}
const thanks: AccountPromotion = { id: promotionId('9'), icon: 'heart', title: 'Thanks for playing' }
/** The card that asks what stopped the account at a checkout. */
const asking: CheckoutCard = {
  account: undefined, question: { visit: 'visit-1' as AccountCheckoutVisitId, plan: 'pro' }, step: 'ask', request: 'none',
}
const MONTH = 'Set this month\'s AI usage back to 100%.'
const FULL = 'You have 100% of this month\'s AI usage left, so there\'s nothing to reset yet.'

/** @param promotions - what the resets were sent for. @param more - what else is reported of them. @returns one usable reset. */
function resets(promotions: readonly AccountPromotion[], more: Partial<AccountUsageResets> = {}): AccountUsageResets {
  return { held: 1, next: RESET, usable: true, promotions, ...more }
}

/** @param usageResets - the resets the account holds, if any. @returns a Pro plan's allowance with 28% left. */
function pro(usageResets?: AccountUsageResets): AccountAllowance {
  return {
    remainingPercent: 28, remainingShare: 0.284, refreshesAt: '2027-01-03T00:00:00Z', plan: 'pro',
    ...(usageResets === undefined ? {} : { usageResets }),
  }
}

/** @param allowance - what the service reports. @returns a balance read that carries it. */
function ready(allowance: AccountAllowance): AccountDetails['balance'] {
  return { status: 'ready', value: [], bonusWallets: [], allowance }
}

/** @param allowance - what the service reports; absent while the balance loads. @returns the account stream's snapshot. */
function account(allowance?: AccountAllowance, view: AccountView = stored): AccountSnapshot {
  return { view, details: allowance === undefined ? {} : { balance: ready(allowance) }, avatar: undefined, failed: false }
}

/** Mount the card as the sidebar foot renders it, in a window of the height, with stand-ins for what its buttons do. */
function mount(snapshot: AccountSnapshot, { wide = true, language = 'en', closed = [], height = 900, card = null }: {
  wide?: boolean
  language?: keyof typeof branded
  closed?: readonly AccountPromotionId[]
  height?: number
  /** The card about the account's last checkout. */
  card?: CheckoutCard | null
} = {}) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const askUsageReset = vi.fn()
  const close = vi.fn()
  const { container } = render(<WasdenginePromotionCard {...({} as GlobalStandardProps)} wide={wide}
    useMediaQuery={query => height <= Number(/^\(max-height: (\d+)px\)$/u.exec(query)?.[1])}
    useAccount={selector => selector(snapshot)} useCheckoutCard={selector => selector(card)}
    useClosedPromotions={selector => selector(closed)}
    askUsageReset={askUsageReset} closePromotion={close} t={makeTranslate(branded[language])} />)
  return { container, askUsageReset, close }
}

/** The folder of the drawings. */
const ASSETS = resolve(dirname(fileURLToPath(import.meta.url)), '../src/client/assets')

/** @param svg - an SVG's source. @returns it without quotes and white space, which an inlined copy writes in its own way. */
function plain(svg: string): string {
  return svg.replaceAll(/["'\s]/gu, '')
}

/** @param container - where the card is mounted. @returns the source of the drawing that it shows, as {@link plain} writes it. */
function drawn(container: HTMLElement): string {
  return plain(decodeURIComponent(container.querySelector('img')?.getAttribute('src')?.replace('data:image/svg+xml,', '') ?? ''))
}

describe('WASD Engine promotion card at the sidebar foot', () => {
  it('shows what the reset was sent for and until which day it works, and asks to use one only from its button', () => {
    const { container, askUsageReset, close } = mount(account(pro(resets([christmas]))))
    const card = screen.getByRole('group', { name: 'Merry Christmas!' })
    expect([...card.querySelectorAll('span:not([class*="visuallyHidden"]), p')].map(text => text.textContent))
      .toEqual(['Merry Christmas!', 'Expires January 31', christmas.message])
    // The drawing says nothing that the words do not.
    expect(container.querySelector('img')?.getAttribute('alt')).toBe('')
    const use = within(card).getByRole('button', { name: 'Use reset', description: MONTH })
    expect(use.hasAttribute('aria-disabled')).toBe(false)
    expect(askUsageReset).not.toHaveBeenCalled()
    fireEvent.click(use)
    expect(askUsageReset).toHaveBeenCalledOnce()
    expect(close).not.toHaveBeenCalled()
  })

  it.each([
    'christmas', 'gift', 'party', 'heart',
  ] as const satisfies readonly AccountPromotionIcon[])('draws %s in the sidebar and in the rail', (icon) => {
    for (const wide of [true, false]) {
      const { container } = mount(account(pro(resets([{ ...christmas, icon }]))), { wide })
      expect(drawn(container)).toBe(plain(readFileSync(resolve(ASSETS, `wasdengine-promotion-${icon}.svg`), 'utf8')))
      expect(container.firstElementChild?.getAttribute('data-wasdengine-promotion')).toBe(icon)
      cleanup()
    }
  })

  it('writes the reason\'s words in their own direction', () => {
    // The final mark of a Hebrew or Arabic sentence belongs at its left end.
    mount(account(pro(resets([{ ...christmas, title: 'חג מולד שמח!', message: 'תודה ששיחקתם השנה!' }]))))
    const card = screen.getByRole('group', { name: 'חג מולד שמח!' })
    for (const text of ['חג מולד שמח!', 'תודה ששיחקתם השנה!']) expect(within(card).getByText(text).getAttribute('dir')).toBe('auto')
    expect(within(card).getByText('Expires January 31').hasAttribute('dir')).toBe(false)
  })

  it.each([
    ['with its last day', { expiresOn: '2027-01-31' }, ' · Expires January 31'], ['alone', {}, ''],
  ])('writes the headline in its own direction in the rail\'s tooltip too: %s', async (_case, until, rest) => {
    // A tooltip is plain text, so an isolate (U+2068 to U+2069) gives the headline its own direction there.
    mount(account(pro(resets([{ ...thanks, ...until, title: 'חג מולד שמח!' }]))), { wide: false })
    const use = screen.getByRole('button', { name: 'Use reset', description: `חג מולד שמח!${rest} · ${MONTH}` })
    fireEvent.focus(use)
    expect((await screen.findByRole('tooltip')).textContent).toBe(`\u2068חג מולד שמח!\u2069${rest}`)
  })

  // The app opens maximized. The screens of 1366x768, and of 1920x1080 at 150%, leave it 728 and 672px; that of 1920x1080
  // at 125%, the commonest, and that of a 13-inch MacBook Air leave it 816 and about 840px.
  it.each([
    [672, true], [728, true], [800, true], [801, false], [816, false], [840, false],
  ])('in a window %ipx tall, shows the sentences in its button\'s tooltip instead of the card: %s', async (height, short) => {
    mount(account(pro(resets([christmas]))), { height })
    // The words stay in the card for a screen reader, and its headline takes two lines at most.
    expect(screen.getByText(christmas.message!).className).toBe(short ? css.visuallyHidden : css.text)
    expect(screen.getByRole('group', { name: 'Merry Christmas!' }).getAttribute('data-short')).toBe(String(short))
    fireEvent.focus(screen.getByRole('button', { name: 'Use reset' }))
    expect((await screen.findByRole('tooltip')).textContent).toBe(short ? `\u2068${christmas.message!}\u2069\n${MONTH}` : MONTH)
    cleanup()
    mount(account(pro(resets([thanks]))), { height })
    fireEvent.focus(screen.getByRole('button', { name: 'Use reset' }))
    expect((await screen.findByRole('tooltip')).textContent).toBe(MONTH)
  })

  it.each([true, false])('waits while the card about the last checkout shows: wide %s', (wide) => {
    expect(mount(account(pro(resets([christmas]))), { wide, card: asking }).container.childElementCount).toBe(0)
  })

  it('leaves out the sentences and the last day of a reason that has none, and shows markup in the words as text', () => {
    mount(account(pro(resets([thanks]))))
    expect(screen.getByRole('group', { name: 'Thanks for playing' }).querySelector('p')).toBeNull()
    expect(screen.queryByText(/Expires/u)).toBeNull()
    cleanup()
    const { container } = mount(account(pro(resets([{ ...thanks, title: '<b>Hi</b>', message: '<img src=x>' }]))))
    expect(screen.getByRole('group', { name: '<b>Hi</b>' }).querySelector('p')?.textContent).toBe('<img src=x>')
    expect(container.querySelectorAll('img, b')).toHaveLength(1)
  })

  it.each([true, false])('says why there is nothing to reset yet instead of asking: wide %s', async (wide) => {
    const full = { ...pro(resets([christmas], { usable: false })), remainingPercent: 100, remainingShare: 1 }
    const { askUsageReset } = mount(account(full), { wide })
    const use = screen.getByRole('button', { name: 'Use reset' })
    expect(use.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(use)
    expect(askUsageReset).not.toHaveBeenCalled()
    expect((await screen.findByRole('tooltip')).textContent).toBe(FULL)
  })

  it('is its drawing in the rail, as the button that asks to use a reset, with the words in its tooltip', async () => {
    const { container, askUsageReset } = mount(account(pro(resets([christmas]))), { wide: false })
    expect(container.querySelector('[class*="undefined"], [class=""]')).toBeNull()
    expect(screen.queryByRole('group')).toBeNull()
    const use = screen.getByRole('button', {
      name: 'Use reset', description: `Merry Christmas! · Expires January 31 · ${christmas.message!} · ${MONTH}`,
    })
    expect(use.contains(container.querySelector('img'))).toBe(true)
    fireEvent.focus(use)
    expect((await screen.findByRole('tooltip')).textContent)
      .toBe(`\u2068Merry Christmas!\u2069 · Expires January 31\n\u2068${christmas.message!}\u2069`)
    fireEvent.click(use)
    expect(askUsageReset).toHaveBeenCalledOnce()
    // Only the sidebar's card has room to be closed.
    expect(screen.getAllByRole('button')).toEqual([use])
    cleanup()
    mount(account(pro(resets([thanks]))), { wide: false })
    expect(screen.getByRole('button', { name: 'Use reset', description: `Thanks for playing · ${MONTH}` })).toBeTruthy()
  })

  it('shows the newest reason, and the next one once the user closed its card', () => {
    const held = account(pro(resets([christmas, thanks], { held: 2 })))
    const { close } = mount(held)
    fireEvent.click(within(screen.getByRole('group', { name: 'Merry Christmas!' })).getByRole('button', { name: 'Close' }))
    expect(close).toHaveBeenCalledExactlyOnceWith('12')
    cleanup()
    mount(held, { closed: [christmas.id] })
    expect(screen.getByRole('group', { name: 'Thanks for playing' })).toBeTruthy()
    cleanup()
    expect(mount(held, { closed: [christmas.id, thanks.id] }).container.childElementCount).toBe(0)
  })

  it.each([true, false])('shows to nobody whose resets have no reason, who holds none, or who is signed out: wide %s', (wide) => {
    for (const snapshot of [
      account(pro({ held: 2, next: RESET, usable: true, expiresOn: '2027-01-31' })), account(pro()), account(),
      account(pro(resets([christmas])), { ...stored, status: 'signed-out' }),
      { ...account(), details: { balance: { status: 'failed' } } } satisfies AccountSnapshot,
    ]) {
      expect(mount(snapshot, { wide }).container.childElementCount).toBe(0)
      cleanup()
    }
  })

  it.each(Object.keys(branded))('has the card\'s own words in %s around the reason\'s, which stay as they were written', (id) => {
    const language = id as keyof typeof branded
    const own = WASDENGINE_USAGE_RESET_MESSAGES[language]!
    mount(account(pro(resets([christmas]))), { language })
    const card = screen.getByRole('group', { name: 'Merry Christmas!' })
    expect(within(card).getByText(christmas.message!)).toBeTruthy()
    expect(within(card).getByRole('button', { name: own.usageResetUse })).toBeTruthy()
    expect(within(card).getByRole('button', { name: branded[language].close })).toBeTruthy()
    const [before, after] = own.usageResetExpires.split('{date}')
    const expires = [...card.querySelectorAll('span')].map(text => text.textContent)
      .find(text => text.startsWith(before!) && text.endsWith(after!) && text.includes('31'))
    expect(expires, own.usageResetExpires).toBeDefined()
    expect(card.textContent).not.toMatch(/[{}$¥€]/u)
  })

  /** The closed cards as one window keeps them, for the account with an id or for one whose profile was not read. */
  function closedCards(id?: string) {
    const snapshot = (user?: string): AccountSnapshot => {
      const profile = { status: 'ready' as const, value: { id: user as AccountUserId, name: null, contact: null } }
      return { ...account(), details: user === undefined ? {} : { profile } }
    }
    const stream = createSnapshotStore<AccountSnapshot>(snapshot(id))
    const closed = createClosedPromotions(stream)
    const unfollow = closed.follow()
    onTestFinished(unfollow)
    return {
      ids: () => closed.ids.getSnapshot(), unfollow,
      close: (...ids: readonly string[]) => { for (const each of ids) closed.close(promotionId(each)) },
      signIn: (user?: string) => { stream.set(snapshot(user)) },
    }
  }

  it('remembers the closed cards on this computer, the last 50, and starts over from a value that is no list of them', () => {
    const window = closedCards('1')
    expect(window.ids()).toEqual([])
    window.close('12', '9', '12')
    expect(window.ids()).toEqual(['9', '12'])
    expect(closedCards('1').ids()).toEqual(['9', '12'])
    window.close(...Array.from({ length: CLOSED_PROMOTIONS_LIMIT }, (_, index) => String(100 + index)))
    expect(CLOSED_PROMOTIONS_LIMIT).toBe(50)
    expect([window.ids().length, window.ids()[0], window.ids().at(-1)]).toEqual([50, '100', '149'])
    for (const malformed of ['{"12":true}', '[12]', '["12"]', '[["1"]]', '[["1", 12]]', '"12"', 'null', '[']) {
      localStorage.setItem(CLOSED_PROMOTIONS_STORAGE_KEY, malformed)
      expect(closedCards('1').ids(), malformed).toEqual([])
    }
  })

  it('keeps the cards that every window closed, and closes them in the others too', () => {
    const [first, second] = [closedCards('1'), closedCards('1')]
    first.close('12')
    // The browser tells a page of what its other windows store; this one has not heard of it yet.
    second.close('9')
    expect(second.ids()).toEqual(['12', '9'])
    expect(first.ids()).toEqual(['12'])
    window.dispatchEvent(new StorageEvent('storage', { key: CLOSED_PROMOTIONS_STORAGE_KEY }))
    expect(first.ids()).toEqual(['12', '9'])
    first.unfollow()
    second.close('7')
    window.dispatchEvent(new StorageEvent('storage', { key: CLOSED_PROMOTIONS_STORAGE_KEY }))
    expect(first.ids()).toEqual(['12', '9'])
  })

  it('closes a card for the account that closed it alone, and shows none that anyone closed before it knows the account', () => {
    const window = closedCards()
    window.signIn('1')
    window.close('12')
    window.signIn('2')
    expect(window.ids()).toEqual([])
    window.close('9')
    // While the profile is not read, a closed card must not flash up.
    window.signIn()
    expect(window.ids()).toEqual(['12', '9'])
    window.signIn('1')
    expect(window.ids()).toEqual(['12'])
    // A card closed before the profile was read stays closed once it is.
    window.signIn()
    window.close('7')
    window.signIn('1')
    expect(window.ids()).toEqual(['12', '7'])
  })

  it('keeps a card closed in its window while the browser blocks the storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError') })
    const window = closedCards('1')
    window.close('12', '9')
    expect(window.ids()).toEqual(['12', '9'])
  })

  it('registers the card above the auto recharge card with its face, and withdraws it', () => {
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
    const stream: HostObservable<AccountSnapshot> = { getSnapshot: () => account(), subscribe: () => () => {} }
    const { ids, close } = createClosedPromotions(stream)
    const face: WasdenginePromotionCardInjected = {
      hooks: { account: stream, checkoutCard: { getSnapshot: () => null, subscribe: () => () => {} }, closedPromotions: ids },
      askUsageReset: () => {}, closePromotion: close,
    }
    const withdraw = wasdengineSidebarPromotionCard(ctx as never, face)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({
      name: 'sidebar.footer.action', id: PROMOTION_CARD_ID, order: PROMOTION_CARD_ORDER, locale: 'settings.account',
    })
    expect([PROMOTION_CARD_ID, PROMOTION_CARD_ORDER > 0, PROMOTION_CARD_ORDER < GAME_SERVERS_ROW_ORDER])
      .toEqual(['wasdengine-promotion', true, true])
    expect(registration!.component).toBe(WasdenginePromotionCard)
    expect((registration!.options.inject as () => unknown)()).toBe(face)
    withdraw()
    expect(registration!.disposed).toBe(true)
  })
})

const assembled = createClientTest({ roster: webApp }, { mount: true })

assembled('shows the card above the account\'s other entries, opens the reset\'s dialog, and hands the reset to the row once closed', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  const { getBalance, resetUsage } = c.mock.remote.account
  const { refreshesAt: _refreshesAt, ...left } = pro(resets([christmas], { expiresOn: '2027-01-31' }))
  getBalance.mockResolvedValue(ok({
    ...ready({
      ...left, plan: 'free', proOffer: { url: 'https://wasdengine.example/upgrade?plan=pro_offer', monthlyCents: 1000, kind: 'full-price' },
    }),
    gameServers: { plan: 'free', total: 1, unused: 1, servers: [{ size: 'Small', covered: 'granted', state: 'unused', count: 1 }] },
  }))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const card = await screen.findByRole('group', { name: 'Merry Christmas!' })
  const entry = card.closest('[data-slot-item]')
  expect(entry?.parentElement?.getAttribute('data-slot')).toBe('sidebar.footer.action')
  const servers = screen.getByRole('link', { name: /^Game servers: 1 unused/u }).closest('[data-slot-item]')
  const offer = screen.getByRole('link', { name: 'Upgrade to Pro' }).closest('[data-slot-item]')
  const usage = screen.getByRole('link', { name: 'AI usage left: 28% · Free credits don\'t refresh' }).closest<HTMLElement>('[data-slot-item]')!
  expect([...entry?.parentElement?.children ?? []].filter(item => item.childElementCount > 0)).toEqual([entry, servers, offer, usage])
  // The card offers the account's only reset, so the row does not.
  expect(within(usage).queryByRole('button', { name: 'Use reset' })).toBeNull()

  fireEvent.click(within(card).getByRole('button', { name: 'Use reset' }))
  const dialog = await screen.findByRole('dialog', { name: 'Use your reset?' })
  expect(within(dialog).getByText('Your reset expires on January 31.')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(resetUsage).not.toHaveBeenCalled()

  fireEvent.click(within(card).getByRole('button', { name: 'Close' }))
  await waitFor(() => { expect(screen.queryByRole('group', { name: 'Merry Christmas!' })).toBeNull() })
  expect(within(usage).getByText('1 usage reset')).toBeTruthy()
  expect(within(usage).getByText('Expires January 31')).toBeTruthy()
  expect(JSON.parse(localStorage.getItem(CLOSED_PROMOTIONS_STORAGE_KEY)!)).toEqual([[expect.any(String), '12']])
  // Another window of this computer closes the next card, which this one then takes down too.
  const closed: unknown[] = JSON.parse(localStorage.getItem(CLOSED_PROMOTIONS_STORAGE_KEY)!) as unknown[]
  getBalance.mockResolvedValue(ok(ready(pro(resets([thanks, christmas])))))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  expect(await screen.findByRole('group', { name: 'Thanks for playing' })).toBeTruthy()
  localStorage.setItem(CLOSED_PROMOTIONS_STORAGE_KEY, JSON.stringify([...closed, ['', '9']]))
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: CLOSED_PROMOTIONS_STORAGE_KEY })) })
  await waitFor(() => { expect(screen.queryByRole('group', { name: 'Thanks for playing' })).toBeNull() })
  fireEvent.click(within(usage).getByRole('button', { name: 'Use reset' }))
  expect(await screen.findByRole('dialog', { name: 'Use your reset?' })).toBeTruthy()
}, 60_000)
