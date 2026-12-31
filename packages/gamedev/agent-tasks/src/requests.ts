/**
 * What the agents of tasks wait for right now: questions, which the connected agent that gave the task may answer as well
 * as the user, and decisions that only the user makes. They live as long as the calls that ask, so nothing of them is
 * kept.
 * @module @deepseek-ai/dsh-agent-tasks/src/requests
 */
import { once } from 'node:events'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { AskUserQuestionAnswer, AskUserQuestionItem, AskUserQuestionRequestEvent } from '@deepseek-ai/dsh-user-questions/types'

/** A question to anyone who can answer it. */
export interface OpenQuestion {
  readonly kind: 'question'
  readonly questions: readonly AskUserQuestionItem[]
  /**
   * Answer every question of the request with one text and withdraw the request from the user.
   * @param text - the answer; one that is the label of a question's option picks that option.
   * @param sender - display name of the connected agent, which the answer names where the text is no option.
   */
  answer(text: string, sender: string): void
}

/** A decision of the user. */
export interface OpenDecision {
  readonly kind: 'decision'
  /** What the user decides. */
  readonly text: string
}

/** One request that the agent of a task waits for. */
export type OpenRequest = OpenQuestion | OpenDecision

type AnswerItem = AskUserQuestionAnswer['answers'][number]

function answerTo({ id, options }: AskUserQuestionItem, text: string, sender: string): AnswerItem {
  const answer = text.trim()
  const option = options?.find(({ label }) => label.trim().toLowerCase() === answer.toLowerCase())
  return option === undefined ? { id, selected: [], custom: `${sender}: ${answer}` } : { id, selected: [option.label] }
}

/**
 * Leave a question to the connected agent alone when no window of WASD Engine can show it to the user.
 * @param failure - why the user cannot be asked.
 * @param signal - ends the wait once the question is answered or withdrawn.
 * @returns never; rejects with the signal's reason once it aborts, and with any other failure at once.
 */
async function withoutUser(failure: unknown, signal: AbortSignal): Promise<never> {
  if (!(failure instanceof HarnessError) || failure.code !== 'NO_PROVIDER') throw failure
  if (!signal.aborted) await once(signal, 'abort')
  throw signal.reason
}

/** The pending requests of every task, by the Session of the task. */
export class PendingRequests {
  private readonly sessions = new Map<SessionId, Set<OpenRequest>>()

  /** @param changed - called with a task's Session whenever its pending requests change. */
  constructor(private readonly changed: (session: SessionId) => void) {}

  /**
   * The pending requests of a task.
   * @param session - the task's Session.
   * @returns the requests, the oldest first.
   */
  of(session: SessionId): readonly OpenRequest[] {
    return [...this.sessions.get(session) ?? []]
  }

  /**
   * Put a question to the connected agent as well as to the user: the first answer counts.
   * @param session - the task's Session.
   * @param request - the request, whose signal also ends for the listeners behind `ask` once the question is settled.
   * @param ask - ask the user.
   * @returns the answer.
   * @throws as `ask` does, except where nobody can ask the user: then the question waits for the connected agent.
   */
  async question(
    session: SessionId,
    request: AskUserQuestionRequestEvent,
    ask: () => Promise<AskUserQuestionAnswer>,
  ): Promise<AskUserQuestionAnswer> {
    const { questions } = request
    const { promise, resolve } = Promise.withResolvers<AskUserQuestionAnswer>()
    const settled = new AbortController()
    const signal = request.signal === undefined ? settled.signal : AbortSignal.any([request.signal, settled.signal])
    request.signal = signal
    const pending: OpenQuestion = {
      kind: 'question',
      questions,
      answer: (text, sender) => {
        // Gone at once, so a message sent right after this one is not taken for an answer too.
        this.release(session, pending)
        resolve({ answers: questions.map(question => answerTo(question, text, sender)) })
      },
    }
    return this.hold(session, pending, async () => {
      try {
        return await Promise.race([promise, ask().catch((failure: unknown) => withoutUser(failure, signal))])
      } finally {
        // Takes the question off the user's screen once the connected agent answered it.
        settled.abort()
      }
    })
  }

  /**
   * Hold a decision of the user while it is open.
   * @param session - the task's Session.
   * @param text - what the user decides.
   * @param ask - ask the user.
   * @returns the user's decision.
   * @throws as `ask` does.
   */
  async decision<T>(session: SessionId, text: string, ask: () => Promise<T>): Promise<T> {
    return this.hold(session, { kind: 'decision', text }, ask)
  }

  private async hold<T>(session: SessionId, request: OpenRequest, ask: () => Promise<T>): Promise<T> {
    const pending = this.sessions.get(session) ?? new Set()
    pending.add(request)
    this.sessions.set(session, pending)
    this.changed(session)
    try {
      return await ask()
    } finally {
      this.release(session, request)
    }
  }

  private release(session: SessionId, request: OpenRequest): void {
    const pending = this.sessions.get(session)
    if (pending?.delete(request) !== true) return
    if (pending.size === 0) this.sessions.delete(session)
    this.changed(session)
  }
}
