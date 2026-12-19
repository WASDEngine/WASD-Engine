/**
 * The bpy runtime as users get it: the plugin downloads the release that it pins, checks and unpacks it under a data
 * folder whose path holds a space and characters outside ASCII, as user names do, and Blender renders, exports, and saves
 * in it (`wasdengine/blender/smoke.py`). Each run downloads the runtime again, a few hundred megabytes; the suite skips
 * on a computer that the release has no build for.
 */
import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nodeDownloadHost } from '@deepseek-ai/dsh-game-mcp/kit'
import { expect, it, onTestFinished } from 'vitest'
import { findOwnBpy, nodeBlenderSetupHost } from '../src/environment.ts'
import { Config } from '../src/index.ts'
import { bpyRuntime } from '../src/runtime.ts'

const SMOKE_TEST = fileURLToPath(new URL('../../../../wasdengine/blender/smoke.py', import.meta.url))
const offered = Config({ dataRoot: tmpdir() }).runtimePlatforms.includes(`${process.platform}-${process.arch}`)

it.skipIf(!offered)('downloads the pinned runtime, installs it, and runs Blender in it', { timeout: 30 * 60_000, retry: 0 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh blender ü 游戏 '))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 }))
  const dataRoot = join(root, 'data')
  // An empty package folder, so that a runtime that this checkout keeps does not stand in for the download.
  const bundledRoot = join(root, 'package')
  const settings = Config({ dataRoot })
  const setup = nodeBlenderSetupHost(64 * 1024)
  const runtime = bpyRuntime(settings, bundledRoot, { setup, downloads: nodeDownloadHost })
  onTestFinished(() => runtime.dispose())
  const { signal } = new AbortController()
  const received: number[] = []
  runtime.watch(() => {
    void runtime.view(signal).then((view) => { if (view.state === 'downloading') received.push(view.receivedBytes) })
  })

  expect(await runtime.install(signal)).toMatchObject({ state: 'ready' })
  expect(received.length).toBeGreaterThan(1)
  expect(received).toEqual([...received].sort((a, b) => a - b))
  expect(await readdir(join(dataRoot, 'downloads'))).toEqual([])

  const own = await findOwnBpy(settings, bundledRoot, setup)
  if (own === undefined) throw new Error('the plugin does not find the runtime that it installed')
  expect(own).toMatchObject({ directory: join(dataRoot, 'runtime', settings.runtimeVersion), bpy: settings.bpyVersion, packaged: false })
  const smoke = spawnSync(own.python, [
    '-I', '-B', SMOKE_TEST, '--runtime', own.directory, '--work', join(root, 'work'), '--bpy', settings.bpyVersion,
  ], { encoding: 'utf8' })
  expect(smoke.status, `${smoke.stdout}${smoke.stderr}`).toBe(0)
})
