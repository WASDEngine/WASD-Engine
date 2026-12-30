/**
 * The tasks that connected agents gave WASD Engine's own agent (`@deepseek-ai/dsh-agent-tasks`), as the projects view
 * lists them on a project's tile: that view takes the place of the chats while the user builds games with another agent,
 * so the tile says which tasks are worked on, wait for an answer, or ended since the user last looked.
 */
import type {} from '@deepseek-ai/dsh-agent-tasks/types'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-subagent/client'

/**
 * What a task's row says, in the order of the rows: `question` waits for an answer, which the connected agent may give
 * too; `decision` waits for the user, who alone may approve it; `failed` and `ended` leave the row once the user saw the
 * task's chat.
 */
const TASK_STATUSES = ['question', 'decision', 'working', 'failed', 'ended'] as const

/** What a task's row says. */
export type TaskStatus = (typeof TASK_STATUSES)[number]

/** One task on a project's tile. */
export interface ProjectTask {
  /** The task's Session, whose chat its row opens. */
  readonly sessionId: SessionId
  /** The Session's title, which begins with the name of the agent that gave the task. */
  readonly title: string
  readonly status: TaskStatus
}

/** Whether a Session's agent works; the Session list says it until the status table knows. */
function runs(id: SessionId, sessions: SessionListState, statuses: SessionStatusSnapshot): boolean {
  return statuses.get(id)?.running ?? sessions.byId[id]?.running ?? false
}

/** What the row of a task says while its agent waits; the kinds are merge-extensible, and all but a question are the user's to decide. */
function waitingStatus(kind: string): TaskStatus {
  return kind === 'question' ? 'question' : 'decision'
}

/** What the row of a task says, or null while the user has nothing to see there. */
function taskStatus(id: SessionId, sessions: SessionListState, statuses: SessionStatusSnapshot): TaskStatus | null {
  const status = statuses.get(id)
  if (status?.pendingInteraction !== undefined) return waitingStatus(status.pendingInteraction.kind)
  // The agent goes on once a helper that works in the background is done, so the task is not over before that.
  const helpers = sessions.projectionsBySession[id]?.values.subagentCatalog ?? []
  if (runs(id, sessions, statuses) || helpers.some(helper => runs(helper.id, sessions, statuses))) return 'working'
  if (status?.completionUnread !== true) return null
  return status.completionFailed ? 'failed' : 'ended'
}

/**
 * The tasks of a game project that the user may want to see.
 * @param project - the project.
 * @param sessions - the Session list, whose rows say which Sessions hold a task.
 * @param statuses - what each Session's agent does, and whether the user saw how its last turn ended.
 * @param archived - the Sessions that the user archived, which have no row.
 * @returns the tasks, those that wait for an answer first, and the latest first among those that say the same.
 */
export function projectTasks(
  project: Pick<WorkspaceView, 'sessionIds'>,
  sessions: SessionListState,
  statuses: SessionStatusSnapshot,
  archived: ReadonlySet<SessionId>,
): ProjectTask[] {
  return project.sessionIds.flatMap((sessionId) => {
    const summary = sessions.byId[sessionId]
    if (archived.has(sessionId) || (summary?.projectionValues?.agentTask ?? null) === null) return []
    const status = taskStatus(sessionId, sessions, statuses)
    if (summary === undefined || status === null) return []
    return [{ sessionId, title: summary.displayTitle, status, updatedAt: summary.updatedAt }]
  })
    .sort((a, b) => TASK_STATUSES.indexOf(a.status) - TASK_STATUSES.indexOf(b.status) || b.updatedAt - a.updatedAt)
    .map(({ sessionId, title, status }) => ({ sessionId, title, status }))
}
