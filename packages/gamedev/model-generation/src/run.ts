/**
 * Making what one `model_generate` call asks for: start the task or take up the one it names, wait for it when the call
 * asks, and save its file, whose path a waiting call holds from before the start. A start that meets the account's limit
 * of models in the making is tried again until the call's longest wait ends, and looks at a task that fail in passing
 * are made again. A failure after the task is known names it, so that a later call can save the model without making or
 * charging it again; a cancelled call cancels the task that it started, which then costs nothing.
 * @module @deepseek-ai/dsh-model-generation/src/run
 */
import { setTimeout as delay } from 'node:timers/promises'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { releaseAll, reservePath, writeWhole, type Reservation } from '@deepseek-ai/dsh-game-mcp/kit'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import type { ModelApi, ModelRequest } from './api.ts'
import { TOOL_NAME, type ModelCall, type ModelSource, type ModelTarget } from './call.ts'
import { MODEL3D_ERROR, modelError, ModelGenerationError } from './errors.ts'
import { modelFacts } from './glb.ts'
import { resumeAdvice, type SavedValue, type UnsavedValue } from './result.ts'
import type { FinishedTask, ModelTask, ModelTaskId } from './types.ts'

/** Longest time a call takes to download a finished model, with every try, before it leaves the model to a later call. */
const SAVE_LIMIT_MS = 300_000

/**
 * Time a call may take beyond its longest wait, for a model that finished or an answer to a start that was under way as
 * the wait ended, and to end in its own words.
 */
export const AFTER_WAIT_MS = SAVE_LIMIT_MS + 30_000

/** Most time a cancelled call takes to learn which task it started, and most time it takes to cancel that task. */
const CANCEL_LIMIT_MS = 5_000

/** Looks at a task in a row that fail in passing, as while the network is down for a moment, before the call fails. */
const PASSING_FAILURES = 6

/** Times a finished model's download is tried, each with a link made anew. */
const DOWNLOAD_ATTEMPTS = 3

/** The code of the end of a call's longest wait. */
const WAIT_ENDED = 'MODEL3D_WAIT_ENDED'

/** The code of the end of the time for a model's download. */
const SAVE_ENDED = 'MODEL3D_SAVE_ENDED'

/** Codes of failures that leave a task as it is, so that a later call can save its model. */
const RESUMABLE: ReadonlySet<string> = new Set([
  MODEL3D_ERROR.account, MODEL3D_ERROR.busy, MODEL3D_ERROR.unavailable, MODEL3D_ERROR.unfinished, MODEL3D_ERROR.notSaved,
])

/** What the runner needs from the plugin. */
export interface RunHost {
  readonly api: ModelApi
  /** Longest time one call waits for its model. */
  readonly waitMs: number
  /** Time between two looks at a task. */
  readonly pollIntervalMs: number
  /** Time before a start that met a busy answer is tried again. */
  readonly busyPauseMs: number
}

/** Whether a failure is the API's busy answer, such as that of an account with as many models in the making as it may. */
function isBusy(error: unknown): boolean {
  return error instanceof HarnessError && error.code === MODEL3D_ERROR.busy
}

/** Whether a failure may pass by itself: the API was busy, or the network or a server failed. */
function mayPass(error: unknown): boolean {
  return isBusy(error) || (error instanceof HarnessError && error.code === MODEL3D_ERROR.unavailable)
}

/** Start a task. A cancelled call still waits a moment for the answer, which names the task that it then has to cancel. */
async function start(api: ModelApi, request: ModelRequest, signal: AbortSignal): Promise<ModelTask> {
  signal.throwIfAborted()
  const late = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancelled = (): void => {
    timer = setTimeout(() => { late.abort(signal.reason) }, CANCEL_LIMIT_MS)
  }
  signal.addEventListener('abort', cancelled, { once: true })
  try {
    return await api.start(request, late.signal)
  } catch (error) {
    signal.throwIfAborted()
    throw error
  } finally {
    signal.removeEventListener('abort', cancelled)
    clearTimeout(timer)
  }
}

/** Start a task, and again after a pause while the API is busy, until the call's longest wait ends. */
async function startWhenFree(host: RunHost, request: ModelRequest, signal: AbortSignal, waiting: AbortSignal): Promise<ModelTask> {
  for (;;) {
    try {
      return await start(host.api, request, signal)
    } catch (error) {
      if (!isBusy(error)) throw error
      const paused = await delay(host.busyPauseMs, true, { signal: waiting }).catch(() => false)
      signal.throwIfAborted()
      // Once the wait has ended, the API's own words say best what the start waited for.
      if (!paused) throw error
    }
  }
}

/** The finished task, or undefined while its model is not finished; a task that failed is a failure of the call. */
function finishedTask(task: ModelTask): FinishedTask | undefined {
  if (task.status === 'failed') throw new ModelGenerationError(`The 3D model could not be made, and cost nothing: ${task.reason}`, MODEL3D_ERROR.failed)
  return task.status === 'success' ? task : undefined
}

/** Look at a task until its model is finished. */
async function lookUntilFinished(host: RunHost, task: ModelTask, waiting: AbortSignal): Promise<FinishedTask> {
  let current = task
  let failures = 0
  for (;;) {
    const finished = finishedTask(current)
    if (finished !== undefined) return finished
    await delay(host.pollIntervalMs, undefined, { signal: waiting })
    try {
      current = await host.api.look(task.id, waiting)
      failures = 0
    } catch (error) {
      failures += 1
      if (!mayPass(error) || failures >= PASSING_FAILURES) throw error
    }
  }
}

/** A time limit in minutes, as failures name it. */
function minutes(ms: number): string {
  return `${String(Math.round(ms / 60_000))} minutes`
}

/** Wait for a task's model; the end of the call's longest wait is a failure that leaves the task running. */
async function whenFinished(host: RunHost, task: ModelTask, waiting: AbortSignal): Promise<FinishedTask> {
  try {
    return await lookUntilFinished(host, task, waiting)
  } catch (error) {
    if (timeoutOf(waiting, WAIT_ENDED) === undefined) throw error
    throw new ModelGenerationError(`The model is not finished after ${minutes(host.waitMs)}, and is still being made.`, MODEL3D_ERROR.unfinished, { cause: error })
  }
}

/** Download a finished model, again with a link made anew when it does not arrive whole. */
async function downloadWhole(host: RunHost, finished: FinishedTask, signal: AbortSignal): Promise<Buffer> {
  let task = finished
  for (let attempt = 1; ; attempt++) {
    try {
      return await host.api.download(task, signal)
    } catch (error) {
      if (!mayPass(error) || attempt >= DOWNLOAD_ATTEMPTS) throw error
      await delay(host.pollIntervalMs, undefined, { signal })
      task = finishedTask(await host.api.look(task.id, signal)) ?? task
    }
  }
}

/** The file of a finished model; the end of the time for its download is a failure that leaves it to a later call. */
async function downloaded(host: RunHost, task: FinishedTask, signal: AbortSignal): Promise<Buffer> {
  using saving = deadline(signal, SAVE_LIMIT_MS, SAVE_ENDED)
  try {
    return await downloadWhole(host, task, saving.signal)
  } catch (error) {
    if (timeoutOf(saving.signal, SAVE_ENDED) === undefined) throw error
    throw new ModelGenerationError(`The download of the 3D model did not end within ${minutes(SAVE_LIMIT_MS)}.`, MODEL3D_ERROR.unavailable, { cause: error })
  }
}

/** Download a finished model and save it at the path that the call holds. */
async function save(host: RunHost, task: FinishedTask, target: ModelTarget, held: Reservation, signal: AbortSignal): Promise<SavedValue> {
  const data = await downloaded(host, task, signal)
  try {
    await writeWhole(target.path, data)
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    throw new ModelGenerationError(`The model could not be saved as ${target.file}: ${why}.`, MODEL3D_ERROR.notSaved, { cause: error })
  }
  const facts = modelFacts(data)
  return {
    status: 'saved',
    path: target.path,
    file: target.file,
    bytes: data.byteLength,
    replaced: held.replaced,
    model: task.model,
    ...facts === undefined ? {} : { facts },
  }
}

/** Hold the target's path while its file is made, and give it up when that fails. */
async function holding<T>(target: ModelTarget, make: (held: Reservation) => Promise<T>): Promise<T> {
  let held: Reservation
  try {
    held = await reservePath(target.path, target.file, target.replace, TOOL_NAME)
  } catch (error) {
    throw modelError(error, MODEL3D_ERROR.refused)
  }
  try {
    return await make(held)
  } catch (error) {
    await releaseAll([held])
    throw error
  }
}

/** Cancel the task that a cancelled call started. */
async function cancel(api: ModelApi, id: ModelTaskId): Promise<void> {
  try {
    await api.cancel(id, AbortSignal.timeout(CANCEL_LIMIT_MS))
  } catch (_notCancelled) {
    // The call ends with its cancellation whatever becomes of the task, and nobody is left to ask for it again.
  }
}

/**
 * Run a call's work on its task. A cancelled call cancels the task that it started, never one that it only took up; any
 * other failure that leaves the task as it is says how a later call saves its model.
 */
async function withTask<T>(
  host: RunHost, source: ModelSource, target: ModelTarget | undefined, signal: AbortSignal, task: ModelTask, work: () => Promise<T>,
): Promise<T> {
  try {
    signal.throwIfAborted()
    return await work()
  } catch (error) {
    if (signal.aborted) {
      if ('request' in source) await cancel(host.api, task.id)
      signal.throwIfAborted()
    }
    if (!(error instanceof HarnessError) || !RESUMABLE.has(error.code)) throw error
    throw new ModelGenerationError(`${error.message} The model is not lost: to save it without making or charging it again, `
      + `${resumeAdvice(task.id, target?.file)}.`, error.code, { cause: error })
  }
}

/** Make or take up the model, wait until it is finished, and save it. */
async function waitAndSave(host: RunHost, source: ModelSource, target: ModelTarget, signal: AbortSignal): Promise<SavedValue> {
  return await holding(target, async (held) => {
    using waiting = deadline(signal, host.waitMs, WAIT_ENDED)
    const task = 'request' in source
      ? await startWhenFree(host, source.request, signal, waiting.signal)
      : await host.api.look(source.taskId, signal)
    return await withTask(host, source, target, signal, task, async () => {
      return await save(host, await whenFinished(host, task, waiting.signal), target, held, signal)
    })
  })
}

/** Start the model or look how far it is, and save it when it is finished and the call says where. */
async function lookOnce(
  host: RunHost, source: ModelSource, target: ModelTarget | undefined, signal: AbortSignal,
): Promise<SavedValue | UnsavedValue> {
  const started = 'request' in source
  const task = started ? await start(host.api, source.request, signal) : await host.api.look(source.taskId, signal)
  return await withTask(host, source, target, signal, task, async () => {
    const finished = finishedTask(task)
    if (finished !== undefined && target !== undefined) return await holding(target, held => save(host, finished, target, held, signal))
    return {
      status: task.status === 'queued' || task.status === 'running' ? task.status : 'finished',
      taskId: task.id,
      started,
      ...task.status === 'running' ? { progress: task.progress } : {},
      ...target === undefined ? {} : { file: target.file },
    }
  })
}

/**
 * Make what a call asks for.
 * @param call - the call, resolved.
 * @param host - the API and the plugin's times.
 * @param signal - cancellation.
 * @returns the saved model, or how far a model is that the call does not wait for.
 * @throws ModelGenerationError when the model cannot be started, made, waited for, or saved; the signal's reason when the
 * call is cancelled, after the task that it started was cancelled too.
 */
export async function makeModel(call: ModelCall, host: RunHost, signal: AbortSignal): Promise<SavedValue | UnsavedValue> {
  return call.wait ? await waitAndSave(host, call.source, call.target, signal) : await lookOnce(host, call.source, call.target, signal)
}
