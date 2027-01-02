/**
 * Per-Session Godot state: at most one run per live Agent, the Session's log cursor, where the reports of errors and
 * warnings to the Session stand, the errors and warnings of replaced runs that no result reported yet, and the
 * coordinate frame of its latest screenshot; and the watchers of the follow streams of each Session id, which need
 * no live Agent. Starts and stops of one Session are serialized, and the admission of starts across Sessions too; a
 * start that finds too few run slots free, or too little memory, first stops games that agents started and that have
 * gone unused long enough, the one unused longest first. A start may wait for run slots or for memory, for as long as
 * its caller allows, outside its Session's serialization: starts that wait for slots take them in the order in which
 * they came, and a later start or stop of the Session, or its close, ends the wait. Disposal of the Agent or of the
 * registry stops the Session's run.
 * @module @deepseek-ai/dsh-godot/src/runs
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { lowMemoryMessage, type MemoryShortage } from '@deepseek-ai/dsh-app-mcp'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { delay } from './abort.ts'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { GODOT_ERROR, GodotError } from './errors.ts'
import { addIssues, countIssues, type ReportMark, type UnreportedIssues } from './logs.ts'
import { mebibytes } from './performance.ts'
import type { GodotRun } from './run.ts'
import type { GodotRuntimeKind, GodotRunView } from './types.ts'

/** What a follow stream is woken for. */
export type SessionChange = 'run' | 'logs' | 'end'

/** Receives change notifications of one Session id. */
export interface SessionWatcher {
  /**
   * Record a change.
   * @param change - `run` for a new run, a changed view, or the end of the Session's Agent, after which the Session
   * has no run; `logs` for new entries of the current run; `end` once the registry was disposed.
   */
  notify(change: SessionChange): void
}

/** The screenshot frame that input coordinates in screenshot pixels refer to. */
export interface ScreenshotFrame {
  /** Run the screenshot belongs to. */
  readonly runId: string
  /** Image width as the model sees it. */
  readonly width: number
  /** Image height as the model sees it. */
  readonly height: number
  /** Game window width when the screenshot was taken. */
  readonly windowWidth: number
  /** Game window height when the screenshot was taken. */
  readonly windowHeight: number
  /** Window pixels from the window's left edge to the part of the window the image shows; 0 when absent. */
  readonly x?: number
  /** Window pixels from the window's top edge to the part of the window the image shows; 0 when absent. */
  readonly y?: number
  /** Width in window pixels of the part of the window the image shows; the window width when absent. */
  readonly regionWidth?: number
  /** Height in window pixels of the part of the window the image shows; the window height when absent. */
  readonly regionHeight?: number
}

/** The report mark of a run that no report covered: before every entry, with no errors and warnings given. */
export const UNREPORTED: ReportMark = { seq: 0, errors: 0, warnings: 0 }

/** The errors and warnings of a run that a start replaced, which no result reported. */
export interface ReplacedRunIssues extends UnreportedIssues {
  /** Which engine ran the game, whose tools report them. */
  readonly runtimeKind: GodotRuntimeKind
  /** The run's project folder, in which `res://` paths resolve. */
  readonly projectDir: string
  /** When the run's game process started, in milliseconds since the epoch; undefined when it never started. */
  readonly spawnedAt: number | undefined
}

/** The live Agent is not an active Session owner. */
export class GodotSessionError extends Error {
  override name = 'GodotSessionError'
}

/** The failure of a start whose Session closed before it attached its run. */
function sessionClosed(): GodotSessionError {
  return new GodotSessionError('This Session closed; reopen it and try again.')
}

/**
 * The failure of a start that waited for room to run its game when a later operation of its Session ended the wait.
 * @param by - the later operation: a stop of the Session's game, or another start of it.
 * @returns the error, with the code `GODOT_GAME_ENDED`.
 */
function startEnded(by: 'stop' | 'start'): GodotError {
  const wait = 'while this start waited for another Session\'s game to end or make room, or for memory'
  return new GodotError(by === 'stop'
    ? `The game was stopped ${wait}, so the game did not start.`
    : `The game was started again ${wait}, so this start did not start it.`, GODOT_ERROR.gameEnded)
}

/** Starting a run would exceed the number of games that may run at once. Its code is `GODOT_TOO_MANY_RUNS`. */
export class TooManyRunsError extends HarnessError {
  override name = 'TooManyRunsError'

  /**
   * @param limit - run slots of this computer: the most games that run at once when each takes one.
   * @param idleStopMs - how long a game that an agent started must go unused before a start stops it; 0 when starts
   *   stop none.
   * @param waitedMs - how long the start waited for a game to end or make room; 0 when it did not wait.
   * @param largest - most run slots that one of the games takes, the one that did not start included.
   */
  constructor(readonly limit: number, idleStopMs = 0, waitedMs = 0, largest = 1) {
    const games = describeLimit(limit, largest)
    const idle = idleStopMs > 0 ? ` A game that an agent started makes room once it has gone unused for ${describeMinutes(idleStopMs)}.` : ''
    super(waitedMs > 0
      ? `This computer runs at most ${games}, and games of other Sessions left no room for this one during the ${describeMinutes(waitedMs)} `
        + `that its start waited.${idle} Start the game again later, or ask the user to stop a game that they no longer need.`
      : `This computer runs at most ${games}, and games of other Sessions leave no room for this one; stop one before starting another.${idle}`,
    GODOT_ERROR.tooManyRuns)
  }
}

/** A duration in whole minutes, or in seconds below a minute, as messages give it. */
function describeMinutes(ms: number): string {
  const [count, unit] = ms < 60_000 ? [Math.max(1, Math.round(ms / 1000)), 'second'] : [Math.round(ms / 60_000), 'minute']
  return `${String(count)} ${unit}${count === 1 ? '' : 's'}`
}

/** The run limit as messages give it, such as `4 games at once`, and how many of them a game with more run slots counts as. */
function describeLimit(limit: number, largest: number): string {
  const games = `${String(limit)} ${limit === 1 ? 'game' : 'games'} at once`
  return largest > 1 ? `${games}, a larger one counting as ${String(largest)}` : games
}

/** The computer has too little memory available to start a Godot process. Its code is `LOW_MEMORY`. */
export class LowMemoryError extends HarnessError {
  override name = 'LowMemoryError'

  /**
   * @param what - what did not start, such as `the game`.
   * @param shortage - the memory available and needed.
   * @param waitedMs - how long the start waited for memory; 0 when it did not wait.
   */
  constructor(what: string, readonly shortage: MemoryShortage, waitedMs = 0) {
    super(lowMemoryMessage(what, shortage, waitedMs), GODOT_ERROR.lowMemory)
  }
}

/** How long one start waits for room before it fails. */
export interface AdmissionWait {
  /** Milliseconds that the start waits for run slots while games of other Sessions leave too few; 0 fails at once. */
  readonly slotMs: number
  /** Milliseconds that the start waits for memory while the computer has too little available; 0 fails at once. */
  readonly memoryMs: number
  /** Ends the wait with the signal's reason. */
  readonly signal: AbortSignal
}

/** How the registry admits starts across Sessions. */
export interface GodotSessionsOptions {
  /** Run slots for the runs whose game lives at once across Sessions; a run holds its slots until it ended. */
  readonly maxRuns: number
  /**
   * The memory that a start lacks, asked after the Session's previous run ended, before each start that `maxRuns`
   * allows, and again after each game that it stopped; undefined lets the start proceed.
   */
  readonly memoryShortage: () => MemoryShortage | undefined
  /**
   * How long a game that an agent started must have gone unused, shown in no view and serving no request, before a
   * start that finds too few run slots free, or too little memory, stops it; 0 makes such a start wait or fail instead.
   */
  readonly idleStopMs: number
  /** Milliseconds between the checks of available memory while a start waits for it. */
  readonly memoryRecheckMs: number
}

/** Godot state of one live Agent. */
export class GodotSession {
  /** Current or most recent run. */
  run: GodotRun | undefined
  /** Cursor of the Session's last log read. */
  logCursor: number = 0
  /** Where the reports of errors and warnings to the Session stand in the current run's log. */
  reportMark: ReportMark = UNREPORTED
  /**
   * The errors and warnings of the runs that starts replaced since the Session's last report, which no result reported,
   * oldest run first. Together they hold at most as many entries as the log of the run that replaced them; the oldest
   * entries beyond that count as dropped.
   */
  replaced: ReplacedRunIssues[] = []
  /**
   * Frame of the latest screenshot, for input coordinates in screenshot pixels; a restart keeps it, and it serves the
   * new run while the window has the same size.
   */
  screenshot: ScreenshotFrame | undefined
  /**
   * The game in which the time limit of a `godot_play` call passed while it was stuck in one frame, with that frame,
   * or while it had not answered a step's code, with the time the limit passed (milliseconds since the epoch): the next
   * `godot_play` restarts the game while it is still stuck in that frame, or in a frame that began by that time.
   */
  stuck: { readonly run: GodotRun; readonly frame?: number; readonly at: number } | undefined
  /** Whether the Session closed. */
  closed: boolean = false
  private unsubscribe: (() => void) | undefined
  private queue: Promise<unknown> = Promise.resolve()
  /** Ends the wait of the Session's start that may wait for room, until that start attached its run or failed. */
  private waitingStart: AbortController | undefined

  /**
   * @param agent - live owner.
   * @param changed - receives the run and log changes of the current run.
   */
  constructor(readonly agent: Agent, private readonly changed: (change: 'run' | 'logs') => void) {}

  /** The current or most recent run when it is a Godot game, which the `godot_*` tools act on; another engine's has its own tools. */
  get game(): GodotRun | undefined {
    return this.run?.runtimeKind === 'libgodot' ? this.run : undefined
  }

  /**
   * Run an operation after earlier starts and stops of this Session settle.
   * @param operation - start or stop.
   * @returns the operation's result.
   */
  serialize<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.queue.then(operation)
    this.queue = task.catch(() => {
      // The caller receives the failure; the queue only orders operations.
    })
    return task
  }

  /**
   * Note a start that may wait for room outside {@link GodotSession.serialize}, until `release` is called: the next
   * {@link GodotSession.cancelWaitingStart} aborts `signal`.
   * @returns the start's cancellation and the end of the note.
   */
  noteWaitingStart(): { readonly signal: AbortSignal; readonly release: () => void } {
    const controller = new AbortController()
    this.waitingStart = controller
    return {
      signal: controller.signal,
      release: () => {
        if (this.waitingStart === controller) this.waitingStart = undefined
      },
    }
  }

  /**
   * End the wait of the Session's start that waits for room, or may come to wait for it: that start fails with
   * `reason` instead of waiting, and no later start or stop of the Session waits for it.
   * @param reason - the failure that the start's caller receives.
   */
  cancelWaitingStart(reason: Error): void {
    this.waitingStart?.abort(reason)
    this.waitingStart = undefined
  }

  /**
   * Make a run the Session's current run. The errors and warnings of the previous run that no result reported join
   * {@link GodotSession.replaced}, except what the engine printed as it shut down after a stop, which follows from the
   * stop itself.
   * @param run - new run.
   * @param stoppedAt - sequence number of the previous run's newest entry when the start stopped it; undefined when
   *   that run had ended by itself.
   */
  attach(run: GodotRun, stoppedAt?: number): void {
    if (this.run !== undefined) this.keepUnreported(this.run, stoppedAt, run.logs.capacity)
    this.unsubscribe?.()
    this.run = run
    this.reportMark = UNREPORTED
    this.unsubscribe = run.subscribe((event) => { this.changed(event.type === 'logs' ? 'logs' : 'run') })
    this.changed('run')
  }

  /** Stop observing the run. */
  detach(): void {
    this.unsubscribe?.()
  }

  /**
   * Take the errors and warnings that no result reported, for a report of the current run's engine that gives them all,
   * listed or counted: those of the replaced runs of that engine, and those of the current run after the report mark,
   * which then moves past every entry of the current run. Those of another engine's replaced runs stay for a report of
   * that engine, once it runs the Session's game again.
   * @returns the replaced runs' errors and warnings, oldest run first, and the current run's, absent without a run.
   */
  takeUnreported(): { readonly replaced: readonly ReplacedRunIssues[]; readonly current?: UnreportedIssues } {
    if (this.run === undefined) return { replaced: [] }
    const { runtimeKind } = this.run
    const replaced = this.replaced.filter(issues => issues.runtimeKind === runtimeKind)
    this.replaced = this.replaced.filter(issues => issues.runtimeKind !== runtimeKind)
    const current = this.run.logs.unreported(this.reportMark)
    this.reportMark = this.run.logs.reported(this.reportMark)
    return { replaced, current }
  }

  /**
   * Note that a result listed the entries that a run's log holds through a sequence number; the errors and warnings
   * that the full log discarded before them stay unreported, for the closing report to count.
   * @param run - the run whose entries were listed; a run that is no longer the current one changes nothing.
   * @param through - sequence number of the last listed entry.
   */
  listed(run: GodotRun, through: number): void {
    if (run === this.run) this.reportMark = run.logs.listed(this.reportMark, through)
  }

  private keepUnreported(previous: GodotRun, stoppedAt: number | undefined, capacity: number): void {
    const { entries, dropped } = previous.logs.unreported(this.reportMark)
    const kept = stoppedAt === undefined ? entries : entries.filter(entry => entry.seq <= stoppedAt || entry.source !== 'process')
    if (kept.length === 0 && dropped.errors === 0 && dropped.warnings === 0) return
    this.replaced.push({
      runtimeKind: previous.runtimeKind, projectDir: previous.project.dir, spawnedAt: previous.spawnedAt, entries: kept, dropped,
    })
    let excess = this.replaced.reduce((sum, issues) => sum + issues.entries.length, 0) - capacity
    this.replaced = this.replaced.map((issues) => {
      const cut = Math.min(Math.max(excess, 0), issues.entries.length)
      if (cut === 0) return issues
      excess -= cut
      const dropped = addIssues(issues.dropped, countIssues(issues.entries.slice(0, cut)))
      return { ...issues, entries: issues.entries.slice(cut), dropped }
    })
  }
}

/** How one admission of a start ended: with the new run, or with why the start may not proceed now. */
type Admission =
  | { readonly kind: 'run'; readonly run: GodotRun }
  | { readonly kind: 'slot' }
  | { readonly kind: 'memory'; readonly shortage: MemoryShortage }

/** One start that asks for admission. */
interface StartRequest {
  readonly session: GodotSession
  /** Launches the new run. */
  readonly create: () => GodotRun
  /** Run slots that the new run takes. */
  readonly slots: number
  /** Whether the start takes free slots before the starts that wait for them. */
  passes: boolean
  /** Sequence number of the previous run's newest entry when the start stopped it. */
  stoppedAt?: number
}

/** Registry of the Godot state of every live Agent, and of the follow-stream watchers of every Session id. */
export class GodotSessions {
  private readonly byAgent = new Map<Agent, GodotSession>()
  private readonly releases = new Map<GodotSession, () => Promise<void>>()
  /** The run slots of each run whose process may still live, also of Sessions that closed while their game stops. */
  private readonly live = new Map<GodotRun, number>()
  /** The ending runs whose slots the next run of their Session takes, which no other start may take meanwhile. */
  private readonly kept = new Map<GodotSession, { readonly run: GodotRun; readonly slots: number }>()
  /** The starts that wait for run slots, in the order in which they take them. */
  private readonly line: StartRequest[] = []
  /** Watchers per Session id; a Session id keeps its watchers while its Agent comes and goes. */
  private readonly watchers = new Map<SessionId, Set<SessionWatcher>>()
  /** The admission of the latest start; starts across Sessions are admitted one at a time. */
  private admission: Promise<unknown> = Promise.resolve()
  /** Wakes the starts that wait for room, once a run ended or a start left the line. */
  private readonly waiting = new Set<() => void>()
  private disposing: Promise<void> | undefined

  /**
   * @param ctx - context whose Agent registry decides liveness.
   * @param options - the run limit, the memory check, and when a start stops an unused game.
   */
  constructor(private readonly ctx: Context, private readonly options: GodotSessionsOptions) {}

  /**
   * The Godot state of a live Agent, created on first use.
   * @param agent - exact live Agent.
   * @returns the Session state.
   * @throws {GodotSessionError} when the Agent is not live or the registry is disposed.
   */
  session(agent: Agent): GodotSession {
    if (this.disposing !== undefined || this.ctx.agents.get(agent.id) !== agent) {
      throw new GodotSessionError('This Session is not active; reopen it and try again.')
    }
    const existing = this.byAgent.get(agent)
    if (existing !== undefined) return existing
    const session = new GodotSession(agent, (change) => {
      // A closed Session's run no longer describes the Session, whose watchers already learned that it has none.
      if (this.byAgent.get(agent) === session) this.notify(agent.id, change)
    })
    this.byAgent.set(agent, session)
    this.releases.set(session, agent.ctx.effect(() => () => this.close(session), 'godot.session'))
    return session
  }

  /**
   * Find the reference for a local benchmark without guessing between concurrent playtests.
   * @param projectDir - canonical project path.
   * @returns the only active preview of this project, when unambiguous.
   */
  benchmarkPreview(projectDir: string): GodotRunView | undefined {
    let candidate: GodotRunView | undefined
    for (const session of this.releases.keys()) {
      const view = session.game?.view()
      if (view?.projectDir !== projectDir || view.phase !== 'running') continue
      if (candidate !== undefined) return undefined
      candidate = view
    }
    return candidate
  }

  /**
   * The Godot state of a Session, without creating it or resuming the Session.
   * @param id - Session id.
   * @returns the state of its live Agent, or undefined while it has no live Agent or that Agent has none.
   */
  find(id: SessionId): GodotSession | undefined {
    const agent = this.ctx.agents.get(id)
    return agent === undefined ? undefined : this.byAgent.get(agent)
  }

  /**
   * Observe the run and log changes of a Session id, whether or not the Session has a live Agent.
   * @param id - Session id.
   * @param watcher - change receiver; once the registry is disposed, it receives `end`, at once when it comes later.
   * @returns the unsubscriber.
   */
  watch(id: SessionId, watcher: SessionWatcher): () => void {
    if (this.disposing !== undefined) {
      watcher.notify('end')
      return () => {}
    }
    let followers = this.watchers.get(id)
    if (followers === undefined) {
      followers = new Set()
      this.watchers.set(id, followers)
    }
    followers.add(watcher)
    return () => {
      // The last unsubscriber removes the id; a repeated call finds nothing to delete.
      if (!followers.delete(watcher) || followers.size > 0) return
      this.watchers.delete(id)
    }
  }

  /**
   * Replace the Session's run: stop the current one, then create the next. When too few run slots are free, or too little
   * memory is available, the start first stops games that an agent started, that no view shows and no request uses, and
   * that have gone unused for `idleStopMs`, the one unused longest first, and for run slots only when that frees enough;
   * those games' views then say why they stopped. A start that still finds too few slots or too little memory checks again
   * whenever a run ends, a game may have gone unused long enough, or `memoryRecheckMs` passed, for as long as `wait`
   * allows. Starts that wait for slots take them in the order in which they came, and so does a later start of an agent,
   * also one whose Session's game it just stopped. A start without `wait`, and the restart of a game that a view shows,
   * goes before them and keeps the slots of the game that it replaces. A start waits outside the Session's serialization:
   * a later start or stop of the Session, or its close, ends the wait, which fails the start without waiting for it. The
   * errors and warnings of the replaced run that no result reported stay with the Session for the next report.
   * @param session - Session state.
   * @param create - launches the new run; called only when the limit and memory allow it.
   * @param wait - how long the start waits for slots and for memory, and its cancellation; without it the start fails at once.
   * @param slots - run slots that the new run takes, at least 1; it takes at most all of `maxRuns`.
   * @returns the new run, launched but not necessarily started.
   * @throws {TooManyRunsError} when the games of other Sessions, also of closed Sessions whose game still stops, leave too
   * few run slots and may not be stopped, after `wait.slotMs`.
   * @throws {LowMemoryError} when the computer has too little memory available, after `wait.memoryMs`.
   * @throws {GodotError} with the code `GODOT_GAME_ENDED` when a later start or stop of the Session ended the wait.
   * @throws {GodotSessionError} when the Session closed before the start attached its run.
   */
  async replace(session: GodotSession, create: () => GodotRun, wait?: AdmissionWait, slots = 1): Promise<GodotRun> {
    session.cancelWaitingStart(startEnded('start'))
    const superseded = wait === undefined ? undefined : session.noteWaitingStart()
    const start: StartRequest = { session, create, slots: Math.min(slots, this.options.maxRuns), passes: wait === undefined }
    try {
      let admission = await session.serialize(async () => {
        const previous = session.run
        if (previous === undefined || previous.terminal) return await this.admit(start)
        start.stoppedAt = previous.logs.lastSeq
        start.passes ||= previous.shown
        if (start.passes) this.kept.set(session, { run: previous, slots: this.live.get(previous) ?? 0 })
        try {
          await previous.stop()
          return await this.admit(start)
        } finally {
          this.kept.delete(session)
        }
      })
      // Only the slots of the game that it replaced let a start of an agent go before those that wait.
      start.passes = wait === undefined
      // Milliseconds that this start waited for run slots and for memory.
      const waited = { slot: 0, memory: 0 }
      while (admission.kind !== 'run') {
        const allowed = (admission.kind === 'slot' ? wait?.slotMs : wait?.memoryMs) ?? 0
        if (wait === undefined || superseded === undefined || waited[admission.kind] >= allowed) {
          throw admission.kind === 'slot'
            ? new TooManyRunsError(this.options.maxRuns, this.options.idleStopMs, waited.slot, Math.max(start.slots, ...this.live.values()))
            : new LowMemoryError('the game', admission.shortage, waited.memory)
        }
        if (admission.kind === 'slot' && !this.line.includes(start)) this.line.push(start)
        const recheck = admission.kind === 'slot' ? this.untilStoppable() : this.options.memoryRecheckMs
        const paused = Date.now()
        await this.untilRunEnds(Math.min(allowed - waited[admission.kind], recheck), AbortSignal.any([wait.signal, superseded.signal]))
        waited[admission.kind] += Date.now() - paused
        admission = await session.serialize(async () => {
          // A later start or stop, or the caller's cancellation, that came while this admission waited for its turn ended the wait too.
          superseded.signal.throwIfAborted()
          wait.signal.throwIfAborted()
          return await this.admit(start)
        })
      }
      return admission.run
    } finally {
      superseded?.release()
      const place = this.line.indexOf(start)
      if (place >= 0) {
        this.line.splice(place, 1)
        this.wakeWaiting()
      }
    }
  }

  /**
   * Admit a start of a Session that is still open, in its turn among the admissions of every Session: create its run
   * and make it the Session's run, or say why the start may not proceed now.
   * @param start - the start.
   * @returns the admission.
   * @throws {GodotSessionError} when the Session closed.
   */
  private async admit(start: StartRequest): Promise<Admission> {
    return await this.admitted(async (): Promise<Admission> => {
      const { session } = start
      if (session.closed) throw sessionClosed()
      const refusal = await this.refusal(start)
      if (refusal !== undefined) return refusal
      const run = start.create()
      this.live.set(run, start.slots)
      void run.whenEnded().then(() => {
        this.live.delete(run)
        this.wakeWaiting()
      })
      session.attach(run, start.stoppedAt)
      return { kind: 'run', run }
    })
  }

  /** Have every start that waits for room look for it again. */
  private wakeWaiting(): void {
    for (const wake of [...this.waiting]) wake()
  }

  /** Run an admission after the earlier ones settled, so two starts never take one free slot, nor stop games for one shortage. */
  private admitted<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.admission.then(operation)
    this.admission = task.catch(() => {
      // The caller receives the failure; the chain only orders admissions.
    })
    return task
  }

  /**
   * Find why a start may not proceed now, first stopping unused games when too few run slots are free or too little memory
   * is available.
   * @param start - the start.
   * @returns the refusal, or undefined when the start may proceed.
   */
  private async refusal(start: StartRequest): Promise<Exclude<Admission, { readonly kind: 'run' }> | undefined> {
    const first = this.line[0]
    if (!start.passes && first !== undefined && first !== start) return { kind: 'slot' }
    if (!(await this.makeRoom(start))) return { kind: 'slot' }
    for (;;) {
      const shortage = this.options.memoryShortage()
      if (shortage === undefined) return undefined
      if (!(await this.stopForMemory(shortage))) return { kind: 'memory', shortage }
    }
  }

  /**
   * Stop a game to free memory for other work: the one that an agent started and that has gone unused longest, once it has
   * gone unused for `idleStopMs`.
   * @param shortage - the memory available and needed, which the game's view then names.
   * @returns whether a game stopped.
   */
  freeMemory(shortage: MemoryShortage): Promise<boolean> {
    return this.admitted(async () => await this.stopForMemory(shortage))
  }

  /** {@link GodotSessions.freeMemory} within an admission. */
  private async stopForMemory(shortage: MemoryShortage): Promise<boolean> {
    const unused = this.unused()[0]
    if (unused === undefined) return false
    await this.stopUnused(unused, 'to free memory', `the computer had ${mebibytes(shortage.availableBytes)} available, less than the `
      + `${mebibytes(shortage.requiredBytes)} that the next start needs, and this game`)
    return true
  }

  /**
   * Free the run slots that a start needs, stopping unused games when that frees enough.
   * @param start - the start; the slots that another Session's restart keeps are not free.
   * @returns whether the slots are free.
   */
  private async makeRoom(start: StartRequest): Promise<boolean> {
    const { maxRuns } = this.options
    for (;;) {
      const missing = this.taken(start.session) + start.slots - maxRuns
      if (missing <= 0) return true
      const unused = this.unused()
      const [longest] = unused
      if (longest === undefined || unused.reduce((sum, run) => sum + (this.live.get(run) ?? 0), 0) < missing) return false
      const limit = describeLimit(maxRuns, Math.max(start.slots, ...this.live.values()))
      await this.stopUnused(longest, 'to start another Session\'s game', `this computer runs at most ${limit}, and this one`)
    }
  }

  /** The run slots that are not free for a start of a Session: those of the live runs, and those that other restarts keep. */
  private taken(session: GodotSession): number {
    let taken = 0
    for (const slots of this.live.values()) taken += slots
    // A run that is still live counts already.
    for (const [keeper, { run, slots }] of this.kept) if (keeper !== session && !this.live.has(run)) taken += slots
    return taken
  }

  /** The live games that a start may stop: those that agents started, unused for `idleStopMs`, the one unused longest first. */
  private unused(): GodotRun[] {
    const { idleStopMs } = this.options
    if (idleStopMs === 0) return []
    const now = Date.now()
    return [...this.live.keys()]
      .flatMap((run) => {
        const since = run.idleSince()
        return since === undefined || run.view().startedBy !== 'agent' || now - since < idleStopMs ? [] : [{ run, since }]
      })
      .toSorted((a, b) => a.since - b.since)
      .map(({ run }) => run)
  }

  /**
   * Stop an unused game, and say why in its view.
   * @param run - the game, as {@link GodotSessions.unused} found it.
   * @param purpose - what it stops for, such as `to free memory`.
   * @param reason - why that stops a game, up to the words that say how long it had gone unused.
   */
  private async stopUnused(run: GodotRun, purpose: string, reason: string): Promise<void> {
    const since = run.idleSince() ?? Date.now()
    await run.stopWith(`WASD Engine stopped this game ${purpose}: ${reason} had gone unused for ${describeMinutes(Date.now() - since)}. `
      + `Call ${run.runTool} to start it again.`)
    this.live.delete(run)
  }

  /**
   * Milliseconds until a game that an agent started may have gone unused for `idleStopMs`: a game that went unused
   * reaches it at its own time, and a game in use at the earliest after `idleStopMs` from now.
   * @returns the milliseconds, or infinity when starts stop no game.
   */
  private untilStoppable(): number {
    const { idleStopMs } = this.options
    if (idleStopMs === 0) return Number.POSITIVE_INFINITY
    const now = Date.now()
    let soonest = idleStopMs
    for (const run of this.live.keys()) {
      const idle = run.idleSince()
      if (idle !== undefined && run.view().startedBy === 'agent') soonest = Math.min(soonest, idle + idleStopMs - now)
    }
    return Math.max(1, soonest)
  }

  /**
   * Wait until a run ends, a start leaves the line, or `ms` passed.
   * @param ms - the longest wait.
   * @param signal - ends the wait with its reason.
   */
  private async untilRunEnds(ms: number, signal: AbortSignal): Promise<void> {
    const ended = new AbortController()
    const wake = (): void => { ended.abort() }
    this.waiting.add(wake)
    try {
      await delay(ms, AbortSignal.any([signal, ended.signal]))
    } catch (error) {
      signal.throwIfAborted()
      // A run that ended, or a start that left the line, woke the wait.
      if (!ended.signal.aborted) throw error
    } finally {
      this.waiting.delete(wake)
    }
  }

  /**
   * Stop the Session's run, and end the wait of its start that waits for room, which then fails.
   * @param session - Session state.
   * @returns after the run ended; a Session without a run resolves at once.
   */
  stop(session: GodotSession): Promise<void> {
    session.cancelWaitingStart(startEnded('stop'))
    return session.serialize(async () => { await session.run?.stop() })
  }

  /**
   * Stop every run, release every Agent registration, then end every watcher.
   * @returns after all runs ended.
   */
  dispose(): Promise<void> {
    this.disposing ??= Promise.all([...this.releases.values()].map(release => release())).then(() => {
      for (const followers of [...this.watchers.values()]) for (const watcher of [...followers]) watcher.notify('end')
      this.watchers.clear()
    })
    return this.disposing
  }

  private notify(id: SessionId, change: SessionChange): void {
    for (const watcher of [...this.watchers.get(id) ?? []]) watcher.notify(change)
  }

  private async close(session: GodotSession): Promise<void> {
    session.closed = true
    session.cancelWaitingStart(sessionClosed())
    this.byAgent.delete(session.agent)
    this.releases.delete(session)
    // From here on the Session has no run until a live Agent starts one.
    this.notify(session.agent.id, 'run')
    await session.serialize(async () => { await session.run?.stop() })
    session.detach()
  }
}
