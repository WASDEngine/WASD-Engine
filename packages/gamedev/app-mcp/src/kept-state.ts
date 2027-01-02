/**
 * The state of a worker that outlives a stop which the worker pool decides on, such as the idle stop: the worker saves
 * it to files before it stops, and the scope's next worker loads it before the call that started that worker runs.
 *
 * @module
 */

import type { JsonLineWorker } from './json-line-worker.ts'
import type { JsonObject, JsonValue } from './types.ts'

/** Runs one method of a worker that is about to stop, or of one that just started. */
export type WorkerRequest = (method: string, params: JsonObject) => Promise<JsonValue>

/** What a worker saved of its state. */
export interface SavedState {
  /** What {@link StateKeeping.load} needs besides the saved files, such as their names. */
  readonly state: JsonObject
  /** Bytes of the saved files. */
  readonly bytes: number
}

/** What the caller of a kept state has to know of it besides what the application tells. */
export interface KeptStateOwner {
  /** Whether the state belongs to the calls that name no Session, which may come from several agents. */
  readonly shared: boolean
}

/** How an application's workers save their state and load it again. */
export interface StateKeeping {
  /**
   * Have a worker that is about to stop save its state.
   * @param request - runs a method of that worker.
   * @param directory - absolute, existing, empty folder for the state's files.
   * @returns the saved state, or `undefined` when the worker has none that a later call could miss.
   */
  save(request: WorkerRequest, directory: string): Promise<SavedState | undefined>
  /**
   * Have a worker that just started load the state that an earlier one saved.
   * @param request - runs a method of the started worker.
   * @param state - what `save` returned of the state.
   * @param owner - whose state it is.
   * @returns sentences that tell the caller what is there again and what is gone.
   */
  load(request: WorkerRequest, state: JsonObject, owner: KeptStateOwner): Promise<string>
}

/**
 * Why a worker could not save its state, or load a saved one.
 * @param error - the failure; a supervisor's own one names the worker's failure as its cause.
 * @returns the message of the worker's failure.
 */
export function keepingFailure(error: unknown): string {
  const failure = error instanceof Error && error.cause instanceof Error ? error.cause : error
  return failure instanceof Error ? failure.message : String(failure)
}

/** A saved state that waits for the next worker of the caller whose worker stopped. */
export interface KeptState {
  /** What stopped the worker, such as `The Blender worker of this conversation stopped after 30 minutes without calls`. */
  readonly stop: string
  /** Bytes of the saved files. */
  readonly bytes: number
  /** Loads the state into a worker that just started; resolves to sentences that tell the caller what is there again and what is gone. */
  readonly load: (worker: JsonLineWorker, signal: AbortSignal) => Promise<string>
  /** Deletes the saved files; it never rejects. */
  readonly discard: () => Promise<void>
}
