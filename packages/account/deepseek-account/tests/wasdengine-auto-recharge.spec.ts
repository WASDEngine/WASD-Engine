/**
 * WASD Engine's changes of the account over the real Host HTTP path (fork-owned drift spec; `wasdengine/FORK.md` lists
 * the fork changes): the account service exports the auto recharge switch, saving when that charges the card, how much,
 * and the most in a month, a one-time purchase of AI usage, the use of a usage reset, the answers to the questions what
 * stopped the account at a checkout and why it cancelled its plan, taking a cancelled plan up again, and the choice about
 * the Asset Library, whose replies `wasdengine-asset-library.spec.ts` covers, on the `account` Remote, posts
 * `{ enabled }`, the terms alone, so that saving them never turns auto recharge on, the press of a purchase with the price
 * and the terms that the user was told, the `{ reset }` to use, the `{ visit, answer }` or `{ cancellation, answer }` with
 * the user's own words, if any, or what the user was told of the cancelled plan, with the stored grant and the call's
 * client identity, returns the validated outcome, and treats a rejected grant as every account call does.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import type {
  AccountCancellationId, AccountCancelledPlan, AccountCheckoutVisitId, AccountClientMetadata, AccountCreditsPurchase,
  AccountPurchaseId, AccountRechargeTerms, AccountUsageResetId,
} from '@deepseek-ai/dsh-deepseek-account'
import { DeepSeekAccount } from '../src/index.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!() })

const client: AccountClientMetadata = { version: '1.2.3', locale: 'en-US', timezoneOffsetSeconds: 28_800 }
const RESET = '0b3ed0a4-6f0f-4c64-9a53-3f3f0d6b7c11' as AccountUsageResetId
const VISIT = '5a0f7f0e-1f55-4c39-8a55-6a1b8a4f7d20' as AccountCheckoutVisitId
const CANCELLATION = '9c1d2b9a-4f3e-4f6a-8d0a-2f4bb7f0a611' as AccountCancellationId
const TERMS: AccountRechargeTerms = { belowCents: 300, chargeCents: 2500, limitCents: 5000 }
const PURCHASE: AccountCreditsPurchase = { press: '3d5b7c9e-2a41-4f6b-8c0d-9e1f2a3b4c5d' as AccountPurchaseId, cents: 1000 }
const ENDED: AccountCancelledPlan = { plan: 'pro', ended: true, monthlyCents: 1000, endsAt: '2026-12-14T18:00:00+00:00' }

/** Each change, with the path it posts to and the call that makes it. */
const CHANGES = [
  ['setAutoRecharge', '/api/v0/users/set_auto_recharge', (account: DeepSeekAccount) => account.setAutoRecharge(true, client)],
  ['saveRechargeTerms', '/api/v0/users/set_auto_recharge', (account: DeepSeekAccount) => account.saveRechargeTerms(TERMS, client)],
  ['buyCredits', '/api/v0/users/buy_credits', (account: DeepSeekAccount) => account.buyCredits(PURCHASE, client)],
  ['resetUsage', '/api/v0/users/use_usage_reset', (account: DeepSeekAccount) => account.resetUsage(RESET, client)],
  ['answerCheckoutQuestion', '/api/v0/users/answer_checkout_question',
    (account: DeepSeekAccount) => account.answerCheckoutQuestion(VISIT, 'just_looking', '', client)],
  ['answerCancelQuestion', '/api/v0/users/answer_cancel_question',
    (account: DeepSeekAccount) => account.answerCancelQuestion(CANCELLATION, 'one_month', '', client)],
  ['resubscribe', '/api/v0/users/resubscribe', (account: DeepSeekAccount) => account.resubscribe(ENDED, client)],
  ['setAssetLibrary', '/api/v0/users/set_asset_library', (account: DeepSeekAccount) => account.setAssetLibrary(true, false, client)],
] as const

interface Recorded {
  readonly method: string | undefined
  readonly url: string | undefined
  readonly token: string | undefined
  readonly version: string | undefined
  readonly body: string
}

function requestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { body += chunk })
    req.on('error', reject)
    req.on('end', () => { resolve(body) })
  })
}

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-auto-recharge-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const requests: Recorded[] = []
  let reply: (origin: string) => { status: number; body: unknown } = origin => ({
    status: 200, body: { code: 0, msg: '', data: { biz_code: 0, biz_msg: '', biz_data: { enabled: false, card_url: `${origin}/billing/checkout?session_id=cs_test_1` } } },
  })
  let origin = ''
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    requests.push({ method: req.method, url: req.url, token: req.headers['x-dsh-auth-token'] as string | undefined,
      version: req.headers['x-client-version'] as string | undefined, body: await requestBody(req) })
    res.setHeader('content-type', 'application/json')
    if (!CHANGES.some(([, path]) => path === req.url)) { res.writeHead(404).end('{}'); return }
    const answer = reply(origin)
    res.writeHead(answer.status).end(JSON.stringify(answer.body))
  }
  const server = createServer((req, res) => { void handle(req, res).catch(() => { res.writeHead(500).end('{}') }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing listener')
  origin = `http://127.0.0.1:${address.port}`
  cleanups.push(async () => {
    await new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() })
  })
  const ctx = new Context()
  const credentials = ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await credentials
  const authorization = ctx.plugin(AuthorizationService)
  await authorization
  const provider = ctx.plugin(DeepSeekAccount, {
    platformOrigin: origin, allowLoopbackHttp: true, requestTimeoutMs: 5_000, desktopPlatform: null,
  })
  await provider
  cleanups.push(async () => { await provider.dispose(); await authorization.dispose(); await credentials.dispose() })
  const key = credentialKey('deepseek-account-platform', 'default')
  await ctx.credentials.modifyRecord(key, () => Promise.resolve({ kind: 'grant', payload: { version: 1, token: 'account-token', issuer: origin } }))
  return {
    account: ctx.deepseekAccount, ctx, key, origin, requests,
    reply: (next: (origin: string) => { status: number; body: unknown }) => { reply = next },
  }
}

/** @param data - the business payload. @returns the service's reply that carries it. */
const success = (data: unknown) => ({ status: 200, body: { code: 0, msg: '', data: { biz_code: 0, biz_msg: '', biz_data: data } } })

it.each(CHANGES)('exports %s on the account Remote', async (name) => {
  const f = await fixture()
  const method = remoteMethods(f.account).find(entry => (entry.exportName ?? entry.method) === name)
  expect(method).toBeDefined()
  expect(method?.mode).not.toBe('stream')
  expect(f.account.typertRemote.namespace).toBe('account')
})

it('posts the switch with the grant and the client identity, and returns the card page to open', async () => {
  const f = await fixture()
  await expect(f.account.setAutoRecharge(true, client))
    .resolves.toEqual({ enabled: false, cardUrl: `${f.origin}/billing/checkout?session_id=cs_test_1` })
  expect(f.requests).toEqual([{ method: 'POST', url: '/api/v0/users/set_auto_recharge', token: 'account-token', version: '1.2.3', body: '{"enabled":true}' }])
  f.reply(() => success({ enabled: false, card_url: null }))
  await expect(f.account.setAutoRecharge(false, client)).resolves.toEqual({ enabled: false })
  expect(f.requests.at(-1)?.body).toBe('{"enabled":false}')
  // When it charges the card, how much, and the most in a month go along once the account chose them.
  await f.account.setAutoRecharge(true, client, TERMS)
  expect(f.requests.at(-1)?.body).toBe('{"enabled":true,"below_cents":300,"charge_cents":2500,"limit_cents":5000}')
})

it('posts a purchase as the user was told of it, with the terms of auto recharge only when it asks for that', async () => {
  const f = await fixture()
  f.reply(() => success({ outcome: 'bought', auto_recharge: false }))
  await expect(f.account.buyCredits(PURCHASE, client)).resolves.toEqual({ outcome: 'bought', autoRecharge: false })
  expect(f.requests).toEqual([{
    method: 'POST', url: '/api/v0/users/buy_credits', token: 'account-token', version: '1.2.3',
    body: `{"press":"${PURCHASE.press}","cents":1000}`,
  }])
  f.reply(() => success({ outcome: 'bought', auto_recharge: true }))
  await expect(f.account.buyCredits({ ...PURCHASE, eachTime: TERMS }, client)).resolves.toEqual({ outcome: 'bought', autoRecharge: true })
  expect(f.requests.at(-1)?.body)
    .toBe(`{"press":"${PURCHASE.press}","cents":1000,"each_time":{"below_cents":300,"charge_cents":2500,"limit_cents":5000}}`)
  f.reply(origin => success({ outcome: 'page', auto_recharge: false, url: `${origin}/billing/checkout?session_id=cs_test_2` }))
  await expect(f.account.buyCredits(PURCHASE, client)).resolves
    .toEqual({ outcome: 'page', url: `${f.origin}/billing/checkout?session_id=cs_test_2` })
  for (const malformed of [{ outcome: 'bought' }, { outcome: 'page', auto_recharge: false, url: 'https://elsewhere.example/pay' }, {}, null]) {
    f.reply(() => success(malformed))
    await expect(f.account.buyCredits(PURCHASE, client), JSON.stringify(malformed)).rejects.toMatchObject({ code: 'protocol' })
  }
})

it('saves when auto recharge charges the card, how much, and the most in a month, never saying that it should be on', async () => {
  const f = await fixture()
  f.reply(() => success({ enabled: true, card_url: null }))
  await expect(f.account.saveRechargeTerms(TERMS, client)).resolves.toEqual({ enabled: true })
  expect(f.requests).toEqual([{
    method: 'POST', url: '/api/v0/users/set_auto_recharge', token: 'account-token', version: '1.2.3',
    body: '{"below_cents":300,"charge_cents":2500,"limit_cents":5000}',
  }])
  // Turned off elsewhere meanwhile, it stays off, and nothing was saved.
  f.reply(() => success({ enabled: false, card_url: null }))
  await expect(f.account.saveRechargeTerms(TERMS, client)).resolves.toEqual({ enabled: false })
  for (const malformed of [{ enabled: 'yes', card_url: null }, {}, null]) {
    f.reply(() => success(malformed))
    await expect(f.account.saveRechargeTerms(TERMS, client), JSON.stringify(malformed)).rejects.toMatchObject({ code: 'protocol' })
  }
})

it('posts the usage reset to use with the grant and the client identity, and returns what became of it', async () => {
  const f = await fixture()
  for (const outcome of ['used', 'full', 'already', 'none']) {
    f.reply(() => success({ outcome }))
    await expect(f.account.resetUsage(RESET, client)).resolves.toBe(outcome)
  }
  expect(f.requests).toHaveLength(4)
  expect(f.requests[0]).toEqual({ method: 'POST', url: '/api/v0/users/use_usage_reset', token: 'account-token', version: '1.2.3', body: `{"reset":"${RESET}"}` })
  for (const malformed of [{ outcome: 'later' }, {}, null]) {
    f.reply(() => success(malformed))
    await expect(f.account.resetUsage(RESET, client), JSON.stringify(malformed)).rejects.toMatchObject({ code: 'protocol' })
  }
})

it('posts an answer to the checkout question with the grant and the client identity, and returns what to show next', async () => {
  const f = await fixture()
  const url = `${f.origin}/upgrade?plan=pro_offer`
  f.reply(() => success({ outcome: 'kept', offer: { url, plan: 'pro', kind: 'first_month_price', first_month_cents: 100, monthly_cents: 1000 } }))
  await expect(f.account.answerCheckoutQuestion(VISIT, 'too_expensive', '', client)).resolves.toEqual({
    outcome: 'kept', offer: { url, plan: 'pro', kind: 'first-month-price', firstMonthCents: 100, monthlyCents: 1000 },
  })
  expect(f.requests).toEqual([{
    method: 'POST', url: '/api/v0/users/answer_checkout_question', token: 'account-token', version: '1.2.3',
    body: `{"visit":"${VISIT}","answer":"too_expensive"}`,
  }])
  f.reply(() => success({ outcome: 'gone' }))
  await expect(f.account.answerCheckoutQuestion(VISIT, 'other', 'It asked for a phone number.', client)).resolves.toEqual({ outcome: 'gone' })
  expect(f.requests.at(-1)?.body).toBe(`{"visit":"${VISIT}","answer":"other","words":"It asked for a phone number."}`)
  for (const malformed of [{ outcome: 'later' }, {}, null]) {
    f.reply(() => success(malformed))
    await expect(f.account.answerCheckoutQuestion(VISIT, 'closed', '', client), JSON.stringify(malformed))
      .rejects.toMatchObject({ code: 'protocol' })
  }
})

it('posts an answer to the cancel question with the grant and the client identity, and returns what became of it', async () => {
  const f = await fixture()
  f.reply(() => success({ outcome: 'kept' }))
  await expect(f.account.answerCancelQuestion(CANCELLATION, 'one_month', '', client)).resolves.toEqual({ outcome: 'kept' })
  expect(f.requests).toEqual([{
    method: 'POST', url: '/api/v0/users/answer_cancel_question', token: 'account-token', version: '1.2.3',
    body: `{"cancellation":"${CANCELLATION}","answer":"one_month"}`,
  }])
  f.reply(() => success({ outcome: 'gone' }))
  await expect(f.account.answerCancelQuestion(CANCELLATION, 'missing', 'A map editor.', client)).resolves.toEqual({ outcome: 'gone' })
  expect(f.requests.at(-1)?.body).toBe(`{"cancellation":"${CANCELLATION}","answer":"missing","words":"A map editor."}`)
  for (const malformed of [{ outcome: 'later' }, {}, null]) {
    f.reply(() => success(malformed))
    await expect(f.account.answerCancelQuestion(CANCELLATION, 'closed', '', client), JSON.stringify(malformed))
      .rejects.toMatchObject({ code: 'protocol' })
  }
})

it('takes a cancelled plan up again with what the user was told of it, and returns what became of it', async () => {
  const f = await fixture()
  f.reply(() => success({ outcome: 'started', plan: 'pro', renews_at: '2027-01-28T18:00:00+00:00' }))
  await expect(f.account.resubscribe(ENDED, client)).resolves
    .toEqual({ outcome: 'started', plan: 'pro', renewsAt: '2027-01-28T18:00:00+00:00' })
  // The service compares the plan, whether it ended, and its price; the day it ended is for the user alone.
  expect(f.requests).toEqual([{
    method: 'POST', url: '/api/v0/users/resubscribe', token: 'account-token', version: '1.2.3',
    body: '{"plan":"pro","ended":true,"monthly_cents":1000}',
  }])
  f.reply(origin => success({ outcome: 'page', url: `${origin}/upgrade?plan=pro` }))
  await expect(f.account.resubscribe(ENDED, client)).resolves.toEqual({ outcome: 'page', url: `${f.origin}/upgrade?plan=pro` })
  f.reply(() => success({ outcome: 'changed' }))
  await expect(f.account.resubscribe(ENDED, client)).resolves.toEqual({ outcome: 'changed' })
  for (const malformed of [{ outcome: 'later' }, { outcome: 'page', url: 'https://elsewhere.example/upgrade' }, {}, null]) {
    f.reply(() => success(malformed))
    await expect(f.account.resubscribe(ENDED, client), JSON.stringify(malformed)).rejects.toMatchObject({ code: 'protocol' })
  }
})

it.each(CHANGES)('throws a business failure of %s and keeps the sign-in', async (_name, _path, change) => {
  const f = await fixture()
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  f.reply(() => ({ status: 200, body: { code: 0, msg: '', data: { biz_code: 50300, biz_msg: 'Billing is not available right now.', biz_data: null } } }))
  await expect(change(f.account)).rejects.toMatchObject({ code: 'protocol' })
  expect(await f.ctx.credentials.readRecord(f.key)).toBeDefined()
  expect(JSON.stringify(error.mock.calls)).not.toContain('Billing is not available')
  error.mockRestore()
})

it.each(CHANGES)('returns null from %s and removes a grant the service rejects, and sends nothing while signed out', async (_name, path, change) => {
  const f = await fixture()
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  f.reply(() => ({ status: 401, body: { code: 40003, msg: 'Authentication failed. Sign in again.', data: null } }))
  await expect(change(f.account)).resolves.toBeNull()
  expect(await f.ctx.credentials.readRecord(f.key)).toBeUndefined()
  expect(f.requests.at(-1)?.url).toBe(path)
  const sent = f.requests.length
  await expect(change(f.account)).resolves.toBeNull()
  expect(f.requests).toHaveLength(sent)
  error.mockRestore()
})
