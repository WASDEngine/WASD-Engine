// @vitest-environment jsdom
/**
 * WASD Engine's game servers in Settings › Account (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes):
 * while a balance read reports servers of the signed-in account, rows of the balance card say what a game server is for,
 * list each one with what covers it and its state, the plan's unused one among those the account pays for, say how to
 * use an unused one, and link the website's servers page. Without a server, or before an account is signed in, the card
 * has no such rows. Every language has the messages and a word for each state, and none names an amount.
 */
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { AccountDetails, AccountGameServer, AccountGameServers, AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { AccountSection, type AccountSectionInjected, type AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_GAME_SERVERS_MESSAGES } from '../src/client/locales/wasdengine-game-servers.ts'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import {
  keyedServers, serverDetail, serversPageUrl, serverState, serverTitle, WasdengineGameServers,
} from '../src/client/wasdengine-game-servers.tsx'

afterEach(() => { cleanup(); document.documentElement.lang = '' })

const dictionaries = { en, zh, ja, es, fr, de, ru, pt }
const branded = brandAccountDictionaries(dictionaries)
const theme: ThemeSnapshot = {
  preference: 'light', fontSizes: { text: 14, code: 11, terminal: 13 }, fontFamilies: { text: '', code: '', terminal: '' },
  active: { id: 'light', colorScheme: 'light', tokens: {} }, themes: [], revision: 0,
}
const signedIn: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'http://localhost:8081/usage', topUpUrl: 'http://localhost:8081/top_up' },
}
const included: AccountGameServer = { size: 'Small', covered: 'included', state: 'unused', count: 1 }
const lantern: AccountGameServer = {
  size: 'Medium', covered: 'paid', state: 'running', count: 1, name: 'Lantern Keep server', game: 'Lantern Keep',
}
const pro = (servers: readonly AccountGameServer[], total = servers.length): AccountGameServers => ({
  plan: 'pro', total, unused: servers.filter(server => server.state === 'unused').length, servers,
})

function mount(gameServers: AccountGameServers | undefined, language: keyof typeof branded = 'en', view: AccountView = signedIn) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const balance: AccountDetails['balance'] = {
    status: 'ready', value: [], bonusWallets: [], ...(gameServers === undefined ? {} : { gameServers }),
  }
  const snapshot: AccountSnapshot = { view, details: { balance }, avatar: undefined, failed: false }
  const operations: AccountSectionInjected = {
    hooks: { account: { getSnapshot: () => snapshot, subscribe: () => () => {} } },
    hasRunningAccountTasks: vi.fn(async () => false),
    contactUs: vi.fn(), showLogin: vi.fn(), setOnboarding: vi.fn(),
    refreshAccount: vi.fn(() => Promise.resolve()), avatarFailed: vi.fn(),
    start: vi.fn(() => Promise.resolve()), cancel: vi.fn(() => Promise.resolve()), signOut: vi.fn(() => Promise.resolve()),
  }
  const globals = {} as GlobalStandardProps
  return render(<AccountSection {...globals} {...operations}
    useAccount={selector => selector(snapshot)} useTheme={selector => selector(theme)}
    close={() => {}} t={makeTranslate(branded[language])} />).container
}
const rows = () => screen.getAllByRole('listitem').map(row => [...row.children].map(part =>
  part.childElementCount === 0 ? part.textContent : [...part.children].map(line => line.textContent)))

describe('WASD Engine game servers in Settings › Account', () => {
  it('lists the plan\'s unused server beside a bought one, says what they are for, and links the servers page', () => {
    const container = mount(pro([included, lantern]))
    expect(screen.getByText('Game servers')).toBeTruthy()
    expect(screen.getByText(branded.en.gameServersAbout).textContent).toContain('perpetually online games')
    expect(screen.getByText(branded.en.gameServersUse).textContent).toContain('ask the agent')
    expect(rows()).toEqual([
      [['Small server', 'Included with Pro'], 'Unused'],
      [['Lantern Keep server', 'Medium · Billed monthly'], 'Running'],
    ])
    const tags = screen.getAllByRole('listitem').map(row => within(row).getByText(/^(?:Unused|Running)$/u).getAttribute('data-tone'))
    expect(tags).toEqual(['info', 'success'])
    const manage = screen.getByRole('link', { name: 'Manage: Game servers' })
    expect([manage.getAttribute('href'), manage.getAttribute('target'), manage.getAttribute('rel')])
      .toEqual(['http://localhost:8081/account/servers', '_blank', 'noopener noreferrer'])
    expect(container.textContent).not.toMatch(/[$¥]/u)
  })

  it('says how to use an unused server only while there is one, and how many servers the list leaves out', () => {
    mount(pro([lantern], 21))
    expect(screen.queryByText(branded.en.gameServersUse)).toBeNull()
    expect(screen.getByText('And 20 more')).toBeTruthy()
    cleanup()
    mount(pro([{ ...included, count: 3 }], 3))
    expect(rows()).toEqual([[['3 Small servers', 'Included with Pro'], 'Unused']])
    expect(screen.queryByText(/^And /u)).toBeNull()
  })

  it('lists a server that no game uses and that is not ready for one with its state, and never says how to use it', () => {
    mount(pro([
      { size: 'Medium', state: 'suspended', count: 1 },
      { size: 'Small', covered: 'paid', state: 'awaiting_confirmation', count: 1 },
      lantern,
    ]))
    expect(rows()).toEqual([
      [['Medium server', ''], 'Suspended'],
      [['Small server', 'Billed monthly'], 'Waiting for your confirmation'],
      [['Lantern Keep server', 'Medium · Billed monthly'], 'Running'],
    ])
    expect(screen.queryByText(branded.en.gameServersUse)).toBeNull()
  })

  it('keeps the row of a server while others come, go, and change, also of two that read alike', () => {
    const list = (servers: readonly AccountGameServer[]) => (
      <WasdengineGameServers gameServers={pro(servers)} usageUrl={signedIn.links.usageUrl} t={makeTranslate(branded.en)} />
    )
    const { rerender } = render(list([lantern, lantern]))
    const [first, second] = screen.getAllByRole('listitem')
    rerender(list([included, { ...lantern, state: 'sleeping' }, lantern]))
    const [, third, fourth] = screen.getAllByRole('listitem')
    expect([third === first, fourth === second]).toEqual([true, true])
    expect(within(first!).getByText('Asleep')).toBeTruthy()
    const keys = keyedServers([included, lantern, lantern]).map(({ key }) => key)
    expect(new Set(keys).size).toBe(3)
    expect(keyedServers([lantern, included]).map(({ key }) => key)).toEqual([keys[1], keys[0]])
  })

  it('has no game servers rows without a server or before an account is signed in', () => {
    mount(undefined)
    expect(screen.queryByText('Game servers')).toBeNull()
    cleanup()
    const attempt = { id: 'attempt-1', phase: 'waiting-browser' } as AccountView['attempt']
    mount(pro([included]), 'en', { ...signedIn, status: 'signed-out', attempt })
    expect(screen.queryByText('Game servers')).toBeNull()
  })

  it('names a server\'s game unless its name has it, and what covers it', () => {
    const t = makeTranslate(branded.en)
    expect(serverDetail(lantern, 'pro', t)).toBe('Medium · Billed monthly')
    expect(serverDetail({ ...lantern, name: 'Europe', covered: 'granted' }, 'pro', t)).toBe('Medium · Lantern Keep · Free')
    expect(serverDetail({ ...lantern, covered: 'included' }, 'max', t)).toBe('Medium · Included with Max')
    expect(serverDetail({ size: 'Medium', state: 'suspended', count: 1, name: 'Europe' }, 'free', t)).toBe('Medium')
    expect(serverDetail({ size: 'Large', state: 'unused', count: 1 }, 'ultra', t)).toBe('')
  })

  it('finds the servers page on the usage link\'s origin', () => {
    expect(serversPageUrl('https://app.wasdengine.com/usage')).toBe('https://app.wasdengine.com/account/servers')
    expect(serversPageUrl('http://127.0.0.1:8000/usage?x=1')).toBe('http://127.0.0.1:8000/account/servers')
  })

  it.each(Object.keys(dictionaries))('has the messages and a word for each state in %s', (id) => {
    const messages = branded[id as keyof typeof branded]
    const t = makeTranslate(messages)
    document.documentElement.lang = id
    const own = WASDENGINE_GAME_SERVERS_MESSAGES[id]!
    expect(Object.keys(own)).toEqual(Object.keys(WASDENGINE_GAME_SERVERS_MESSAGES.en))
    for (const [key, message] of Object.entries(own)) {
      const placeholders = (text: string) => (text.match(/\{\w+\}/gu) ?? []).sort()
      expect(placeholders(message), key).toEqual(placeholders(WASDENGINE_GAME_SERVERS_MESSAGES.en[key as keyof typeof own]))
      expect(message, key).not.toMatch(/[$¥€]/u)
    }
    const words = [
      'unused', 'awaiting_confirmation', 'waiting_for_build', 'waiting_for_capacity', 'starting', 'running', 'sleeping', 'stopped',
      'stopped_bandwidth', 'suspended', 'crashed',
    ].map(state => serverState({ ...lantern, state }, t))
    expect(new Set(words).size).toBe(words.length)
    // A state that the service adds later reads as in use, never as unused.
    expect(serverState({ ...lantern, state: 'migrating' }, t)).toBe(messages.gameServerStateOther)
    expect(words).not.toContain(messages.gameServerStateOther)
    expect(`${serverTitle(included, t)} ${serverTitle({ ...included, count: 2 }, t)} ${serverDetail(included, 'pro', t)}`)
      .not.toMatch(/[{}]/u)
  })
})
