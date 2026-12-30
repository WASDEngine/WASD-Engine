/**
 * What a Session's log says about the task that a connected agent gave its agent: who gave it, what the agent said last
 * since that agent's latest message, and how its last turn ended. The state survives a restart of the Host, so a task's
 * report can be read again later.
 * @module @deepseek-ai/dsh-agent-tasks/src/projection
 */
import { z } from 'zod'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { MessageSource } from '@deepseek-ai/dsh-llm'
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
   * user or a program stopped it; `interrupted`: the Host stopped while it worked; `failed`: anything else.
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
  /** The connected agent that sent the latest message; null while no connected agent sent one. */
  readonly agent: ConnectedAgent | null
  /** Ids of the last messages of connected agents that the agent read, the latest first. */
  readonly read: readonly string[]
  /**
   * When the agent began the work that it does or did last, in epoch milliseconds: with the message of a connected agent
   * or the user that opened a turn, not with one that came while it worked; 0 without a task.
   */
  readonly startedAt: number
  /** Whether the agent answered the messages that opened its last turn, so a later one came while it worked. */
  readonly answered: boolean
  /** What the agent wrote last since a connected agent's latest message; null until it wrote something. */
  readonly latest: TaskWords | null
  /** How the last turn ended; null while a turn is open and before the first one. */
  readonly ended: TaskEnd | null
}

const agentSchema = z.object({ id: z.string(), title: z.string() })

const stateSchema = z.object({
  from: z.number(),
  agent: agentSchema.nullable(),
  read: z.array(z.string()).readonly(),
  startedAt: z.number(),
  answered: z.boolean(),
  latest: z.object({ text: z.string(), at: z.number() }).nullable(),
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

/** How a turn ended, from the log's reason; a kind that another package adds counts as a failure. */
function endOf(reason: TurnEndReason, at: number): TaskEnd {
  switch (reason.kind) {
    case 'completed': return { kind: 'finished', at }
    case 'max-tokens': return { kind: 'cut', at }
    case 'aborted': return { kind: 'stopped', at }
    case 'interrupted': return { kind: 'interrupted', at }
    case 'error': return { kind: 'failed', at, failure: { message: bounded(reason.error.message, MAX_FAILURE_CHARS), code: reason.error.code } }
    default: return { kind: 'failed', at }
  }
}

function received(state: TaskState, event: SessionEvent<'user/message'>): TaskState {
  const { id, source } = event.data
  const sender = connectedSender(source)
  // The notes ahead of the messages, results of helpers, and the like set no agent going on their own account.
  if (sender === undefined && (state.agent === null || source.kind !== 'user')) return state
  const startedAt = state.answered ? state.startedAt : event.time
  if (sender === undefined) return { ...state, startedAt }
  // The client view is this object, so it stays the same one while the same agent sends.
  const agent = state.agent?.id === sender.id && state.agent.title === sender.title ? state.agent : { id: sender.id, title: sender.title }
  return { ...state, agent, read: [id, ...state.read].slice(0, MAX_READ), startedAt, latest: null }
}

function apply(state: TaskState, event: SessionEvent): TaskState {
  if (event.seq < state.from) return state
  if (event.type === 'user/message') return received(state, event)
  // Every other Session keeps its initial state.
  if (state.agent === null) return state
  switch (event.type) {
    case 'assistant/message': {
      const text = extractTextContent(event.data.message.content, { separator: '\n\n', trim: true })
      return { ...state, answered: true, ...text === '' ? {} : { latest: { text: bounded(text, MAX_WORDS_CHARS), at: event.time } } }
    }
    case 'turn/start': return { ...state, answered: false, ended: null }
    case 'turn/end': return { ...state, ended: endOf(event.data.reason, event.time) }
    default: return state
  }
}

/** The projection of a Session's task; its client view is the connected agent. */
export const taskProjection = {
  key: 'agentTask',
  stateVersion: 1,
  stateSchema,
  init: (_header, inheritedEventCount) => ({
    from: inheritedEventCount, agent: null, read: [], startedAt: 0, answered: false, latest: null, ended: null,
  }),
  apply,
  wire: { viewSchema: agentSchema.nullable(), view: state => state.agent },
} satisfies ProjectionDefinition<'agentTask', TaskState>
