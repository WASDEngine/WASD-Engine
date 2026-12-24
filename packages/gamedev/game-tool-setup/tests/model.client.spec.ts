/**
 * The window's copy of the set-up: when it follows the Host, how it comes back after a stream ended, and for how long it
 * tells that the tools are ready.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createSetupModel, FOLLOW_RETRY_INITIAL_MS, FOLLOW_RETRY_MAX_MS, READY_NOTE_MS, type ViewDelivery,
} from '../src/client/model.ts'
import type { ToolSetupItem, ToolSetupState, ToolSetupView } from '../src/types.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0) }

const blender = (state: ToolSetupState): ToolSetupItem => ({ id: 'blender', state, receivedBytes: 30, totalBytes: 100, calls: [{ prefix: 'b_' }] })
const viewOf = (state: ToolSetupState): ToolSetupView => ({ items: [blender(state)] })

/** A follow stream the test feeds. */
class TestStream {
  readonly accepted: ToolSetupView[] = []
  disposed = false
  private readonly waiting: { resolve: (result: IteratorResult<ViewDelivery>) => void; reject: (error: Error) => void }[] = []

  push(value: ToolSetupView): void {
    this.waiting.shift()!.resolve({ done: false, value: { value, accept: () => { this.accepted.push(value) } } })
  }

  end(): void { this.waiting.shift()!.resolve({ done: true, value: undefined }) }
  fail(): void { this.waiting.shift()!.reject(new Error('gone')) }
  dispose(): Promise<void> { this.disposed = true; return Promise.resolve() }
  [Symbol.asyncIterator](): AsyncIterator<ViewDelivery> {
    return { next: () => new Promise((resolve, reject) => { this.waiting.push({ resolve, reject }) }) }
  }
}

function setup() {
  const streams: TestStream[] = []
  const model = createSetupModel(() => {
    const stream = new TestStream()
    streams.push(stream)
    return stream
  })
  return { model, streams, listener: vi.fn(), snapshot: () => model.observable.getSnapshot() }
}

describe('following the Host', () => {
  it('opens one stream for the first reader, closes it with the last, and keeps what it knows for the next', async () => {
    const { model, streams, listener, snapshot } = setup()
    expect(snapshot()).toEqual({ phase: 'idle', items: [], percent: undefined, secondsLeft: undefined })
    expect(streams).toHaveLength(0)
    const first = model.observable.subscribe(listener)
    const second = model.observable.subscribe(vi.fn())
    expect(streams).toHaveLength(1)
    streams[0]!.push(viewOf('downloading'))
    await settle()
    expect(snapshot()).toMatchObject({ phase: 'running', items: [blender('downloading')], percent: 30 })
    expect(snapshot()).toBe(snapshot())
    expect(streams[0]!.accepted).toEqual([viewOf('downloading')])
    expect(listener).toHaveBeenCalledOnce()
    first()
    expect(streams[0]!.disposed).toBe(false)
    second()
    expect(streams[0]!.disposed).toBe(true)
    // A frame the closed stream still delivers changes nothing.
    streams[0]!.push(viewOf('failed'))
    await settle()
    expect(snapshot().phase).toBe('running')
    expect(streams[0]!.accepted).toHaveLength(1)
    model.observable.subscribe(listener)
    expect(streams).toHaveLength(2)
    expect(snapshot().phase).toBe('running')
  })

  it('reopens a stream that had delivered at once', async () => {
    const { model, streams, listener } = setup()
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf('downloading'))
    await settle()
    streams[0]!.end()
    await settle()
    expect(streams).toHaveLength(2)
    streams[1]!.push(viewOf('downloading'))
    await settle()
    streams[1]!.fail()
    await settle()
    expect(streams).toHaveLength(3)
  })

  it('waits longer after each stream that delivered nothing, up to the limit, and starts over once one delivers', async () => {
    const { model, streams, listener } = setup()
    model.observable.subscribe(listener)
    const reopensAfter = async (): Promise<number> => {
      const opened = streams.length
      await settle()
      let waited = 0
      while (streams.length === opened) {
        await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_INITIAL_MS)
        waited += FOLLOW_RETRY_INITIAL_MS
      }
      return waited
    }
    const waits: number[] = []
    for (let attempt = 0; attempt < 7; attempt++) {
      streams.at(-1)!.fail()
      waits.push(await reopensAfter())
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16_000, FOLLOW_RETRY_MAX_MS, FOLLOW_RETRY_MAX_MS])
    streams.at(-1)!.push(viewOf('downloading'))
    await settle()
    streams.at(-1)!.end()
    await settle()
    streams.at(-1)!.end()
    expect(await reopensAfter()).toBe(FOLLOW_RETRY_INITIAL_MS)
  })

  it('opens nothing more once the last reader left while it waited', async () => {
    const { model, streams, listener } = setup()
    const leave = model.observable.subscribe(listener)
    streams[0]!.fail()
    await settle()
    leave()
    await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_MAX_MS)
    expect(streams).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('the note that the tools are ready', () => {
  it('shows for a moment after the last tool became ready', async () => {
    const { model, streams, listener, snapshot } = setup()
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf('installing'))
    await settle()
    streams[0]!.push(viewOf('ready'))
    await settle()
    expect(snapshot().phase).toBe('ready')
    // A repeated view does not prolong it.
    await vi.advanceTimersByTimeAsync(READY_NOTE_MS - 1000)
    streams[0]!.push(viewOf('ready'))
    await settle()
    listener.mockClear()
    await vi.advanceTimersByTimeAsync(999)
    expect(snapshot().phase).toBe('ready')
    await vi.advanceTimersByTimeAsync(1)
    expect(snapshot()).toMatchObject({ phase: 'idle', items: [blender('ready')] })
    expect(listener).toHaveBeenCalledOnce()
  })

  it('gives way to the next installation', async () => {
    const { model, streams, listener, snapshot } = setup()
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf('installing'))
    await settle()
    streams[0]!.push(viewOf('ready'))
    await settle()
    streams[0]!.push(viewOf('downloading'))
    await settle()
    await vi.advanceTimersByTimeAsync(READY_NOTE_MS)
    expect(snapshot().phase).toBe('running')
  })

  it('ends with the model, which tells no one any more', async () => {
    const { model, streams, listener, snapshot } = setup()
    model.observable.subscribe(listener)
    streams[0]!.push(viewOf('installing'))
    await settle()
    streams[0]!.push(viewOf('ready'))
    await settle()
    listener.mockClear()
    model.close()
    expect(streams[0]!.disposed).toBe(true)
    await vi.advanceTimersByTimeAsync(READY_NOTE_MS)
    expect(listener).not.toHaveBeenCalled()
    expect(snapshot().phase).toBe('ready')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a model without readers closes as well', () => {
    const { model, streams } = setup()
    model.close()
    expect(streams).toHaveLength(0)
  })
})
