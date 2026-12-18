/** Waits that end with their caller: what they answer, and that a caller who left first leaves no failure unhandled. */
import { describe, expect, it, onTestFinished } from 'vitest'
import { untilAborted, untilSettledOrAborted } from '../src/abort.ts'

const going = new AbortController().signal
const gone = AbortSignal.abort(new Error('enough'))

/** Collect the failures that nothing handles until the test ends; the list is complete once a timer ran. */
function unhandledFailures(): unknown[] {
  const failures: unknown[] = []
  const keep = (reason: unknown): void => { failures.push(reason) }
  process.on('unhandledRejection', keep)
  onTestFinished(() => { process.off('unhandledRejection', keep) })
  return failures
}

/** Let the process report the failures that nothing handled. */
const reported = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 20) })

describe('untilAborted', () => {
  it('waits for the operation, and only as long as the caller does', async () => {
    expect(await untilAborted(Promise.resolve(7), going)).toBe(7)
    await expect(untilAborted(Promise.reject(new Error('failed')), going)).rejects.toThrow('failed')
    const caller = new AbortController()
    const operation = Promise.withResolvers<string>()
    const waiting = untilAborted(operation.promise, caller.signal)
    caller.abort(new Error('never mind'))
    await expect(waiting).rejects.toThrow('never mind')
    operation.resolve('done')
    expect(await operation.promise).toBe('done')
  })

  it('leaves no failure unhandled when the caller was gone before', async () => {
    const unhandled = unhandledFailures()
    const waiting = async (): Promise<void> => { await untilAborted(Promise.reject(new Error('failed')), gone) }
    await expect(waiting()).rejects.toThrow('enough')
    await reported()
    expect(unhandled).toEqual([])
  })
})

describe('untilSettledOrAborted', () => {
  it('ends once the operation succeeded, failed, or lost its caller', async () => {
    await untilSettledOrAborted(Promise.resolve(7), going)
    await untilSettledOrAborted(Promise.reject(new Error('failed')), going)
    const caller = new AbortController()
    const waiting = untilSettledOrAborted(new Promise(() => {}), caller.signal)
    caller.abort()
    await waiting
  })

  it('leaves no failure unhandled when the caller was gone before', async () => {
    const unhandled = unhandledFailures()
    await untilSettledOrAborted(Promise.reject(new Error('failed')), gone)
    await reported()
    expect(unhandled).toEqual([])
  })
})
