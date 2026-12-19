/**
 * What the window shows of the set-up: the Host's view, followed from its `toolSetup.follow` stream while something
 * reads it, as the sidebar's row always does, and worked out by {@link SetupProgress}. Once every tool became ready, it
 * says so for {@link READY_NOTE_MS} and then has nothing to show. A stream that ends after it delivered reopens at once;
 * one that stops before its first view reopens after {@link FOLLOW_RETRY_INITIAL_MS}, doubling up to
 * {@link FOLLOW_RETRY_MAX_MS}.
 */
import { notifySubscribers } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolSetupView } from '../types.ts'
import { SetupProgress, type SetupSnapshot } from './progress.ts'

/** Delay before a stream reopens after an attempt that delivered nothing. */
export const FOLLOW_RETRY_INITIAL_MS = 1000

/** Ceiling of the reopen delay. */
export const FOLLOW_RETRY_MAX_MS = 30_000

/** How long the window tells that the tools are ready. */
export const READY_NOTE_MS = 6000

/** One item of a {@link ViewStream}. */
export interface ViewDelivery {
  /** The view. */
  readonly value: ToolSetupView
  /** Mark the item as applied. */
  accept(): void
}

/** One logical follow stream that reopens itself across carrier losses (the Gateway's `RemoteStream`). */
export interface ViewStream extends AsyncIterable<ViewDelivery> {
  /** Stop the stream for good. @returns once nothing can still deliver. */
  dispose(): Promise<void>
}

/** The followed set-up. */
export interface SetupModel {
  /** Snapshot observable; the renderer binds it as `useSetup`. */
  readonly observable: HostObservable<SetupSnapshot>
  /** Stop following and drop every subscriber. */
  readonly close: () => void
}

/**
 * Wait, or until a signal aborts.
 * @param ms - how long.
 * @param signal - ends the wait early.
 */
async function pause(ms: number, signal: AbortSignal): Promise<void> {
  const ended = Promise.withResolvers<void>()
  const end = (): void => { ended.resolve() }
  const timer = setTimeout(end, ms)
  signal.addEventListener('abort', end, { once: true })
  await ended.promise
  clearTimeout(timer)
  signal.removeEventListener('abort', end)
}

/**
 * Hand over every view of one stream.
 * @param stream - the stream, which this disposes once the signal aborts.
 * @param signal - ends the stream.
 * @param receive - takes each view.
 * @returns whether the stream delivered a view before it ended.
 */
async function deliver(stream: ViewStream, signal: AbortSignal, receive: (view: ToolSetupView) => void): Promise<boolean> {
  let delivered = false
  const stop = (): void => { void stream.dispose() }
  signal.addEventListener('abort', stop, { once: true })
  try {
    for await (const delivery of stream) {
      if (signal.aborted) break
      delivery.accept()
      delivered = true
      receive(delivery.value)
    }
  } catch (_streamFailed) {
    // A terminal stream failure stops the stream as an end does; the caller opens another one after both.
  } finally {
    signal.removeEventListener('abort', stop)
  }
  return delivered
}

/**
 * Create the model of the set-up.
 * @param open - opens the follow stream.
 * @returns the model, which follows the Host while it has subscribers.
 */
export function createSetupModel(open: () => ViewStream): SetupModel {
  const progress = new SetupProgress()
  const subscribers = new Set<() => void>()
  let following: AbortController | undefined
  let note: ReturnType<typeof setTimeout> | undefined
  const publish = (): void => { notifySubscribers(subscribers, '[game-tool-setup] progress') }
  const receive = ({ items }: ToolSetupView): void => {
    progress.next(items, performance.now())
    if (progress.snapshot.phase === 'ready') {
      note ??= setTimeout(() => {
        note = undefined
        progress.rest()
        publish()
      }, READY_NOTE_MS)
    } else {
      clearTimeout(note)
      note = undefined
    }
    publish()
  }
  const follow = async (signal: AbortSignal): Promise<void> => {
    let failures = 0
    while (!signal.aborted) {
      failures = await deliver(open(), signal, receive) ? 0 : failures + 1
      if (failures > 0) await pause(Math.min(FOLLOW_RETRY_MAX_MS, FOLLOW_RETRY_INITIAL_MS * 2 ** (failures - 1)), signal)
    }
  }
  const stop = (): void => {
    following?.abort()
    following = undefined
  }
  return {
    observable: {
      getSnapshot: () => progress.snapshot,
      subscribe: (listener) => {
        subscribers.add(listener)
        if (following === undefined) {
          following = new AbortController()
          void follow(following.signal)
        }
        return () => {
          subscribers.delete(listener)
          if (subscribers.size === 0) stop()
        }
      },
    },
    close: () => {
      subscribers.clear()
      clearTimeout(note)
      stop()
    },
  }
}
