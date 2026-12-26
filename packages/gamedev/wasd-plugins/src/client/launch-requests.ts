/**
 * The releases that a window's Launch page tabs asked Sessions' agents for. A request is open from the press until the
 * agent is done with it, and a Session gets no second request while one is open, so one request makes one release. The
 * Host decides when the agent is done: the request's message no longer waits, and either no turn runs or the Session's
 * own agent just finished a release. A request whose message the user deleted or whose turn the user stopped ends that
 * way too; a message that still waits, also for an agent that does nothing, keeps its request open. The requests live as
 * long as the window: after a restart, only the conversation shows a message that still waits.
 */
import type { InboxState } from '@deepseek-ai/dsh-agent/types'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionRequestId, SessionState } from '@deepseek-ai/dsh-api-session-controller/types'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** What the requests need from the window. */
export interface LaunchRequestServices {
  /** The Sessions, with whether each one's agent runs and which messages wait for it, as far as the window knows. */
  readonly sessions: Pick<ISessions, 'binding' | 'list'>
  /**
   * Read from the Host whether a Session's agent runs and which messages wait for it.
   * @param sessionId - the Session.
   * @returns the state, or undefined when it could not be read.
   */
  readonly readState: (sessionId: SessionId) => Promise<Pick<SessionState, 'queue' | 'running'> | undefined>
}

/** The requests of one window. */
export interface LaunchRequests {
  /** The Sessions with an open request. */
  readonly open: ObservableSnapshot<ReadonlySet<SessionId>>
  /**
   * Send a request to a Session's agent, unless one is open.
   * @param sessionId - the Session.
   * @param compose - puts the prompt together, with the request open already.
   * @returns undefined once the agent has a request, else why it does not.
   * @throws what `compose` throws, with the request closed again.
   */
  readonly ask: (sessionId: SessionId, compose: () => Promise<string>) => Promise<string | undefined>
  /**
   * Take note that a Session's own agent finished a release, which ends the request it was made for.
   * @param sessionId - the Session.
   */
  readonly released: (sessionId: SessionId) => void
  /** Stop following the open requests. */
  readonly dispose: () => void
}

/** One open request. */
interface LaunchRequest {
  /** The id of its message, once the Host has the message. */
  message?: SessionRequestId
}

/**
 * Whether a request's message waits for the agent.
 * @param inbox - the messages that wait.
 * @param id - the request.
 * @returns whether the message is among them.
 */
function waits(inbox: InboxState, id: SessionRequestId): boolean {
  return [...inbox['next-turn'], ...inbox['next-step']].some(({ source }) => 'rpcId' in source && source.rpcId === id)
}

/**
 * Create the requests of a window, which follows the open ones until `dispose`.
 * @param services - the Sessions, and the read of one's state from the Host.
 * @returns the requests, none of them open.
 */
export function createLaunchRequests(services: LaunchRequestServices): LaunchRequests {
  const { sessions } = services
  const requests = new Map<SessionId, LaunchRequest>()
  const open = createSnapshotStore<ReadonlySet<SessionId>>(new Set())
  const publish = (): void => { open.set(new Set(requests.keys())) }
  const end = (sessionId: SessionId, request: LaunchRequest): void => {
    // The Host's answer about a request can arrive after the next one was made.
    if (requests.get(sessionId) !== request) return
    requests.delete(sessionId)
    publish()
  }
  const endWhenDone = async (sessionId: SessionId, request: LaunchRequest, released: boolean): Promise<void> => {
    const state = await services.readState(sessionId)
    if (state === undefined || (state.running && !released)) return
    if (state.queue?.some(item => item.rpcId === request.message) !== true) end(sessionId, request)
  }
  const follow = (): void => {
    const { byId, projectionsBySession } = sessions.list.getSnapshot()
    for (const [sessionId, request] of requests) {
      const summary = byId[sessionId]
      if (summary === undefined) {
        end(sessionId, request)
        continue
      }
      if (request.message === undefined || summary.running) continue
      // The Host names no waiting messages for a Session whose agent it has not started, so the window looks first, once
      // it knows them.
      const inbox = projectionsBySession[sessionId]?.values.inbox as InboxState | undefined
      if (inbox !== undefined && !waits(inbox, request.message)) void endWhenDone(sessionId, request, false)
    }
  }
  /** Send a request's message, and tell why the agent did not get it. */
  const send = async (sessionId: SessionId, request: LaunchRequest, compose: () => Promise<string>): Promise<string | undefined> => {
    const text = await compose()
    const session = sessions.binding(sessionId)?.session
    // The Session or the window can go while the prompt comes together.
    if (session === undefined || requests.get(sessionId) !== request) return 'The Session is not open.'
    const { requestId } = session.beginSubmission({ mode: 'queue', text, attachments: [], onAccept: () => { request.message = requestId } })
    const result = await session.prompt([{ type: 'text', text }], 'queue', undefined, requestId)
    // The Host can have the message although its receipt was lost.
    return result.ok || request.message !== undefined ? undefined : result.error.message
  }
  const unfollow = sessions.list.subscribe(follow)
  return {
    open,
    async ask(sessionId, compose) {
      if (requests.has(sessionId)) return undefined
      const request: LaunchRequest = {}
      requests.set(sessionId, request)
      publish()
      let refused: string | undefined
      try {
        refused = await send(sessionId, request, compose)
      } catch (error) {
        end(sessionId, request)
        throw error
      }
      if (refused === undefined) follow()
      else end(sessionId, request)
      return refused
    },
    released(sessionId) {
      const request = requests.get(sessionId)
      // An earlier turn can release while the message waits.
      if (request?.message !== undefined) void endWhenDone(sessionId, request, true)
    },
    dispose() {
      unfollow()
      requests.clear()
    },
  }
}
