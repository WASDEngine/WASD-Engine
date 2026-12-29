// @vitest-environment jsdom
/**
 * WASD Engine's kept referral link (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): other plugins
 * read the signed-in account's referral link, with how many friends joined through it and are on the way, as the
 * account's last balance read reported it. The link stays while the next read loads or after it failed, and is there at
 * once at the next start; a sign-out and a read without a link forget it.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { AccountDetails, AccountReferral, AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { createKeptReferral, REFERRAL_STORAGE_KEY } from '../src/client/wasdengine-referral.ts'

beforeEach(() => { localStorage.removeItem(REFERRAL_STORAGE_KEY) })
afterEach(() => {
  localStorage.removeItem(REFERRAL_STORAGE_KEY)
  vi.unstubAllEnvs()
})

const LINK: AccountReferral = { url: 'http://localhost:8081/?ref=ab12cd34', joined: 2, onTheWay: 3 }

function view(status: AccountView['status'] = 'credential-stored'): AccountView {
  return { status, attempt: null, links: { usageUrl: 'http://localhost:8081/usage', topUpUrl: 'http://localhost:8081/top_up' } }
}

function balance(referral?: AccountReferral): NonNullable<AccountDetails['balance']> {
  return { status: 'ready', value: [], bonusWallets: [], ...(referral === undefined ? {} : { referral }) }
}

function snapshot(fields: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return { view: view(), details: undefined, avatar: undefined, failed: false, ...fields }
}

const ready = (referral?: AccountReferral): AccountSnapshot => snapshot({ details: { balance: balance(referral) } })

/** The app before the account's state arrived, as at every start. */
const STARTING = snapshot({ view: undefined })

function followed(first: AccountSnapshot = STARTING) {
  const account = createSnapshotStore<AccountSnapshot>(first)
  const { link, follow } = createKeptReferral(account)
  return { account, link, unfollow: follow() }
}

it('has the link of the last balance read while the next one loads or after it failed', () => {
  const { account, link } = followed()
  expect(link.getSnapshot()).toBeNull()
  account.set(ready(LINK))
  expect(link.getSnapshot()).toEqual(LINK)
  const told = vi.fn()
  link.subscribe(told)
  account.set(snapshot())
  account.set(snapshot({ details: { balance: { status: 'failed' } } }))
  account.set(STARTING)
  account.set(ready({ ...LINK }))
  expect(link.getSnapshot()).toEqual(LINK)
  expect(told).not.toHaveBeenCalled()
  // A friend on the way joined.
  account.set(ready({ ...LINK, joined: 3, onTheWay: 2 }))
  expect(link.getSnapshot()).toEqual({ ...LINK, joined: 3, onTheWay: 2 })
  expect(told).toHaveBeenCalledTimes(1)
})

it.each([
  ['a sign-out', snapshot({ view: view('signed-out') })],
  ['a balance read without a link', ready()],
])('forgets the link with %s, for the next start too', (_name, next) => {
  const { account, link } = followed(ready(LINK))
  expect(link.getSnapshot()).toEqual(LINK)
  account.set(next)
  expect(link.getSnapshot()).toBeNull()
  expect(followed().link.getSnapshot()).toBeNull()
})

it('has the last link at once at the next start', () => {
  followed(ready(LINK)).unfollow()
  const { account, link } = followed()
  expect(link.getSnapshot()).toEqual(LINK)
  account.set(ready({ ...LINK, joined: 4 }))
  expect(link.getSnapshot()).toEqual({ ...LINK, joined: 4 })
})

it.each([
  '"text"', '{}', '[2]', '{"url":5,"joined":1}', '{"url":"http://localhost:8081/?ref=ab12cd34"}',
  '{"url":"http://localhost:8081/?ref=ab12cd34","joined":1,"onTheWay":"2"}', 'no JSON',
])('has no link while the browser storage holds %s', (stored) => {
  localStorage.setItem(REFERRAL_STORAGE_KEY, stored)
  expect(followed().link.getSnapshot()).toBeNull()
})

it('stops following the account with its disposer', () => {
  const { account, link, unfollow } = followed()
  unfollow()
  account.set(ready(LINK))
  expect(link.getSnapshot()).toBeNull()
})

const composition = createClientTest({ roster: webApp })

composition('gives other plugins the link in the shipped composition', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  const c = await start()
  c.mock.remote.account.getBalance.mockResolvedValue(ok(balance(LINK)))
  const { referral } = c.ctx.accountUi
  expect(referral.getSnapshot()).toBeNull()
  c.mock.streams.push('account/watch', { type: 'snapshot', state: view() })
  await vi.waitFor(() => { expect(referral.getSnapshot()).toEqual(LINK) })
  c.mock.streams.push('account/watch', { type: 'credentials-changed', state: view('signed-out') })
  await vi.waitFor(() => { expect(referral.getSnapshot()).toBeNull() })
}, 60_000)
