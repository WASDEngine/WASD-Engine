/**
 * WASD Engine's Asset Library on an account (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): the
 * balance read projects the choice that the WASD Engine account service reports beside the wallets, and drops a malformed
 * one without failing the wallet read; the offer and the library's pictures are read without the stored grant, signed in
 * or not, and never from DeepSeek's own platform; the pictures may be larger than any other reply, and hold nothing but
 * picture files; and a choice is posted with the grant, told apart by whether an earlier answer stands.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import type { AccountClientMetadata } from '@deepseek-ai/dsh-deepseek-account'
import { DeepSeekAccount } from '../src/index.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const client: AccountClientMetadata = { version: '1.2.3', locale: 'en-US', timezoneOffsetSeconds: 28_800 }
const wallets = [{ currency: 'USD', balance: '2.00' }]

interface Recorded {
  readonly request: string
  readonly token: string | undefined
  readonly version: string | undefined
  readonly body: string
}

/**
 * An account service that answers every path with `answer`.
 * @param signedIn - whether a grant is stored.
 */
async function fixture(signedIn: boolean) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-asset-library-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const requests: Recorded[] = []
  let answer: unknown = null
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { body += chunk })
    req.on('end', () => {
      requests.push({
        request: `${req.method} ${req.url}`, token: req.headers['x-dsh-auth-token'] as string | undefined,
        version: req.headers['x-client-version'] as string | undefined, body,
      })
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ code: 0, msg: '', data: { biz_code: 0, biz_msg: '', biz_data: answer } }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => {
    await new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing listener')
  const origin = `http://127.0.0.1:${address.port}`
  const account = await service(home, { platformOrigin: origin, allowLoopbackHttp: true }, signedIn ? origin : undefined)
  return { account, requests, answer: (next: unknown) => { answer = next } }
}

async function service(home: string, config: { platformOrigin: string; allowLoopbackHttp?: boolean }, issuer: string | undefined) {
  const ctx = new Context()
  const credentials = ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await credentials
  const authorization = ctx.plugin(AuthorizationService)
  await authorization
  const provider = ctx.plugin(DeepSeekAccount, { ...config, requestTimeoutMs: 5_000, desktopPlatform: null })
  await provider
  cleanups.push(async () => { await provider.dispose(); await authorization.dispose(); await credentials.dispose() })
  if (issuer !== undefined) {
    await ctx.credentials.modifyRecord(credentialKey('deepseek-account-platform', 'default'),
      () => Promise.resolve({ kind: 'grant', payload: { version: 1, token: 'account-token', issuer } }))
  }
  return ctx.deepseekAccount
}

it('reports the choice of the account beside the wallets, and that its owner was not asked yet', async () => {
  const f = await fixture(true)
  for (const contributes of [true, false, null]) {
    f.answer({ normal_wallets: wallets, bonus_wallets: [], asset_library: { contributes, discount_percent: 12.5 } })
    const balance = await f.account.getBalance(client)
    expect(balance).toMatchObject({ status: 'ready', value: wallets, assetLibrary: { contributes, discountPercent: 12.5 } })
  }
})

it.each([
  ['none', undefined],
  ['a choice that is no choice', { contributes: 'yes', discount_percent: 20 }],
  ['no choice', { discount_percent: 20 }],
  ['no percentage', { contributes: true }],
  ['a percentage above 100', { contributes: true, discount_percent: 101 }],
  ['null', null],
])('reads the wallets without a report of the library: %s', async (_name, reported) => {
  const f = await fixture(true)
  f.answer({ normal_wallets: wallets, bonus_wallets: [], asset_library: reported })
  const balance = await f.account.getBalance(client)
  expect(balance).toMatchObject({ status: 'ready', value: wallets })
  expect(balance).not.toHaveProperty('assetLibrary')
})

it('reads the offer without the stored grant, signed in or not', async () => {
  for (const signedIn of [false, true]) {
    const f = await fixture(signedIn)
    f.answer({ discount_percent: 20 })
    await expect(f.account.getAssetLibraryOffer(client)).resolves.toEqual({ discountPercent: 20 })
    // Contributing may be asked for although nothing is taken off for it.
    f.answer({ discount_percent: 0 })
    await expect(f.account.getAssetLibraryOffer(client)).resolves.toEqual({ discountPercent: 0 })
    f.answer({ discount_percent: null })
    await expect(f.account.getAssetLibraryOffer(client)).resolves.toBeNull()
    expect(f.requests).toHaveLength(3)
    for (const request of f.requests) {
      expect(request).toEqual({ request: 'GET /api/v0/asset_library', token: undefined, version: '1.2.3', body: '' })
    }
  }
})

it('fails an offer it cannot read, so that nobody is asked with a wrong percentage', async () => {
  const f = await fixture(false)
  for (const malformed of [{ discount_percent: 120 }, { discount_percent: '20' }, {}, null]) {
    f.answer(malformed)
    await expect(f.account.getAssetLibraryOffer(client), JSON.stringify(malformed)).rejects.toMatchObject({ code: 'protocol' })
  }
})

/**
 * @param size - the characters of its file.
 * @param type - its image type.
 * @returns a picture file as the service sends it.
 */
const file = (size: number, type: 'webp' | 'avif' = 'webp'): string => `data:image/${type};base64,${'QUJD'.repeat(Math.ceil(size / 4)).slice(0, size)}`

it('reads the pictures without the stored grant, signed in or not, also when they are larger than any other reply', async () => {
  for (const signedIn of [false, true]) {
    const f = await fixture(signedIn)
    // An app shows its own pictures while accounts share nothing.
    f.answer({ pictures: [] })
    await expect(f.account.getAssetLibraryPictures(client)).resolves.toEqual([])
    // Every third is of an animation.
    const pictures = Array.from({ length: 33 }, (_, index) => {
      const still = file(40_000 + 4 * index)
      return index % 3 === 0 ? { still, loop: file(100_000 + 4 * index, 'avif') } : { still }
    })
    f.answer({ pictures })
    await expect(f.account.getAssetLibraryPictures(client)).resolves.toEqual(pictures)
    for (const request of f.requests) {
      expect(request).toEqual({ request: 'GET /api/v0/asset_library/pictures', token: undefined, version: '1.2.3', body: '' })
    }
  }
})

it('refuses pictures that are no picture files, or too many or too large', async () => {
  const f = await fixture(false)
  const no = ['https://elsewhere.example/a.webp', 'data:image/svg+xml;base64,QUJD', 'data:image/webp,QUJD', 'data:image/webp;base64,',
    'data:image/webp;base64,QU"D', 1, null]
  const still = file(8)
  const refused: unknown[] = [
    ...[...no, file(8, 'avif'), undefined].map(one => ({ pictures: [{ still }, { still: one }] })),
    ...[...no, file(8)].map(one => ({ pictures: [{ still }, { still, loop: one }] })),
    { pictures: [still] }, { pictures: Array.from({ length: 61 }, () => ({ still })) }, { pictures: 'none' }, {}, null,
    { pictures: [{ still: file(200_001) }] }, { pictures: [{ still, loop: file(200_001, 'avif') }] },
    // Each is small enough, and all of them are not.
    { pictures: Array.from({ length: 12 }, () => ({ still: file(180_000), loop: file(180_000, 'avif') })) },
  ]
  for (const malformed of refused) {
    f.answer(malformed)
    await expect(f.account.getAssetLibraryPictures(client), JSON.stringify(malformed).slice(0, 80)).rejects.toMatchObject({ code: 'protocol' })
  }
})

it('takes no other reply that large', async () => {
  const f = await fixture(false)
  f.answer({ discount_percent: 20, more: 'a'.repeat(65_536) })
  await expect(f.account.getAssetLibraryOffer(client)).rejects.toMatchObject({ code: 'protocol' })
})

it('asks DeepSeek\'s own platform for no offer and no pictures', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-asset-library-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', request)
  const account = await service(home, { platformOrigin: 'https://platform.deepseek.com' }, undefined)
  await expect(account.getAssetLibraryOffer(client)).resolves.toBeNull()
  await expect(account.getAssetLibraryPictures(client)).resolves.toEqual([])
  expect(request).not.toHaveBeenCalled()
})

it('posts the choice with the grant, and whether an earlier answer stands', async () => {
  const f = await fixture(true)
  f.answer({ contributes: true, discount_percent: 20 })
  await expect(f.account.setAssetLibrary(true, false, client)).resolves.toEqual({ contributes: true, discountPercent: 20 })
  // The account had said yes before, so the introduction's no changes nothing and the reply says so.
  await expect(f.account.setAssetLibrary(false, true, client)).resolves.toEqual({ contributes: true, discountPercent: 20 })
  expect(f.requests).toEqual([
    { request: 'POST /api/v0/users/set_asset_library', token: 'account-token', version: '1.2.3', body: '{"contribute":true,"unless_answered":false}' },
    { request: 'POST /api/v0/users/set_asset_library', token: 'account-token', version: '1.2.3', body: '{"contribute":false,"unless_answered":true}' },
  ])
  for (const malformed of [{ contributes: 'yes', discount_percent: 20 }, { contributes: true }, {}, null]) {
    f.answer(malformed)
    await expect(f.account.setAssetLibrary(true, false, client), JSON.stringify(malformed)).rejects.toMatchObject({ code: 'protocol' })
  }
})

it.each(['getAssetLibraryOffer', 'getAssetLibraryPictures'])('exports %s on the account Remote', async (name) => {
  const f = await fixture(false)
  const method = remoteMethods(f.account).find(entry => (entry.exportName ?? entry.method) === name)
  expect(method).toBeDefined()
  expect(method?.mode).not.toBe('stream')
})
