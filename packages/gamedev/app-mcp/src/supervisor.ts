/**
 * Owns the application worker of one MCP server process: it starts the worker
 * on the first call, runs calls one at a time, starts a fresh worker after the
 * previous one stopped, stops it when a caller asks, and makes sure a caller
 * learns when a stop it did not ask for lost the worker's state.
 *
 * @module
 */

import { abortError, assertDelay, describeExit, WorkerError, type JsonLineWorker } from './json-line-worker.ts'
import type { JsonObject, JsonValue } from './types.ts'

/** What a caller is told when a worker stopped: the state it held is gone. */
export const STATE_LOST = 'its state (open files, scene, unsaved changes) was lost, and the next call starts a fresh worker'

/** Budgets of a {@link WorkerSupervisor}. */
export interface WorkerSupervisorOptions {
  /** Milliseconds a call may run when it names no budget of its own. */
  readonly requestTimeoutMs: number
  /** Milliseconds each step of a worker shutdown waits before escalating. */
  readonly closeGraceMs: number
  /**
   * Called when the worker exits by itself while no call waits on it, once the notice for the next call is recorded;
   * omission calls nothing.
   */
  readonly onExit?: (() => void) | undefined
}

/** Budget, deadline, and cancellation of one supervised call. */
export interface WorkerCallOptions {
  /**
   * Milliseconds the call may take, counted from the call like the MCP client's own tool-call budget, so time spent
   * waiting for earlier calls is spent; the start of a worker for the call is not, and comes on top, up to `deadline`.
   * Defaults to the supervisor's `requestTimeoutMs`.
   */
  readonly timeoutMs?: number | undefined
  /**
   * Time, on the clock of `performance.now()`, by which the worker must have answered, so that a start of a worker for
   * the call cannot push the answer past it: a request that the time before it leaves less than its budget runs with
   * what is left, and a call that it leaves no time fails with `WORKER_TIMEOUT` without running, and the worker keeps
   * running. Omission sets no such time.
   */
  readonly deadline?: number | undefined
  /** Cancels the call; once the worker runs it, cancelling stops the worker. */
  readonly signal?: AbortSignal | undefined
}

/**
 * Wait for `turn`, or reject as soon as `signal` aborts.
 * @param turn - settles when the caller's turn comes; it never rejects.
 * @param signal - cancels the wait.
 * @returns once the turn came.
 */
export function untilTurn(turn: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError(signal))
  return new Promise((resolve, reject) => {
    const onAbort = (): void => { reject(abortError(signal)) }
    signal.addEventListener('abort', onAbort, { once: true })
    void turn.then(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    })
  })
}

/**
 * Starts and restarts one worker and serializes calls to it. A call that
 * fails because the worker stopped (timeout, protocol violation, exit) says
 * the worker's state was lost. When the worker stops while idle, or because a
 * caller cancelled a running call, the next call fails with `WORKER_EXITED`
 * saying so without running, unless the owner took that notice with
 * `takeNotice`; the call after it starts a fresh worker. A stop that a caller
 * requests runs in turn with the calls, and no call is told about it.
 */
export class WorkerSupervisor {
  private readonly startWorker: (signal: AbortSignal) => Promise<JsonLineWorker>
  private readonly requestTimeoutMs: number
  private readonly closeGraceMs: number
  private readonly onExit: (() => void) | undefined
  /** Aborted by {@link WorkerSupervisor.close}: cancels the running call and refuses later ones. */
  private readonly lifetime = new AbortController()
  private worker: JsonLineWorker | undefined
  /** Whether a call is waiting on the current worker; that call reports a stop itself. */
  private calling = false
  /** A stop no caller has been told about yet; the next call fails with it. */
  private notice: WorkerError | undefined
  /** Settles when every call issued so far has settled; it never rejects. */
  private tail: Promise<void> = Promise.resolve()
  /** Calls issued and not yet settled; a call that finds one waits for its turn. */
  private unsettled = 0
  private closing: Promise<void> | undefined

  /**
   * @param start - starts a worker; the signal aborts when the starting call
   *   is cancelled or the supervisor closes.
   * @param options - default call budget, shutdown grace, and the exit callback.
   * @throws RangeError when a budget is out of range.
   */
  constructor(start: (signal: AbortSignal) => Promise<JsonLineWorker>, options: WorkerSupervisorOptions) {
    assertDelay('requestTimeoutMs', options.requestTimeoutMs)
    assertDelay('closeGraceMs', options.closeGraceMs, true)
    this.startWorker = start
    this.requestTimeoutMs = options.requestTimeoutMs
    this.closeGraceMs = options.closeGraceMs
    this.onExit = options.onExit
  }

  /** Whether a started worker is running. */
  get running(): boolean {
    return this.worker !== undefined
  }

  /**
   * Hand over the notice of a stop that no call has been told about yet, which the next call would otherwise fail
   * with, so that an owner who discards this supervisor can tell the caller instead.
   * @returns the notice, or `undefined` when there is none; the supervisor keeps no copy.
   */
  takeNotice(): WorkerError | undefined {
    const notice = this.notice
    this.notice = undefined
    return notice
  }

  /**
   * Run one worker method, starting the worker first when none is running.
   * Calls run one at a time in call order.
   * @param method - worker method name.
   * @param params - method parameters.
   * @param options - answer budget, the time by which the worker must answer, and cancellation.
   * @returns the worker's result.
   * @throws WorkerError `WORKER_REMOTE` for an exception the worker reported;
   *   `WORKER_START_FAILED` when the worker could not start; `WORKER_TIMEOUT`,
   *   `WORKER_PROTOCOL`, or `WORKER_EXITED` when the worker stopped, with a
   *   message saying its state was lost; `WORKER_TIMEOUT` without running, the
   *   worker untouched, when waiting for earlier calls spent the whole budget,
   *   and with the worker running when waiting and a worker start reached
   *   `deadline`; `WORKER_EXITED` after {@link WorkerSupervisor.close}. A cancellation
   *   rejects with the abort reason.
   * @throws RangeError when `timeoutMs` is out of range.
   */
  async call(method: string, params: JsonObject, options: WorkerCallOptions = {}): Promise<JsonValue> {
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs
    assertDelay('timeoutMs', timeoutMs)
    const called = performance.now()
    const queued = this.unsettled > 0
    return await this.inTurn(options.signal, async (signal) => {
      const waited = queued ? Math.round(performance.now() - called) : 0
      if (waited >= timeoutMs) {
        throw new WorkerError('WORKER_TIMEOUT', `call "${method}" waited ${waited} ms for earlier calls to finish, which spent `
          + `its ${timeoutMs} ms budget; it did not run, and the worker kept its state`)
      }
      return await this.run(method, params, timeoutMs - waited, options.deadline, signal)
    })
  }

  /**
   * Stop the worker at the caller's request, in turn after the calls issued before, and drop a stop that no caller
   * has been told about; the next call starts a fresh worker and is not told that the state was lost.
   * @param signal - cancels the wait for earlier calls; a stop that began finishes.
   * @returns whether a worker was running.
   * @throws WorkerError `WORKER_EXITED` after {@link WorkerSupervisor.close}. A cancellation rejects with the abort reason.
   */
  async stop(signal?: AbortSignal): Promise<boolean> {
    return await this.inTurn(signal, async () => {
      this.notice = undefined
      const worker = this.worker
      if (worker === undefined) return false
      this.worker = undefined
      await worker.close(this.closeGraceMs)
      return true
    })
  }

  /**
   * Refuse further calls, cancel the running one, and shut the worker down.
   * Later calls join the first close.
   * @returns once every call settled and the worker process exited.
   */
  close(): Promise<void> {
    this.closing ??= this.shutdown()
    return this.closing
  }

  private async shutdown(): Promise<void> {
    this.lifetime.abort(new WorkerError('WORKER_EXITED', 'the worker supervisor is closed, so no further calls run'))
    await this.tail
    const worker = this.worker
    this.worker = undefined
    await worker?.close(this.closeGraceMs)
  }

  /**
   * Run `operation` once every call issued before has settled, and hold later calls until it settles.
   * @param callerSignal - cancels the wait; `operation` gets it joined with the supervisor's lifetime.
   * @param operation - the work to do in turn.
   * @returns what `operation` returns.
   */
  private async inTurn<T>(callerSignal: AbortSignal | undefined, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.unsettled++
    const signal = callerSignal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, callerSignal])
    const previous = this.tail
    const turn = Promise.withResolvers<void>()
    this.tail = previous.then(() => turn.promise)
    try {
      await untilTurn(previous, signal)
      return await operation(signal)
    } finally {
      this.unsettled--
      turn.resolve()
    }
  }

  private async run(
    method: string, params: JsonObject, timeoutMs: number, deadline: number | undefined, signal: AbortSignal,
  ): Promise<JsonValue> {
    const notice = this.notice
    this.notice = undefined
    if (notice !== undefined) throw notice
    const worker = this.worker ?? await this.launch(signal)
    // An abort before dispatch leaves the worker untouched; only a dispatched request stops it.
    if (signal.aborted) throw abortError(signal)
    const budget = deadline === undefined ? timeoutMs : Math.min(timeoutMs, Math.floor(deadline - performance.now()))
    if (budget <= 0) {
      throw new WorkerError('WORKER_TIMEOUT', `call "${method}" did not run: waiting for its worker and starting it took the time `
        + 'that the call had; the worker keeps running for the next call')
    }
    this.calling = true
    try {
      return await worker.request(method, params, { timeoutMs: budget, signal })
    } catch (error) {
      if (error instanceof WorkerError && error.code === 'WORKER_REMOTE') throw error
      // Every other failure stopped the worker; wait until its process is gone.
      this.worker = undefined
      await worker.close(this.closeGraceMs)
      throw this.lost(worker, method, error)
    } finally {
      this.calling = false
    }
  }

  private async launch(signal: AbortSignal): Promise<JsonLineWorker> {
    const worker = await this.startWorker(signal)
    if (this.lifetime.signal.aborted) {
      // The start finished after close() began: nobody owns this worker anymore.
      await worker.close(this.closeGraceMs)
      throw abortError(this.lifetime.signal)
    }
    this.worker = worker
    void worker.exited.then((exit) => {
      // The supervisor retired this worker itself, or a waiting call reports the exit.
      if (this.worker !== worker || this.calling) return
      this.worker = undefined
      this.notice = new WorkerError('WORKER_EXITED',
        `${worker.ready.app} worker: exited ${describeExit(exit)} after the previous call; ${STATE_LOST}`,
        { logTail: worker.logTail() })
      this.onExit?.()
    })
    return worker
  }

  /**
   * The error for a call whose worker stopped. A cancelled call rejects with
   * its abort reason and leaves a notice for the next call; after close()
   * began, the failure passes through unchanged.
   */
  private lost(worker: JsonLineWorker, method: string, error: unknown): unknown {
    if (this.lifetime.signal.aborted) return error
    if (error instanceof WorkerError) {
      return new WorkerError(error.code, `${error.message}; ${STATE_LOST}`, { logTail: error.logTail, cause: error })
    }
    this.notice = new WorkerError('WORKER_EXITED',
      `${worker.ready.app} worker: was stopped when call "${method}" was cancelled; ${STATE_LOST}`)
    return error
  }
}
