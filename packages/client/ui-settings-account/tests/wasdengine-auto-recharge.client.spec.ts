// @vitest-environment jsdom
/**
 * WASD Engine's auto recharge switch and the Save of its terms in the shipped client composition (fork-owned drift spec;
 * `wasdengine/FORK.md` lists the fork changes): each account operation calls its method of the account Remote with the
 * client identity and every argument that the method has, then reads the balance again before it settles, so Settings ›
 * Account shows the new state, also when the call failed, since the service may have made the change and only its answer
 * been lost. A refused call throws, and an absent account answers null.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { createClientTest, type TestClient, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import type { AccountDetails, AccountRechargeTerms, AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSectionInjected } from '../src/client/AccountSection.tsx'

const it = createClientTest({ roster: webApp })
const stored: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' },
}
const TERMS: AccountRechargeTerms = { belowCents: 300, chargeCents: 2500, limitCents: 5000 }
/** The client identity, in what an operation sends. */
const IDENTITY: unknown = expect.objectContaining({ version: '0.0.0-test' })
/**
 * What each operation sends. The Remote client counts the arguments, an optional one too, which this double does not, so
 * turning auto recharge off without terms says that there are none.
 */
const CALLS = [
  ['setAutoRecharge', (actions: AccountSectionInjected) => actions.setAutoRecharge!(true, TERMS), [true, IDENTITY, TERMS]],
  ['setAutoRecharge', (actions: AccountSectionInjected) => actions.setAutoRecharge!(false), [false, IDENTITY, undefined]],
  ['saveRechargeTerms', (actions: AccountSectionInjected) => actions.saveRechargeTerms!(TERMS), [TERMS, IDENTITY]],
] as const
/** @param enabled - whether auto recharge is on. @returns a ready balance whose allowance carries the switch. */
function balance(enabled: boolean): AccountDetails['balance'] {
  return {
    status: 'ready', value: [], bonusWallets: [],
    allowance: { remainingPercent: 0, remainingShare: 0, refreshesAt: '2026-12-01T00:00:00Z', autoRecharge: { enabled } },
  }
}
function operations(c: TestClient): AccountSectionInjected {
  const injected: object = c.ctx.slots.entries('settings.launcher')[0]!.inject!()
  return injected as AccountSectionInjected
}
beforeEach(() => { vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test') })
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

it('changes auto recharge through the account Remote, and reads the balance again whatever became of it', async ({ start }) => {
  const c = await start()
  const actions = operations(c)
  const shown = () => actions.hooks.account.getSnapshot().details?.balance
  c.mock.remote.account.getBalance.mockResolvedValue(ok(balance(false)))
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  await vi.waitFor(() => { expect(shown()).toEqual(balance(false)) })
  for (const [name, call, sent] of CALLS) {
    const remote = c.mock.remote.account[name]
    remote.mockClear()
    c.mock.remote.account.getBalance.mockResolvedValue(ok(balance(true)))
    remote.mockResolvedValueOnce(ok({ enabled: true }))
    await expect(call(actions), name).resolves.toEqual({ enabled: true })
    expect(remote.mock.calls, name).toEqual([sent])
    expect(shown(), name).toEqual(balance(true))
    // Only the answer was lost: the balance tells what became of it by the time the call fails.
    c.mock.remote.account.getBalance.mockResolvedValue(ok(balance(false)))
    remote.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
    await expect(call(actions), name).rejects.toThrow('account auto recharge failed')
    expect(shown(), name).toEqual(balance(false))
    remote.mockResolvedValueOnce(ok(null))
    await expect(call(actions), name).resolves.toBeNull()
  }
}, 60_000)
