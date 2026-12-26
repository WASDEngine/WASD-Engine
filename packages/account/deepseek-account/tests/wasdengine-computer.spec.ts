/**
 * How the app names its computer to the WASD Engine account service (fork-owned drift spec; `wasdengine/FORK.md` lists
 * the fork changes): the digest of each operating system's own id, which leaves the id itself on the computer, and a
 * whole sign-in and balance read over the real Host HTTP path, which name the computer only while `reportComputer` is on.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import type { AccountClientMetadata } from '@deepseek-ai/dsh-deepseek-account'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { DeepSeekAccount } from '../src/index.ts'
import { machineId, ReportedComputer, systemSources, type ComputerSources } from '../src/wasdengine-computer.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.unstubAllEnvs()
  while (cleanups.length) await cleanups.pop()!()
})

const client: AccountClientMetadata = { version: '1.2.3', locale: 'en-US', timezoneOffsetSeconds: 28_800 }
const DEVICE = credentialKey('deepseek-account-platform', 'device')
const DIGEST = /^[0-9a-f]{64}$/u
const IDS = { mac: '3F2504E0-4F89-41D3-9A0C-0305E82C3301', windows: 'c0ffee00-1234-4abc-8def-0123456789ab', board: '4C4C4544-0051-3710-8052-B4C04F4D3532' }

/** @param answers - what each command, or file, gives; one that is not named fails. */
function sources(platform: NodeJS.Platform, answers: Readonly<Record<string, string>>) {
  const answer = (key: string): Promise<string> => {
    const found = Object.entries(answers).find(([name]) => key.includes(name))
    return found === undefined ? Promise.reject(new Error(`no answer for ${key}`)) : Promise.resolve(found[1])
  }
  const run = vi.fn((program: string, args: readonly string[]) => answer([program, ...args].join(' ')))
  return { platform, run, read: vi.fn((path: string) => answer(path)) } satisfies ComputerSources
}

const mac = (id: string): string => `+-o J616cAP  <class IOPlatformExpertDevice, id 0x100000220>\n    {\n      "IOPlatformUUID" = "${id}"\n      "model" = <"Mac16,1">\n    }\n`
const registry = (name: string, value: string): string => `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Example\r\n    ${name}    REG_SZ    ${value}\r\n\r\n`
const windows = (guid: string, board: string) => sources('win32', { MachineGuid: registry('MachineGuid', guid), LastConfig: registry('LastConfig', `{${board}}`) })

it('names a Mac by a digest of its hardware id, however the id is written', async () => {
  const source = sources('darwin', { ioreg: mac(IDS.mac) })
  const id = await machineId(source)
  expect(id).toMatch(DIGEST)
  expect(source.run).toHaveBeenCalledWith('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])
  await expect(machineId(sources('darwin', { ioreg: mac(IDS.mac.toLowerCase()) }))).resolves.toBe(id)
  await expect(machineId(sources('darwin', { ioreg: mac(IDS.board) }))).resolves.not.toBe(id)
  await expect(machineId(sources('darwin', { ioreg: 'no id' }))).resolves.toBeUndefined()
})

it('names a Windows computer by its own id and its board\'s together, asked of Windows\' own reg.exe', async () => {
  vi.stubEnv('SystemRoot', 'D:\\Windows')
  const source = windows(IDS.windows, IDS.board)
  const id = await machineId(source)
  expect(id).toMatch(DIGEST)
  expect(source.run.mock.calls).toEqual([
    ['D:\\Windows\\System32\\reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64']],
    ['D:\\Windows\\System32\\reg.exe', ['query', 'HKLM\\SYSTEM\\HardwareConfig', '/v', 'LastConfig', '/reg:64']],
  ])
  // Computers set up from one disk image, and computers with a board that has no id of its own, stay apart.
  await expect(machineId(windows(IDS.windows, IDS.mac))).resolves.not.toBe(id)
  await expect(machineId(windows(IDS.mac, IDS.board))).resolves.not.toBe(id)
  await expect(machineId(sources('win32', { MachineGuid: registry('MachineGuid', IDS.windows), LastConfig: '' }))).resolves.toBeUndefined()
  await expect(machineId(sources('win32', { MachineGuid: registry('MachineGuid', IDS.windows) }))).rejects.toThrow('no answer')
})

it('names a Linux computer by its machine id, from D-Bus where systemd keeps none', async () => {
  const text = '0123456789abcdef0123456789abcdef\n'
  const id = await machineId(sources('linux', { '/etc/machine-id': text }))
  expect(id).toMatch(DIGEST)
  await expect(machineId(sources('linux', { '/var/lib/dbus/machine-id': text }))).resolves.toBe(id)
  for (const none of ['', 'uninitialized\n']) await expect(machineId(sources('linux', { '/etc/machine-id': none }))).resolves.toBeUndefined()
  await expect(machineId(sources('linux', {}))).rejects.toThrow('no answer')
})

it('reads the id of the computer that runs this test, and never sends the id itself', async () => {
  const system = systemSources(new AbortController().signal)
  const printed: string[] = []
  const id = await machineId({ ...system, run: async (program, args) => {
    const text = await system.run(program, args)
    printed.push(text)
    return text
  } }).catch(() => undefined)
  // A Linux container may have no machine id.
  if (process.platform !== 'linux') expect(id).toMatch(DIGEST)
  if (id !== undefined) expect(printed.join('\n')).not.toContain(id)
  const ended = new AbortController()
  ended.abort()
  if (process.platform !== 'linux') await expect(machineId(systemSources(ended.signal))).rejects.toThrow()
})

async function credentialStore() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-computer-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const ctx = new Context()
  const credentials = ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await credentials
  cleanups.push(async () => { await credentials.dispose() })
  return ctx
}

it('keeps the installation\'s id, asks the operating system once, and leaves out what cannot be read', async () => {
  const ctx = await credentialStore()
  const source = sources('darwin', { ioreg: mac(IDS.mac) })
  const computer = new ReportedComputer(ctx.credentials, DEVICE, source)
  const [ids, again] = await Promise.all([computer.ids(), computer.ids()])
  expect(ids).toEqual({ device_id: expect.stringMatching(/^[0-9a-f-]{36}$/u) as string, machine_id: await machineId(source) })
  expect(again).toEqual(ids)
  await expect(computer.headers()).resolves.toEqual({ 'x-wasd-device-id': ids.device_id, 'x-wasd-machine-id': ids.machine_id })
  // Once for the computer, and once for the expectation above.
  expect(source.run).toHaveBeenCalledTimes(2)
  await expect(ctx.credentials.readRecord(DEVICE)).resolves.toEqual({ kind: 'grant', payload: { id: ids.device_id } })

  const silent = sources('darwin', {})
  const unread = new ReportedComputer(ctx.credentials, DEVICE, silent)
  await expect(unread.ids()).resolves.toEqual({ device_id: ids.device_id })
  await expect(unread.headers()).resolves.toEqual({ 'x-wasd-device-id': ids.device_id })
  expect(silent.run).toHaveBeenCalledTimes(1)

  // A record that another version wrote, or a store that fails, leaves the machine's id alone.
  await ctx.credentials.modifyRecord(DEVICE, () => Promise.resolve({ kind: 'grant', payload: { id: 'not a uuid' } }))
  await expect(computer.ids()).resolves.toEqual({ machine_id: ids.machine_id })
  vi.spyOn(ctx.credentials, 'modifyRecord').mockRejectedValue(new Error('the disk is full'))
  await expect(unread.ids()).resolves.toEqual({})
})

interface Received { readonly path: string; readonly body: Record<string, unknown>; readonly headers: IncomingHttpHeaders }

/** Sign in over HTTP with the account row's `reportComputer`, read the profile and the balance, and give what the service got. */
async function signedIn(reportComputer: boolean | undefined) {
  const received: Received[] = []
  let origin = ''
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    let text = ''
    req.setEncoding('utf8')
    for await (const chunk of req) text += String(chunk)
    const path = (req.url ?? '').split('/').at(-1)!
    received.push({ path, headers: req.headers, body: text === '' ? {} : JSON.parse(text) as Record<string, unknown> })
    const data: Record<string, unknown> = {
      auth_init: { authorize_url: `${origin}/dsh/authorize?authorize_id=a`, authorize_id: 'a', expires_in: 600 },
      auth_exchange: { token: 'account-token', authorized_url: `${origin}/dsh/authorized?free_credits=other-account` },
      current: { id: 'user', email: 'p***@example.invalid' },
      get_user_summary: { normal_wallets: [], bonus_wallets: [], allowance: { remaining_percent: 0, remaining_share: 0, plan: 'free', used_up: true, free_credit_refused: true } },
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: data[path] ?? null } }))
  }
  const server = createServer((req, res) => { void handle(req, res).catch(() => { res.writeHead(500).end('{}') }) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing listener')
  origin = `http://127.0.0.1:${address.port}`
  cleanups.push(async () => {
    await new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() })
  })
  const ctx = await credentialStore()
  const web = ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await web
  const authorization = ctx.plugin(AuthorizationService)
  await authorization
  const provider = ctx.plugin(DeepSeekAccount, {
    platformOrigin: origin, allowLoopbackHttp: true, ...(reportComputer === undefined ? {} : { reportComputer }),
  })
  await provider
  cleanups.push(async () => { await provider.dispose(); await authorization.dispose(); await web.dispose() })
  const account = ctx.deepseekAccount
  await account.startSignIn(client, `http://127.0.0.1:${ctx.webServer.port}`, 'desktop')
  await vi.waitFor(async () => { expect((await account.getState()).attempt?.phase).toBe('waiting-browser') })
  const start = received.find(({ path }) => path === 'auth_init')!.body
  const completed = await fetch(`${String(start.redirect_uri)}?code=c&state=${String(start.state)}`, { redirect: 'manual' })
  expect(completed.status).toBe(302)
  await account.getProfile(client)
  const balance = await account.getBalance(client)
  const of = (path: string): Received => received.findLast(entry => entry.path === path)!
  return { balance, completed: completed.headers.get('location'), origin, of }
}

it('names the computer when a sign-in starts and ends and with the balance read, and to nothing else', async () => {
  const { balance, completed, origin, of } = await signedIn(true)
  const machine = await machineId(systemSources(new AbortController().signal)).catch(() => undefined)
  const { device_id: device } = of('auth_exchange').body
  expect(device).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/u))
  for (const step of ['auth_init', 'auth_exchange']) expect(of(step).body, step).toMatchObject({ device_id: device, ...(machine === undefined ? {} : { machine_id: machine }) })
  expect(of('get_user_summary').headers).toMatchObject({ 'x-wasd-device-id': device, ...(machine === undefined ? {} : { 'x-wasd-machine-id': machine }) })
  expect(Object.keys(of('current').headers).filter(name => name.startsWith('x-wasd-'))).toEqual([])
  // The page that ends the sign-in says when another account got the computer's free credits, and so does the balance.
  expect(completed).toBe(`${origin}/dsh/authorized?free_credits=other-account&login_source=desktop`)
  expect(balance).toMatchObject({ status: 'ready', allowance: { usedUp: true, freeCreditRefused: true } })
})

it('sends what upstream sends while the row does not ask to name the computer', async () => {
  for (const reportComputer of [undefined, false]) {
    const { of } = await signedIn(reportComputer)
    expect(Object.keys(of('auth_init').body)).toEqual(['code_challenge', 'code_challenge_method', 'state', 'redirect_uri', 'locale', 'login_source'])
    expect(Object.keys(of('auth_exchange').body)).toEqual(['code', 'code_verifier', 'redirect_uri', 'device_id', 'device_model', 'os_version'])
    expect(Object.keys(of('get_user_summary').headers).filter(name => name.startsWith('x-wasd-'))).toEqual([])
  }
})
