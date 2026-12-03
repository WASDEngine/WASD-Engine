/**
 * The game projects that the main column lists while the user builds games through another agent: the slot that holds
 * each project's actions, which other plugins fill, such as Playtest, Create devlog, and Export / Share, and the order
 * of the projects, most recently active first.
 */
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

/** Key of the list of a game project's actions in the projects view. */
export const PROJECT_ACTIONS_SLOT = 'game-mcp.projects.actions'

/** The game project whose actions the slot holds. */
export interface AgentProjectOwner {
  /** The project's Workspace. */
  readonly workspaceId: WorkspaceId
  /** The project folder, an absolute path, which the agent passes to WASD Engine's tools as `project`. */
  readonly projectDir: string
  /** The project's title. */
  readonly title: string
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /**
     * The actions of one game project in the projects view that the main column shows while the user builds games
     * through another agent, in `order`; declared while that view is.
     */
    'game-mcp.projects.actions': { kind: 'list'; scope: 'root'; owner: AgentProjectOwner }
  }
}

/** One project as the projects view lists it. */
export interface AgentProjectRow extends AgentProjectOwner {
  /** Milliseconds since the epoch of the latest change to the project or to one of its Sessions. */
  readonly activeAt: number
  /** Whether the window shows one of the project's Sessions, whose tabs, such as its Game tab, the right column shows. */
  readonly current: boolean
}

/**
 * The game projects, most recently active first.
 * @param workspaces - the registered game projects.
 * @param sessions - the Session list, whose rows give each Session's latest change and whether the window shows it.
 * @returns one row per project; projects that were active at the same time keep the registry's order.
 */
export function projectRows(workspaces: readonly WorkspaceView[], sessions: SessionListState): AgentProjectRow[] {
  const rows = workspaces.map((workspace) => {
    const summaries = workspace.sessionIds.flatMap((id) => {
      const summary = sessions.byId[id]
      return summary === undefined ? [] : [summary]
    })
    const updated = Date.parse(workspace.updatedAt)
    return {
      workspaceId: workspace.workspaceId,
      projectDir: workspace.path,
      title: workspace.title,
      activeAt: Math.max(Number.isNaN(updated) ? 0 : updated, ...summaries.map(summary => summary.updatedAt)),
      current: summaries.some(summary => (summary.retainedBy.mainView ?? 0) > 0),
    }
  })
  return rows.sort((a, b) => b.activeAt - a.activeAt)
}
