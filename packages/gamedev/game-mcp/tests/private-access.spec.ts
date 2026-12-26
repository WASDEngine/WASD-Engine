/** Private proxy credentials, their lifetime and the exact HTTP authorities they admit. */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { PrivateAccess, requestHostname } from '../src/private-access.ts'
import { newChallenge } from '../src/token.ts'

const hostname = 'studio.example.test'
const port = 9273
let root: string
let file: string
let local: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-private-'))
  file = join(root, `private-${port}.json`)
  local = newChallenge()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('accepts a DNS name alone and rejects broad, ambiguous, local and numeric names', async () => {
  const manager = await PrivateAccess.open(root, port, local)
  for (const name of [
    '', '*', '*.example.test', '127.0.0.1', '::1', '[::1]', '127.1', '0x7f000001', 'localhost', 'machine.LOCALHOST',
    'https://studio.example.test', 'studio.example.test:443', 'studio.test/mcp', 'user@studio.test', 'bad name', 'a..b',
    '.example.test', 'studio.test.', '-studio.test', 'studio-.test', 'studio_test', 'studio.test\n', '☃.test',
    'a'.repeat(64), 'aaaa.'.repeat(51) + 'x',
  ]) {
    expect(await manager.enable(name)).toEqual({ ok: false, error: 'invalid' })
  }
  expect(manager.current).toBeUndefined()
  expect((await manager.enable('STUDIO.example.test')).ok).toBe(true)
  expect(manager.current?.access.hostname).toBe(hostname)
})

it('accepts only literal authorities with an optional valid port', () => {
  expect(requestHostname('STUDIO.example.test:8443')).toBe(hostname)
  expect(requestHostname('[::1]:9273')).toBe('[::1]')
  expect(requestHostname('localhost')).toBe('localhost')
  for (const host of [null, '', 'localhost:0', 'localhost:', 'localhost:65536', 'studio.test@localhost', 'localhost#evil',
    'studio.test/mcp', 'studio.test,localhost', 'studio.test:443:1234', '%6cocalhost', 'localhost\\evil']) {
    expect(requestHostname(host)).toBeUndefined()
  }
})

it('persists a verifier for one port and local token and cancels the grant on revoke', async () => {
  const first = await PrivateAccess.open(root, port, local)
  const pending = first.enable(hostname)
  expect(await first.enable('other.test')).toEqual({ ok: false, error: 'unavailable' })
  const setup = await pending
  if (!setup.ok) throw new Error('Expected a private connection')
  const credential = `Bearer ${setup.token}`
  const record = await readFile(file, 'utf8')
  expect(record.includes(setup.token) || record.includes(local)).toBe(false)
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect(first.current?.authenticate(`Bearer ${local}`)).toBeUndefined()
  expect(first.current?.authenticate(null)).toBeUndefined()
  expect(first.current?.authenticate(credential) === setup.token).toBe(true)
  const signal = first.current?.lifetime.signal
  await first.close()
  expect(signal?.aborted).toBe(true)
  expect((await PrivateAccess.open(root, port + 1, local)).current).toBeUndefined()
  expect((await PrivateAccess.open(root, port, newChallenge())).current).toBeUndefined()
  const second = await PrivateAccess.open(root, port, local)
  const grant = second.current
  expect(grant?.authenticate(credential) === setup.token).toBe(true)
  expect(await second.revoke(setup.access.id)).toBe(true)
  expect(grant?.lifetime.signal.aborted).toBe(true)
  expect(grant?.authenticate(credential)).toBeUndefined()
  expect((await PrivateAccess.open(root, port, local)).current).toBeUndefined()
  expect((await second.enable(hostname)).ok).toBe(true)
  expect(await second.revoke(setup.access.id)).toBe(false)
  expect(second.current?.authenticate(credential)).toBeUndefined()
  expect(second.current?.access.hostname).toBe(hostname)
})

it('fails closed on a damaged record and never reports an unsuccessful change as saved', async () => {
  await writeFile(file, '{')
  expect((await PrivateAccess.open(root, port, local)).current).toBeUndefined()
  await writeFile(file, '{"version":1,"hostname":"studio.example.test"}')
  const manager = await PrivateAccess.open(root, port, local)
  expect(manager.current).toBeUndefined()
  await rm(file)
  await mkdir(file)
  expect(await manager.enable(hostname)).toEqual({ ok: false, error: 'unavailable' })
  expect(manager.current).toBeUndefined()
  await rm(file, { recursive: true })
  const setup = await manager.enable(hostname)
  if (!setup.ok) throw new Error('Expected a private connection')
  await rm(file)
  await mkdir(file)
  expect(await manager.revoke(setup.access.id)).toBe(false)
  expect(manager.current?.access).toEqual(setup.access)
})
