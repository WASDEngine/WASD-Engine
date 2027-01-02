/**
 * The memory check before each start of one kind of process, such as the workers of an app server. A start that finds
 * too little memory available waits a while for it instead of failing at once, as the memory is often back within
 * seconds: once another program closed, or the operating system moved memory that no program uses to the disk.
 *
 * @module
 */

import { setTimeout as sleep } from 'node:timers/promises'
import { abortError } from './json-line-worker.ts'
import { memoryShortage, type MemoryShortage } from './machine.ts'

/** What a {@link MemoryCheck} compares, and how long it waits. */
export interface MemoryCheckOptions {
  /** Bytes that the computer must have available for a start; 0 lets every start go ahead. */
  readonly requiredBytes: number
  /** Reads the bytes available now. */
  readonly available: () => number
  /** Milliseconds that a start waits while less is available; 0 makes it fail at once. */
  readonly waitMs: number
  /** Milliseconds between two reads while a start waits. */
  readonly recheckMs: number
}

/** A shortage that was left after a start waited. */
export interface LastingShortage extends MemoryShortage {
  /** Milliseconds that the start waited; 0 when it did not wait. */
  readonly waitedMs: number
}

/** Checks the memory available before each start of one kind of process; see the module documentation. */
export class MemoryCheck {
  /** When a start last gave up waiting, in milliseconds since the epoch. */
  private gaveUpAt = Number.NEGATIVE_INFINITY

  /** @param options - the memory that a start needs, how to read what is available, and the wait. */
  constructor(private readonly options: MemoryCheckOptions) {}

  /**
   * Wait until the computer has the memory that a start needs.
   * @param askedAt - when the start was asked for, in milliseconds since the epoch. A start that was asked for before
   *   another one gave up waiting does not wait after it, so that several starts asked for together fail together.
   * @param signal - ends the wait with its reason.
   * @param free - frees memory while too little is available, such as by stopping an idle process, and says whether it
   *   did; the check then reads the memory again at once. Without it, the start only waits.
   * @returns the shortage that was left, or undefined when the start may go ahead.
   */
  async wait(
    askedAt: number, signal: AbortSignal, free?: (shortage: MemoryShortage) => Promise<boolean>,
  ): Promise<LastingShortage | undefined> {
    const began = Date.now()
    const waitMs = askedAt < this.gaveUpAt ? 0 : this.options.waitMs
    for (;;) {
      const shortage = memoryShortage(this.options.requiredBytes, this.options.available)
      if (shortage === undefined) return undefined
      if (free !== undefined && await free(shortage)) continue
      if (waitMs === 0) return { ...shortage, waitedMs: 0 }
      const waitedMs = Date.now() - began
      if (waitedMs >= waitMs) {
        this.gaveUpAt = Date.now()
        return { ...shortage, waitedMs }
      }
      await sleep(Math.min(this.options.recheckMs, waitMs - waitedMs), undefined, { signal }).catch(() => { throw abortError(signal) })
    }
  }
}
