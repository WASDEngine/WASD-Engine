/**
 * What a Session's log says about the task that a connected agent gave its agent: who gave it, what the agent said last
 * since that agent's latest message, what it had said when it was done, and how its last turn ended. The state survives a
 * restart of the Host, so a task's report can be read again later.
 * @module @deepseek-ai/dsh-agent-tasks/src/projection
 */
import { z } from 'zod'
import type {} from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { MessageId, MessageSource } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { ConnectedAgent, ConnectedAgentPrincipal } from './types.ts'

/** Longest text of the agent that the state keeps; a longer one ends with an ellipsis. */
export const MAX_WORDS_CHARS = 20_000

/** Longest message of a failure that the state keeps. */
const MAX_FAILURE_CHARS = 500

/** Messages that the state remembers as read, enough for those that one connected agent sends at once. */
const MAX_READ = 8

/** The last thing the agent wrote. */
export interface TaskWords {
  readonly text: string
  /** Epoch milliseconds. */
  readonly at: number
}

/** How the agent's last turn ended. */
export interface TaskEnd {
  /**
   * `finished`: the agent was done; `cut`: it was done, but an answer reached the model's length limit; `stopped`: the
   * user or a program stopped it, or took the messages back before it read them; `interrupted`: the Host stopped while it
   * worked; `failed`: anything else.
   */
  readonly kind: 'finished' | 'cut' | 'stopped' | 'interrupted' | 'failed'
  /** Epoch milliseconds. */
  readonly at: number
  /** Why a turn failed, when the log says it. */
  readonly failure?: { readonly message: string; readonly code: string } | undefined
}

/** The task of one Session; every field but `from` stays at its initial value in a Session without one. */
export interface TaskState {
  /** Sequence number of the Session's first own event; the events before it are the history that a fork inherited. */
  readonly from: number
  /** The connected agent that sent the latest message, which may still wait for the agent; null while none sent one. */
  readonly agent: ConnectedAgent | null
  /** Ids of the last messages of connected agents that the agent read, the latest first. */
  readonly read: readonly MessageId[]
  /**
   * When the agent began the work that it does or did last, in epoch milliseconds: with the message of a connected agent
   * or the user that opened a turn, not with one that came while it worked; 0 without a task.
   */
  readonly startedAt: number
  /** Whether the agent answered the messages that opened its last turn, so a later one came while it worked. */
  readonly answered: boolean
  /** What the agent wrote last since the message that {@link followed} names; null until it wrote something. */
  readonly latest: TaskWords | null
  /** What the agent had written last when it was done with a connected agent's latest message; null until then. */
  readonly report: TaskWords | null
  /**
   * Whether the user has had the agent go on since the report, with a message that opened a turn, so {@link latest} is what
   * it wrote since the user's latest such message; else it is what it wrote since a connected agent's latest message.
   */
  readonly followed: boolean
  /** How the last turn ended; null while a turn is open and before the first one. */
  readonly ended: TaskEnd | null
}

const agentSchema = z.object({ id: z.string(), title: z.string() })

const wordsSchema = z.object({ text: z.string(), at: z.number() })

const stateSchema = z.object({
  from: z.number(),
  agent: agentSchema.nullable(),
  read: z.array(z.string().transform(brandString<MessageId>)).readonly(),
  startedAt: z.number(),
  answered: z.boolean(),
  latest: wordsSchema.nullable(),
  report: wordsSchema.nullable(),
  followed: z.boolean(),
  ended: z.object({
    kind: z.enum(['finished', 'cut', 'stopped', 'interrupted', 'failed']),
    at: z.number(),
    failure: z.object({ message: z.string(), code: z.string() }).optional(),
  }).nullable(),
})

/**
 * The connected agent that sent a message.
 * @param source - the message's source.
 * @returns the sender, or undefined for a message of anyone else.
 */
export function connectedSender(source: MessageSource): ConnectedAgentPrincipal | undefined {
  if (source.kind !== 'user' || !('principal' in source)) return undefined
  return source.principal.kind === 'connected-agent' ? source.principal : undefined
}

/**
 * Bound a text.
 * @param text - the text.
 * @param limit - most characters to keep.
 * @returns the text, or its start with an ellipsis, never cut inside a character.
 */
export function bounded(text: string, limit: number): string {
  if (text.length <= limit) return text
  const last = text.charCodeAt(limit - 2)
  // The high half of a surrogate pair, such as an emoji's, is no character without the low half after it.
  return `${text.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 2 : limit - 1)}…`
}

/**
 * How a turn ended.
 * @param reason - the log's reason; a kind that another package adds counts as a failure.
 * @param at - epoch milliseconds.
 * @param answered - whether the agent answered in the turn. One that completed without an answer had nothing to read.
 */
function endOf(reason: TurnEndReason, at: number, answered: boolean): TaskEnd {
  switch (reason.kind) {
    case 'completed': return { kind: answered ? 'finished' : 'stopped', at }
    case 'max-tokens': return { kind: 'cut', at }
    case 'aborted': return { kind: 'stopped', at }
    case 'interrupted': return { kind: 'interrupted', at }
    case 'error': return { kind: 'failed', at, failure: { message: bounded(reason.error.message, MAX_FAILURE_CHARS), code: reason.error.code } }
    default: return { kind: 'failed', at }
  }
}

/** The client view after a message of `sender`, which stays the same object while the same agent sends. */
function viewOf(agent: ConnectedAgent | null, sender: ConnectedAgent): ConnectedAgent {
  return agent?.id === sender.id && agent.title === sender.title ? agent : { id: sender.id, title: sender.title }
}

/**
 * Messages that entered the agent's queue. A task counts from here on, because the agent logs what it read only with its
 * next request to the model, before which a turn can fail or take a while.
 */
function queued(state: TaskState, event: SessionEvent<'agent/inbox/spliced'>): TaskState {
  const sources = event.data.inserted.map(({ source }) => source).filter(({ kind }) => kind === 'user')
  const sender = sources.map(connectedSender).findLast(other => other !== undefined)
  const agent = sender === undefined ? state.agent : viewOf(state.agent, sender)
  // Every other Session keeps its initial state.
  if (agent === null || sources.length === 0) return state
  if (state.agent === null || state.ended !== null) return { ...state, agent, startedAt: event.time }
  // One that comes during a turn, or that a turn gives back before it ends, starts no work of its own.
  return agent === state.agent ? state : { ...state, agent }
}

function received(state: TaskState, event: SessionEvent<'user/message'>): TaskState {
  const { id, source } = event.data
  const sender = connectedSender(source)
  // The notes ahead of the messages, results of helpers, and the like set no agent going on their own account.
  if (sender === undefined && (state.agent === null || source.kind !== 'user')) return state
  const startedAt = state.answered ? state.startedAt : event.time
  if (sender === undefined) {
    // What the agent answers the user after its report stands beside the report, and is none itself.
    return state.answered || state.report === null ? { ...state, startedAt } : { ...state, startedAt, latest: null, followed: true }
  }
  return {
    ...state, agent: viewOf(state.agent, sender), read: [id, ...state.read].slice(0, MAX_READ), startedAt,
    latest: null, report: null, followed: false,
  }
}

function apply(state: TaskState, event: SessionEvent): TaskState {
  if (event.seq < state.from) return state
  if (event.type === 'agent/inbox/spliced') return queued(state, event)
  if (event.type === 'user/message') return received(state, event)
  // Every other Session keeps its initial state.
  if (state.agent === null) return state
  switch (event.type) {
    case 'assistant/message': {
      const text = extractTextContent(event.data.message.content, { separator: '\n\n', trim: true })
      return { ...state, answered: true, ...text === '' ? {} : { latest: { text: bounded(text, MAX_WORDS_CHARS), at: event.time } } }
    }
    case 'turn/start': return { ...state, answered: false, ended: null }
    case 'turn/end': {
      const ended = endOf(event.data.reason, event.time, state.answered)
      const isDone = ended.kind === 'finished' || ended.kind === 'cut'
      return { ...state, ended, ...isDone && !state.followed ? { report: state.latest } : {} }
    }
    default: return state
  }
}

/** The projection of a Session's task; its client view is the connected agent. */
export const taskProjection = {
  key: 'agentTask',
  stateVersion: 2,
  stateSchema,
  init: (_header, inheritedEventCount) => ({
    from: inheritedEventCount, agent: null, read: [], startedAt: 0, answered: false,
    latest: null, report: null, followed: false, ended: null,
  }),
  apply,
  wire: { viewSchema: agentSchema.nullable(), view: state => state.agent },
} satisfies ProjectionDefinition<'agentTask', TaskState>
