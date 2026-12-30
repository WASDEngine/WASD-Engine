/** Game projects, Session rows, and tasks of connected agents for the projects view's specs. */
import type {} from '@deepseek-ai/dsh-agent-tasks/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatus, SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/**
 * A registered game project.
 * @param name - the project's id suffix and folder name.
 * @param updatedAt - the project's last change, as ISO-8601.
 * @param sessionIds - the project's Sessions.
 * @returns the project.
 */
export function project(name: string, updatedAt: string, sessionIds: readonly string[] = []): WorkspaceView {
  return {
    workspaceId: brandString<WorkspaceId>(`workspace-${name}`),
    path: `/Users/me/Games/${name}`,
    title: name,
    sessionIds: sessionIds.map(id => brandString<SessionId>(id)),
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt,
  }
}

/**
 * A Session list holding the given rows.
 * @param rows - each Session's id, last change in milliseconds, and whether the window shows it.
 * @returns the list.
 */
export function sessionList(rows: readonly (readonly [id: string, updatedAt: number, shown?: boolean])[]): SessionListState {
  const byId: Record<SessionId, SessionSummary> = {}
  for (const [id, updatedAt, shown = false] of rows) {
    const sessionId = brandString<SessionId>(id)
    byId[sessionId] = {
      id: sessionId, displayTitle: id, running: false, blank: true, updatedAt,
      retainedBy: shown ? { mainView: 1 } : {},
    }
  }
  return { ids: Object.keys(byId).map(id => brandString<SessionId>(id)), byId, phase: 'ready', projectionsBySession: {} }
}

/**
 * Add the Sessions of tasks that Muse gave WASD Engine's agent to a list.
 * @param list - the list.
 * @param tasks - each task's Session, title, and latest change in milliseconds, and the Sessions of its agent's helpers.
 * @returns the list with them.
 */
export function withTasks(list: SessionListState, tasks: readonly {
  readonly id: string
  readonly title: string
  readonly updatedAt?: number
  readonly helpers?: readonly string[]
}[]): SessionListState {
  const byId = { ...list.byId }
  const projectionsBySession = { ...list.projectionsBySession }
  for (const { id, title, updatedAt = 0, helpers = [] } of tasks) {
    const sessionId = brandString<SessionId>(id)
    const projectionValues = { agentTask: { id: 'muse', title: 'Muse' } }
    byId[sessionId] = {
      id: sessionId, title, displayTitle: title, running: false, blank: false, updatedAt, retainedBy: {}, projectionValues,
    }
    const subagentCatalog = helpers.map(helper => ({ id: brandString<SessionId>(helper), createdAt: 0, mode: 'unknown' as const }))
    projectionsBySession[sessionId] = { values: { ...projectionValues, subagentCatalog }, state: 'ready', error: null }
  }
  return { ...list, ids: Object.keys(byId).map(id => brandString<SessionId>(id)), byId, projectionsBySession }
}

/**
 * What Sessions do.
 * @param facts - what is known of each Session; one that is not given is unknown, as before the Host said anything.
 * @returns the status table, whose Sessions are idle and read but for the given facts.
 */
export function sessionStatuses(facts: Readonly<Record<string, Partial<SessionStatus>>>): SessionStatusSnapshot {
  return new Map(Object.entries(facts).map(([id, status]) => [
    brandString<SessionId>(id),
    { running: false, pendingInteraction: undefined, completionUnread: false, completionFailed: false, ...status },
  ]))
}

/**
 * A request in a chat that waits for its answer.
 * @param id - the Session of the chat.
 * @param kind - what is asked for: an answer, the review of a plan, or an approval.
 * @returns the status of that Session's agent, which runs meanwhile.
 */
export function asks(id: string, kind: 'question' | 'plan-review' | 'approval'): Partial<SessionStatus> {
  const waiting = { key: `${kind}-1`, kind, sessionId: brandString<SessionId>(id) }
  return { running: true, pendingInteraction: waiting as SessionStatus['pendingInteraction'] }
}
