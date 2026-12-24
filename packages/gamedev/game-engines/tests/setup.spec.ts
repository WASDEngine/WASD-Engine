/**
 * The chosen engines as tools of WASD Engine's set-up: which of them it shows, how their views become an installation's,
 * and that it tries a failed engine again.
 */
import { Context } from '@deepseek-ai/cordis'
import type { InstallationView } from '@deepseek-ai/dsh-game-tool-setup'
import ToolSetup, { type ToolSetupView } from '@deepseek-ai/dsh-game-tool-setup'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import GameEngines, { type GameEngineChoice, type GameEngineId, type GameEngineProvider, type GameEngineView } from '../src/index.ts'
import { engineSetup } from '../src/setup.ts'

const signal = new AbortController().signal

type EngineState = Omit<GameEngineView, 'id'>

/** The installation that the set-up reads of an engine, whose view each call replaces. */
function setup() {
  let current: GameEngineView | undefined
  const installation = engineSetup({
    view: async () => current,
    install: async () => ({ id: 'godot', state: 'ready' }),
    watch: () => () => {},
  })
  return {
    installation,
    show: async (view: EngineState | undefined): Promise<InstallationView> => {
      current = view === undefined ? undefined : { id: 'godot', ...view }
      return await installation.view(signal)
    },
  }
}

describe('an engine\'s installation', () => {
  it.each<[string, EngineState | undefined]>([
    ['that the user does not build games with', undefined],
    ['that this computer cannot run', { state: 'unsupported' }],
    ['whose license the user has not accepted', { state: 'missing', needs: 'agreement' }],
    ['that the user installs', { state: 'missing', needs: 'engine' }],
    ['that its own installer installs', { state: 'installing', progress: { phase: 'external' } }],
  ])('is left out for an engine %s', async (_what, view) => {
    expect(await setup().show(view)).toEqual({ state: 'unsupported' })
  })

  it('keeps the size of its download once the download ended', async () => {
    const { show } = setup()
    expect(await show({ state: 'missing' })).toEqual({ state: 'missing' })
    expect(await show({ state: 'installing' })).toEqual({ state: 'downloading', receivedBytes: 0 })
    expect(await show({ state: 'installing', progress: { phase: 'downloading', receivedBytes: 5, totalBytes: 8 } }))
      .toEqual({ state: 'downloading', receivedBytes: 5, totalBytes: 8 })
    expect(await show({ state: 'failed', message: 'The connection broke.' }))
      .toEqual({ state: 'failed', message: 'The connection broke.', receivedBytes: 5, totalBytes: 8 })
    for (const phase of ['verifying', 'extracting', 'preparing'] as const) {
      expect(await show({ state: 'installing', progress: { phase } })).toEqual({ state: 'installing', totalBytes: 8 })
    }
    expect(await show({ state: 'ready' })).toEqual({ state: 'ready', totalBytes: 8 })
  })

  it('tells of a server that has a wrong file', async () => {
    expect(await setup().show({ state: 'failed', message: 'It has another size.', wrongFile: true }))
      .toEqual({ state: 'failed', message: 'It has another size.', wrongFile: true, receivedBytes: 0 })
  })

  it('names no size for an engine that was there, and no reason where its plugin gives none', async () => {
    const { installation, show } = setup()
    expect(await show({ state: 'ready' })).toEqual({ state: 'ready' })
    expect(await show({ state: 'failed' })).toEqual({ state: 'failed', message: '', receivedBytes: 0 })
    expect(await installation.install(signal)).toEqual({ state: 'ready' })
  })
})

/** An engine plugin whose installation fails. */
function provider(id: GameEngineId, view: EngineState = { state: 'missing' }) {
  const listeners = new Set<() => void>()
  let current: GameEngineView = { id, ...view }
  const show = (next: EngineState): GameEngineView => {
    current = { id, ...next }
    for (const listener of listeners) listener()
    return current
  }
  return {
    id, show,
    view: vi.fn<GameEngineProvider['view']>(async () => current),
    install: vi.fn<GameEngineProvider['install']>(async () => show({ state: 'failed', message: 'The connection broke.' })),
    watch: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

async function start(engines: GameEngineChoice | null, background = true) {
  const ctx = new Context()
  const ended = new AbortController()
  onTestFinished(async () => {
    ended.abort()
    await ctx.fiber.dispose()
  })
  await ctx.plugin(TypertRegistry)
  const fiber = await ctx.plugin(GameEngines, { engines })
  await ctx.plugin(ToolSetup, { background, retryInitialMs: 20, retryMaxMs: 20 })
  const seen: ToolSetupView[] = []
  void (async () => { for await (const view of ctx.toolSetup.follow(ended.signal)) seen.push(view) })()
  const states = () => seen.at(-1)?.items.map(({ id, state, calls }) => [id, state, ...calls.map(({ prefix }) => prefix)])
  return { ctx, fiber, seen, states }
}

describe('in the set-up', () => {
  it('shows the chosen engines, tries a failed Godot again by itself, and Unreal Engine when the user asks', async () => {
    const { ctx, fiber, states } = await start('both')
    const godot = provider('godot')
    const unreal = provider('unreal')
    ctx.gameEngines.provide(godot)
    ctx.gameEngines.provide(unreal)
    await vi.waitFor(() => { expect(states()).toEqual([['godot', 'failed', 'godot_'], ['unreal', 'failed', 'unreal_']]) })
    await vi.waitFor(() => { expect(godot.install.mock.calls.length).toBeGreaterThan(3) })
    expect(unreal.install).toHaveBeenCalledOnce()
    await ctx.toolSetup.retry()
    await vi.waitFor(() => { expect(unreal.install).toHaveBeenCalledTimes(2) })
    await fiber.dispose()
    await vi.waitFor(() => { expect(states()).toEqual([]) })
  })

  it('tries an engine whose server has a wrong file again only when the user asks', async () => {
    const { ctx, seen } = await start('godot')
    const godot = provider('godot')
    godot.install.mockImplementation(async () => godot.show({ state: 'failed', message: 'It has another size.', wrongFile: true }))
    ctx.gameEngines.provide(godot)
    await vi.waitFor(() => { expect(seen.at(-1)?.items).toMatchObject([{ id: 'godot', state: 'failed', wrongFile: true }]) })
    const begun = godot.install.mock.calls.length
    // Ten of the waits after which another failure is tried again.
    await new Promise((resolve) => { setTimeout(resolve, 200) })
    expect(godot.install).toHaveBeenCalledTimes(begun)
    expect(godot.install.mock.calls.some(([, again]) => again === true)).toBe(false)
    await ctx.toolSetup.retry()
    await vi.waitFor(() => { expect(godot.install.mock.calls.slice(begun).map(([, again]) => again)).toEqual([true]) })
  })

  it('waits between two attempts although the engine tells of its failure more than once', async () => {
    const { ctx, states } = await start('godot')
    const godot = provider('godot')
    ctx.gameEngines.provide(godot)
    await vi.waitFor(() => { expect(states()).toEqual([['godot', 'failed', 'godot_', 'game_create_human']]) })
    const begun = performance.now()
    const before = godot.install.mock.calls.length
    await vi.waitFor(() => { expect(godot.install.mock.calls.length).toBeGreaterThan(before + 2) })
    // Timers may end a millisecond early.
    expect(performance.now() - begun).toBeGreaterThan((godot.install.mock.calls.length - before - 1) * 19)
  })

  it('asks nothing of an engine that the user does not build games with', async () => {
    const { ctx, seen, states } = await start('godot')
    const unreal = provider('unreal', { state: 'ready' })
    ctx.gameEngines.provide(unreal)
    ctx.gameEngines.provide(provider('godot', { state: 'ready' }))
    await vi.waitFor(() => { expect(states()).toEqual([['godot', 'ready', 'godot_', 'game_create_human']]) })
    expect(seen.length).toBeGreaterThan(0)
    expect(unreal.view).not.toHaveBeenCalled()
  })

  it('shows Godot before a choice only once an agent\'s call installs it', async () => {
    const { ctx, states } = await start(null, false)
    const godot = provider('godot')
    ctx.gameEngines.provide(godot)
    await vi.waitFor(() => { expect(states()).toEqual([]) })
    expect(godot.install).not.toHaveBeenCalled()
    godot.show({ state: 'installing', progress: { phase: 'downloading', receivedBytes: 1, totalBytes: 4 } })
    await vi.waitFor(() => { expect(states()).toEqual([['godot', 'downloading', 'godot_', 'game_create_human']]) })
  })
})
