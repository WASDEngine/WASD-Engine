/** The native test mirror only serves listed files and waits for an explicit, local decision. */
import { createHash } from 'node:crypto'
import { expect, it, onTestFinished } from 'vitest'
import { EPIC_TERMS } from '../src/own-build.ts'
import { serveRelease, type Release } from './native-release.ts'
import { scratch, writeFiles } from './scratch.ts'

async function mirror(): Promise<Release> {
  const folder = await scratch()
  await writeFiles(folder, {
    'manifest-test.json': JSON.stringify({ parts: [{ url: 'https://example.invalid/releases/part.tar.gz' }] }),
    'part.tar.gz': 'one archive',
    'other.tar.gz': 'not in the manifest',
  })
  const release = await serveRelease(folder, 'test')
  onTestFinished(() => release.close())
  return release
}

it('pins the loopback manifest and serves only archives it names', async () => {
  const release = await mirror()
  const text = await (await fetch(release.manifestUrl)).text()
  expect(createHash('sha256').update(text).digest('hex')).toBe(release.sha256)
  const part = new URL('part.tar.gz', release.manifestUrl)
  expect(JSON.parse(text)).toEqual({ parts: [{ url: part.href }] })
  expect((await fetch(new URL('other.tar.gz', part))).status).toBe(404)
  expect(await (await fetch(part)).text()).toBe('one archive')
  expect(release.requests).toEqual(['part.tar.gz'])
})

it('leaves review open on a visit or a foreign submission and closes it when the tester cancels', async () => {
  const release = await mirror()
  const { url, decision } = release.review()
  const html = await (await fetch(url)).text()
  expect(html).toContain(EPIC_TERMS.url)
  expect(html).toContain(EPIC_TERMS.version)
  expect(html).toContain('Accept and install')
  expect((await fetch(url + '/install', { method: 'POST', headers: { Origin: 'https://example.invalid' } })).status).toBe(404)
  expect((await fetch(url)).status).toBe(200)
  const headers = { Origin: new URL(url).origin }
  expect((await fetch(url + '/cancel', { method: 'POST', headers })).status).toBe(200)
  await expect(decision).resolves.toBe(false)
  expect((await fetch(url + '/install', { method: 'POST', headers })).status).toBe(404)
  expect(release.requests).toEqual([])
})
