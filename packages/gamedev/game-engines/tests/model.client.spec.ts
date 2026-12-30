/**
 * The window's copy of the choice of game engines: when it follows the Host and how it comes back after a stream ended,
 * how picks show before the Host confirms them, which engines the dialogs for a new game offer and which one they
 * suggest, the order in which the picks are saved, and what a refused save and a refused acceptance of a license leave.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chosenEngines, createEnginesModel, FOLLOW_RETRY_INITIAL_MS, FOLLOW_RETRY_MAX_MS, offeredEngines, refusalOf, suggestedEngine,
  type EnginesModelOptions, type EnginesSnapshot, type ViewDelivery,
} from '../src/client/model.ts'
import type { GameEngineId, GameEnginesView, GameEngineState } from '../src/types.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0) }

const viewOf = (chosen: readonly GameEngineId[] | null): GameEnginesView =>
  ({ chosen, engines: [{ id: 'godot', state: 'ready' }, { id: 'unreal', state: 'missing' }] })

/** A follow stream the test feeds. */
class TestStream {
  readonly accepted: GameEnginesView[] = []
  disposed = false
  private readonly waiting: ((result: IteratorResult<ViewDelivery>) => void)[] = []
  private readonly failing: ((error: Error) => void)[] = []

  push(value: GameEnginesView): void {
    this.waiting.shift()!({ done: false, value: { value, accept: () => { this.accepted.push(value) } } })
    this.failing.shift()
  }

  end(): void { this.waiting.shift()!({ done: true, value: undefined }) }
  fail(): void { this.failing.shift()!(new Error('gone')) }
  dispose(): Promise<void> { this.disposed = true; return Promise.resolve() }
  [Symbol.asyncIterator](): AsyncIterator<ViewDelivery> {
    return { next: () => new Promise((resolve, reject) => { this.waiting.push(resolve); this.failing.push(reject) }) }
  }
}

function setup(choose: EnginesModelOptions['choose'] = async () => true) {
  const streams: TestStream[] = []
  const saves = vi.fn(choose)
  const projects = vi.fn<EnginesModelOptions['pickForProject']>(async () => true)
  const accepts = vi.fn<EnginesModelOptions['accept']>(async () => undefined)
  const model = createEnginesModel({
    open: () => {
      const stream = new TestStream()
      streams.push(stream)
      return stream
    },
    choose: saves,
    pickForProject: projects,
    accept: accepts,
  })
  const listener = vi.fn()
  return { model, streams, saves, projects, accepts, listener, snapshot: () => model.observable.getSnapshot() }
}

describe('following the Host', () => {
  it('opens one stream for the first reader, closes it with the last, and keeps the view for the next', async () => {
    const { model, streams, listener, snapshot } = setup()
    expect(snapshot()).toEqual({ view: null, picked: null, saveFailed: false, refused: null, unavailable: false })
    expect(streams).toHaveLength(0)
    const first = model.observable.subscribe(listener)
    const second = model.observable.subscribe(vi.fn())
    expect(streams).toHaveLength(1)
    streams[0]!.push(viewOf(['godot']))
    await settle()
    expect(snapshot().view).toEqual(viewOf(['godot']))
    expect(streams[0]!.accepted).toEqual([viewOf(['godot'])])
    expect(listener).toHaveBeenCalledOnce()
    first()
    expect(streams[0]!.disposed).toBe(false)
    second()
    expect(streams[0]!.disposed).toBe(true)
    // A frame the closed stream still delivers changes nothing.
    streams[0]!.push(viewOf(['unreal']))
    await settle()
    expect(snapshot().view).toEqual(viewOf(['godot']))
    expect(streams[0]!.accepted).toHaveLength(1)
    model.observable.subscribe(listener)
    expect(streams).toHaveLength(2)
    expect(snapshot().view).toEqual(viewOf(['godot']))
  })

  it('reopens a stream that had delivered at once', async () => {
    const { model, streams, listener } = setup()
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf(null))
    await settle()
    streams[0]!.end()
    await settle()
    expect(streams).toHaveLength(2)
    streams[1]!.push(viewOf(null))
    await settle()
    streams[1]!.fail()
    await settle()
    expect(streams).toHaveLength(3)
  })

  it('waits longer after each stream that delivered nothing, up to the limit, and starts over once one delivers', async () => {
    const { model, streams, listener } = setup()
    model.observable.subscribe(listener)
    const waits: number[] = []
    for (let attempt = 0; attempt < 7; attempt++) {
      const opened = streams.length
      streams.at(-1)!.fail()
      await settle()
      expect(streams).toHaveLength(opened)
      let waited = 0
      while (streams.length === opened) {
        await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_INITIAL_MS)
        waited += FOLLOW_RETRY_INITIAL_MS
      }
      waits.push(waited)
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, FOLLOW_RETRY_MAX_MS, FOLLOW_RETRY_MAX_MS])
    streams.at(-1)!.push(viewOf(null))
    await settle()
    streams.at(-1)!.end()
    await settle()
    streams.at(-1)!.fail()
    await settle()
    const opened = streams.length
    await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_INITIAL_MS)
    expect(streams).toHaveLength(opened + 1)
  })

  it('says that the engines cannot be read from the first attempt that delivers nothing until one delivers', async () => {
    const { model, streams, listener, snapshot } = setup()
    model.observable.subscribe(listener)
    streams[0]!.end()
    await settle()
    expect(snapshot()).toEqual({ view: null, picked: null, saveFailed: false, refused: null, unavailable: true })
    expect(listener).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_INITIAL_MS)
    streams[1]!.push(viewOf(null))
    await settle()
    expect(snapshot()).toMatchObject({ view: viewOf(null), unavailable: false })
    streams[1]!.end()
    await settle()
    // The view that the model already has stays good.
    streams[2]!.fail()
    await settle()
    expect(snapshot()).toMatchObject({ view: viewOf(null), unavailable: false })
  })

  it('does not reopen once the last reader is gone, not even from a wait', async () => {
    const { model, streams, listener } = setup()
    const leave = model.observable.subscribe(listener)
    streams[0]!.fail()
    await settle()
    leave()
    await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_MAX_MS)
    expect(streams).toHaveLength(1)
    const again = model.observable.subscribe(listener)
    again()
    streams[1]!.end()
    await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_MAX_MS)
    expect(streams).toHaveLength(2)
  })

  it('closes for good and drops its readers', async () => {
    const { model, streams, listener } = setup()
    model.observable.subscribe(listener)
    model.close()
    expect(streams[0]!.disposed).toBe(true)
    model.toggle('godot')
    await settle()
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('picking engines', () => {
  it('shows a pick at once, in display order, and the Host\'s choice once it has caught up', async () => {
    const { model, streams, saves, listener, snapshot } = setup()
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf(null))
    await settle()
    expect(chosenEngines(snapshot())).toEqual([])
    model.toggle('unreal')
    model.toggle('godot')
    expect(chosenEngines(snapshot())).toEqual(['godot', 'unreal'])
    // A view from before the save leaves the pick on screen.
    streams[0]!.push(viewOf(null))
    await settle()
    expect(chosenEngines(snapshot())).toEqual(['godot', 'unreal'])
    expect(saves.mock.calls).toEqual([[['unreal']], [['godot', 'unreal']]])
    // The Host tells of the first save while the second pick already shows.
    streams[0]!.push(viewOf(['unreal']))
    await settle()
    expect(chosenEngines(snapshot())).toEqual(['godot', 'unreal'])
    expect(snapshot().picked).toEqual(['godot', 'unreal'])
    streams[0]!.push(viewOf(['godot', 'unreal']))
    await settle()
    expect(snapshot()).toEqual({ view: viewOf(['godot', 'unreal']), picked: null, saveFailed: false, refused: null, unavailable: false })
  })

  it('saves picks one after another', async () => {
    const saved = [Promise.withResolvers<boolean>(), Promise.withResolvers<boolean>()]
    let next = 0
    const { model, saves } = setup(() => saved[next++]!.promise)
    model.toggle('godot')
    model.toggle('unreal')
    await settle()
    expect(saves).toHaveBeenCalledTimes(1)
    saved[0]!.resolve(true)
    await settle()
    expect(saves.mock.calls).toEqual([[['godot']], [['godot', 'unreal']]])
    saved[1]!.resolve(true)
  })

  it('keeps the last pick on screen while the picks before it are still to save, whatever the views show meanwhile', async () => {
    const saved = [Promise.withResolvers<boolean>(), Promise.withResolvers<boolean>()]
    let next = 0
    const { model, streams, listener, snapshot } = setup(() => saved[next++]!.promise)
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf(['godot']))
    await settle()
    // The user turns Unreal Engine on and off again.
    model.toggle('unreal')
    model.toggle('unreal')
    // A view from before both saves shows the engines of the second pick.
    streams[0]!.push(viewOf(['godot']))
    await settle()
    saved[0]!.resolve(true)
    streams[0]!.push(viewOf(['godot', 'unreal']))
    await settle()
    expect(chosenEngines(snapshot())).toEqual(['godot'])
    // The Host tells of the second save before it answers it.
    streams[0]!.push(viewOf(['godot']))
    await settle()
    expect(snapshot().picked).toEqual(['godot'])
    saved[1]!.resolve(true)
    await settle()
    expect(snapshot()).toEqual({ view: viewOf(['godot']), picked: null, saveFailed: false, refused: null, unavailable: false })
  })

  it('shows a choice of no engine without saving it', async () => {
    const { model, streams, saves, listener, snapshot } = setup()
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf(['godot']))
    await settle()
    model.toggle('godot')
    await settle()
    expect(chosenEngines(snapshot())).toEqual([])
    expect(saves).not.toHaveBeenCalled()
    model.toggle('unreal')
    await settle()
    expect(saves.mock.calls).toEqual([[['unreal']]])
  })

  it('returns to the Host\'s choice and says so when a pick was refused, until the next pick', async () => {
    const { model, streams, saves, listener, snapshot } = setup(async () => false)
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf(['godot']))
    await settle()
    model.toggle('unreal')
    await settle()
    expect(snapshot()).toEqual({ view: viewOf(['godot']), picked: null, saveFailed: true, refused: null, unavailable: false })
    expect(chosenEngines(snapshot())).toEqual(['godot'])
    saves.mockResolvedValue(true)
    model.toggle('unreal')
    expect(snapshot()).toMatchObject({ picked: ['godot', 'unreal'], saveFailed: false })
  })

  it('keeps a newer pick when an older one was refused', async () => {
    const first = Promise.withResolvers<boolean>()
    const { model, saves, snapshot } = setup()
    saves.mockImplementationOnce(() => first.promise)
    model.toggle('godot')
    await settle()
    model.toggle('unreal')
    first.resolve(false)
    await settle()
    expect(snapshot()).toMatchObject({ picked: ['godot', 'unreal'], saveFailed: false })
    expect(saves).toHaveBeenCalledTimes(2)
  })
})

describe('the engine of a new game', () => {
  const shown = (chosen: readonly GameEngineId[] | null, states: Partial<Record<GameEngineId, GameEngineState>>): EnginesSnapshot => ({
    view: { chosen, engines: (Object.entries(states) as [GameEngineId, GameEngineState][]).map(([id, state]) => ({ id, state })) },
    picked: null, saveFailed: false, refused: null, unavailable: false,
  })
  const offered = (snapshot: EnginesSnapshot): GameEngineId[] => offeredEngines(snapshot).map(({ id }) => id)

  it.each<[string, readonly GameEngineId[] | null, GameEngineId]>([
    ['Godot before a choice', null, 'godot'],
    ['the only engine that the user builds games with', ['unreal'], 'unreal'],
    ['Godot for both', ['godot', 'unreal'], 'godot'],
  ])('is at first %s', (_case, chosen, expected) => {
    expect(suggestedEngine(shown(chosen, { godot: 'missing', unreal: 'ready' }))).toBe(expected)
  })

  it('follows a pick in Settings before the Host confirms it', () => {
    expect(suggestedEngine({ ...shown(['godot'], { godot: 'ready', unreal: 'ready' }), picked: ['unreal'] })).toBe('unreal')
  })

  it('is no choice before the first view, and where fewer than two engines run', () => {
    const { snapshot } = setup()
    expect([offered(snapshot()), suggestedEngine(snapshot())]).toEqual([[], undefined])
    const both = shown(['unreal'], { godot: 'ready', unreal: 'failed' })
    expect([offered(both), suggestedEngine(both)]).toEqual([['godot', 'unreal'], 'unreal'])
    const alone = shown(['godot'], { godot: 'ready', unreal: 'unsupported' })
    expect([offered(alone), suggestedEngine(alone)]).toEqual([[], undefined])
  })

  it('is saved after the picks before it, and the picks after it wait for it', async () => {
    const { model, saves, projects } = setup()
    const first = Promise.withResolvers<boolean>()
    saves.mockImplementationOnce(() => first.promise)
    const second = Promise.withResolvers<boolean>()
    projects.mockImplementationOnce(() => second.promise)
    model.toggle('godot')
    const saved = model.pickForProject('/games/Racer', 'unreal')
    model.toggle('unreal')
    await settle()
    expect(projects).not.toHaveBeenCalled()
    first.resolve(true)
    await settle()
    expect(projects).toHaveBeenCalledExactlyOnceWith('/games/Racer', 'unreal')
    expect(saves).toHaveBeenCalledOnce()
    second.resolve(false)
    expect(await saved).toBe(false)
    await settle()
    expect(saves).toHaveBeenCalledTimes(2)
  })
})

describe('accepting a license', () => {
  const installing: GameEnginesView = { chosen: ['unreal'], engines: [{ id: 'unreal', state: 'installing' }] }

  it('says why the Host refused it, until the user accepts again', async () => {
    const { model, streams, accepts, listener, snapshot } = setup()
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf(['unreal']))
    await settle()
    accepts.mockResolvedValueOnce('No space left.')
    model.accept('unreal', '2026-12-10')
    expect(accepts).toHaveBeenCalledExactlyOnceWith('unreal', '2026-12-10')
    await settle()
    expect(refusalOf(snapshot(), 'unreal')).toBe('No space left.')
    expect(refusalOf(snapshot(), 'godot')).toBeUndefined()
    // Another engine's progress leaves the reason.
    streams[0]!.push(viewOf(['godot', 'unreal']))
    await settle()
    expect(refusalOf(snapshot(), 'unreal')).toBe('No space left.')
    model.accept('unreal', '2026-12-10')
    expect(snapshot().refused).toBeNull()
    await settle()
    expect(snapshot().refused).toBeNull()
  })

  it('shows no reason for a call that was lost once the engine installs', async () => {
    const { model, streams, accepts, listener, snapshot } = setup()
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf(['unreal']))
    await settle()
    const lost = Promise.withResolvers<string>()
    accepts.mockImplementation(() => lost.promise)
    model.accept('unreal', '2026-12-10')
    streams[0]!.push(installing)
    await settle()
    lost.resolve('connection lost')
    await settle()
    expect(snapshot().refused).toBeNull()
  })

  it('drops the reason when the engine installs after all', async () => {
    const { model, streams, accepts, listener, snapshot } = setup()
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf(['unreal']))
    await settle()
    accepts.mockResolvedValue('connection lost')
    model.accept('unreal', '2026-12-10')
    await settle()
    expect(refusalOf(snapshot(), 'unreal')).toBe('connection lost')
    streams[0]!.push(installing)
    await settle()
    expect(snapshot().refused).toBeNull()
  })
})
