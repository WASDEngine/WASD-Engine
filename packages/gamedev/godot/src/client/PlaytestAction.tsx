/**
 * Playtest, the first action of each game project in the projects view, which replaces the conversation while the user
 * builds games with another agent: it shows the game in the Game tab of the project's Session and starts it unless one
 * runs (`playtest.ts`).
 */
import { useState } from 'react'
import { Button, IconPlayOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-game-mcp/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { GameFailure } from './actions.ts'
import { failureText } from './GameTab.tsx'
import type { NS } from './locales.ts'
import css from './PlaytestAction.module.css'

/** Registration-side dependencies of {@link PlaytestAction}. */
export interface PlaytestInjected {
  /**
   * Show the project's game in the Game tab of its Session and start it unless one runs.
   * @param workspaceId - the project.
   * @returns the failure of the start to show, or undefined.
   */
  readonly playtest: (workspaceId: WorkspaceId) => Promise<GameFailure | undefined>
}

/** Props of {@link PlaytestAction}. */
export type PlaytestActionProps = PropsRuntime<'game-mcp.projects.actions'> & PropsLocale<typeof NS> & InjectFace<PlaytestInjected>

/**
 * The Playtest button of one project; it waits while its Playtest runs, and says why the game did not start.
 * @param props - the project, the Playtest operation, and copy.
 * @returns the button, after the failure of its last Playtest.
 */
export function PlaytestAction({ workspaceId, title, playtest, t }: PlaytestActionProps) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<GameFailure>()
  const start = (): void => {
    if (busy) return
    setBusy(true)
    setFailure(undefined)
    void playtest(workspaceId).then(setFailure, (error: unknown) => {
      setFailure({ issue: 'failed', message: error instanceof Error ? error.message : String(error) })
    }).finally(() => { setBusy(false) })
  }
  return <>
    {failure !== undefined && <span className={css.failure} role="alert">{failureText(failure, t)}</span>}
    <Button variant="primary" size="sm" icon={<IconPlayOutlineRegular />} aria-label={t('playtest.label', { title })}
      aria-disabled={busy} aria-busy={busy} onClick={start}>{t('playtest.action')}</Button>
  </>
}
