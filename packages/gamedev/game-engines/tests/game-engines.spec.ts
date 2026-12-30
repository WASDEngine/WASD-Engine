/**
 * The Host owner of the choice of game engines, with providers that stand in for the engine plugins: which engines
 * agents get tools for and can use, when a chosen engine installs, which engine a project's game is made with, what the
 * window follows, and what its Remote refuses.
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

describe('the engines that agents can use', () => {
  it('are the ones they get tools for that are ready, and no other engine is looked at', async () => {
    const { service, save } = await start()
    const { signal } = new AbortController()
    expect(await service.usable(signal)).toEqual([])
    const unreal = provider('unreal', 'ready')
    const godot = provider('godot', 'installing')
    service.provide(unreal)
    service.provide(godot)
    expect(await service.usable(signal)).toEqual([])
    godot.change('ready')
    // The user has Unreal Engine for something else, and builds no games with it here.
    expect(await service.usable(signal)).toEqual(['godot'])
    expect(unreal.view).not.toHaveBeenCalled()
    save('both')
    expect(await service.usable(signal)).toEqual(['godot', 'unreal'])
    godot.view.mockRejectedValueOnce(new Error('The disk cannot be read.'))
    expect(await service.usable(signal)).toEqual(['unreal'])
  })

  it('are not told once the wait for them ends', async () => {
    const { service } = await start()
    const stop = new AbortController()
    const godot = provider('godot', 'ready')
    service.provide(godot)
    godot.view.mockImplementationOnce(async () => {
      stop.abort(new Error('The plugin stopped.'))
      throw new Error('The look ended.')
    })
    await expect(service.usable(stop.signal)).rejects.toThrow('The plugin stopped.')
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

describe('the engine that a game is made with', () => {
  /** A project folder that holds these files, each empty; a path that ends in `/` is a folder. */
  async function game(...paths: string[]): Promise<string> {
    const folder = await project()
    for (const path of paths) {
      await mkdir(join(folder, path.endsWith('/') ? path : join(path, '..')), { recursive: true })
      if (!path.endsWith('/')) await writeFile(join(folder, path), '')
    }
    return folder
  }

  it.each([
    ['godot', ['project.godot', 'player.gd']],
    ['unreal', ['Frogs.uproject', 'Content/']],
    ['godot', ['game/client/app/project.godot']],
    ['unreal', ['game/Frogs.uproject', 'game/samples/project.godot']],
    ['godot', ['project.godot', 'Frogs.uproject']],
    [undefined, ['index.html', 'src/main.ts', '._Frogs.uproject', 'project.godot/', 'one/two/three/four/project.godot']],
    [undefined, ['node_modules/kit/project.godot', '.agents/worktrees/jump/project.godot', 'Saved/Backup/Frogs.uproject']],
  ] as const)('is %s for one with the files %j', async (engine, paths) => {
    const { service } = await start('both')
    expect(await service.madeWith(await game(...paths), new AbortController().signal)).toBe(engine)
  })

  it('is the user\'s pick until the game has a project file, which tells more than the pick', async () => {
    const { service } = await start('both')
    const { signal } = new AbortController()
    const folder = await game('README.md')
    await service.pickForProject(folder, 'unreal')
    expect(await service.madeWith(folder, signal)).toBe('unreal')
    await writeFile(join(folder, 'project.godot'), '')
    expect(await service.madeWith(folder, signal)).toBe('godot')
  })

  it('is none for a folder that is gone, and not told once the wait for it ends', async () => {
    const { service } = await start('both')
    expect(await service.madeWith(join(await project(), 'gone'), new AbortController().signal)).toBeUndefined()
    await expect(service.madeWith(await game('project.godot'), AbortSignal.abort(new Error('The app closes.')))).rejects.toThrow('The app closes.')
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

  it.each([
    ['is cancelled', async (cancel: AbortController, follow: AsyncIterator<GameEnginesView>) => { cancel.abort(); await follow.next() }],
    ['closes', async (_cancel: AbortController, follow: AsyncIterator<GameEnginesView>) => { await follow.return?.() }],
  ])('has every engine\'s plugin look out for changes from outside, once per window, until the window %s', async (_end, end) => {
    const { service } = await start()
    const looksOut = (id: GameEngineId) => ({ ...provider(id), follow: vi.fn<(signal: AbortSignal) => void>() })
    const godot = looksOut('godot')
    const unreal = looksOut('unreal')
    service.provide(unreal)
    const cancel = new AbortController()
    const follow = service.follow(cancel.signal)[Symbol.asyncIterator]()
    await follow.next()
    expect(unreal.follow).toHaveBeenCalledOnce()
    // A plugin that starts later looks out as well, and the others go on.
    service.provide(godot)
    await follow.next()
    expect([godot, unreal].map(({ follow: { mock } }) => mock.calls.map(([signal]) => signal.aborted))).toEqual([[false], [false]])
    await end(cancel, follow)
    expect([godot, unreal].map(({ follow: { mock } }) => mock.calls.map(([signal]) => signal.aborted))).toEqual([[true], [true]])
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
    const accept = vi.fn((version: string, _notice: string | undefined, _signal: AbortSignal) => version === '2026-12-10'
      ? Promise.resolve({ id: 'unreal' as const, state: 'installing' as const })
      : Promise.reject(new Error('Read it again.')))
    service.provide({ ...unreal, accept })
    service.provide(provider('godot'))
    const { signal } = new AbortController()
    expect(await service.acceptTerms('unreal', '2026-12-10', 'unreal-exports-v1', signal)).toEqual({ id: 'unreal', state: 'installing' })
    expect(accept).toHaveBeenCalledExactlyOnceWith('2026-12-10', 'unreal-exports-v1', signal)
    // The window of an earlier version names no notice.
    await expect(service.acceptTerms('unreal', '2026-01-01', undefined, signal)).rejects.toMatchObject({ code: 'gateway/bad-request', message: 'Read it again.' })
    expect(accept).toHaveBeenLastCalledWith('2026-01-01', undefined, signal)
    await expect(service.acceptTerms('godot', '2026-12-10', 'unreal-exports-v1', signal)).rejects.toMatchObject({
      code: 'gateway/bad-request', message: 'The game engine godot has no license to accept.',
    })
    const cancelled = AbortSignal.abort(new Error('cancelled'))
    await expect(service.acceptTerms('unreal', '2026-01-01', 'unreal-exports-v1', cancelled)).rejects.toThrow('cancelled')
  })
})
