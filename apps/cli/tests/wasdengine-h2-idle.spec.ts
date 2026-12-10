/** The HTTP/2 idle guard keeps a process running through undici's idle-session teardown and other unheard stream errors fatal. */

import diagnosticsChannel from 'node:diagnostics_channel'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createSecureServer, type Http2SecureServer } from 'node:http2'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { materializeTlsFixture, type TlsFixture } from '../../../packages/host/webserver/tests/tls-fixture.ts'
import { installH2IdleGuard, isH2IdleTimeout } from '../src/wasdengine-h2-idle.ts'

const tsxLoader = import.meta.resolve('tsx/esm')
const childEntry = fileURLToPath(new URL('./fixtures/wasdengine-h2-idle-client.ts', import.meta.url))
const CHILD_TIMEOUT_MS = 30_000
const streamCreated = diagnosticsChannel.channel('http2.client.stream.created')

function idleTimeout(): Error {
  return Object.assign(new Error('socket idle timeout'), { name: 'InformationalError', code: 'UND_ERR_INFO' })
}

/** A stream as Node announces it; the guard uses only its `error` listeners. */
function announceStream(): EventEmitter {
  const stream = new EventEmitter()
  streamCreated.publish({ stream, headers: {} })
  return stream
}

describe('HTTP/2 idle guard', () => {
  describe.concurrent('a request aborted on an established session, then the session idle past undici\'s keep-alive timeout', () => {
    let directory: string
    let tls: TlsFixture
    let server: Http2SecureServer
    let url: string

    beforeAll(async () => {
      directory = mkdtempSync(join(tmpdir(), 'dsh-h2-idle-'))
      tls = await materializeTlsFixture(directory)
      server = createSecureServer({ cert: tls.ca, key: readFileSync(tls.keyFile) })
      // A child that crashes resets its connection; the server outlives it.
      const ignoreReset = (_reset: Error): void => {}
      server.on('session', (session) => { session.on('error', ignoreReset) })
      server.on('stream', (stream) => {
        stream.on('error', ignoreReset)
        stream.respond({ ':status': 200 })
        stream.end('ok')
      })
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
      url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`
    })

    afterAll(async () => {
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      rmSync(directory, { recursive: true, force: true })
    })

    async function runChild(mode: 'guarded' | 'unguarded'): Promise<{ exitCode: number | undefined; stdout: string; stderr: string }> {
      const { exitCode, stdout, stderr } = await execa(process.execPath, ['--import', tsxLoader, childEntry, url, mode], {
        reject: false, timeout: CHILD_TIMEOUT_MS, env: { NODE_EXTRA_CA_CERTS: tls.caFile },
      })
      return { exitCode, stdout, stderr }
    }

    it('ends an unguarded process with the teardown error emitted on the aborted request\'s stream', async () => {
      const result = await runChild('unguarded')
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain('InformationalError: socket idle timeout')
      expect(result.stderr).toContain('ClientHttp2Stream')
      expect(result.stdout).not.toContain('survived')
    }, CHILD_TIMEOUT_MS)

    it('keeps a guarded process running', async () => {
      const result = await runChild('guarded')
      expect(result.stderr).not.toContain('socket idle timeout')
      expect(result.stdout).toContain('survived the idle-session teardown')
      expect(result.exitCode).toBe(0)
    }, CHILD_TIMEOUT_MS)
  })

  it('recognizes only undici\'s informational idle timeout', () => {
    expect(isH2IdleTimeout(idleTimeout())).toBe(true)
    expect(isH2IdleTimeout(new Error('socket idle timeout'))).toBe(false)
    expect(isH2IdleTimeout(Object.assign(idleTimeout(), { code: 'UND_ERR_SOCKET' }))).toBe(false)
    expect(isH2IdleTimeout({ name: 'InformationalError', code: 'UND_ERR_INFO', message: 'socket idle timeout' })).toBe(false)
    expect(isH2IdleTimeout(null)).toBe(false)
  })

  it('consumes the teardown and throws any other error that the stream has no other listener for', () => {
    const uninstall = installH2IdleGuard()
    try {
      const stream = announceStream()
      expect(() => stream.emit('error', idleTimeout())).not.toThrow()
      const failure = new Error('read ECONNRESET')
      expect(() => stream.emit('error', failure)).toThrow(failure)
    } finally {
      uninstall()
    }
  })

  it('leaves every error to the stream\'s own listeners', () => {
    const uninstall = installH2IdleGuard()
    try {
      const stream = announceStream()
      const received: unknown[] = []
      stream.on('error', (error: unknown) => { received.push(error) })
      const failure = new Error('read ECONNRESET')
      const teardown = idleTimeout()
      expect(() => stream.emit('error', failure)).not.toThrow()
      expect(() => stream.emit('error', teardown)).not.toThrow()
      expect(received).toEqual([failure, teardown])
    } finally {
      uninstall()
    }
  })

  it('adds one listener per stream while installs overlap, and none once the last install ends', () => {
    const uninstallFirst = installH2IdleGuard()
    const uninstallSecond = installH2IdleGuard()
    try {
      expect(announceStream().listenerCount('error')).toBe(1)
      uninstallFirst()
      expect(announceStream().listenerCount('error')).toBe(1)
    } finally {
      uninstallFirst()
      uninstallSecond()
    }
    expect(announceStream().listenerCount('error')).toBe(0)
  })
})
