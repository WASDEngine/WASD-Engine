/**
 * The Host owner of the choice of game engines, with providers that stand in for the engine plugins: which engines
 * agents get tools for, when a chosen engine installs, which engine a project's game is made with, what the window
 * follows, and what its Remote refuses.
 */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import GameEngines, {
  type Config, type GameEngineChoice, type GameEngineId, type GameEngineProvider, type GameEngineState, type GameEnginesView,
  type GameEngineView,
} from '../src/index.ts'

/** Settle the promises that a synchronous call started. */
const settle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve) })

/** An engine plugin's side: its view, its installation, and who watches it. */
function provider(id: GameEngineId, state: GameEngineState = 'missing') {
  const listeners = new Set<() => void>()
  let current: GameEngineView = { id, state }
  const change = (next: GameEngineState): GameEngineView => {
    current = { id, state: next }
    for (const listener of listeners) listener()
    return current
  }
  return {
    id, listeners, change,
    view: vi.fn<GameEngineProvider['view']>(async () => current),
    install: vi.fn<GameEngineProvider['install']>(async () => change('ready')),
    watch: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

async function start(engines?: GameEngineChoice | null) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(TypertRegistry)
  const fiber = await ctx.plugin(GameEngines, engines === undefined ? {} : { engines })
  const changes = vi.fn()
  ctx.on('game-engines/changed', changes)
  return {
    ctx, fiber, changes, service: ctx.gameEngines,
    /** Change the setting as the Loader does for a saved one. */
    save: (value: GameEngineChoice | null, paths: readonly (readonly string[])[] = [['engines']]) => {
      updateVolatile((fiber.effectiveConfig as Config).engines, createVolatile(value))
      fiber.ctx.emit('loader/volatile-update', paths)
    },
    warnings: () => ctx.logger.buffer.filter(message => message.type === 'warn').map(message => String(message.args[0])),
  }
}

describe('the choice', () => {
  it.each([
    [undefined, undefined, [true, false]],
    [null, undefined, [true, false]],
    ['godot', ['godot'], [true, false]],
    ['unreal', ['unreal'], [false, true]],
    ['both', ['godot', 'unreal'], [true, true]],
  ] as const)('gives agents the tools of exactly the chosen engines, and Godot\'s before a choice (%s)', async (engines, chosen, offers) => {
    const { service } = await start(engines)
    expect(service.chosen()).toEqual(chosen)
    expect([service.offers('godot'), service.offers('unreal')]).toEqual(offers)
  })

  it('refuses a profile that names another engine', () => {
    expect(() => GameEngines.Config({ engines: 'unity' as 'godot' })).toThrow()
  })

  it('tells the engine plugins and the window when the setting changed, and nothing when another one did', async () => {
    const { service, changes, save } = await start()
    const seen = vi.fn()
    const unreal = provider('unreal')
    service.provide(unreal)
    unreal.listeners.add(seen)
    save('unreal', [['other'], ['other', 'engines']])
    expect(changes).not.toHaveBeenCalled()
    save('unreal', [['other'], ['engines']])
    expect(changes).toHaveBeenCalledOnce()
    expect(service.offers('unreal')).toBe(true)
  })
})

describe('the installation of a chosen engine', () => {
  it.each([
    ['missing', 1], ['failed', 1], ['installing', 0], ['ready', 0], ['unsupported', 0],
  ] as const)('starts when its plugin starts while it is %s: %i times', async (state, installs) => {
    const { service } = await start('unreal')
    const unreal = provider('unreal', state)
    service.provide(unreal)
    await settle()
    expect(unreal.view).toHaveBeenCalledOnce()
    expect(unreal.install).toHaveBeenCalledTimes(installs)
  })

  it('starts when the user chooses it, and not for an engine the user did not choose', async () => {
    const { service, save } = await start()
    const godot = provider('godot')
    const unreal = provider('unreal')
    service.provide(godot)
    service.provide(unreal)
    await settle()
    expect([godot.view, unreal.view].flatMap(view => view.mock.calls)).toEqual([])
    save('unreal')
    await settle()
    expect(unreal.install).toHaveBeenCalledOnce()
    expect(godot.install).not.toHaveBeenCalled()
    save('both')
    await settle()
    expect(godot.install).toHaveBeenCalledOnce()
    // Unreal Engine is ready by now.
    expect(unreal.install).toHaveBeenCalledOnce()
  })

  it('does not start again after it failed, until the choice changes', async () => {
    const { service, save } = await start('godot')
    const godot = provider('godot')
    godot.install.mockImplementation(async () => godot.change('failed'))
    service.provide(godot)
    await settle()
    expect(godot.install).toHaveBeenCalledOnce()
    save('both')
    await settle()
    expect(godot.install).toHaveBeenCalledTimes(2)
  })

  it('reports a provider that throws, but not the end of its own wait when the plugin stops', async () => {
    const { ctx, fiber, service, warnings } = await start('both')
    const godot = provider('godot')
    godot.install.mockRejectedValue(new Error('no space left'))
    service.provide(godot)
    await settle()
    expect(warnings()).toEqual(['game-engines: installing godot failed: no space left'])
    const unreal = provider('unreal')
    unreal.install.mockImplementation(signal => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(signal.reason as Error) })
    }))
    service.provide(unreal)
    await settle()
    const signal = unreal.install.mock.calls[0]![0]
    await fiber.dispose()
    await settle()
    expect(signal.reason).toEqual(new Error('The game engines plugin stopped.'))
    expect(warnings()).toHaveLength(1)
    expect(ctx.get('gameEngines')).toBeUndefined()
  })
})

/** A project's folder in a temporary folder of its own. */
async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-game-engines-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const folder = join(root, 'Space Frogs')
  await mkdir(folder)
  return folder
}

describe('the engine of a project', () => {
  it('is the one the user picked last, also for the Git worktree of one of its Sessions', async () => {
    const { ctx, service } = await start('both')
    const folder = await project()
    expect(await service.projectEngine(folder)).toBeUndefined()
    await service.pickForProject(folder, 'unreal')
    expect(JSON.parse(await readFile(join(folder, '.wasdengine', 'engine.json'), 'utf8'))).toEqual({ format: 1, engine: 'unreal' })
    expect(await service.projectEngine(folder)).toBe('unreal')
    expect(await service.projectEngine(join(folder, '.agents', 'worktrees', 'boost-pads'))).toBe('unreal')
    await service.pickForProject(folder, 'godot')
    expect(await service.projectEngine(folder)).toBe('godot')
    // WASD Engine's MCP server asks for the window.
    expect(await ctx.serial('game-mcp/project-engine', folder)).toBe('godot')
  })

  it('is none once the user builds no games with it, and again once they do', async () => {
    const { service, save } = await start('both')
    const folder = await project()
    await service.pickForProject(folder, 'unreal')
    save('godot')
    expect(await service.projectEngine(folder)).toBeUndefined()
    save('both')
    expect(await service.projectEngine(folder)).toBe('unreal')
  })

  it.each([
    ['is damaged', '{'], ['names an engine unknown here', '{"format":1,"engine":"unity"}'], ['has a later format', '{"format":2,"engine":"unreal"}'],
  ])('is none when its record %s, until the next pick', async (_case, record) => {
    const { service } = await start('both')
    const folder = await project()
    await mkdir(join(folder, '.wasdengine'))
    await writeFile(join(folder, '.wasdengine', 'engine.json'), record)
    expect(await service.projectEngine(folder)).toBeUndefined()
    await service.pickForProject(folder, 'unreal')
    expect(await service.projectEngine(folder)).toBe('unreal')
  })

  it('installs on the pick when it is missing or failed before, and not while it is there', async () => {
    const { service } = await start('both')
    const unreal = provider('unreal', 'ready')
    service.provide(unreal)
    const folder = await project()
    await service.pickForProject(folder, 'unreal')
    await settle()
    expect(unreal.install).not.toHaveBeenCalled()
    unreal.change('failed')
    await service.pickForProject(folder, 'unreal')
    await settle()
    expect(unreal.install).toHaveBeenCalledOnce()
    // No plugin provides Godot here; the pick is kept all the same.
    await service.pickForProject(folder, 'godot')
    expect(await service.projectEngine(folder)).toBe('godot')
  })

  it('is refused for a relative folder, and without the Settings service when it would join the choice, which leaves the earlier pick', async () => {
    const { service } = await start('godot')
    await expect(service.pickForProject('Space Frogs', 'godot')).rejects.toMatchObject({
      code: 'gateway/bad-request', message: 'projectDir must be an absolute path.',
    })
    const folder = await project()
    await expect(service.pickForProject(folder, 'unreal')).rejects.toMatchObject({ code: 'game-engines/settings-unavailable' })
    await expect(readFile(join(folder, '.wasdengine', 'engine.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    await service.pickForProject(folder, 'godot')
    await expect(service.pickForProject(folder, 'unreal')).rejects.toMatchObject({ code: 'game-engines/settings-unavailable' })
    expect(JSON.parse(await readFile(join(folder, '.wasdengine', 'engine.json'), 'utf8'))).toEqual({ format: 1, engine: 'godot' })
  })

  it('fails the creation of a project whose pick it cannot save, with a message that says so', async () => {
    const { ctx, service } = await start('godot')
    const folder = await project()
    await expect(ctx.parallel('workspace/game-project-created', folder, 'unreal')).rejects.toMatchObject({
      errors: [{
        message: 'The game engine picked for the project was not saved: '
          + 'The choice of game engines needs the Settings service and a profile entry.',
      }],
    })
    expect(await service.projectEngine(folder)).toBeUndefined()
  })

  it('is never written outside the project, nor into one that is gone', async () => {
    const { service } = await start('both')
    const folder = await project()
    const gone = join(folder, 'gone')
    await expect(service.pickForProject(gone, 'unreal')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(gone)).rejects.toMatchObject({ code: 'ENOENT' })
    await writeFile(join(folder, '.wasdengine'), '')
    await expect(service.pickForProject(folder, 'unreal')).rejects.toThrow('.wasdengine is not a folder.')
    const elsewhere = await project()
    const linked = await project()
    await symlink(elsewhere, join(linked, '.wasdengine'), 'junction')
    await expect(service.pickForProject(linked, 'unreal')).rejects.toThrow('.wasdengine is not a folder.')
    await expect(readFile(join(elsewhere, 'engine.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('is the one that a new project was created with', async () => {
    const { ctx, service } = await start('both')
    const folder = await project()
    await ctx.parallel('workspace/game-project-created', folder)
    expect(await service.projectEngine(folder)).toBeUndefined()
    await ctx.parallel('workspace/game-project-created', folder, 'unreal')
    expect(await service.projectEngine(folder)).toBe('unreal')
    await expect(ctx.parallel('workspace/game-project-created', folder, 'unity')).rejects.toMatchObject({
      errors: [{ message: 'WASD Engine builds no games with the game engine "unity".' }],
    })
    expect(await service.projectEngine(folder)).toBe('unreal')
  })
})

describe('the providers', () => {
  it('registers one per engine and withdraws it', async () => {
    const { service } = await start()
    const first = provider('godot', 'ready')
    const withdraw = service.provide(first)
    expect(() => service.provide(provider('godot'))).toThrow('Game engines plugin: godot already has a provider.')
    expect(first.listeners.size).toBe(1)
    withdraw()
    expect(first.listeners.size).toBe(0)
    await expect(service.installEngine('godot', new AbortController().signal)).rejects.toMatchObject({ code: 'gateway/bad-request' })
    service.provide(provider('godot', 'ready'))
    await expect(service.installEngine('godot', new AbortController().signal)).resolves.toMatchObject({ id: 'godot', state: 'ready' })
  })
})

describe('the gameEngines Remote', () => {
  it('follows the choice and every engine, Godot first, through each change until it is cancelled', async () => {
    const { service, save } = await start()
    const unreal = provider('unreal', 'ready')
    service.provide(unreal)
    const cancel = new AbortController()
    const follow = service.follow(cancel.signal)[Symbol.asyncIterator]()
    const next = async () => (await follow.next()).value as GameEnginesView
    expect(await next()).toEqual({ chosen: null, engines: [{ id: 'unreal', state: 'ready' }] })
    const withdraw = service.provide(provider('godot'))
    expect(await next()).toEqual({ chosen: null, engines: [{ id: 'godot', state: 'missing' }, { id: 'unreal', state: 'ready' }] })
    unreal.change('failed')
    expect(await next()).toEqual({ chosen: null, engines: [{ id: 'godot', state: 'missing' }, { id: 'unreal', state: 'failed' }] })
    unreal.change('ready')
    expect(await next()).toMatchObject({ engines: [{ id: 'godot' }, { id: 'unreal', state: 'ready' }] })
    save('unreal')
    expect(await next()).toMatchObject({ chosen: ['unreal'] })
    withdraw()
    expect(await next()).toEqual({ chosen: ['unreal'], engines: [{ id: 'unreal', state: 'ready' }] })
    cancel.abort()
    expect(await follow.next()).toEqual({ done: true, value: undefined })
  })

  it('shows an engine whose plugin cannot tell its state as failed, beside the others, and ends when it is cancelled meanwhile', async () => {
    const { service } = await start()
    const godot = provider('godot')
    godot.view.mockRejectedValueOnce(new Error('no space left'))
    service.provide(godot)
    service.provide(provider('unreal', 'ready'))
    const cancel = new AbortController()
    const follow = service.follow(cancel.signal)[Symbol.asyncIterator]()
    expect((await follow.next()).value).toEqual({
      chosen: null, engines: [{ id: 'godot', state: 'failed', message: 'no space left' }, { id: 'unreal', state: 'ready' }],
    })
    godot.view.mockImplementationOnce(() => {
      cancel.abort(new Error('closed'))
      return Promise.reject(new Error('aborted'))
    })
    godot.change('missing')
    await expect(follow.next()).rejects.toThrow('closed')
  })

  it('ends a follow when the plugin stops', async () => {
    const { fiber, service } = await start('godot')
    const follow = service.follow(new AbortController().signal)[Symbol.asyncIterator]()
    expect((await follow.next()).value).toEqual({ chosen: ['godot'], engines: [] })
    const ended = follow.next()
    await fiber.dispose()
    expect(await ended).toEqual({ done: true, value: undefined })
  })

  it('refuses a choice of no engine, and any choice without the Settings service', async () => {
    const { service } = await start('godot')
    await expect(service.choose([])).rejects.toMatchObject({ code: 'gateway/bad-request', message: 'Choose at least one game engine.' })
    await expect(service.choose(['unreal'])).rejects.toMatchObject({ code: 'game-engines/settings-unavailable' })
    expect(service.chosen()).toEqual(['godot'])
  })

  it('refuses a choice without a profile entry to save it in', async () => {
    const { ctx, service } = await start()
    const mutate = vi.fn()
    ctx.provide('settings', { mutate } as never)
    await expect(service.choose(['unreal'])).rejects.toMatchObject({ code: 'game-engines/settings-unavailable' })
    expect(mutate).not.toHaveBeenCalled()
  })

  it('installs an engine on request, chosen or not, and refuses one that no plugin provides', async () => {
    const { service } = await start('godot')
    const unreal = provider('unreal', 'failed')
    service.provide(unreal)
    const { signal } = new AbortController()
    expect(await service.installEngine('unreal', signal)).toEqual({ id: 'unreal', state: 'ready' })
    expect(unreal.install).toHaveBeenCalledExactlyOnceWith(signal, true)
    await expect(service.installEngine('godot', signal)).rejects.toMatchObject({
      code: 'gateway/bad-request', message: 'No plugin provides the game engine godot.',
    })
  })

  it('records the acceptance of an engine\'s license with its provider, and refuses one without a license', async () => {
    const { service } = await start('unreal')
    const unreal = provider('unreal', 'missing')
    const accept = vi.fn((version: string, _signal: AbortSignal) => version === '2026-12-10'
      ? Promise.resolve({ id: 'unreal' as const, state: 'installing' as const })
      : Promise.reject(new Error('Read it again.')))
    service.provide({ ...unreal, accept })
    service.provide(provider('godot'))
    const { signal } = new AbortController()
    expect(await service.acceptTerms('unreal', '2026-12-10', signal)).toEqual({ id: 'unreal', state: 'installing' })
    expect(accept).toHaveBeenCalledExactlyOnceWith('2026-12-10', signal)
    await expect(service.acceptTerms('unreal', '2026-01-01', signal)).rejects.toMatchObject({ code: 'gateway/bad-request', message: 'Read it again.' })
    await expect(service.acceptTerms('godot', '2026-12-10', signal)).rejects.toMatchObject({
      code: 'gateway/bad-request', message: 'The game engine godot has no license to accept.',
    })
    const cancelled = AbortSignal.abort(new Error('cancelled'))
    await expect(service.acceptTerms('unreal', '2026-01-01', cancelled)).rejects.toThrow('cancelled')
  })
})
