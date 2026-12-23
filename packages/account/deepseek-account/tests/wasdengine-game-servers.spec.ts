/**
 * WASD Engine's game servers of an account (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): the
 * balance read projects the `game_servers` that the WASD Engine account service reports beside the wallets, the unused
 * server that the plan includes and those the account pays for alike, each with what covers it, its state, and, once a
 * game uses it, its name and its game. An account without a server has no report, and a malformed report, server, or
 * member is dropped without failing the wallet read.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { readAccountDetail } from '../src/details.ts'
import { requestAccount } from '../src/protocol.ts'

vi.mock('../src/protocol.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/protocol.ts')>(),
  requestAccount: vi.fn(),
}))

afterEach(() => { vi.mocked(requestAccount).mockReset() })

const wallets = [{ currency: 'USD', balance: '2.00' }]
const readServers = async (reported: unknown) => {
  vi.mocked(requestAccount).mockResolvedValue({ normal_wallets: wallets, bonus_wallets: [], game_servers: reported })
  const balance = await readAccountDetail('balance', 'https://platform.example', 'token', new AbortController().signal, {})
  // The wallets come through whatever the report holds.
  expect(balance).toMatchObject({ status: 'ready', value: wallets })
  return balance.status === 'ready' && 'gameServers' in balance ? balance.gameServers : undefined
}
const unused = { size: 'small', size_name: 'Small', covered: 'included', state: 'unused', count: 1, name: null, game: null }
const lantern = {
  size: 'medium', size_name: 'Medium', covered: 'paid', state: 'running', count: 1, name: 'Lantern Keep server', game: 'Lantern Keep',
}

it('projects the unused server of the plan and the one a game uses', async () => {
  await expect(readServers({ plan: 'pro', total: 2, unused: 1, servers: [unused, lantern] })).resolves.toEqual({
    plan: 'pro', total: 2, unused: 1,
    servers: [
      { size: 'Small', covered: 'included', state: 'unused', count: 1 },
      { size: 'Medium', covered: 'paid', state: 'running', count: 1, name: 'Lantern Keep server', game: 'Lantern Keep' },
    ],
  })
})

it('projects a server that nothing covers, several unused ones alike, and a state it does not know', async () => {
  const suspended = { ...lantern, covered: null, state: 'suspended' }
  const granted = { ...unused, covered: 'granted', count: 3 }
  await expect(readServers({ plan: 'free', total: 5, unused: 3, servers: [granted, suspended, { ...lantern, state: 'migrating' }] }))
    .resolves.toMatchObject({
      servers: [
        { covered: 'granted', count: 3 }, { state: 'suspended', name: 'Lantern Keep server' }, { covered: 'paid', state: 'migrating' },
      ],
    })
  const servers = await readServers({ plan: 'free', total: 1, unused: 0, servers: [suspended] })
  expect(servers?.servers[0]).not.toHaveProperty('covered')
})

it('reports no servers for an account without any, and for a service that sends none', async () => {
  await expect(readServers(undefined)).resolves.toBeUndefined()
  await expect(readServers({ plan: 'free', total: 0, unused: 0, servers: [] })).resolves.toBeUndefined()
})

it.each([
  ['a plan it does not know', { plan: 'team', total: 1, unused: 1, servers: [unused] }],
  ['a fractional count', { plan: 'pro', total: 1.5, unused: 1, servers: [unused] }],
  ['no list', { plan: 'pro', total: 1, unused: 1 }],
  ['null', null],
  ['text', 'one server'],
])('drops a report with %s and keeps the wallets', async (_case, reported) => {
  await expect(readServers(reported)).resolves.toBeUndefined()
})

it('drops a malformed server and a malformed member, and keeps the others', async () => {
  const reported = {
    plan: 'pro', total: 4, unused: 1,
    servers: [unused, { ...lantern, state: '' }, { ...lantern, count: 0 }, 'a server', { ...lantern, covered: 'gift', game: 7 }],
  }
  await expect(readServers(reported)).resolves.toEqual({
    plan: 'pro', total: 4, unused: 1,
    servers: [
      { size: 'Small', covered: 'included', state: 'unused', count: 1 },
      { size: 'Medium', state: 'running', count: 1, name: 'Lantern Keep server' },
    ],
  })
  await expect(readServers({ ...reported, servers: ['a server'] })).resolves.toBeUndefined()
})
