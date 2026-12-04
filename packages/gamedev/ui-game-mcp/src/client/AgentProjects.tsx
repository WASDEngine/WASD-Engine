/**
 * The main column while the user builds games through another agent, in place of the conversation: the Your Games
 * heading over the game projects, most recently active first, as square tiles in a left-aligned grid. Other plugins fill
 * each tile: `game-mcp.projects.cover` with its picture, the devlog's latest clip, over a placeholder that shows while it
 * has none; `game-mcp.projects.play` with the Play pill in its middle, which shows the game in the right column's Game
 * tab; and `game-mcp.projects.actions` with the labeled buttons under its title, such as Export / Share and Create
 * devlog, which give a prompt for the agent. While the window lists no project, the view shows the setup prompt that
 * connects an agent; otherwise the sidebar's agent status row opens it. Under the projects or the prompt,
 * `game-mcp.projects.areas` holds a section on what the agent can make with WASD Engine, such as the add-ons' pages on
 * each part of a game.
 */
import { useEffect, useId, useMemo, useRef } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { AgentLogos, PromptBox, type AgentSetupInjected } from './AgentSetup.tsx'
import type { NS } from './locales.ts'
import { initial, PROJECT_ACTIONS_SLOT, PROJECT_AREAS_SLOT, PROJECT_COVER_SLOT, PROJECT_PLAY_SLOT, projectRows } from './projects.ts'
import css from './AgentProjects.module.css'

/** Registration-side dependencies of the projects view: the setup's. */
export type AgentProjectsInjected = AgentSetupInjected

/** Props of {@link AgentProjects}. */
export type AgentProjectsProps = PropsRuntime<'main'> & PropsLocale<typeof NS> & InjectFace<AgentProjectsInjected>
  & PropsRenderSlots<'game-mcp.projects.actions' | 'game-mcp.projects.cover' | 'game-mcp.projects.play' | 'game-mcp.projects.areas'>

/**
 * Render the projects view.
 * @param props - the Session and game project lists, the followed server, the slots' renderer, and copy.
 * @returns the view, which fills the main column.
 */
export function AgentProjects({ useServer, useWorkspaces, useSessions, copyText, renderSlot, t }: AgentProjectsProps) {
  const snapshot = useServer(value => value)
  const workspaces = useWorkspaces(state => state.items)
  const sessions = useSessions(state => state)
  const rows = useMemo(() => projectRows(workspaces, sessions), [workspaces, sessions])
  const connected = snapshot.view?.clients[0] !== undefined
  const headingId = useId()
  const currentTile = useRef<HTMLLIElement>(null)
  const current = rows.find(row => row.current)?.workspaceId
  // A project opened from the sidebar's game list scrolls into view.
  useEffect(() => { currentTile.current?.scrollIntoView({ block: 'nearest' }) }, [current])
  return <div className={css.page}>
    <div className={css.toolbar} data-window-drag />
    <div className={css.body}>
      <div className={css.column}>
        <h1 id={headingId} className={css.title}>{t('projects.title')}</h1>
        {rows.length === 0
          ? <section className={css.empty} aria-labelledby={`${headingId}-empty`}>
            <h2 id={`${headingId}-empty`} className={css.emptyTitle}>{t('projects.empty')}</h2>
            <p className={css.emptyHint}>{t(connected ? 'projects.emptyConnected' : 'projects.emptyHint')}</p>
            <AgentLogos label={t('logos.label')} />
            <PromptBox snapshot={snapshot} copyText={copyText} t={t} />
          </section>
          : <ul className={css.projects} aria-label={t('projects.list')}>
            {rows.map((row) => {
              const owner = { workspaceId: row.workspaceId, projectDir: row.projectDir, title: row.title }
              return <li key={row.workspaceId} ref={row.current ? currentTile : undefined} className={css.project}
                data-current={row.current ? '' : undefined}>
                <div className={css.tile}>
                  <span className={css.placeholder} aria-hidden="true">{initial(row.title)}</span>
                  <div className={css.cover}>{renderSlot(PROJECT_COVER_SLOT, owner)}</div>
                  <div className={css.play}>{renderSlot(PROJECT_PLAY_SLOT, owner)}</div>
                </div>
                <div className={css.projectText}>
                  <span className={css.projectTitle} title={row.title}>{row.title}</span>
                  <span className={css.projectPath} title={row.projectDir}>{row.projectDir}</span>
                </div>
                <div className={css.actions}>{renderSlot(PROJECT_ACTIONS_SLOT, owner)}</div>
              </li>
            })}
          </ul>}
        {renderSlot(PROJECT_AREAS_SLOT, {})}
      </div>
    </div>
  </div>
}
