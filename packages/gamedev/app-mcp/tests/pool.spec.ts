/**
 * The worker pool against real fixture workers: one worker per scope, parallel
 * scopes and ordered calls within one, one start at a time, also around a start cancelled while it waits, with each
 * scope's own setup notes, a folder per worker in the folder of its process, the idle stop and the lost-state notice,
 * the calls that declare that they run after a stop that lost the state, for each kind of stop, and those that fail,
 * also when issued together or cancelled, the place of a scope whose worker exited as it answered a call,
 * the wait for a free place in arrival order with its bound, cancellation, and close, the call deadline that bounds a
 * call's waits and its worker's start, the places of scopes whose worker is not running, the place that a waiting call
 * takes from the least recently used scope whose worker has had no call for the reclaim time, the memory check before a
 * start and the wait for memory, the states that stopped workers save for their scopes' next ones, with the saves and
 * loads that fail or are cancelled and the limit of their bytes, close, and the cleanup of folders that exited processes
 * left behind.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { JsonLineWorker } from '../src/json-line-worker.ts'
import type { StateKeeping } from '../src/kept-state.ts'
import { SHARED_SCOPE, WorkerPool, type AppWorkerScope, type WorkerPoolOptions } from '../src/pool.ts'
import { untilTurn } from '../src/supervisor.ts'
import { isAlive, temporaryDirectory, workerError, workerSpec } from './harness.ts'

/** The end of the error of a call that works on the state that a stop before it lost. */
const DID_NOT_RUN = 'its state (open files, scene, unsaved changes) was lost, so this call did not run. Open or rebuild what it needs, then '
  + 'call it again.'

/** The end of the notice that a call that ran after such a stop hands to its onLostState. */
const LOST = 'its state (open files, scene, unsaved changes) was lost.'

/** The pools' longest call budget: a call with the default 15 s budget may wait 15 s for a place. */
const MAX_TIMEOUT_MS = 30_000

/** The start of the notice of a scope whose place a waiting call took. */
const RECLAIMED = new RegExp('^The Fake worker of this conversation was stopped after \\d+ seconds? without calls to make room for '
  + 'another conversation; ', 'u')

/** Saves and loads what a fake worker was told to remember; each saved state counts as 100 bytes. */
const KEEPING: StateKeeping = {
  save: async (request, directory) => {
    const state = await request('save-state', { directory }) as { path: string } | null
    return state === null ? undefined : { state, bytes: 100 }
  },
  load: async (request, state) => {
    await request('load-state', state)
    return 'What it remembered is there again.'
  },
}

/** Keeps the states of a pool's workers, as many as 250 bytes hold: two. */
const KEEP_STATE = { keeping: KEEPING, timeoutMs: 10_000, maxBytes: 250 }

interface Pooled {
  readonly pool: WorkerPool
  readonly root: string
  /** Each start's scope, in start order. */
  readonly starts: AppWorkerScope[]
  /** Start and finish of each start, in order: `+key` and `-key`. */
  readonly events: string[]
}

/** A pool over fake workers whose starts record their scopes and leave one setup note each; teardown closes it. */
async function pooled(overrides: Partial<WorkerPoolOptions> = {}): Promise<Pooled> {
  const root = join(await temporaryDirectory('dsh-app-mcp-pool-'), 'workers')
  const starts: AppWorkerScope[] = []
  const events: string[] = []
  let notes: string[] = []
  const pool = new WorkerPool({
    app: 'Fake',
    root,
    start: async (signal, scope) => {
      starts.push(scope)
      events.push(`+${scope.key}`)
      // Starts overlap only if the pool fails to serialize them; the pause would show it.
      await new Promise(resolve => setTimeout(resolve, 30))
      const worker = await JsonLineWorker.start(workerSpec('ready', { cwd: scope.directory }), signal)
      notes.push(`started for ${scope.key}`)
      events.push(`-${scope.key}`)
      return worker
    },
    takeNotes: () => {
      const taken = notes
      notes = []
      return taken
    },
    maxWorkers: 4,
    minAvailableMemoryBytes: 0,
    memoryWaitMs: 0,
    memoryRecheckMs: 20,
    idleTimeoutMs: 60_000,
    reclaimIdleMs: 60_000,
    requestTimeoutMs: 15_000,
    maxTimeoutMs: MAX_TIMEOUT_MS,
    closeGraceMs: 2_000,
    ...overrides,
  })
  onTestFinished(() => pool.close())
  return { pool, root, starts, events }
}

async function pidOf(pool: WorkerPool, scope: string): Promise<number> {
  return Number(await pool.call(scope, 'pid', {}))
}

/** A call of `pid` that declares that it runs after a stop that lost the state, and the notices it was handed. */
async function runAfterStop(pool: WorkerPool, scope: string): Promise<{ pid: number; notices: string[] }> {
  const notices: string[] = []
  const pid = Number(await pool.call(scope, 'pid', {}, { afterLostState: 'run', onLostState: (notice) => { notices.push(notice) } }))
  return { pid, notices }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    // access() rejects for a missing path, which is the answer here.
    return false
  }
}

describe('WorkerPool', () => {
  it('gives each scope its own worker and reuses it', async () => {
    const { pool, starts } = await pooled()
    const a = await pidOf(pool, 'session:a')
    const b = await pidOf(pool, 'session:b')
    const shared = await pidOf(pool, SHARED_SCOPE)
    expect(new Set([a, b, shared]).size).toBe(3)
    expect(await pidOf(pool, 'session:a')).toBe(a)
    expect(starts.map(scope => scope.key)).toEqual(['session:a', 'session:b', SHARED_SCOPE])
  })

  it('runs calls of different scopes at the same time and calls of one scope in order', async () => {
    const { pool } = await pooled()
    await pool.call('session:a', 'echo', {})
    await pool.call('session:b', 'echo', {})
    const order: string[] = []
    await Promise.all([
      pool.call('session:a', 'sleep', { ms: 400 }).then(() => { order.push('a sleep') }),
      pool.call('session:a', 'echo', {}).then(() => { order.push('a echo') }),
      pool.call('session:b', 'echo', {}).then(() => { order.push('b echo') }),
    ])
    expect(order).toEqual(['b echo', 'a sleep', 'a echo'])
  })

  it('starts one worker at a time and hands each scope the notes of its own start', async () => {
    const { pool, events } = await pooled()
    await Promise.all([pool.call('session:a', 'echo', {}), pool.call('session:b', 'echo', {})])
    expect(events).toEqual(['+session:a', '-session:a', '+session:b', '-session:b'])
    expect(pool.takeNotes('session:b')).toEqual(['started for session:b'])
    expect(pool.takeNotes('session:a')).toEqual(['started for session:a'])
    expect(pool.takeNotes('session:a')).toEqual([])
    expect(pool.takeNotes('session:unknown')).toEqual([])
  })

  it('keeps a start waiting for the starts before it when a start that waits between them is cancelled', async () => {
    const events: string[] = []
    const release = Promise.withResolvers<undefined>()
    const { pool } = await pooled({
      start: async (signal, scope) => {
        events.push(`+${scope.key}`)
        // a's start runs until the spec lets it finish, or until the pool closes.
        if (scope.key === 'session:a') await untilTurn(release.promise, signal)
        const worker = await JsonLineWorker.start(workerSpec('ready', { cwd: scope.directory }), signal)
        events.push(`-${scope.key}`)
        return worker
      },
    })
    const a = pool.call('session:a', 'echo', { a: true })
    await vi.waitFor(() => { expect(events).toEqual(['+session:a']) })
    const cancel = new AbortController()
    const b = pool.call('session:b', 'echo', {}, { signal: cancel.signal })
    await new Promise(resolve => setTimeout(resolve, 20))
    const c = pool.call('session:c', 'echo', { c: true })
    await new Promise(resolve => setTimeout(resolve, 20))
    cancel.abort(new Error('cancelled while its start waited'))
    await expect(b).rejects.toThrow('cancelled while its start waited')
    // c's start still waits for a's, which runs on.
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(events).toEqual(['+session:a'])
    release.resolve(undefined)
    expect(await Promise.all([a, c])).toEqual([{ a: true }, { c: true }])
    expect(events).toEqual(['+session:a', '-session:a', '+session:c', '-session:c'])
  })

  it('gives each worker a fresh numbered folder in the folder of its process', async () => {
    const { pool, root, starts } = await pooled()
    await pool.call('session:a', 'echo', {})
    await pool.call('session:b', 'echo', {})
    const own = join(root, String(process.pid))
    expect(starts.map(scope => scope.directory)).toEqual([join(own, '1'), join(own, '2')])
    expect((await readdir(own)).sort()).toEqual(['1', '2'])
  })

  it('stops a worker after the idle timeout, deletes its folder, and says so on the scope\'s next call', async () => {
    const { pool, starts } = await pooled({ idleTimeoutMs: 300 })
    const first = await pidOf(pool, 'session:a')
    const folder = starts[0]!.directory
    await vi.waitFor(async () => {
      expect(isAlive(first)).toBe(false)
      expect(await exists(folder)).toBe(false)
    }, { timeout: 10_000 })
    const error = await workerError(pool.call('session:a', 'echo', {}))
    expect(error.code).toBe('WORKER_EXITED')
    expect(error.message).toBe(`The Fake worker of this conversation stopped after 1 second without calls; ${DID_NOT_RUN}`)
    const second = await pidOf(pool, 'session:a')
    expect(second).not.toBe(first)
  })

  it('runs a call that declares run in a fresh worker after the idle stop, hands it the notice, and tells no later call', async () => {
    const { pool, starts } = await pooled({ idleTimeoutMs: 300 })
    const first = await pidOf(pool, 'session:a')
    await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    const { pid, notices } = await runAfterStop(pool, 'session:a')
    expect(pid).not.toBe(first)
    expect(notices).toEqual([`The Fake worker of this conversation stopped after 1 second without calls; ${LOST}`])
    expect(await pidOf(pool, 'session:a')).toBe(pid)
    // The notes of the stopped worker's start went with its entry; the fresh worker's start left its own.
    expect(pool.takeNotes('session:a')).toEqual(['started for session:a'])
    expect(starts.map(scope => scope.key)).toEqual(['session:a', 'session:a'])
  })

  it('fails a call that does not declare run at once while a call that does waits for a place, and runs that call without a notice', async () => {
    const { pool } = await pooled({ maxWorkers: 1, idleTimeoutMs: 300, reclaimIdleMs: 300 })
    const first = await pidOf(pool, 'session:a')
    await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    // b holds the only place until it has had no call for the reclaim time.
    await pidOf(pool, 'session:b')
    const waiting = runAfterStop(pool, 'session:a')
    const asked = performance.now()
    expect(await workerError(pool.call('session:a', 'echo', {}))).toMatchObject({
      code: 'WORKER_EXITED', message: `The Fake worker of this conversation stopped after 1 second without calls; ${DID_NOT_RUN}`,
    })
    expect(performance.now() - asked).toBeLessThan(250)
    const { pid, notices } = await waiting
    expect(pid).not.toBe(first)
    expect(notices).toEqual([])
  })

  it('fails every call that does not declare run and was issued together with the one that told its scope, and runs the others', async () => {
    const { pool } = await pooled({ idleTimeoutMs: 300 })
    const first = await pidOf(pool, 'session:a')
    await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    const notices: string[] = []
    const [refused, ran, alsoRefused] = await Promise.allSettled([
      pool.call('session:a', 'echo', {}),
      pool.call('session:a', 'echo', { ran: true }, { afterLostState: 'run', onLostState: (notice) => { notices.push(notice) } }),
      pool.call('session:a', 'echo', {}),
    ])
    const message = `The Fake worker of this conversation stopped after 1 second without calls; ${DID_NOT_RUN}`
    for (const result of [refused, alsoRefused]) expect(result).toMatchObject({ status: 'rejected', reason: { code: 'WORKER_EXITED', message } })
    // The first call told the scope, so the call that runs gets no notice.
    expect(ran).toEqual({ status: 'fulfilled', value: { ran: true } })
    expect(notices).toEqual([])
    expect(await pool.call('session:a', 'echo', { later: true })).toEqual({ later: true })
  })

  it('keeps the stop for the next calls when the call that it fails is cancelled', async () => {
    const { pool } = await pooled({ idleTimeoutMs: 300 })
    const first = await pidOf(pool, 'session:a')
    await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    const cancelled = new Error('the user cancelled the call')
    await expect(pool.call('session:a', 'echo', {}, { signal: AbortSignal.abort(cancelled) })).rejects.toBe(cancelled)
    expect(await workerError(pool.call('session:a', 'echo', {}))).toMatchObject({
      code: 'WORKER_EXITED', message: `The Fake worker of this conversation stopped after 1 second without calls; ${DID_NOT_RUN}`,
    })
  })

  it.each([
    ['before they were issued', true],
    ['as they decided', false],
  ])('hands the stop to the call that runs when the calls issued together with it were cancelled %s', async (_when, before) => {
    const { pool } = await pooled({ idleTimeoutMs: 300 })
    const first = await pidOf(pool, 'session:a')
    await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    const cancellation = new AbortController()
    const cancelled = new Error('the user cancelled the call')
    if (before) cancellation.abort(cancelled)
    const refused = [1, 2].map(() => pool.call('session:a', 'echo', {}, { signal: cancellation.signal }))
    const ran = runAfterStop(pool, 'session:a')
    cancellation.abort(cancelled)
    for (const call of refused) await expect(call).rejects.toBe(cancelled)
    const { pid, notices } = await ran
    expect(notices).toEqual([`The Fake worker of this conversation stopped after 1 second without calls; ${LOST}`])
    // The scope was told, so its next call runs in the worker that the call started.
    expect(await pidOf(pool, 'session:a')).toBe(pid)
  })

  it('keeps the stop for the next calls when a call that declares run cannot start its worker', async () => {
    let available = 2000
    const { pool } = await pooled({ idleTimeoutMs: 300, minAvailableMemoryBytes: 1000, availableMemory: () => available })
    const first = await pidOf(pool, 'session:a')
    await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    available = 500
    expect((await workerError(runAfterStop(pool, 'session:a'))).code).toBe('LOW_MEMORY')
    available = 2000
    expect(await workerError(pool.call('session:a', 'echo', {}))).toMatchObject({
      code: 'WORKER_EXITED', message: `The Fake worker of this conversation stopped after 1 second without calls; ${DID_NOT_RUN}`,
    })
    expect(await pool.call('session:a', 'echo', { fresh: true })).toEqual({ fresh: true })
  })

  it('has a worker save its state before the idle stop, and the scope\'s next worker load it, which the next call is told', async () => {
    const { pool, root } = await pooled({ idleTimeoutMs: 300, keepState: KEEP_STATE })
    const first = await pidOf(pool, 'session:a')
    await pool.call('session:a', 'remember', { value: 'a red cube' })
    await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    // A call that works on the state runs, unlike after a stop that lost it.
    const notices: string[] = []
    const onLostState = (notice: string): void => { notices.push(notice) }
    expect(await pool.call('session:a', 'recall', {}, { afterLostState: 'fail', onLostState })).toBe('a red cube')
    expect(await pidOf(pool, 'session:a')).not.toBe(first)
    await pool.call('session:a', 'echo', {}, { onLostState })
    expect(notices).toEqual(['The Fake worker of this conversation stopped after 1 second without calls. What it remembered is there again.'])
    expect((await readdir(join(root, String(process.pid)))).filter(name => name.startsWith('state-'))).toEqual([])
  })

  it.each([['session:a', false], [SHARED_SCOPE, true]])('tells the load of the state kept for %s whether several agents share it', async (scope, shared) => {
    const owners: unknown[] = []
    const { pool } = await pooled({
      idleTimeoutMs: 300,
      keepState: { ...KEEP_STATE, keeping: { ...KEEPING, load: async (request, state, owner) => {
        owners.push(owner)
        return await KEEPING.load(request, state, owner)
      } } },
    })
    const first = await pidOf(pool, scope)
    await pool.call(scope, 'remember', { value: 'a red cube' })
    await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    expect(await pool.call(scope, 'recall', {})).toBe('a red cube')
    expect(owners).toEqual([{ shared }])
  })

  it('runs the next call in a fresh worker without a notice when the stopped one had nothing to save', async () => {
    const { pool } = await pooled({ idleTimeoutMs: 300, keepState: KEEP_STATE })
    const first = await pidOf(pool, 'session:a')
    await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    const onLostState = vi.fn()
    expect(Number(await pool.call('session:a', 'pid', {}, { onLostState }))).not.toBe(first)
    expect(onLostState).not.toHaveBeenCalled()
  })

  it('keeps the states of two scopes that take turns on one worker, and has a call wait for the save of its scope', async () => {
    const release = Promise.withResolvers<undefined>()
    const saves: string[] = []
    const { pool } = await pooled({
      maxWorkers: 1, reclaimIdleMs: 200,
      keepState: { ...KEEP_STATE, keeping: { ...KEEPING, save: async (request, directory) => {
        saves.push(directory)
        if (saves.length === 1) await release.promise
        return await KEEPING.save(request, directory)
      } } },
    })
    await pool.call('session:a', 'remember', { value: 'of a' })
    const b = pool.call('session:b', 'remember', { value: 'of b' })
    await vi.waitFor(() => { expect(saves).toHaveLength(1) })
    const a = pool.call('session:a', 'recall', {})
    const cancelled = new Error('cancelled while the state was saved')
    await expect(pool.call('session:a', 'recall', {}, { signal: AbortSignal.abort(cancelled) })).rejects.toBe(cancelled)
    release.resolve(undefined)
    await b
    expect(await a).toBe('of a')
    expect(await pool.call('session:b', 'recall', {})).toBe('of b')
  })

  it.each([
    ['saved', { save: async (request) => { await request('crash', { code: 3 }); return undefined } }, 'its state could not be saved first (fake worker: exited with code 3 while handling "crash")'],
    ['saved in time', { save: async (request) => { await request('sleep', { ms: 60_000 }); return undefined } }, 'its state could not be saved first (fake worker: did not answer "sleep" within 300 ms, so it was stopped)'],
    ['loaded', { load: async (request) => { await request('fail', { message: 'the file is broken' }); return '' } }, 'the state that it saved first could not be loaded (ValueError: the file is broken)'],
  ] satisfies [string, Partial<StateKeeping>, string][])('tells the scope that the state was lost when it could not be %s, and why', async (_how, keeping, cause) => {
    const { pool } = await pooled({ idleTimeoutMs: 300, keepState: { ...KEEP_STATE, timeoutMs: 300, keeping: { ...KEEPING, ...keeping } } })
    for (const scope of ['session:a', 'session:b']) {
      const first = await pidOf(pool, scope)
      await pool.call(scope, 'remember', { value: 'a red cube' })
      await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    }
    const stop = `The Fake worker of this conversation stopped after 1 second without calls, and ${cause}`
    expect(await workerError(pool.call('session:a', 'recall', {}))).toMatchObject({ code: 'WORKER_EXITED', message: `${stop}; ${DID_NOT_RUN}` })
    expect(await pool.call('session:a', 'recall', {})).toBeNull()
    expect((await runAfterStop(pool, 'session:b')).notices).toEqual([`${stop}; ${LOST}`])
  })

  it('leaves the state to the next call when the load is cancelled or the worker that was to load it did not start', async () => {
    let available = 2000
    let slow = true
    const loading = Promise.withResolvers<undefined>()
    const { pool } = await pooled({
      maxWorkers: 1, idleTimeoutMs: 300, minAvailableMemoryBytes: 1000, availableMemory: () => available,
      keepState: { ...KEEP_STATE, keeping: { ...KEEPING, load: async (request, state, owner) => {
        loading.resolve(undefined)
        if (slow) await request('sleep', { ms: 60_000 })
        return await KEEPING.load(request, state, owner)
      } } },
    })
    const first = await pidOf(pool, 'session:a')
    await pool.call('session:a', 'remember', { value: 'a red cube' })
    await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    const cancellation = new AbortController()
    const cancelled = new Error('the user cancelled the call')
    const refused = pool.call('session:a', 'recall', {}, { signal: cancellation.signal })
    await loading.promise
    cancellation.abort(cancelled)
    await expect(refused).rejects.toBe(cancelled)
    slow = false
    available = 500
    expect((await workerError(pool.call('session:a', 'recall', {}))).code).toBe('LOW_MEMORY')
    available = 2000
    // Another scope takes the place that the scope still held without a worker.
    await pidOf(pool, 'session:b')
    expect(await pool.call('session:a', 'recall', {})).toBe('a red cube')
  })

  it('deletes the oldest kept states beyond the limit of their bytes, and a state whose scope asks to stop its worker', async () => {
    const { pool, root } = await pooled({ idleTimeoutMs: 300, keepState: KEEP_STATE })
    for (const scope of ['session:a', 'session:b', 'session:c']) {
      const pid = await pidOf(pool, scope)
      await pool.call(scope, 'remember', { value: scope })
      await vi.waitFor(() => { expect(isAlive(pid)).toBe(false) }, { timeout: 10_000 })
    }
    const states = async (): Promise<number> => (await readdir(join(root, String(process.pid)))).filter(name => name.startsWith('state-')).length
    await vi.waitFor(async () => { expect(await states()).toBe(2) })
    expect(await workerError(pool.call('session:a', 'recall', {}))).toMatchObject({
      message: `The Fake worker of this conversation stopped after 1 second without calls; ${DID_NOT_RUN}`,
    })
    // The stop is not one of the worker that a call sent along with it starts.
    const [stopped, fresh] = await Promise.all([pool.stopWorker('session:b'), pidOf(pool, 'session:b')])
    expect(stopped).toBe(false)
    expect(await states()).toBe(1)
    expect(await pool.call('session:b', 'recall', {})).toBeNull()
    expect(await pidOf(pool, 'session:b')).toBe(fresh)
    expect(await pool.call('session:c', 'recall', {})).toBe('session:c')
  })

  it('ends a save and deletes the kept states when it closes', async () => {
    const saving = Promise.withResolvers<undefined>()
    const { pool, root } = await pooled({
      idleTimeoutMs: 300,
      keepState: { ...KEEP_STATE, keeping: { ...KEEPING, save: async (request, directory) => {
        saving.resolve(undefined)
        await request('sleep', { ms: 60_000 })
        return await KEEPING.save(request, directory)
      } } },
    })
    const pid = await pidOf(pool, 'session:a')
    await saving.promise
    const waiting = workerError(pool.call('session:a', 'recall', {}))
    await pool.close()
    expect(await waiting).toMatchObject({ code: 'WORKER_EXITED', message: 'The Fake server is shutting down.' })
    expect(isAlive(pid)).toBe(false)
    expect(await exists(join(root, String(process.pid)))).toBe(false)
  })

  it('keeps a worker while calls keep coming within the idle timeout', async () => {
    const { pool } = await pooled({ idleTimeoutMs: 400 })
    const pid = await pidOf(pool, 'session:a')
    for (let i = 0; i < 4; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(await pidOf(pool, 'session:a')).toBe(pid)
    }
  })

  it('lets a new scope wait while another scope\'s worker runs calls or ran one within the reclaim time, then takes its place', async () => {
    const { pool, starts } = await pooled({ maxWorkers: 1, reclaimIdleMs: 500 })
    const a = await pidOf(pool, 'session:a')
    let settled = false
    const waiting = pool.call('session:b', 'echo', { ok: true }).finally(() => { settled = true })
    // a keeps its worker, and with it its state, through running and idle calls while b waits.
    await pool.call('session:a', 'sleep', { ms: 600 })
    for (let i = 0; i < 2; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(await pidOf(pool, 'session:a')).toBe(a)
    }
    expect(settled).toBe(false)
    // Once a has had no call for the reclaim time, b takes its place, long before a's idle stop of a minute.
    expect(await waiting).toEqual({ ok: true })
    await vi.waitFor(() => { expect(isAlive(a)).toBe(false) }, { timeout: 10_000 })
    expect(starts.map(scope => scope.key)).toEqual(['session:a', 'session:b'])
    const error = await workerError(pool.call('session:a', 'echo', {}))
    expect(error.code).toBe('WORKER_EXITED')
    expect(error.message).toMatch(RECLAIMED)
    expect(error.message.endsWith(`; ${DID_NOT_RUN}`)).toBe(true)
  })

  it('runs a call that declares run in a fresh worker after its scope\'s place was taken, once it gets a place again', async () => {
    const { pool } = await pooled({ maxWorkers: 1, reclaimIdleMs: 300 })
    const a = await pidOf(pool, 'session:a')
    await new Promise(resolve => setTimeout(resolve, 400))
    // b takes a's place, and a's call that runs after the stop takes it back once b has had no call for the reclaim time.
    const b = await pidOf(pool, 'session:b')
    const { pid, notices } = await runAfterStop(pool, 'session:a')
    expect([a, b]).not.toContain(pid)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(RECLAIMED)
    expect(notices[0]!.endsWith(`; ${LOST}`)).toBe(true)
    expect((await workerError(pool.call('session:b', 'echo', {}))).message).toMatch(RECLAIMED)
  })

  it('gives a waiting call the place of the least recently used scope whose worker has had no call for the reclaim time', async () => {
    const { pool, starts } = await pooled({ maxWorkers: 2, reclaimIdleMs: 300 })
    const a = await pidOf(pool, 'session:a')
    const b = await pidOf(pool, 'session:b')
    await pool.call('session:a', 'echo', {})
    await new Promise(resolve => setTimeout(resolve, 600))
    // Both workers have had no call for the reclaim time; b's last call came first.
    const c = await pidOf(pool, 'session:c')
    await vi.waitFor(() => { expect(isAlive(b)).toBe(false) }, { timeout: 10_000 })
    expect(await pidOf(pool, 'session:a')).toBe(a)
    expect(await pidOf(pool, 'session:c')).toBe(c)
    expect(starts.map(scope => scope.key)).toEqual(['session:a', 'session:b', 'session:c'])
    expect((await workerError(pool.call('session:b', 'echo', {}))).message).toMatch(RECLAIMED)
  })

  it('takes no place of a scope whose worker runs a call, however long the call runs', async () => {
    const { pool, starts } = await pooled({ maxWorkers: 1, reclaimIdleMs: 100 })
    const a = await pidOf(pool, 'session:a')
    const running = pool.call('session:a', 'sleep', { ms: 1200 })
    const error = await workerError(pool.call('session:b', 'echo', {}, { timeoutMs: MAX_TIMEOUT_MS - 600 }))
    expect(error.code).toBe('WORKER_TIMEOUT')
    expect(await running).toEqual({ slept: 1200 })
    expect(await pidOf(pool, 'session:a')).toBe(a)
    expect(starts.map(scope => scope.key)).toEqual(['session:a'])
  })

  it('starts the worker of a call that took a place once the worker that held it has exited', async () => {
    const held: number[] = []
    const heldAlive: boolean[] = []
    const { pool } = await pooled({
      maxWorkers: 1,
      reclaimIdleMs: 200,
      start: async (signal, scope) => {
        heldAlive.push(...held.map(pid => isAlive(pid)))
        return await JsonLineWorker.start(workerSpec('ready', { cwd: scope.directory }), signal)
      },
    })
    held.push(await pidOf(pool, 'session:a'))
    await pidOf(pool, 'session:b')
    expect(heldAlive).toEqual([false])
  })

  it('gives free places to waiting calls in arrival order, with the later calls of a scope that got one', async () => {
    const { pool, starts } = await pooled({ maxWorkers: 1, idleTimeoutMs: 300 })
    await pool.call('session:a', 'echo', {})
    const order: string[] = []
    await Promise.all([
      pool.call('session:b', 'echo', {}).then(() => { order.push('b first') }),
      pool.call('session:c', 'echo', {}).then(() => { order.push('c') }),
      pool.call('session:b', 'echo', {}).then(() => { order.push('b second') }),
    ])
    expect(order).toEqual(['b first', 'b second', 'c'])
    expect(starts.map(scope => scope.key)).toEqual(['session:a', 'session:b', 'session:c'])
  })

  it('fails a call whose wait for a place runs out of what its budget leaves of the longest one, without running it', async () => {
    const { pool, starts } = await pooled({ maxWorkers: 1, reclaimIdleMs: 20_000 })
    const a = await pidOf(pool, 'session:a')
    const asked = performance.now()
    const error = await workerError(pool.call('session:b', 'echo', {}, { timeoutMs: MAX_TIMEOUT_MS - 300 }))
    expect(performance.now() - asked).toBeGreaterThanOrEqual(250)
    expect(error.code).toBe('WORKER_TIMEOUT')
    // The message names the shorter of the idle stop and the reclaim time, and a call that named its budget is told to shorten it.
    expect(error.message).toMatch(new RegExp('^This computer runs 1 Fake worker at once, and another conversation holds it; a worker is freed '
      + 'for a waiting call after 20 seconds without calls\\. Call "echo" waited \\d+ ms for a free one, as long as its 29700 ms budget leaves '
      + 'of the 30000 ms that a call may take, so it did not run\\. Pass a shorter timeout_seconds to let the call wait longer, call the tool '
      + 'again later, or have fewer agents use Fake at the same time\\.$', 'u'))
    expect(starts.map(scope => scope.key)).toEqual(['session:a'])
    expect(await pidOf(pool, 'session:a')).toBe(a)
    // A call with the longest budget gets a place only when one is free at once.
    const longest = await workerError(pool.call('session:b', 'echo', {}, { timeoutMs: MAX_TIMEOUT_MS }))
    expect(longest.code).toBe('WORKER_TIMEOUT')
    expect(longest.message).toMatch(new RegExp('waited \\d+ ms for a free one, as long as its 30000 ms budget leaves of the 30000 ms that a call '
      + 'may take, so it did not run\\. Pass a shorter timeout_seconds to let the call wait longer, ', 'u'))
    await expect(pool.call('session:b', 'echo', {}, { timeoutMs: MAX_TIMEOUT_MS + 1 })).rejects.toThrow(RangeError)
    // A call that names no budget, as a tool call without timeout_seconds does, is not told to shorten one.
    const two = await pooled({ maxWorkers: 2, requestTimeoutMs: MAX_TIMEOUT_MS - 100 })
    await Promise.all([pidOf(two.pool, 'session:a'), pidOf(two.pool, 'session:b')])
    expect((await workerError(two.pool.call('session:c', 'echo', {}))).message).toMatch(new RegExp(
      '^This computer runs 2 Fake workers at once, and other conversations hold them; a worker is freed for a waiting call after 1 minute '
      + 'without calls\\. Call "echo" waited \\d+ ms for a free one, as long as its 29900 ms budget leaves of the 30000 ms that a call may '
      + 'take, so it did not run\\. Call the tool again later, or have fewer agents use Fake at the same time\\.$', 'u'))
  })

  it('ends the request of a call by the call deadline from its arrival, which its wait for a place and its worker\'s start spend', async () => {
    const { pool } = await pooled({
      maxWorkers: 1,
      requestTimeoutMs: 1000,
      maxTimeoutMs: 3000,
      callDeadlineMs: 3000,
      start: async (signal, scope) => {
        if (scope.key === 'session:b') await new Promise(resolve => setTimeout(resolve, 800))
        return await JsonLineWorker.start(workerSpec('ready', { cwd: scope.directory }), signal)
      },
    })
    await pool.call('session:a', 'echo', {})
    const waiting = workerError(pool.call('session:b', 'sleep', { ms: 60_000 }, { timeoutMs: 2000 }))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(await pool.stopWorker('session:a')).toBe(true)
    // b waited at least 300 ms for a's place and 800 ms for its start, which leave it at most 1900 ms of the 3000 ms since
    // its arrival, less than its 2000 ms budget.
    const error = await waiting
    expect(error.code).toBe('WORKER_TIMEOUT')
    const [, granted] = /did not answer "sleep" within (\d+) ms/u.exec(error.message) ?? []
    expect(Number(granted)).toBeGreaterThan(0)
    expect(Number(granted)).toBeLessThanOrEqual(1900)
  })

  it('refuses a call whose worker\'s start leaves no time before the call deadline, and keeps the worker for the next call', async () => {
    let starts = 0
    const { pool } = await pooled({
      requestTimeoutMs: 500,
      maxTimeoutMs: 1000,
      callDeadlineMs: 1000,
      start: async (signal, scope) => {
        starts += 1
        await new Promise(resolve => setTimeout(resolve, 1200))
        return await JsonLineWorker.start(workerSpec('ready', { cwd: scope.directory }), signal)
      },
    })
    expect(await workerError(pool.call('session:a', 'echo', { ran: true }))).toMatchObject({
      code: 'WORKER_TIMEOUT',
      message: 'call "echo" did not run: waiting for its worker and starting it took the time that the call had; the worker keeps running '
        + 'for the next call',
    })
    expect(await pool.call('session:a', 'echo', { ran: true })).toEqual({ ran: true })
    expect(starts).toBe(1)
  })

  it('runs a call that waited for a place with its whole budget, which the start of its worker does not spend', async () => {
    const { pool } = await pooled({
      maxWorkers: 1,
      idleTimeoutMs: 800,
      start: async (signal, scope) => {
        if (scope.key === 'session:b') await new Promise(resolve => setTimeout(resolve, 700))
        return await JsonLineWorker.start(workerSpec('ready', { cwd: scope.directory }), signal)
      },
    })
    await pool.call('session:a', 'echo', {})
    const asked = performance.now()
    // b waits for a's idle stop, then for its own start, then sleeps longer than its budget less either of them.
    expect(await pool.call('session:b', 'sleep', { ms: 900 }, { timeoutMs: 1500 })).toEqual({ slept: 900 })
    expect(performance.now() - asked).toBeGreaterThanOrEqual(2300)
  })

  it('stops a wait for a place when the call is cancelled or the pool closes', async () => {
    const { pool, starts } = await pooled({ maxWorkers: 1 })
    await pool.call('session:a', 'echo', {})
    const aborted = new AbortController()
    aborted.abort(new Error('cancelled before the call'))
    await expect(pool.call('session:b', 'echo', {}, { signal: aborted.signal })).rejects.toThrow('cancelled before the call')
    const cancel = new AbortController()
    const cancelled = pool.call('session:b', 'echo', {}, { signal: cancel.signal })
    const closed = workerError(pool.call('session:c', 'echo', {}))
    cancel.abort(new Error('cancelled while waiting'))
    await expect(cancelled).rejects.toThrow('cancelled while waiting')
    await pool.close()
    expect(await closed).toMatchObject({ code: 'WORKER_EXITED', message: 'The Fake server is shutting down.' })
    expect(starts.map(scope => scope.key)).toEqual(['session:a'])
  })

  it('gives the place of a scope whose worker never started to a waiting call', async () => {
    const keys: string[] = []
    const { pool } = await pooled({
      maxWorkers: 1,
      start: async (signal, scope) => {
        keys.push(scope.key)
        if (scope.key === 'session:broken') {
          await new Promise(resolve => setTimeout(resolve, 200))
          throw new Error('Fake is not installed')
        }
        return await JsonLineWorker.start(workerSpec('ready', { cwd: scope.directory }), signal)
      },
    })
    const broken = pool.call('session:broken', 'echo', {})
    // Without the place of the scope whose start failed, b would wait for the minute of the idle stop.
    const waiting = pool.call('session:b', 'echo', { ok: true })
    await expect(broken).rejects.toThrow('Fake is not installed')
    expect(await waiting).toEqual({ ok: true })
    expect(keys).toEqual(['session:broken', 'session:b'])
  })

  it('stops a scope\'s worker on request after its earlier calls and gives its place to a waiting call at once', async () => {
    const { pool, starts } = await pooled({ maxWorkers: 1 })
    const a = await pidOf(pool, 'session:a')
    const order: string[] = []
    const sleeping = pool.call('session:a', 'sleep', { ms: 100 }).then(() => { order.push('a slept') })
    // Without the stop, b would wait for the minute of a's idle stop.
    const waiting = pidOf(pool, 'session:b').then((pid) => {
      order.push('b ran')
      return pid
    })
    const stopping = pool.stopWorker('session:a').then((stopped) => { order.push(`a stopped: ${String(stopped)}`) })
    const b = await waiting
    await Promise.all([sleeping, stopping])
    expect(order).toEqual(['a slept', 'a stopped: true', 'b ran'])
    await vi.waitFor(async () => {
      expect(isAlive(a)).toBe(false)
      expect(await exists(starts[0]!.directory)).toBe(false)
    }, { timeout: 10_000 })
    // b gives its place up the same way, and a's next call starts a fresh worker with no word of lost state.
    expect(await pool.stopWorker('session:b')).toBe(true)
    const fresh = await pidOf(pool, 'session:a')
    expect([a, b]).not.toContain(fresh)
    await vi.waitFor(() => { expect(isAlive(b)).toBe(false) }, { timeout: 10_000 })
    expect(starts.map(scope => scope.key)).toEqual(['session:a', 'session:b', 'session:a'])
  })

  it('keeps the place of a scope that asked for a stop for its later calls, which start a fresh worker', async () => {
    const { pool, starts } = await pooled({ maxWorkers: 1 })
    const a = await pidOf(pool, 'session:a')
    const waiting = workerError(pool.call('session:b', 'echo', {}, { timeoutMs: MAX_TIMEOUT_MS - 1000 }))
    const [stopped, fresh] = await Promise.all([pool.stopWorker('session:a'), pidOf(pool, 'session:a')])
    expect(stopped).toBe(true)
    expect(fresh).not.toBe(a)
    expect(await waiting).toMatchObject({ code: 'WORKER_TIMEOUT' })
    // a's fresh worker started in a's folder, and b never started.
    expect(starts.map(scope => scope.directory)).toEqual([starts[0]!.directory, starts[0]!.directory])
  })

  it('gives the place of a scope whose worker exited between calls to a waiting call, and tells the scope on its next call', async () => {
    const { pool, starts } = await pooled({ maxWorkers: 1 })
    const a = await pidOf(pool, 'session:a')
    await pool.call('session:a', 'exit-later', { code: 6, ms: 300 })
    // Without the place of the exited worker, b would wait for the minute of a's idle stop and run out of its wait.
    expect(await pool.call('session:b', 'echo', { ok: true })).toEqual({ ok: true })
    expect(isAlive(a)).toBe(false)
    expect(starts.map(scope => scope.key)).toEqual(['session:a', 'session:b'])
    expect(await workerError(pool.call('session:a', 'echo', {}))).toMatchObject({
      code: 'WORKER_EXITED', message: `fake worker: exited with code 6 after the previous call; ${DID_NOT_RUN}`,
    })
    // The idle stop of a scope whose worker died during a call tells its next call nothing more.
    const idle = await pooled({ idleTimeoutMs: 300 })
    expect((await workerError(idle.pool.call('session:c', 'crash', { code: 3 }))).code).toBe('WORKER_EXITED')
    await new Promise(resolve => setTimeout(resolve, 600))
    expect(await idle.pool.call('session:c', 'echo', { fresh: true })).toEqual({ fresh: true })
  })

  it('gives a waiting call the place of a scope whose worker exited as it answered the scope\'s call, once that call ends', async () => {
    const { pool } = await pooled({
      maxWorkers: 1,
      start: async (signal, scope) => {
        const worker = await JsonLineWorker.start(workerSpec('ready', { cwd: scope.directory }), signal)
        // The answer reaches the call only once the worker has exited, as when the exit and the answer come together.
        const request = worker.request.bind(worker)
        vi.spyOn(worker, 'request').mockImplementation(async (method, params, options) => {
          const result = await request(method, params, options)
          if (method === 'exit-later') await worker.exited
          return result
        })
        return worker
      },
    })
    const answered = pool.call('session:a', 'exit-later', { code: 6 })
    // Without the place of the exited worker, b would wait for the minute of a's reclaim time and run out of its wait.
    const waiting = pool.call('session:b', 'echo', { ok: true })
    expect(await answered).toBeNull()
    expect(await waiting).toEqual({ ok: true })
    expect(await workerError(pool.call('session:a', 'echo', {}))).toMatchObject({
      code: 'WORKER_EXITED', message: `fake worker: exited with code 6 after the previous call; ${DID_NOT_RUN}`,
    })
  })

  it('runs a call that declares run in a fresh worker after an exit between calls, before and after its scope gave its place up', async () => {
    const { pool } = await pooled({ maxWorkers: 1 })
    const exited = 'fake worker: exited with code 6 after the previous call'
    // The scope still holds its place.
    const a = await pidOf(pool, 'session:a')
    await pool.call('session:a', 'exit-later', { code: 6, ms: 200 })
    await vi.waitFor(() => { expect(isAlive(a)).toBe(false) }, { timeout: 10_000 })
    const kept = await runAfterStop(pool, 'session:a')
    expect(kept.pid).not.toBe(a)
    expect(kept.notices).toEqual([`${exited}; ${LOST}`])
    // The scope gave its place up to a waiting call.
    await pool.call('session:a', 'exit-later', { code: 6, ms: 200 })
    expect(await pool.call('session:b', 'echo', { ok: true })).toEqual({ ok: true })
    expect(await pool.stopWorker('session:b')).toBe(true)
    const given = await runAfterStop(pool, 'session:a')
    expect(given.notices).toEqual([`${exited}; ${LOST}`])
    expect(await pool.call('session:a', 'echo', { told: true })).toEqual({ told: true })
  })

  it('runs a call that declares run in a fresh worker after a cancelled running call stopped its scope\'s worker', async () => {
    const { pool } = await pooled()
    const a = await pidOf(pool, 'session:a')
    const controller = new AbortController()
    const running = pool.call('session:a', 'sleep', { ms: 60_000 }, { signal: controller.signal })
    setTimeout(() => { controller.abort(new Error('the user pressed stop')) }, 100)
    await expect(running).rejects.toThrow('the user pressed stop')
    const { pid, notices } = await runAfterStop(pool, 'session:a')
    expect(pid).not.toBe(a)
    expect(notices).toEqual([`fake worker: was stopped when call "sleep" was cancelled; ${LOST}`])
  })

  it('answers a stop request of a scope without a worker, drops the notice of its idle stop, and refuses one once closed', async () => {
    const { pool } = await pooled({ idleTimeoutMs: 300 })
    expect(await pool.stopWorker('session:a')).toBe(false)
    const first = await pidOf(pool, 'session:a')
    await vi.waitFor(() => { expect(isAlive(first)).toBe(false) }, { timeout: 10_000 })
    expect(await pool.stopWorker('session:a')).toBe(false)
    // The next call starts a fresh worker instead of reporting the idle stop.
    expect(await pidOf(pool, 'session:a')).not.toBe(first)
    await pool.close()
    expect(await workerError(pool.stopWorker('session:a'))).toMatchObject({ code: 'WORKER_EXITED', message: 'The Fake server is shutting down.' })
  })

  it('starts no worker while the computer has less memory available than a start needs', async () => {
    const { pool, starts } = await pooled({ minAvailableMemoryBytes: 1024 ** 3, availableMemory: () => 512 * 1024 ** 2 })
    const error = await workerError(pool.call('session:a', 'echo', {}))
    expect(error).toMatchObject({
      code: 'LOW_MEMORY',
      message: 'The computer has 512.0 MiB of memory available, less than the 1.0 GiB that starting a Fake worker needs, so it did not start. '
        + 'Stop games you no longer need, wait for other work to finish, or ask the user to close programs they are not using, then try again.',
    })
    expect(starts).toEqual([])
  })

  it('stops the least recently used idle workers of other scopes until a start has the memory it needs', async () => {
    const pids: number[] = []
    // Each running worker of session:a and session:b holds 400 bytes of a computer with 1000 available without them.
    const { pool, starts } = await pooled({
      minAvailableMemoryBytes: 500,
      availableMemory: () => 1000 - 400 * pids.filter(pid => isAlive(pid)).length,
    })
    pids.push(await pidOf(pool, 'session:a'))
    pids.push(await pidOf(pool, 'session:b'))
    await pool.call('session:a', 'echo', {})
    // b ran its last call before a, so the start of c stops b, after which 600 bytes are available.
    const c = await pidOf(pool, 'session:c')
    expect(isAlive(pids[1]!)).toBe(false)
    expect(isAlive(pids[0]!)).toBe(true)
    expect(starts.map(scope => scope.key)).toEqual(['session:a', 'session:b', 'session:c'])
    expect(await workerError(pool.call('session:b', 'echo', {}))).toMatchObject({
      code: 'WORKER_EXITED', message: `The Fake worker of this conversation was stopped to free memory for another conversation; ${DID_NOT_RUN}`,
    })
    expect(await pidOf(pool, 'session:c')).toBe(c)
  })

  it('runs a call that declares run in a fresh worker after its scope\'s worker was stopped to free memory', async () => {
    const pids: number[] = []
    const { pool } = await pooled({
      minAvailableMemoryBytes: 500,
      availableMemory: () => 1000 - 400 * pids.filter(pid => isAlive(pid)).length,
    })
    pids.push(await pidOf(pool, 'session:a'))
    pids.push(await pidOf(pool, 'session:b'))
    // The start of c stops a, whose last call came first; a's next start stops b in turn.
    pids.push(await pidOf(pool, 'session:c'))
    expect(isAlive(pids[0]!)).toBe(false)
    const { pid, notices } = await runAfterStop(pool, 'session:a')
    pids.push(pid)
    expect(pids.slice(0, 3)).not.toContain(pid)
    expect(notices).toEqual([`The Fake worker of this conversation was stopped to free memory for another conversation; ${LOST}`])
  })

  it('refuses a start with LOW_MEMORY and stops no worker that runs a call', async () => {
    let available = 1000
    const { pool, starts } = await pooled({ minAvailableMemoryBytes: 500, availableMemory: () => available })
    const a = await pidOf(pool, 'session:a')
    const running = pool.call('session:a', 'sleep', { ms: 500 })
    available = 100
    expect((await workerError(pool.call('session:b', 'echo', {}))).code).toBe('LOW_MEMORY')
    await running
    expect(isAlive(a)).toBe(true)
    expect(starts.map(scope => scope.key)).toEqual(['session:a'])
  })

  it('waits for memory before a start fails, and fails the starts that waited for their turn behind it with it', async () => {
    let available = 100
    const { pool, starts } = await pooled({ minAvailableMemoryBytes: 500, memoryWaitMs: 300, availableMemory: () => available })
    const began = Date.now()
    const errors = await Promise.all(['session:a', 'session:b', 'session:c'].map(async scope => await workerError(pool.call(scope, 'echo', {}))))
    // Three waits one after the other would take 900 ms.
    expect(Date.now() - began).toBeGreaterThanOrEqual(300)
    expect(Date.now() - began).toBeLessThan(800)
    expect(errors.map(error => error.code)).toEqual(['LOW_MEMORY', 'LOW_MEMORY', 'LOW_MEMORY'])
    expect(errors[0]?.message).toContain('so it did not start. WASD Engine waited 1 second for memory before it gave up. Stop games')
    expect(errors[1]?.message).toContain('so it did not start. Stop games')
    expect(starts).toEqual([])
    const waiting = pool.call('session:a', 'echo', { ok: true })
    await new Promise(resolve => setTimeout(resolve, 100))
    available = 500
    expect(await waiting).toEqual({ ok: true })
  })

  it('takes the worker of a scope that goes idle while a start waits for memory', async () => {
    const pids: number[] = []
    const { pool } = await pooled({
      minAvailableMemoryBytes: 500, memoryWaitMs: 10_000,
      availableMemory: () => pids.some(pid => isAlive(pid)) ? 100 : 1000,
    })
    const a = await pidOf(pool, 'session:a')
    pids.push(a)
    const running = pool.call('session:a', 'sleep', { ms: 300 })
    const b = await pidOf(pool, 'session:b')
    await running
    expect([isAlive(a), isAlive(b)]).toEqual([false, true])
  })

  it('ends a start\'s wait for memory when its call is cancelled or the pool closes', async () => {
    const { pool } = await pooled({ minAvailableMemoryBytes: 500, memoryWaitMs: 60_000, availableMemory: () => 100 })
    const cancellation = new AbortController()
    const cancelled = pool.call('session:a', 'echo', {}, { signal: cancellation.signal }).catch((error: unknown) => error)
    await new Promise(resolve => setTimeout(resolve, 50))
    const reason = new Error('the caller left')
    cancellation.abort(reason)
    expect(await cancelled).toBe(reason)
    const closed = workerError(pool.call('session:b', 'echo', {}))
    await new Promise(resolve => setTimeout(resolve, 50))
    await pool.close()
    expect((await closed).code).toBe('WORKER_EXITED')
  })

  it('reads no memory figure when minAvailableMemoryBytes is 0', async () => {
    const availableMemory = vi.fn(() => 0)
    const { pool } = await pooled({ availableMemory })
    expect(await pool.call('session:a', 'echo', { ok: true })).toEqual({ ok: true })
    expect(availableMemory).not.toHaveBeenCalled()
  })

  it('stops every worker on close, deletes the folder of its process, and refuses later calls', async () => {
    const { pool, root } = await pooled()
    const pids = [await pidOf(pool, 'session:a'), await pidOf(pool, SHARED_SCOPE)]
    await pool.close()
    for (const pid of pids) expect(isAlive(pid)).toBe(false)
    expect(await exists(join(root, String(process.pid)))).toBe(false)
    expect(await workerError(pool.call('session:a', 'echo', {}))).toMatchObject({ code: 'WORKER_EXITED', message: 'The Fake server is shutting down.' })
  })

  it('deletes the folders of exited server processes and of a former process with its id, and keeps the others', async () => {
    const { pool, root } = await pooled({ processId: 100, processExited: pid => pid !== 300 })
    for (const folder of ['100/1', '200/3/profile', '300/1', '0', '9999999999', 'notes']) {
      await mkdir(join(root, folder), { recursive: true })
    }
    await pool.prepare()
    expect((await readdir(root)).sort()).toEqual(['0', '300', '9999999999', 'notes'])
  })

  it('probes server processes with a signal unless told otherwise', async () => {
    const { pool, root } = await pooled()
    await pool.prepare()
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    const exited = child.pid!
    await once(child, 'exit')
    for (const pid of [exited, process.ppid]) await mkdir(join(root, String(pid)), { recursive: true })
    await pool.prepare()
    expect(await readdir(root)).toEqual([String(process.ppid)])
  })

  it('refuses a maximum below one worker, a negative or fractional memory minimum, and out-of-range budgets', async () => {
    const options: WorkerPoolOptions = {
      app: 'Fake', root: '/tmp/none', start: () => Promise.reject(new Error('unused')), takeNotes: () => [],
      maxWorkers: 1, minAvailableMemoryBytes: 0, memoryWaitMs: 0, memoryRecheckMs: 1, idleTimeoutMs: 1000, reclaimIdleMs: 1000,
      requestTimeoutMs: 1000, maxTimeoutMs: 1000, closeGraceMs: 0,
    }
    expect(() => new WorkerPool({ ...options, maxWorkers: 0 })).toThrow(RangeError)
    expect(() => new WorkerPool({ ...options, maxWorkers: 1.5 })).toThrow(RangeError)
    expect(() => new WorkerPool({ ...options, minAvailableMemoryBytes: -1 })).toThrow(RangeError)
    expect(() => new WorkerPool({ ...options, minAvailableMemoryBytes: 0.5 })).toThrow(RangeError)
    expect(() => new WorkerPool({ ...options, memoryWaitMs: -1 })).toThrow(RangeError)
    expect(() => new WorkerPool({ ...options, memoryRecheckMs: 0 })).toThrow(RangeError)
    expect(() => new WorkerPool({ ...options, idleTimeoutMs: 0 })).toThrow(RangeError)
    expect(() => new WorkerPool({ ...options, reclaimIdleMs: 0 })).toThrow(RangeError)
    expect(() => new WorkerPool({ ...options, maxTimeoutMs: 0 })).toThrow(RangeError)
    expect(() => new WorkerPool({ ...options, maxTimeoutMs: 999 })).toThrow('requestTimeoutMs must be at most maxTimeoutMs (999); got 1000')
    expect(() => new WorkerPool({ ...options, callDeadlineMs: 0 })).toThrow(RangeError)
    expect(() => new WorkerPool({ ...options, callDeadlineMs: 999 })).toThrow('callDeadlineMs must be at least maxTimeoutMs (1000); got 999')
    expect(() => new WorkerPool({ ...options, callDeadlineMs: 1000 })).not.toThrow()
  })
})
