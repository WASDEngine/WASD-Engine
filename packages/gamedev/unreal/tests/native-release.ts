/** Loopback mirror of real release files. Only the explicit interactive test exposes a license page. */
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer, type RequestListener, type Server } from 'node:http'
import { join } from 'node:path'
import { EPIC_TERMS } from '../src/own-build.ts'

/** A test release served until teardown. */
export interface Release {
  readonly manifestUrl: string
  readonly sha256: string
  readonly requests: readonly string[]
  /** The archive-only test never opens this page. */
  review(): { url: string; decision: Promise<boolean> }
  close(): Promise<void>
}

/** A single-use form for the person running the native game suite on this computer. */
function review(server: Server, origin: string): ReturnType<Release['review']> {
  const page = '/' + randomUUID()
  const choice = Promise.withResolvers<boolean>()
  const button = page + '/install'
  const cancel = page + '/cancel'
  const accept: RequestListener = (request, response) => {
    if (request.headers.host !== new URL(origin).host) return
    if (request.method === 'GET' && request.url === page) {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
      }).end(`<!doctype html><title>Test WASD Engine’s Unreal build</title>
<h1>Install Unreal Engine for this test</h1>
<p>WASD Engine maintains this Unreal Engine fork independently of Epic Games. Games you export contain Unreal Engine technology.
By accepting, you agree to Epic’s license for this build and those games, including any royalties due.</p>
<p>Review the <a href="${EPIC_TERMS.url}" target="_blank" rel="noreferrer">Unreal Engine license agreement</a> (${EPIC_TERMS.version}).
Choosing “Accept and install” installs the local build in a temporary test profile and runs the tests.</p>
<form method="post"><button formaction="${button}">Accept and install</button> <button formaction="${cancel}">Cancel</button></form>`)
    } else if (request.method === 'POST' && request.headers.origin === origin && (request.url === button || request.url === cancel)) {
      const install = request.url === button
      server.off('request', accept)
      response.writeHead(200, { 'Content-Type': 'text/plain' }).end(install ? 'Return to the test terminal.' : 'Test cancelled.')
      choice.resolve(install)
    }
  }
  server.prependListener('request', accept)
  return { url: origin + page, decision: choice.promise }
}

/**
 * Serve only the local archives listed in the manifest. Replace all download URLs before exposing the manifest.
 * @param folder - directory of the release candidate.
 * @param source - plugin source ID of this checkout.
 * @returns the local URL, its pin, and the server's controls.
 */
export async function serveRelease(folder: string, source: string): Promise<Release> {
  const text = await readFile(join(folder, `manifest-${source}.json`), 'utf8')
  const requests: string[] = []
  const paths = new Map<string, string>()
  const prefix = '/' + randomUUID() + '/'
  const manifest = prefix + 'manifest.json'
  let served = ''
  const server = createServer((request, response) => {
    if (response.writableEnded) return
    const path = request.url ?? ''
    if (request.method === 'GET' && path === manifest) {
      response.end(served)
      return
    }
    const file = paths.get(path)
    if (request.method !== 'GET' || !file) {
      response.writeHead(404).end()
      return
    }
    requests.push(file)
    const stream = createReadStream(join(folder, file))
    response.on('close', () => stream.destroy())
    stream.on('error', () => { response.destroy() }).pipe(response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const close = async (): Promise<void> => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing loopback address')
    const origin = `http://127.0.0.1:${String(address.port)}`
    served = JSON.stringify(JSON.parse(text, (key: string, value: unknown) => {
      if (key !== 'url') return value
      const file = typeof value === 'string' ? value.split('/').at(-1) : undefined
      if (!file || !/^[\w.-]+\.tar\.(?:xz|gz)$/u.test(file)) throw new Error('Invalid archive URL in test manifest')
      paths.set(prefix + file, file)
      return origin + prefix + file
    }))
    return { manifestUrl: origin + manifest, sha256: createHash('sha256').update(served).digest('hex'), requests, review: () => review(server, origin), close }
  } catch (error) {
    await close()
    throw error
  }
}
