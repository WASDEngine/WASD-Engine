/**
 * The tasks that connected agents give WASD Engine's own agent, each in a Session of its own: handing over a message,
 * waiting until the agent has something to tell, and stopping it. A task counts as worked on while its agent or one of the
 * agent's helpers runs, since a helper's result has the agent go on. What a task's agent said and how it ended comes from
 * the Session's log (`projection.ts`), so it can be asked for again at any time.
 * @module @deepseek-ai/dsh-agent-tasks/src/tasks
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
// Type-only: `ctx.subagents`, which the class reads where a Host composes it.
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-user-questions'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types'
import { connectedSender, type TaskEnd, type TaskState, type TaskWords } from './projection.ts'
import { PendingRequests } from './requests.ts'
import type { ConnectedAgent } from './types.ts'

/** How long the class waits, in milliseconds. */
export interface TaskTimes {
  /** Longest wait for the agent's first words after a message. */
  readonly firstWordsMs: number
  /** Longest wait until a stopped agent ended its work. */
  readonly stopMs: number
  /** How long something other than work has to last before a wait reports it. */
  readonly settleMs: number
}

/** What the agent of a task does. */
export type TaskProgress =
  /** It works, or one of its helpers does. */
  | { readonly kind: 'working' }
  /** It asks something that the connected agent can answer. */
  | { readonly kind: 'question'; readonly questions: readonly AskUserQuestionItem[] }
  /** It waits for the user, who alone may decide what it asks. */
  | { readonly kind: 'decision'; readonly decisions: readonly string[] }
  /** Its last turn ended. */
  | { readonly kind: 'ended'; readonly end: TaskEnd }
  /** It has worked on nothing yet. */
  | { readonly kind: 'idle' }
  /** Its Session was closed, such as archived, during the call. */
  | { readonly kind: 'closed' }

/** A task at one moment. */
export interface TaskSnapshot {
  readonly progress: TaskProgress
  readonly state: TaskState
}

/** What came of a message to the agent of a task. */
export interface SentMessage {
  /**
   * What it was to the agent: the start of the task, an answer to its question, or more about the task, which as `later`
   * the agent had not read when the call ended.
   */
  readonly sent: 'start' | 'answer' | 'message' | 'later'
  /** What the agent said last since it read the message; null until it said something. */
  readonly words: TaskWords | null
  /** The task after it. */
  readonly task: TaskSnapshot
}

/** The tasks of one Host. */
export class AgentTasks {
  /** Wakes the waits of a task, by the task's Session. */
  private readonly waits = new Map<SessionId, Set<() => void>>()
  private readonly requests = new PendingRequests((session) => { this.changed(session) })
  private readonly closing = new AbortController()

  /**
   * @param ctx - the plugin's context, whose disposal ends the listeners and every wait.
   * @param stateOf - reads the task of a Session.
   * @param times - how long to wait.
   */
  constructor(private readonly ctx: Context, private readonly stateOf: (session: Session) => TaskState, private readonly times: TaskTimes) {
    // Prepended, so they run ahead of the listeners that ask the user. A helper of a task's agent asks neither: its
    // questions are refused, and its approvals rejected, before any listener runs.
    ctx.on('user-questions/request', (request, next) => {
      const { agent } = request
      if (agent === undefined || !this.isTask(agent)) return next()
      // A question with an intent, such as the review of a plan, is a decision of the user.
      const decision = request.questions.find(({ intent }) => intent !== undefined)
      return decision === undefined
        ? this.requests.question(agent.id, request, next)
        : this.requests.decision(agent.id, decision.question, next)
    }, { prepend: true })
    ctx.on('approval/request', (request, next) => {
      if (!this.isTask(request.agent)) return next()
      return this.requests.decision(request.agent.id, request.displayReason?.en ?? request.reason ?? `Allow the tool ${request.toolName} to run`, next)
    }, { prepend: true })
    ctx.on('agent/status', ({ agent }) => { this.changed(this.rootOf(agent)) })
    ctx.on('agent/disposed', ({ agent }) => { this.changed(this.rootOf(agent)) })
    ctx.on('session/event', (session) => { this.changed(session.id) })
    ctx.effect(() => () => { this.closing.abort() }, 'agent-tasks: waits')
  }

  /**
   * Hand the agent of a task a message, and wait for its first words about it. While the agent asks a question, the
   * message is the answer.
   * @param agent - the task's agent.
   * @param sender - the connected agent that writes.
   * @param text - the message.
   * @param signal - ends the wait; the agent goes on.
   * @returns what came of the message once the agent said something, asks something, or ended its work, or after
   *   {@link TaskTimes.firstWordsMs}.
   * @throws the signal's reason once it aborts.
   */
  async send(agent: Agent, sender: ConnectedAgent, text: string, signal: AbortSignal): Promise<SentMessage> {
    signal.throwIfAborted()
    const before = this.stateOf(agent.session)
    const question = this.requests.of(agent.id).find(request => request.kind === 'question')
    if (question !== undefined) {
      question.answer(text, sender.title)
      // Words from before the question are no answer to the message.
      const since = ({ latest }: TaskState): TaskWords | null => latest === before.latest ? null : latest
      const task = await this.wait(agent, this.times.firstWordsMs, signal, state => since(state) !== null)
      return { sent: 'answer', words: since(task.state), task }
    }
    const message = createUserMessage({
      content: [{ type: 'text', text }],
      source: {
        kind: 'user',
        rpcId: brandString<SessionRequestId>(randomUUID()),
        principal: { kind: 'connected-agent', id: sender.id, title: sender.title },
      },
    })
    if (agent.status === 'running') agent.steer(message)
    else agent.followup(message)
    // Reading a message clears the words from before it.
    const isRead = (state: TaskState): boolean => state.read.includes(message.id)
    const task = await this.wait(agent, this.times.firstWordsMs, signal, state => isRead(state) && state.latest !== null)
    const more = isRead(task.state) ? 'message' : 'later'
    return { sent: before.agent === null ? 'start' : more, words: more === 'message' ? task.state.latest : null, task }
  }

  /**
   * Wait until the agent of a task has something to tell: it ended its work, asks something, or, with `spoke`, said it.
   * @param agent - the task's agent.
   * @param timeoutMs - longest wait for that while the agent works.
   * @param signal - ends the wait; the agent goes on.
   * @param spoke - whether the agent said what the call waits for.
   * @returns the task then, or after the longest wait.
   * @throws the signal's reason once it aborts.
   */
  async wait(
    agent: Agent,
    timeoutMs: number,
    signal: AbortSignal,
    spoke: (state: TaskState) => boolean = () => false,
  ): Promise<TaskSnapshot> {
    const until = performance.now() + timeoutMs
    let held: { readonly kind: TaskProgress['kind']; readonly since: number } | undefined
    for (;;) {
      const task = this.look(agent)
      const { kind } = task.progress
      const now = performance.now()
      // An agent that ended a turn may start the next one at once, and one that said something may be done with it.
      if (kind === 'working' && !spoke(task.state)) held = undefined
      else if (held?.kind !== kind) held = { kind, since: now }
      const left = held === undefined ? until - now : held.since + this.times.settleMs - now
      if (left <= 0) return task
      await this.change(agent.id, left, signal)
    }
  }

  /**
   * Stop the agent of a task and its helpers, and withdraw the messages of connected agents that it has not read. What
   * the user queued stays queued, as it does after the user's own stop.
   * @param agent - the task's agent.
   * @param signal - ends the wait for them.
   * @returns whether anything worked, and the task once nothing does, or after {@link TaskTimes.stopMs}.
   * @throws the signal's reason once it aborts.
   */
  async stop(agent: Agent, signal: AbortSignal): Promise<{ readonly worked: boolean; readonly task: TaskSnapshot }> {
    const until = performance.now() + this.times.stopMs
    let worked = false
    for (;;) {
      const live = this.ctx.agents.get(agent.id)
      if (live === undefined) return { worked, task: this.look(agent) }
      // Again after each change: a turn that ends before its first step gives its messages back, and the end of a helper
      // has the agent start a turn.
      for (const { id, source } of [...live.inbox.nextStep, ...live.inbox.nextTurn]) {
        if (connectedSender(source) !== undefined) live.inbox.remove(id)
      }
      const left = until - performance.now()
      if (!this.works(live) || left <= 0) return { worked, task: this.look(agent) }
      worked = true
      live.cancel({ kind: 'user' }, { keepInbox: true })
      for (const helper of this.ctx.agents.list()) {
        if (helper !== live && helper.status === 'running' && this.rootOf(helper) === live.id) helper.cancel({ kind: 'parent' })
      }
      await this.change(agent.id, left, signal)
    }
  }

  /** The task now. */
  private look(agent: Agent): TaskSnapshot {
    const live = this.ctx.agents.get(agent.id)
    const state = this.stateOf((live ?? agent).session)
    return { progress: live === undefined ? { kind: 'closed' } : this.progress(live, state), state }
  }

  private progress(agent: Agent, state: TaskState): TaskProgress {
    const requests = this.requests.of(agent.id)
    const question = requests.find(request => request.kind === 'question')
    if (question !== undefined) return { kind: 'question', questions: question.questions }
    const decisions = requests.flatMap(request => request.kind === 'decision' ? [request.text] : [])
    if (decisions.length > 0) return { kind: 'decision', decisions }
    if (this.works(agent)) return { kind: 'working' }
    return state.ended === null ? { kind: 'idle' } : { kind: 'ended', end: state.ended }
  }

  /** Whether an agent or one of its helpers works; a helper counts until its result reached the agent. */
  private works(agent: Agent): boolean {
    return agent.status === 'running' || (this.ctx.get('subagents')?.capacityOf(agent).running ?? 0) > 0
  }

  /** Whether a connected agent gave an agent a task. */
  private isTask(agent: Agent): boolean {
    return this.stateOf(agent.session).agent !== null
  }

  /** The Session of the agent that a helper works for, over any number of helpers between; an agent's own when it is none. */
  private rootOf(agent: Agent): SessionId {
    const seen = new Set<SessionId>()
    let { header, id } = agent.session
    while (header.origin === 'subagent' && header.parentSession !== undefined && !seen.has(id)) {
      seen.add(id)
      const parent = this.ctx.agents.get(header.parentSession)?.session
      if (parent === undefined) break
      ({ header, id } = parent)
    }
    return id
  }

  private changed(session: SessionId): void {
    for (const wake of this.waits.get(session) ?? []) wake()
  }

  /** Wait for the next change of a task, at most `timeoutMs`. */
  private async change(session: SessionId, timeoutMs: number, signal: AbortSignal): Promise<void> {
    const ended = AbortSignal.any([signal, this.closing.signal])
    ended.throwIfAborted()
    const { promise, resolve } = Promise.withResolvers<void>()
    const wake = (): void => { resolve() }
    const waits = this.waits.get(session) ?? new Set()
    waits.add(wake)
    this.waits.set(session, waits)
    ended.addEventListener('abort', wake)
    const timer = setTimeout(wake, timeoutMs)
    await promise
    clearTimeout(timer)
    // A signal made of others stays in memory while something listens to it.
    ended.removeEventListener('abort', wake)
    waits.delete(wake)
    if (waits.size === 0) this.waits.delete(session)
    ended.throwIfAborted()
  }
}
