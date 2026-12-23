/**
 * WASD Engine's bpy runtime: the computers and configurations that get one, its download from the release's manifest with
 * a real archive and the real tar, what a failure leaves and says, and the calls that wait for it.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { WRONG_FILE_ADVICE, type DownloadHost } from '@deepseek-ai/dsh-game-mcp/kit'
import type { InstallationView } from '@deepseek-ai/dsh-game-tool-setup/installation'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { nodeBlenderSetupHost, type BlenderSetupHost } from '../src/environment.ts'
import { bpyRuntime, keepRuntimeUsed, waitForBlender, type BpyRuntimeSettings } from '../src/runtime.ts'

const PLATFORM = `${process.platform}-${process.arch}`
const VERSION = '5.3.1-wasd.1'
const EXECUTABLE = process.platform === 'win32' ? 'python/python.exe' : 'python/bin/python3.13'
const RECORD = { format: 1, version: VERSION, bpy: '5.3.1', python: '3.13.18', platform: process.platform, arch: process.arch, executable: EXECUTABLE, sha256: {} }
const MANIFEST_URL = 'https://example.test/blender/manifest.json'
const signal = new AbortController().signal

const digest = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex')

async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'dsh-blender-runtime-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  return folder
}

/** An archive that holds the given runtime.json and its Python, as the release's build packs it. */
async function archiveOf(record: object): Promise<Uint8Array> {
  const content = await temporaryFolder()
  await mkdir(join(content, EXECUTABLE, '..'), { recursive: true })
  await writeFile(join(content, EXECUTABLE), '#!/bin/sh\n', { mode: 0o755 })
  await writeFile(join(content, 'runtime.json'), JSON.stringify(record))
  const archive = join(await temporaryFolder(), 'blender.tar.gz')
  await promisify(execFile)('tar', ['-czf', archive, '-C', content, 'python', 'runtime.json'])
  return await readFile(archive)
}

interface Release {
  /** The archive's bytes; those of a good archive when undefined. */
  readonly archive?: Uint8Array
  /** Changes to the manifest. */
  readonly manifest?: object
  /** Changes to this computer's artifact. */
  readonly artifact?: object
  /** Replaces the answer to the archive's request. */
  readonly answer?: () => Response
}

/** A data root, the settings, and a release that answers the plugin's requests. */
async function release({ archive, manifest, artifact, answer }: Release = {}, changes: Partial<BpyRuntimeSettings> = {}) {
  const dataRoot = join(await temporaryFolder(), 'data ü')
  const bytes = archive ?? await archiveOf(RECORD)
  const text = JSON.stringify({
    format: 1, version: VERSION, bpy: '5.3.1',
    artifacts: { [PLATFORM]: { url: 'blender.tar.gz', bytes: bytes.length, sha256: digest(bytes), ...artifact } },
    ...manifest,
  })
  const requests: string[] = []
  const downloads: DownloadHost = {
    async fetch(url) {
      requests.push(url)
      if (url === MANIFEST_URL) return new Response(text)
      return answer?.() ?? new Response(new Uint8Array(bytes))
    },
    rename: async (from, to) => { await (await import('node:fs/promises')).rename(from, to) },
    wait: async () => {},
  }
  const settings: BpyRuntimeSettings = {
    dataRoot, backend: 'auto', bpyVersion: '5.3.1', runtimeVersion: VERSION,
    runtimeManifestUrl: MANIFEST_URL, runtimeManifestSha256: digest(text), runtimePlatforms: [PLATFORM], ...changes,
  }
  const start = (setup: BlenderSetupHost = nodeBlenderSetupHost(4096)) => {
    const runtime = bpyRuntime(settings, join(dataRoot, 'package', 'runtime'), { setup, downloads })
    onTestFinished(() => runtime.dispose())
    return runtime
  }
  return { dataRoot, bytes, requests, start }
}

describe('the bpy runtime', () => {
  it('is nothing to install for the app backend, another bpy module, and a computer without a build', async () => {
    for (const changes of [{ backend: 'app' }, { bpyVersion: '5.2.3' }, { runtimePlatforms: ['plan9-mips'] }] as const) {
      const { start, requests } = await release({}, changes)
      expect(await start().install(signal)).toEqual({ state: 'unsupported' })
      expect(requests).toEqual([])
    }
  })

  it('downloads the release\'s archive for this computer, unpacks it, and deletes the archive and what earlier ones left', async () => {
    const { dataRoot, bytes, requests, start } = await release()
    const runtimes = join(dataRoot, 'runtime')
    const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000)
    for (const name of ['5.2.5-wasd.1', '5.3.1-wasd.2', `${VERSION}.partial-0123abcd`, '5.2.5-wasd.1.stale-0123abcd', 'notes']) {
      await mkdir(join(runtimes, name), { recursive: true })
      await utimes(join(runtimes, name), yesterday, yesterday)
    }
    // Another copy of the app that shares the data folder used this one, and another installation unpacks into that one.
    for (const name of ['5.2.4-wasd.1', `${VERSION}.partial-4567cdef`]) await mkdir(join(runtimes, name), { recursive: true })
    await mkdir(join(dataRoot, 'downloads'))
    // No system gives a process a number this high, so the part's process ended.
    await writeFile(join(dataRoot, 'downloads', `${digest('an earlier runtime')}.tar.gz.${2 ** 30}.part`), 'part')
    const runtime = start()
    expect(await runtime.view(signal)).toEqual({ state: 'missing' })
    const seen: InstallationView['state'][] = []
    runtime.watch(() => { void runtime.view(signal).then(({ state }) => { seen.push(state) }) })
    expect(await runtime.install(signal)).toEqual({ state: 'ready', totalBytes: bytes.length })
    await vi.waitFor(() => { expect([...new Set(seen)]).toEqual(['downloading', 'installing', 'ready']) })
    expect(requests).toEqual([MANIFEST_URL, 'https://example.test/blender/blender.tar.gz'])
    expect((await readdir(runtimes)).sort()).toEqual(['5.2.4-wasd.1', VERSION, `${VERSION}.partial-4567cdef`, '5.3.1-wasd.2', 'notes'])
    expect(await readdir(join(dataRoot, 'downloads'))).toEqual([])
    expect(await readFile(join(runtimes, VERSION, 'runtime.json'), 'utf8')).toBe(JSON.stringify(RECORD))
    // The next start of the app finds it without a request.
    expect(await start().install(signal)).toEqual({ state: 'ready' })
    expect(requests).toHaveLength(2)
  })

  it('marks the runtime of its version as used every hour until its signal aborts', async () => {
    const dataRoot = await temporaryFolder()
    const directory = join(dataRoot, 'runtime', VERSION)
    await mkdir(directory, { recursive: true })
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000)
    const recent = async (): Promise<boolean> => (await stat(directory)).mtimeMs > Date.now() - 60_000
    await utimes(directory, twoDaysAgo, twoDaysAgo)
    const stop = new AbortController()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await keepRuntimeUsed({ dataRoot, runtimeVersion: VERSION }, process.platform, stop.signal)
      expect(await recent()).toBe(true)
      await utimes(directory, twoDaysAgo, twoDaysAgo)
      vi.advanceTimersByTime(60 * 60 * 1000)
      for (let tries = 0; !await recent() && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 10))
      expect(await recent()).toBe(true)
      stop.abort()
      await utimes(directory, twoDaysAgo, twoDaysAgo)
      vi.advanceTimersByTime(2 * 60 * 60 * 1000)
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(await recent()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
    // Before its installation, the runtime of the version has no folder to mark.
    await rm(directory, { recursive: true })
    await keepRuntimeUsed({ dataRoot, runtimeVersion: VERSION }, process.platform, AbortSignal.abort())
    await keepRuntimeUsed({ dataRoot, runtimeVersion: VERSION }, process.platform, new AbortController().signal)
    await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('needs no download when the package holds the runtime', async () => {
    const { dataRoot, requests, start } = await release()
    const packaged = join(dataRoot, 'package', 'runtime', PLATFORM)
    await mkdir(join(packaged, EXECUTABLE, '..'), { recursive: true })
    await writeFile(join(packaged, EXECUTABLE), '#!/bin/sh\n', { mode: 0o755 })
    await writeFile(join(packaged, 'runtime.json'), JSON.stringify(RECORD))
    expect(await start().install(signal)).toEqual({ state: 'ready' })
    expect(requests).toEqual([])
  })

  it.each<[string, Release, RegExp]>([
    ['is of another format', { manifest: { format: 2 } }, /^The manifest of the Blender runtime https:\/\/example\.test\/blender\/manifest\.json is not a format 1 manifest: .*format/su],
    ['describes another version', { manifest: { version: '5.3.1-wasd.2' } }, /describes 5\.3\.1-wasd\.2 with bpy 5\.3\.1, not 5\.3\.1-wasd\.1 with bpy 5\.3\.1\.$/u],
    ['describes another bpy module', { manifest: { bpy: '5.3.0' } }, /describes 5\.3\.1-wasd\.1 with bpy 5\.3\.0, not 5\.3\.1-wasd\.1 with bpy 5\.3\.1\.$/u],
    ['has no build for this computer', { manifest: { artifacts: {} } }, new RegExp(`^The Blender runtime 5\\.3\\.1-wasd\\.1 has no build for ${PLATFORM}\\.$`, 'u')],
    ['names an archive without https', { artifact: { url: 'http://example.test/blender.tar.gz' } }, /names the archive http:\/\/example\.test\/blender\.tar\.gz, which is not an https URL\.$/u],
  ])('refuses a manifest that %s', async (_how, changes, message) => {
    const { start, requests } = await release(changes)
    expect(await start().install(signal)).toEqual({ state: 'failed', message: expect.stringMatching(message) as string, receivedBytes: 0 })
    expect(requests).toEqual([MANIFEST_URL])
  })

  it('says why an archive that arrived cannot be installed, and keeps what arrived of one that did not', async () => {
    const other = await release({ archive: await archiveOf({ ...RECORD, version: '5.3.1-wasd.0' }) })
    expect(await other.start().install(signal)).toMatchObject({
      state: 'failed', message: expect.stringMatching(new RegExp(`^The Blender runtime in .* cannot be installed: it does not hold the runtime 5\\.3\\.1-wasd\\.1 for ${PLATFORM}$`, 'u')) as string,
    })
    let answers = 0
    const broken = await release({
      answer: () => {
        answers += 1
        if (answers > 1) return new Response(null, { status: 503 })
        // One byte arrives, and the connection then breaks.
        let sent = false
        return new Response(new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent) controller.error(new TypeError('terminated'))
            else controller.enqueue(new Uint8Array([31]))
            sent = true
          },
        }))
      },
    })
    expect(await broken.start().install(signal)).toMatchObject({ state: 'failed', message: expect.stringContaining('failed with HTTP 503.') as string, receivedBytes: 1 })
    expect(await readdir(join(broken.dataRoot, 'downloads'))).toEqual([`${digest(broken.bytes)}.tar.gz.${process.pid}.part`])
  })

  it('downloads an archive or a manifest that is not the pinned one once, until the user wants to try again', async () => {
    const good = await archiveOf(RECORD)
    let served: Response = new Response(new Uint8Array(good.toReversed()))
    const { start, requests } = await release({ archive: good, answer: () => served })
    const runtime = start()
    const failed: InstallationView = {
      state: 'failed', wrongFile: true, receivedBytes: good.length, totalBytes: good.length,
      message: `The Blender runtime from https://example.test/blender/blender.tar.gz does not have the SHA-256 that it must have. ${WRONG_FILE_ADVICE}`,
    }
    expect(await runtime.install(signal)).toEqual(failed)
    expect(await runtime.install(signal)).toEqual(failed)
    expect(requests).toHaveLength(2)
    served = new Response(new Uint8Array(good))
    expect(await runtime.install(signal, true)).toMatchObject({ state: 'ready' })
    const other = await release({}, { runtimeManifestSha256: 'a'.repeat(64) })
    const unpinned = other.start()
    for (let calls = 0; calls < 2; calls++) {
      expect(await unpinned.install(signal)).toMatchObject({
        state: 'failed', wrongFile: true,
        message: expect.stringMatching(/ has SHA-256 [0-9a-f]{64}, not the pinned a{64}\. The file on its server is not/u) as string,
      })
    }
    expect(other.requests).toEqual([MANIFEST_URL])
  })

  it('says how to recover when the unpacked runtime cannot be moved into place', async () => {
    const { dataRoot, start } = await release()
    const setup: BlenderSetupHost = { ...nodeBlenderSetupHost(4096), rename: () => Promise.reject(new Error('read-only file system')) }
    expect(await start(setup).install(signal)).toMatchObject({
      state: 'failed',
      message: `Could not move the new Blender runtime to ${join(dataRoot, 'runtime', VERSION)}: read-only file system. Remove that folder, then call the tool again.`,
    })
  })
})

describe('waitForBlender', () => {
  /** A computer with the given programs, whose runtime settles as `view` says. */
  const wait = async (view: InstallationView, backend: 'auto' | 'bpy', programs: readonly string[] = []) => {
    const setup: BlenderSetupHost = {
      ...nodeBlenderSetupHost(64), platform: 'darwin', homeDirectory: '/Users/dev', env: { PATH: '/usr/bin' },
      isExecutable: file => Promise.resolve(programs.includes(file)),
    }
    const { start } = await release()
    const runtime = start(setup)
    vi.spyOn(runtime, 'install').mockResolvedValue(view)
    await waitForBlender(runtime, { backend, uvPath: '', blenderPath: '' }, setup, signal)
  }
  const failed: InstallationView = { state: 'failed', message: 'Cannot reach the Blender runtime.', receivedBytes: 5 }

  it('goes on once the runtime is ready, and where none is installed', async () => {
    await expect(wait({ state: 'ready' }, 'bpy')).resolves.toBeUndefined()
    await expect(wait({ state: 'unsupported' }, 'auto')).resolves.toBeUndefined()
  })

  it('goes on after a failure when uv, or an installed Blender under auto, can run the tools instead', async () => {
    const blender = '/Applications/Blender.app/Contents/MacOS/Blender'
    await expect(wait(failed, 'bpy', ['/usr/bin/uv'])).resolves.toBeUndefined()
    await expect(wait(failed, 'auto', [blender])).resolves.toBeUndefined()
    for (const [backend, programs] of [['bpy', [blender]], ['auto', []]] as const) {
      await expect(wait(failed, backend, programs)).rejects.toMatchObject({
        name: 'BlenderSetupError', code: 'BPY_INSTALL_FAILED',
        message: 'Blender is not installed yet. Cannot reach the Blender runtime. Call the tool again to go on with the download, which keeps what arrived.',
      })
    }
  })

  it('does not ask for another call after a file that another download would bring again', async () => {
    const wrong: InstallationView = { state: 'failed', message: `Another file. ${WRONG_FILE_ADVICE}`, wrongFile: true, receivedBytes: 5 }
    await expect(wait(wrong, 'bpy')).rejects.toMatchObject({
      code: 'BPY_INSTALL_FAILED', message: `Blender is not installed. Another file. ${WRONG_FILE_ADVICE}`,
    })
  })
})
