/**
 * The count of project history's work, which the plugin's disposal waits on: it waits for counted work and for the
 * work that counted work starts before it ends, counts failed work as ended without hiding its failure, and tells
 * whether counted work runs, as the Desktop app's update restart asks.
 */
import { describe, expect, it } from 'vitest'
import { Work } from '../src/history.ts'

describe('Work', () => {
  it('waits for counted work and for the work it starts before it ends', async () => {
    const work = new Work()
    const done: string[] = []
    let release!: () => void
    const first = new Promise<void>((resolve) => { release = resolve })
    void work.track(first.then(() => {
      done.push('first')
      // Work that ends starts more, as a turn's ending version starts its sync.
      void work.track(Promise.resolve().then(() => { done.push('second') }))
    }))
    const idle = work.idle().then(() => { done.push('idle') })
    release()
    await idle
    expect(done).toEqual(['first', 'second', 'idle'])
  })

  it('is busy while counted work runs', async () => {
    const work = new Work()
    expect(work.busy).toBe(false)
    let release!: () => void
    const tracked = work.track(new Promise<void>((resolve) => { release = resolve }))
    expect(work.busy).toBe(true)
    release()
    await tracked
    await work.idle()
    expect(work.busy).toBe(false)
  })

  it('counts failed work as ended and gives its failure to the caller', async () => {
    const work = new Work()
    const failed = work.track(Promise.reject(new Error('git failed')))
    await expect(failed).rejects.toThrow('git failed')
    await work.idle()
  })
})
