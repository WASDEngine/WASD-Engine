/**
 * The main column while the user builds games through another agent, in place of the conversation: the game projects,
 * most recently active first, each with the actions that other plugins put in `game-mcp.projects.actions`, such as
 * Playtest, which shows the game in the right column's Game tab, and Create devlog and Export / Share, which give a
 * prompt for the agent. While the window lists no project, the view shows the setup prompt that connects an agent, and
 * otherwise behind a button, open while no agent has connected since the Host started.
 */
import { useId, useMemo, useState } from 'react'
import { IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconFolderCloseRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { AgentLogos, PromptBox, Status, type AgentSetupInjected } from './AgentSetup.tsx'
import type { NS } from './locales.ts'
import { PROJECT_ACTIONS_SLOT, projectRows } from './projects.ts'
import css from './AgentProjects.module.css'

/** Registration-side dependencies of the projects view: the setup's. */
export type AgentProjectsInjected = AgentSetupInjected

/** Props of {@link AgentProjects}. */
export type AgentProjectsProps = PropsRuntime<'main'> & PropsLocale<typeof NS> & InjectFace<AgentProjectsInjected>
  & PropsRenderSlots<'game-mcp.projects.actions'>

/**
 * Render the projects view.
 * @param props - the Session and game project lists, the followed server, the actions' renderer, and copy.
 * @returns the view, which fills the main column.
 */
export function AgentProjects({ useServer, useWorkspaces, useSessions, copyText, renderSlot, t }: AgentProjectsProps) {
  const snapshot = useServer(value => value)
  const workspaces = useWorkspaces(state => state.items)
  const sessions = useSessions(state => state)
  const rows = useMemo(() => projectRows(workspaces, sessions), [workspaces, sessions])
  const connected = snapshot.view?.clients[0] !== undefined
  const [setupShown, setSetupShown] = useState<boolean>()
  const setupId = useId()
  const showSetup = setupShown ?? !connected
  return <div className={css.page}>
    <header className={css.toolbar} data-window-drag>
      <h1 className={css.title}>{t('projects.title')}</h1>
    </header>
    <div className={css.body}>
      <div className={css.column}>
        <p className={css.intro}>{t('projects.description')}</p>
        {rows.length === 0
          ? <section className={css.empty} aria-labelledby={`${setupId}-empty`}>
            <h2 id={`${setupId}-empty`} className={css.emptyTitle}>{t('projects.empty')}</h2>
            <p className={css.emptyHint}>{t(connected ? 'projects.emptyConnected' : 'projects.emptyHint')}</p>
            <AgentLogos label={t('logos.label')} />
            <PromptBox snapshot={snapshot} copyText={copyText} t={t} />
          </section>
          : <>
            <ul className={css.projects} aria-label={t('projects.list')}>
              {rows.map(row => <li key={row.workspaceId} className={css.project} data-current={row.current ? '' : undefined}>
                <IconFolderCloseRegular size={18} className={css.projectIcon} />
                <div className={css.projectText}>
                  <span className={css.projectTitle}>{row.title}</span>
                  <span className={css.projectPath} title={row.projectDir}>{row.projectDir}</span>
                </div>
                <div className={css.actions}>
                  {renderSlot(PROJECT_ACTIONS_SLOT, { workspaceId: row.workspaceId, projectDir: row.projectDir, title: row.title })}
                </div>
              </li>)}
            </ul>
            <section className={css.setup}>
              <div className={css.setupHead}>
                <button type="button" className={css.setupToggle} aria-expanded={showSetup} aria-controls={`${setupId}-setup`}
                  onClick={() => { setSetupShown(!showSetup) }}>
                  {showSetup ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
                  {t('projects.setup')}
                </button>
                {!showSetup && <Status snapshot={snapshot} t={t} />}
              </div>
              {showSetup && <div id={`${setupId}-setup`} className={css.setupBody}>
                <p className={css.setupHint}>{t('description')}</p>
                <PromptBox snapshot={snapshot} copyText={copyText} t={t} />
              </div>}
            </section>
          </>}
      </div>
    </div>
  </div>
}
