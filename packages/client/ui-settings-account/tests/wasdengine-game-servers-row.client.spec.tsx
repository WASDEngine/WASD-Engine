// @vitest-environment jsdom
/**
 * WASD Engine's game servers row at the sidebar foot (fork-owned drift spec; `wasdengine/FORK.md` lists the fork
 * changes): while a balance read reports servers of the signed-in account, the row shows how many of them no game uses
 * and which, or, while a game uses each, how many there are, and links the website's servers page in a new browsing
 * context; the rail shows its picture alone. Hovering either opens a card that says what a game server is for, lists the
 * servers with their states, and says how to use an unused one; the link's name and description say it without a
 * pointer. Without a server, signed out, loading, or after a failed read, it renders nothing. In the shipped Web client
 * the row shows above the AI usage row.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { GlobalStandardProps, HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountDetails, AccountGameServer, AccountGameServers, AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import { WasdengineGameServersRow } from '../src/client/wasdengine-game-servers-row.tsx'
import css from '../src/client/wasdengine-game-servers-row.module.css'
import {
  GAME_SERVERS_ROW_ID, GAME_SERVERS_ROW_ORDER, RECHARGE_CARD_ORDER, wasdengineSidebarGameServers,
} from '../src/client/wasdengine-sidebar-usage.ts'

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
const stored: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' },
}
const included: AccountGameServer = { size: 'Small', covered: 'included', state: 'unused', count: 1 }
const lantern: AccountGameServer = {
  size: 'Medium', covered: 'paid', state: 'running', count: 1, name: 'Lantern Keep server', game: 'Lantern Keep',
}

/** @param servers - the servers. @param unused - how many no game uses. @param total - how many there are. @returns a Pro account's. */
const pro = (servers: readonly AccountGameServer[], unused = 1, total = servers.length): AccountGameServers =>
  ({ plan: 'pro', total, unused, servers })
const ready = (gameServers?: AccountGameServers): AccountDetails['balance'] =>
  ({ status: 'ready', value: [], bonusWallets: [], ...(gameServers === undefined ? {} : { gameServers }) })

function mount(
  balance: AccountDetails['balance'] | undefined,
  { wide = true, language = 'en', view = stored }: { wide?: boolean; language?: keyof typeof branded; view?: AccountView } = {},
) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const snapshot: AccountSnapshot = { view, details: balance === undefined ? {} : { balance }, avatar: undefined, failed: false }
  const globals = {} as GlobalStandardProps
  return render(<WasdengineGameServersRow {...globals} wide={wide} useAccount={selector => selector(snapshot)}
    t={makeTranslate(branded[language])} />).container
}

/** Rest the pointer on the row until its card opens. @returns the card's lines, and its servers. */
function hover(link: HTMLElement) {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(any-hover: hover)' }))
  fireEvent.pointerEnter(link.parentElement!, { pointerType: 'mouse' })
  act(() => { vi.advanceTimersByTime(500) })
  const card = document.querySelector<HTMLElement>(`.${css.card}`)!
  return {
    lines: [...card.children].filter(part => part.tagName === 'SPAN').map(part => part.textContent),
    servers: within(card).getAllByRole('listitem').map(row => [...row.children].map(part => part.textContent)),
  }
}

describe('WASD Engine game servers row at the sidebar foot', () => {
  it('shows the unused server of the plan and links the servers page', () => {
    const container = mount(ready(pro([included, lantern])))
    const link = screen.getByRole('link', { name: 'Game servers: 1 unused · Small · Included with Pro' })
    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')])
      .toEqual(['https://wasdengine.example/account/servers', '_blank', 'noopener noreferrer'])
    expect(link.getAttribute('data-collapsed')).toBe('false')
    expect(link.getAttribute('aria-description')).toBe(`${branded.en.gameServersAbout} ${branded.en.gameServersUse}`)
    expect(container.querySelector(`.${css.label}`)?.textContent).toBe('Game servers')
    expect(container.querySelector(`.${css.value}`)?.textContent).toBe('1 unused')
    expect(container.querySelector(`.${css.summary}`)?.textContent).toBe('Small · Included with Pro')
    expect(container.querySelector(`.${css.visual}`)?.getAttribute('aria-hidden')).toBe('true')
    expect(document.querySelector(`.${css.card}`)).toBeNull()
  })

  it('says on hover what a game server is for, which servers the account has, and how to use the unused one', () => {
    mount(ready(pro([included, lantern])))
    const card = hover(screen.getByRole('link'))
    expect(card.lines).toEqual(['Game servers', branded.en.gameServersAbout, branded.en.gameServersUse])
    expect(card.lines[1]).toMatch(/^For perpetually online games, such as shared survival worlds\./u)
    expect(card.servers).toEqual([
      ['Small server', 'Unused · Included with Pro'],
      ['Lantern Keep server', 'Running · Medium · Billed monthly'],
    ])
  })

  it('shows the picture alone in the rail, with the same name and card', () => {
    mount(ready(pro([included])), { wide: false })
    const link = screen.getByRole('link', { name: 'Game servers: 1 unused · Small · Included with Pro' })
    expect(link.getAttribute('data-collapsed')).toBe('true')
    expect(link.textContent).toBe('')
    expect(hover(link).servers).toEqual([['Small server', 'Unused · Included with Pro']])
  })

  it('names every unused server, and, while a game uses each, the servers or the one server\'s state', () => {
    const bought: AccountGameServer = { size: 'Large', covered: 'granted', state: 'unused', count: 2 }
    mount(ready(pro([included, bought, lantern], 3, 4)))
    expect(screen.getByRole('link', { name: 'Game servers: 3 unused · Small server · 2 Large servers' })).toBeTruthy()
    cleanup()
    mount(ready(pro([lantern], 0)))
    const alone = screen.getByRole('link', { name: 'Game servers: 1 · Lantern Keep server · Running' })
    expect(alone.getAttribute('aria-description')).toBe(branded.en.gameServersAbout)
    expect(hover(alone).lines).toEqual(['Game servers', branded.en.gameServersAbout])
    cleanup()
    vi.useRealTimers()
    mount(ready(pro([lantern, { ...lantern, name: 'Europe' }], 0)))
    expect(screen.getByRole('link', { name: 'Game servers: 2 · Lantern Keep server · Europe' })).toBeTruthy()
  })

  it('lists five servers in the card and counts the others', () => {
    const servers = Array.from({ length: 7 }, (_, index) => ({ ...lantern, name: `Server ${String(index + 1)}` }))
    mount(ready(pro([included, ...servers], 1, 30)))
    const card = hover(screen.getByRole('link'))
    expect(card.servers).toHaveLength(5)
    expect(card.lines).toContain('And 25 more')
  })

  it('formats the count in the page language', () => {
    mount(ready(pro([included])), { language: 'de' })
    expect(screen.getByRole('link', { name: 'Spielserver: 1 ungenutzt · Small · In Pro enthalten' })).toBeTruthy()
    cleanup()
    mount(ready(pro([{ ...included, covered: 'paid', count: 2 }], 2, 2)), { language: 'fr' })
    expect(screen.getByRole('link', { name: 'Serveurs de jeu : 2 non utilisés · 2 serveurs Small · Facturé chaque mois' })).toBeTruthy()
    cleanup()
    mount(ready(pro([included])), { language: 'zh' })
    expect(screen.getByRole('link', { name: '游戏服务器：1 台未使用 · Small · Pro 套餐已包含' })).toBeTruthy()
  })

  it('renders nothing while signed out, while the balance loads, after a failed read, or without a server', () => {
    const signedOut: AccountView = { ...stored, status: 'signed-out' }
    for (const [balance, view] of [
      [ready(pro([included])), signedOut], [undefined, stored], [{ status: 'failed' }, stored], [ready(), stored],
    ] as const) {
      expect(mount(balance, { view }).childElementCount).toBe(0)
      cleanup()
    }
  })

  it('registers the row above the entries about the AI usage with the account stream, and withdraws it', () => {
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
    const account: HostObservable<AccountSnapshot> = {
      getSnapshot: () => ({ view: undefined, details: undefined, avatar: undefined, failed: false }),
      subscribe: () => () => {},
    }
    const withdraw = wasdengineSidebarGameServers(ctx as never, account)
    expect(registrations).toHaveLength(1)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({
      name: 'sidebar.footer.action', id: GAME_SERVERS_ROW_ID, order: GAME_SERVERS_ROW_ORDER, locale: 'settings.account',
    })
    expect(GAME_SERVERS_ROW_ORDER).toBeLessThan(RECHARGE_CARD_ORDER)
    expect(registration!.component).toBe(WasdengineGameServersRow)
    expect((registration!.options.inject as () => unknown)()).toEqual({ hooks: { account } })
    withdraw()
    expect(registration!.disposed).toBe(true)
  })
})

const assembled = createClientTest({ roster: webApp }, { mount: true })

assembled('shows the unused server in the sidebar foot above the AI usage row', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  const balance: AccountDetails['balance'] = {
    status: 'ready', value: [], bonusWallets: [], gameServers: pro([included]),
    allowance: { remainingPercent: 38, remainingShare: 0.38, refreshesAt: '2026-12-01T00:00:00Z', plan: 'pro' },
  }
  c.mock.remote.account.getBalance.mockResolvedValue(ok(balance))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const row = await screen.findByRole('link', { name: 'Game servers: 1 unused · Small · Included with Pro' })
  expect(row.getAttribute('href')).toBe('https://wasdengine.example/account/servers')
  const entry = row.closest('[data-slot-item]')
  expect(entry?.parentElement?.getAttribute('data-slot')).toBe('sidebar.footer.action')
  const usage = screen.getByRole('link', { name: 'AI usage left: 38% · Refreshes December 1' }).closest('[data-slot-item]')
  expect([...entry?.parentElement?.children ?? []].filter(item => item.childElementCount > 0)).toEqual([entry, usage])
}, 60_000)
