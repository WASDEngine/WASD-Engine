/**
 * The service of the set-up: when tools install in the background, what a window follows, the user's Try again, the
 * installation it makes for a plugin, that a provider's disposer withdraws its tool, and the deletion of the data
 * folders of removed tools at the start.
 */
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import ToolSetup, { type Config, type ToolSetupView } from '../src/index.ts'
import { fakeInstallation, settle } from './fixtures.ts'

const calls = [{ prefix: 'mcp__wasd_blender__' }]
const FAILED = { state: 'failed', message: 'The connection broke.', receivedBytes: 4 } as const

async function start(config: Partial<Config> = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(TypertRegistry)
  const fiber = await ctx.plugin(ToolSetup, config)
  const service = ctx.toolSetup
  return {
    ctx, fiber, service,
    /** Follow the set-up as a window does; `seen` ends with the latest view. */
    follow: () => {
      const ended = new AbortController()
      onTestFinished(() => { ended.abort() })
      const seen: ToolSetupView[] = []
      const done = (async () => { for await (const view of service.follow(ended.signal)) seen.push(view) })()
      return { seen, done, close: () => { ended.abort() }, states: () => seen.at(-1)?.items.map(({ id, state }) => `${id}: ${state}`) }
    },
    problems: () => ctx.logger.buffer.filter(({ type }) => type === 'warn' || type === 'error').map(({ args }) => String(args[0])),
  }
}

describe('the configuration', () => {
  it('installs nothing by itself unless a profile asks for it, and deletes nothing', () => {
    expect(ToolSetup.Config({})).toEqual({ background: false, retryInitialMs: 60_000, retryMaxMs: 3_600_000, removedToolData: [] })
  })

  it('refuses a longest wait below the first one', async () => {
    await expect(start({ retryInitialMs: 10, retryMaxMs: 9 })).rejects.toThrow('retryMaxMs (9) must be at least retryInitialMs (10)')
  })

  it.each(['gimp', parse(tmpdir()).root])('refuses %j among the data folders of removed tools', async (folder) => {
    await expect(start({ removedToolData: [folder] })).rejects.toThrow(
      `Tool set-up plugin: removedToolData must hold absolute folders other than a root, got ${JSON.stringify(folder)}.`,
    )
  })
})

describe('the data folders of removed tools', () => {
  it('go in the background of the start', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-tool-setup-removed-')))
    onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
    for (const name of ['gimp', 'supercollider', 'blender']) {
      mkdirSync(join(home, name, 'payload'), { recursive: true })
      writeFileSync(join(home, name, 'payload', 'worker'), 'data\n')
    }
    const { fiber, problems } = await start({ removedToolData: [join(home, 'gimp'), join(home, 'supercollider')] })
    await vi.waitFor(() => { expect(readdirSync(home)).toEqual(['blender']) })
    await fiber.dispose()
    expect(problems()).toEqual([])
  })
})

describe('in the background', () => {
  it('installs Blender, MakeHuman, and the animations one after another, once a window follows them', async () => {
    const { service, follow } = await start({ background: true })
    const tools = { blender: fakeInstallation(), makehuman: fakeInstallation(), animations: fakeInstallation() }
    service.provide({ id: 'animations', installation: tools.animations, calls })
    service.provide({ id: 'makehuman', installation: tools.makehuman, calls })
    service.provide({ id: 'blender', installation: tools.blender, calls })
    await settle()
    const installs = (): number[] => Object.values(tools).map(({ install }) => install.mock.calls.length)
    expect(installs()).toEqual([0, 0, 0])
    const window = follow()
    await vi.waitFor(() => { expect(window.states()).toEqual(['blender: downloading', 'makehuman: waiting', 'animations: waiting']) })
    expect(installs()).toEqual([1, 0, 0])
    await tools.blender.end({ state: 'ready' })
    expect(installs()).toEqual([1, 1, 0])
    await tools.makehuman.end(FAILED)
    expect(installs()).toEqual([1, 1, 1])
    await tools.animations.end({ state: 'ready' })
    await vi.waitFor(() => { expect(window.states()).toEqual(['blender: ready', 'makehuman: failed', 'animations: ready']) })
    // A second window starts nothing again.
    const second = follow()
    await vi.waitFor(() => { expect(second.seen).toHaveLength(1) })
    expect(installs()).toEqual([1, 1, 1])
  })

  it('ends with the plugin, also while a tool installs', async () => {
    const { service, follow, fiber, problems } = await start({ background: true })
    const blender = fakeInstallation()
    service.provide({ id: 'blender', installation: blender, calls })
    const window = follow()
    await vi.waitFor(() => { expect(blender.install).toHaveBeenCalledOnce() })
    await fiber.dispose()
    await window.done
    expect(blender.watchers.size).toBe(1)
    expect(problems()).toEqual([])
  })

  it('reports an installation that breaks the set-up', async () => {
    const { service, follow, problems } = await start({ background: true })
    const blender = fakeInstallation()
    blender.view.mockResolvedValue(undefined as never)
    service.provide({ id: 'blender', installation: blender, calls })
    follow().done.catch(() => undefined)
    await vi.waitFor(() => { expect(problems()).toEqual([expect.stringMatching(/^game-tool-setup: the set-up stopped: /u)]) })
  })
})

describe('on demand', () => {
  it('installs nothing, and shows a tool only once an agent\'s call installs it', async () => {
    const { service, follow } = await start()
    const blender = fakeInstallation()
    service.provide({ id: 'blender', installation: blender, calls })
    const window = follow()
    await vi.waitFor(() => { expect(window.seen).toEqual([{ items: [] }]) })
    blender.show({ state: 'downloading', receivedBytes: 2, totalBytes: 8 })
    await vi.waitFor(() => {
      expect(window.seen.at(-1)).toEqual({ items: [{ id: 'blender', state: 'downloading', receivedBytes: 2, totalBytes: 8, calls }] })
    })
    expect(blender.install).not.toHaveBeenCalled()
  })
})

describe('an installation that the service makes', () => {
  it('finds and installs the tool with the plugin\'s steps', async () => {
    const { service, follow } = await start({ background: true })
    let there = false
    const installation = service.installation({
      look: () => Promise.resolve(there ? 'ready' : 'missing'),
      install: (progress) => {
        progress.downloading(8, 8)
        there = true
        return Promise.resolve()
      },
    })
    onTestFinished(() => installation.dispose())
    service.provide({ id: 'blender', installation, calls })
    const window = follow()
    await vi.waitFor(() => {
      expect(window.seen.at(-1)).toEqual({ items: [{ id: 'blender', state: 'ready', receivedBytes: 8, totalBytes: 8, calls }] })
    })
  })
})

describe('a window that follows', () => {
  it('gets at most one view in 250 ms however often a download tells its progress, and the latest one at the end', async () => {
    const { service, follow } = await start()
    const blender = fakeInstallation({ state: 'downloading', receivedBytes: 0, totalBytes: 100 })
    service.provide({ id: 'blender', installation: blender, calls })
    const window = follow()
    await vi.waitFor(() => { expect(window.seen).toHaveLength(1) })
    for (let receivedBytes = 1; receivedBytes <= 100; receivedBytes += 1) {
      blender.show({ state: 'downloading', receivedBytes, totalBytes: 100 })
      await settle()
    }
    await vi.waitFor(() => { expect(window.seen.at(-1)?.items[0]?.receivedBytes).toBe(100) })
    expect(window.seen.length).toBeLessThan(5)
    window.close()
    await window.done
  })
})

describe('a provider', () => {
  it('cannot register a tool twice, and its disposer withdraws the tool and its watcher', async () => {
    const { service, follow } = await start()
    const blender = fakeInstallation({ state: 'ready' })
    const withdraw = service.provide({ id: 'blender', installation: blender, calls })
    expect(() => service.provide({ id: 'blender', installation: fakeInstallation(), calls })).toThrow('blender already has a provider')
    const window = follow()
    await vi.waitFor(() => { expect(window.states()).toEqual(['blender: ready']) })
    withdraw()
    expect(blender.watchers.size).toBe(0)
    await vi.waitFor(() => { expect(window.states()).toEqual([]) })
    service.provide({ id: 'blender', installation: blender, calls })()
  })
})

describe('a failed tool', () => {
  it('is tried again after a while, but Unreal Engine only when the user asks', async () => {
    const { service, follow } = await start({ background: true, retryInitialMs: 20, retryMaxMs: 20 })
    const godot = fakeInstallation()
    const unreal = fakeInstallation(FAILED)
    service.provide({ id: 'godot', installation: godot, calls: [{ prefix: 'godot_' }] })
    service.provide({ id: 'unreal', installation: unreal, calls: [{ prefix: 'unreal_' }] })
    const window = follow()
    for (let attempt = 1; attempt < 4; attempt += 1) {
      await vi.waitFor(() => { expect(godot.install).toHaveBeenCalledTimes(attempt) })
      await godot.end(FAILED)
    }
    await vi.waitFor(() => { expect(window.states()).toEqual(['godot: downloading', 'unreal: failed']) })
    expect(unreal.install).not.toHaveBeenCalled()
    await service.retry()
    expect(unreal.install).toHaveBeenCalledOnce()
  })
})

describe('the user\'s Try again', () => {
  it('installs every failed tool at once, also beside one that installs, and no other', async () => {
    const { service, follow } = await start({ background: true })
    const tools = { blender: fakeInstallation(), makehuman: fakeInstallation(), animations: fakeInstallation({ state: 'ready' }) }
    for (const id of ['blender', 'makehuman', 'animations'] as const) service.provide({ id, installation: tools[id], calls })
    const window = follow()
    await vi.waitFor(() => { expect(tools.blender.install).toHaveBeenCalledOnce() })
    await tools.blender.end(FAILED)
    expect(tools.makehuman.install).toHaveBeenCalledOnce()
    await service.retry()
    expect(tools.blender.install).toHaveBeenCalledTimes(2)
    // A lane's own attempt, and the user's, which also asks a server again that had a wrong file.
    expect(tools.blender.install.mock.calls.map(([, again]) => again)).toEqual([false, true])
    await vi.waitFor(() => { expect(window.states()).toEqual(['blender: downloading', 'makehuman: downloading', 'animations: ready']) })
    expect(tools.makehuman.install).toHaveBeenCalledOnce()
    expect(tools.animations.install).not.toHaveBeenCalled()
  })

  it('works without the background', async () => {
    const { service } = await start()
    const blender = fakeInstallation(FAILED)
    service.provide({ id: 'blender', installation: blender, calls })
    await service.retry()
    expect(blender.install).toHaveBeenCalledOnce()
  })
})
