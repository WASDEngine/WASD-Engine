/** The memory check before a start: the wait for memory, what frees it meanwhile, giving up, and cancellation. */
import { describe, expect, it, vi } from 'vitest'
import { MemoryCheck, type MemoryCheckOptions } from '../src/memory-check.ts'

const signal = (): AbortSignal => new AbortController().signal

/** A check of 500 bytes that waits 200 ms and reads the memory every 10 ms. */
function check(available: () => number, overrides: Partial<MemoryCheckOptions> = {}): MemoryCheck {
  return new MemoryCheck({ requiredBytes: 500, available, waitMs: 200, recheckMs: 10, ...overrides })
}

describe('MemoryCheck', () => {
  it('lets a start go ahead at once with enough memory, and reads nothing when a start needs none', async () => {
    const available = vi.fn(() => 500)
    expect(await check(available).wait(Date.now(), signal())).toBeUndefined()
    expect(available).toHaveBeenCalledTimes(1)
    expect(await check(available, { requiredBytes: 0 }).wait(Date.now(), signal())).toBeUndefined()
    expect(available).toHaveBeenCalledTimes(1)
  })

  it('waits until the memory is available', async () => {
    let bytes = 100
    setTimeout(() => { bytes = 500 }, 60)
    expect(await check(() => bytes, { waitMs: 10_000 }).wait(Date.now(), signal())).toBeUndefined()
  })

  it('gives up after waitMs with the shortage, and lets the starts asked for before then fail at once', async () => {
    const memory = check(() => 100)
    const askedAt = Date.now()
    const first = await memory.wait(askedAt, signal())
    expect(first).toMatchObject({ availableBytes: 100, requiredBytes: 500 })
    expect(first?.waitedMs).toBeGreaterThanOrEqual(200)
    expect(await memory.wait(askedAt, signal())).toEqual({ availableBytes: 100, requiredBytes: 500, waitedMs: 0 })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect((await memory.wait(Date.now(), signal()))?.waitedMs).toBeGreaterThanOrEqual(200)
  })

  it('does not wait with a waitMs of 0', async () => {
    const available = vi.fn(() => 100)
    const shortage = await check(available, { waitMs: 0 }).wait(Date.now(), signal())
    expect(shortage).toEqual({ availableBytes: 100, requiredBytes: 500, waitedMs: 0 })
    expect(available).toHaveBeenCalledTimes(1)
  })

  it('reads the memory again at once after what it may free was freed, also when it does not wait', async () => {
    let bytes = 100
    const free = vi.fn(async () => {
      bytes += 200
      return true
    })
    expect(await check(() => bytes, { waitMs: 0 }).wait(Date.now(), signal(), free)).toBeUndefined()
    expect(free.mock.calls).toEqual([[{ availableBytes: 100, requiredBytes: 500 }], [{ availableBytes: 300, requiredBytes: 500 }]])
  })

  it('ends the wait with the signal\'s reason', async () => {
    const cancellation = new AbortController()
    const waiting = check(() => 100, { waitMs: 60_000, recheckMs: 60_000 }).wait(Date.now(), cancellation.signal)
    const reason = new Error('the caller left')
    setTimeout(() => { cancellation.abort(reason) }, 20)
    await expect(waiting).rejects.toBe(reason)
  })
})
