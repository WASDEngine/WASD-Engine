/**
 * The engines beside Godot: their registration, which engine a project folder belongs to, and the readiness that a
 * Session's follow stream reports while games, folders, engines, and the user's choice change.
 */
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GameEngineId } from '@deepseek-ai/dsh-game-engines'
import { GameEngines, type EngineReadiness, type FollowedSession } from '../src/engines.ts'
import type { GodotRuntimeKind, GodotRuntimeView } from '../src/types.ts'
import { scratch, writeProject, type Scratch } from './helpers.ts'
import { ENGINE_READY, FakeEngine, writeEngineProject } from './other-engine.ts'

const signal = new AbortController().signal
const GODOT: GodotRuntimeView = { kind: 'libgodot', state: 'ready', version: '4.8-wasd.2' }
/** The views of engines that a game cannot start on yet, which the Game tab names. */
const GODOT_MISSING: GodotRuntimeView = { state: 'missing' }
const UNREAL_MISSING: GodotRuntimeView = { kind: 'unreal', state: 'missing' }

let dir: Scratch
beforeEach(async () => { dir = await scratch('engines') })
afterEach(() => dir.cleanup())

/** Godot's readiness, whose view and watchers a spec holds. */
class Godot implements EngineReadiness {
  current = GODOT
  readonly listeners = new Set<() => void>()
  async view(): Promise<GodotRuntimeView> { return this.current }
  latest(): GodotRuntimeView { return this.current }
  watch(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  publish(view: GodotRuntimeView): void {
    this.current = view
    for (const listener of [...this.listeners]) listener()
  }
}

/** A Session that a stream follows: its folder and the engine of its game. */
class Followed implements FollowedSession {
  runs: GodotRuntimeKind | undefined
  readonly listeners = new Set<() => void>()
  constructor(public folder: FollowedSession['folder']) {}
  running(): GodotRuntimeKind | undefined { return this.runs }
  watch(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Report a change of the Session's game. */
  play(kind: GodotRuntimeKind): void {
    this.runs = kind
    for (const listener of [...this.listeners]) listener()
  }
}

/** The engines with Godot chosen or not, the engines picked for folders, and the other engine's plugin. */
function setup(options: { readonly godotChosen?: boolean } = {}) {
  const godot = new Godot()
  const choice = { godot: options.godotChosen ?? true }
  const picks = new Map<string, GameEngineId>()
  const engines = new GameEngines(godot, () => choice.godot, async folder => picks.get(folder))
  return { godot, choice, picks, engines, unreal: new FakeEngine(dir.fakeGodot, dir.root) }
}

/** A folder in the scratch folder. */
async function folder(name: string): Promise<string> {
  const path = join(dir.root, name)
  await mkdir(path, { recursive: true })
  return path
}

/** Let the looks at a folder that a change started settle. */
const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 50) })

/** The view that a Session's stream starts with, which watches the readiness first. */
async function first(engines: GameEngines, session: FollowedSession, followed: AbortSignal = signal): Promise<GodotRuntimeView> {
  const readiness = engines.follow(session)
  const unwatch = readiness.watch(() => {})
  try {
    return await readiness.view(followed)
  } finally {
    unwatch()
  }
}

describe('registration', () => {
  it('finds an engine until its disposer withdraws it, and refuses a second plugin of the same engine', () => {
    const { engines, unreal } = setup()
    expect(engines.find('unreal')).toBeUndefined()
    const withdraw = engines.register(unreal)
    expect(engines.find('unreal')).toBe(unreal)
    expect(engines.find('libgodot')).toBeUndefined()
    expect(() => engines.register(new FakeEngine(dir.fakeGodot, dir.root))).toThrow('Godot plugin: the engine unreal is already registered.')
    expect(unreal.listeners.size).toBe(1)
    withdraw()
    expect(engines.find('unreal')).toBeUndefined()
    expect(unreal.listeners.size).toBe(0)
    engines.register(unreal)
    expect(engines.find('unreal')).toBe(unreal)
  })
})

describe('the engine of a project', () => {
  it('prefers Godot when the same folder holds both projects', async () => {
    const { engines, unreal } = setup()
    engines.register(unreal)
    const world = await writeEngineProject(join(dir.root, 'world'))
    const both = await writeEngineProject(await writeProject(join(dir.root, 'both')))
    expect(await engines.engineOf(world, undefined, signal)).toBe(unreal)
    expect(await engines.engineOf(dir.root, 'world', signal)).toBe(unreal)
    expect(await engines.engineOf(both, undefined, signal)).toBeUndefined()
    expect(await engines.engineOf(dir.root, 'both', signal)).toBeUndefined()
    expect(await engines.engineOf(await folder('empty'), undefined, signal)).toBeUndefined()
  })

  it('uses a nearer engine project before a Godot sample unless the request names the sample', async () => {
    const { engines, unreal } = setup()
    engines.register(unreal)
    const world = await writeEngineProject(join(dir.root, 'world'))
    const sample = await writeProject(join(world, 'Samples', 'example'))
    expect(await engines.engineOf(world, undefined, signal)).toBe(unreal)
    expect(await engines.project(world, undefined, signal)).toMatchObject({ engine: 'unreal', dir: world })
    expect(await engines.project(world, 'Samples/example', signal)).toMatchObject({ engine: 'godot', dir: sample })
    // The two nearest projects can be in different folders at the same depth.
    unreal.project = async () => ({ dir: join(world, 'Games', 'another') })
    expect(await engines.project(world, undefined, signal)).toMatchObject({ engine: 'godot', dir: sample })
  })

  it('is not looked for while no other engine is registered', async () => {
    const { engines } = setup()
    expect(await engines.engineOf(dir.root, undefined, AbortSignal.abort(new Error('left')))).toBeUndefined()
  })

  it('passes on every failure but a missing Godot project', async () => {
    const { engines, unreal } = setup()
    engines.register(unreal)
    await expect(engines.engineOf(dir.root, undefined, AbortSignal.abort(new Error('left')))).rejects.toThrow('left')
  })
})

describe('a project whichever engine made it', () => {
  it('comes with its engine, folder, and name, and is Godot\'s in a folder that holds both', async () => {
    const { engines, unreal } = setup()
    engines.register(unreal)
    const world = await writeEngineProject(join(dir.root, 'world'))
    const both = await writeEngineProject(await writeProject(join(dir.root, 'both')))
    expect(await engines.project(dir.root, 'world', signal)).toEqual({ engine: 'unreal', dir: world, name: 'Fake world' })
    expect(await engines.project(world, undefined, signal)).toEqual({ engine: 'unreal', dir: world, name: 'Fake world' })
    expect(await engines.project(both, undefined, signal)).toMatchObject({ engine: 'godot', dir: both })
  })

  it('names what each engine\'s project holds when there is none, but only of engines the user builds with', async () => {
    const { engines, unreal } = setup()
    const empty = await folder('empty')
    await expect(engines.project(empty, '.', signal)).rejects.toThrow(`No project.godot in ${empty}; pass the folder`)
    engines.register(unreal)
    await expect(engines.project(empty, '.', signal)).rejects.toMatchObject({
      name: 'GodotProjectError',
      directory: empty,
      message: `No game project in ${empty}: it holds neither project.godot nor a .engineproject file. Pass the folder of the game's project, or create the project first.`,
    })
    unreal.wanted = false
    await expect(engines.project(empty, '.', signal)).rejects.toThrow(`No project.godot in ${empty}; pass the folder`)
  })
})

describe('the readiness a Session\'s stream reports', () => {
  it('is that of the engine whose game the Session runs or ran, whatever its folder holds', async () => {
    const { engines, unreal } = setup()
    engines.register(unreal)
    const session = new Followed(async () => dir.root)
    await writeProject(join(dir.root, 'game'))
    session.runs = 'unreal'
    const unrealGame = engines.follow(session)
    expect(await unrealGame.view(signal)).toBe(ENGINE_READY)
    expect(unrealGame.latest()).toBe(ENGINE_READY)
    const world = new Followed(async () => await writeEngineProject(join(dir.root, 'world')))
    world.runs = 'libgodot'
    expect(await engines.follow(world).view(signal)).toBe(GODOT)
  })

  it('is Godot\'s for the game of an engine whose plugin is gone', async () => {
    const { engines, unreal } = setup()
    const withdraw = engines.register(unreal)
    const session = new Followed(async () => dir.root)
    session.runs = 'unreal'
    withdraw()
    expect(await engines.follow(session).view(signal)).toBe(GODOT)
  })

  it('is that of the engine whose project the folder holds, and Godot\'s without another engine', async () => {
    const { engines, unreal, godot, choice } = setup()
    godot.current = GODOT_MISSING
    unreal.current = UNREAL_MISSING
    const world = await writeEngineProject(join(dir.root, 'world'))
    const looked = vi.fn(async () => world)
    expect(await first(engines, new Followed(looked))).toBe(GODOT_MISSING)
    expect(looked).not.toHaveBeenCalled()
    engines.register(unreal)
    // The folder's project decides, also when the user builds games with Godot alone.
    unreal.wanted = false
    expect(await first(engines, new Followed(looked))).toBe(UNREAL_MISSING)
    const game = await writeProject(join(dir.root, 'game'))
    choice.godot = false
    unreal.wanted = true
    expect(await first(engines, new Followed(async () => game))).toBe(GODOT_MISSING)
  })

  it('tells of C++ code that no build of the engine runs, until the engine is ready or the Session ran a game', async () => {
    const { engines, unreal } = setup()
    unreal.current = UNREAL_MISSING
    engines.register(unreal)
    const world = await writeEngineProject(join(dir.root, 'world'))
    const session = new Followed(async () => world)
    expect(await first(engines, session)).toBe(UNREAL_MISSING)
    unreal.coded.add(world)
    const readiness = engines.follow(session)
    const unwatch = readiness.watch(() => {})
    expect(await readiness.view(signal)).toEqual({ ...UNREAL_MISSING, cppCode: true })
    const failed: GodotRuntimeView = { kind: 'unreal', state: 'failed', message: 'the disk is full' }
    unreal.publish(failed)
    expect(readiness.latest()).toEqual({ ...failed, cppCode: true })
    session.runs = 'unreal'
    expect(readiness.latest()).toBe(failed)
    session.runs = undefined
    unreal.publish(ENGINE_READY)
    expect(readiness.latest()).toBe(ENGINE_READY)
    unwatch()
    unreal.current = UNREAL_MISSING
    const empty = await folder('empty')
    unreal.coded.add(empty)
    expect(await first(engines, new Followed(async () => empty))).toEqual(GODOT)
  })

  it.each([
    ['Godot alone', true, false, GODOT_MISSING],
    ['both engines', true, true, GODOT_MISSING],
    ['the other engine alone', false, true, UNREAL_MISSING],
    ['neither, such as an engine without a plugin', false, false, GODOT_MISSING],
  ])('follows the choice of %s for a folder without a project, one that is gone, or one that cannot be read', async (_choice, godotChosen, wanted, expected) => {
    const { engines, unreal, godot } = setup({ godotChosen })
    godot.current = GODOT_MISSING
    unreal.current = UNREAL_MISSING
    unreal.wanted = wanted
    engines.register(unreal)
    const empty = await folder('empty')
    expect(await first(engines, new Followed(async () => empty))).toBe(expected)
    expect(await first(engines, new Followed(async () => join(empty, 'gone')))).toBe(expected)
    expect(await first(engines, new Followed(async () => undefined))).toBe(expected)
    expect(await first(engines, new Followed(async () => { throw new Error('the disk does not answer') }))).toBe(expected)
  })
})

describe('the engine that the user picked for a project', () => {
  it('is the one its empty folder is for, whichever engines they build games with', async () => {
    const { engines, unreal, godot, choice, picks } = setup()
    godot.current = GODOT_MISSING
    unreal.current = UNREAL_MISSING
    engines.register(unreal)
    const world = await folder('world')
    expect(await first(engines, new Followed(async () => world))).toBe(GODOT_MISSING)
    picks.set(world, 'unreal')
    expect(await first(engines, new Followed(async () => world))).toBe(UNREAL_MISSING)
    choice.godot = false
    const game = await folder('game')
    expect(await first(engines, new Followed(async () => game))).toBe(UNREAL_MISSING)
    picks.set(game, 'godot')
    expect(await first(engines, new Followed(async () => game))).toBe(GODOT_MISSING)
  })

  it('gives way to the project that the folder holds', async () => {
    const { engines, unreal, godot, picks } = setup()
    godot.current = GODOT_MISSING
    unreal.current = UNREAL_MISSING
    engines.register(unreal)
    const game = await writeProject(join(dir.root, 'game'))
    picks.set(game, 'unreal')
    expect(await first(engines, new Followed(async () => game))).toBe(GODOT_MISSING)
    const world = await writeEngineProject(join(dir.root, 'world'))
    picks.set(world, 'godot')
    expect(await first(engines, new Followed(async () => world))).toBe(UNREAL_MISSING)
  })
})

describe('the first view of a stream', () => {
  it('does not wait for the look at the folder while every engine that the user builds games with is ready', async () => {
    const { engines, unreal } = setup()
    engines.register(unreal)
    const world = await writeEngineProject(join(dir.root, 'world'))
    const looking = Promise.withResolvers<string>()
    const readiness = engines.follow(new Followed(() => looking.promise))
    const changed = vi.fn()
    const unwatch = readiness.watch(changed)
    expect(await readiness.view(signal)).toBe(GODOT)
    expect(changed).not.toHaveBeenCalled()
    looking.resolve(world)
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(1) })
    expect(readiness.latest()).toBe(ENGINE_READY)
    unwatch()
    // An engine that the user does not build games with keeps no view waiting.
    unreal.wanted = false
    unreal.current = UNREAL_MISSING
    expect(await first(engines, new Followed(() => new Promise(() => {})))).toBe(GODOT)
  })

  it.each([
    ['the one whose project the folder holds', GODOT, UNREAL_MISSING],
    ['another one', GODOT_MISSING, ENGINE_READY],
  ])('waits for it while %s is not ready, and ends with the stream', async (_engine, godotView, unrealView) => {
    const { engines, unreal, godot } = setup()
    godot.current = godotView
    unreal.current = unrealView
    engines.register(unreal)
    const world = await writeEngineProject(join(dir.root, 'world'))
    const looking = Promise.withResolvers<string>()
    const session = new Followed(() => looking.promise)
    const settled = vi.fn()
    const view = first(engines, session).finally(settled)
    const ended = new AbortController()
    const left = first(engines, session, ended.signal)
    await settle()
    expect(settled).not.toHaveBeenCalled()
    ended.abort(new Error('the tab closed'))
    await expect(left).rejects.toThrow('the tab closed')
    looking.resolve(world)
    expect(await view).toBe(unrealView)
  })

  it('does not wait for it once the Session ran a game', async () => {
    const { engines, unreal } = setup()
    unreal.current = UNREAL_MISSING
    engines.register(unreal)
    const session = new Followed(() => new Promise(() => {}))
    session.runs = 'unreal'
    expect(await first(engines, session)).toBe(UNREAL_MISSING)
  })
})

describe('watching the readiness', () => {
  it('reports each engine\'s changes and a game of another engine, and nothing once the stream ended', async () => {
    const { engines, unreal, godot } = setup()
    engines.register(unreal)
    const world = await writeEngineProject(join(dir.root, 'world'))
    const session = new Followed(async () => world)
    const readiness = engines.follow(session)
    const changed = vi.fn()
    const unwatch = readiness.watch(changed)
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(1) })
    const installing: GodotRuntimeView = { kind: 'unreal', state: 'installing' }
    unreal.publish(installing)
    expect(changed).toHaveBeenCalledTimes(2)
    expect(readiness.latest()).toBe(installing)
    // A game of the engine that the stream reports changes nothing, nor does its pausing or ending.
    session.play('unreal')
    session.play('unreal')
    expect(changed).toHaveBeenCalledTimes(2)
    session.play('libgodot')
    expect(changed).toHaveBeenCalledTimes(3)
    expect(readiness.latest()).toBe(GODOT)
    godot.publish({ ...GODOT, state: 'missing' })
    expect(changed).toHaveBeenCalledTimes(4)
    expect(readiness.latest()).toMatchObject({ state: 'missing' })
    unwatch()
    unreal.publish(ENGINE_READY)
    godot.publish(GODOT)
    session.play('unreal')
    engines.changed()
    await settle()
    expect(changed).toHaveBeenCalledTimes(4)
    expect([session.listeners.size, godot.listeners.size]).toEqual([0, 0])
  })

  it('looks at the folder again when an engine comes or goes and when the user chose other engines', async () => {
    const { engines, unreal, choice } = setup()
    const session = new Followed(async () => dir.root)
    const readiness = engines.follow(session)
    expect(await readiness.view(signal)).toBe(GODOT)
    const changed = vi.fn()
    readiness.watch(changed)
    unreal.wanted = false
    const withdraw = engines.register(unreal)
    await settle()
    expect(changed).not.toHaveBeenCalled()
    expect(readiness.latest()).toBe(GODOT)
    // The user chooses the other engine instead of Godot.
    choice.godot = false
    unreal.wanted = true
    engines.changed()
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(1) })
    expect(readiness.latest()).toBe(ENGINE_READY)
    // A Godot project in the folder decides over the choice.
    await writeProject(join(dir.root, 'game'))
    engines.changed()
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(2) })
    expect(readiness.latest()).toBe(GODOT)
    await rm(join(dir.root, 'game'), { recursive: true })
    engines.changed()
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(3) })
    expect(readiness.latest()).toBe(ENGINE_READY)
    withdraw()
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(4) })
    expect(readiness.latest()).toBe(GODOT)
  })

  it('reports that the project has C++ code by now when it looks again', async () => {
    const { engines, unreal } = setup()
    unreal.current = UNREAL_MISSING
    engines.register(unreal)
    const world = await writeEngineProject(join(dir.root, 'world'))
    const readiness = engines.follow(new Followed(async () => world))
    const changed = vi.fn()
    readiness.watch(changed)
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(1) })
    unreal.coded.add(world)
    engines.changed()
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(2) })
    expect(readiness.latest()).toEqual({ ...UNREAL_MISSING, cppCode: true })
  })

  it('has the engine of the folder look out for changes from outside, once for each stream and until that ends', async () => {
    const { engines, unreal } = setup()
    engines.register(unreal)
    const world = await writeEngineProject(join(dir.root, 'world'))
    const unwatch = engines.follow(new Followed(async () => world)).watch(() => {})
    await vi.waitFor(() => { expect(unreal.lookouts).toHaveLength(1) })
    engines.changed()
    await settle()
    const other = engines.follow(new Followed(async () => world)).watch(() => {})
    await vi.waitFor(() => { expect(unreal.lookouts).toHaveLength(2) })
    unwatch()
    expect(unreal.lookouts.map(({ aborted }) => aborted)).toEqual([true, false])
    other()
    const game = await writeProject(join(dir.root, 'game'))
    engines.follow(new Followed(async () => game)).watch(() => {})
    await settle()
    expect(unreal.lookouts.map(({ aborted }) => aborted)).toEqual([true, true])
  })

  it('keeps the engine it shows when the folder cannot be looked at, and abandons the look of a stream that ended', async () => {
    const { engines, unreal } = setup()
    engines.register(unreal)
    const world = await writeEngineProject(join(dir.root, 'world'))
    const session = new Followed(async () => world)
    const readiness = engines.follow(session)
    const changed = vi.fn()
    const unwatch = readiness.watch(changed)
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(1) })
    session.folder = async () => { throw new Error('the Session log cannot be read') }
    engines.changed()
    await settle()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(readiness.latest()).toBe(ENGINE_READY)
    const looks: AbortSignal[] = []
    session.folder = async (looking) => {
      looks.push(looking)
      return await new Promise<string>((_resolve, reject) => { looking.addEventListener('abort', () => { reject(new Error('the stream ended')) }) })
    }
    engines.changed()
    await vi.waitFor(() => { expect(looks.map(look => look.aborted)).toEqual([false]) })
    unwatch()
    expect(looks.map(look => look.aborted)).toEqual([true])
    await settle()
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('tells a stream nothing that ends as the look at its folder does', async () => {
    const { engines, unreal } = setup()
    engines.register(unreal)
    const world = await writeEngineProject(join(dir.root, 'world'))
    const viewing = Promise.withResolvers<GodotRuntimeView>()
    const view = vi.spyOn(unreal, 'view').mockReturnValue(viewing.promise)
    const changed = vi.fn()
    const unwatch = engines.follow(new Followed(async () => world)).watch(changed)
    await vi.waitFor(() => { expect(view).toHaveBeenCalledTimes(1) })
    unwatch()
    viewing.resolve(ENGINE_READY)
    await settle()
    expect(changed).not.toHaveBeenCalled()
  })
})
