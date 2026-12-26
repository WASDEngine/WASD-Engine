/** Confirm a project stop across Sessions and identify Windows programs still using the project's libraries. */
import { useCallback, useState, type ReactNode } from 'react'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ProjectRelease } from '../types.ts'
import type { NS } from './locales.ts'
import type { GodotRemote } from './mount.ts'
import css from './ReleaseProject.module.css'

/** The project whose name the confirmation shows. */
export interface ReleaseTarget {
  readonly workspaceId: WorkspaceId
  readonly title: string
}

/** Operations supplied by the Godot plugin. */
export interface ReleaseInjected {
  readonly hooks: { readonly target: HostObservable<ReleaseTarget | undefined> }
  readonly release: GodotRemote['releaseProject']
  readonly dismiss: () => void
}

type Props = InjectFace<ReleaseInjected> & PropsLocale<typeof NS>

type Outcome = { readonly status: 'confirm' | 'working' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'done'; readonly result: ProjectRelease }

/**
 * Mount a confirmation for the selected game.
 * @param props - selected project and release action.
 * @returns confirmation, progress, or the result until dismissed.
 */
export function ReleaseProject({ useTarget, ...actions }: Props): ReactNode {
  const target = useTarget(value => value)
  return target === undefined ? null : <Confirmation key={target.workspaceId} target={target} {...actions} />
}

function Confirmation({ target, release, dismiss, t }: Omit<Props, 'useTarget'> & { readonly target: ReleaseTarget }): ReactNode {
  const [state, setState] = useState<Outcome>({ status: 'confirm' })
  const working = state.status === 'working'
  const close = useCallback((): void => { if (!working) dismiss() }, [working, dismiss])
  const stop = useCallback((): void => {
    if (working) return
    setState({ status: 'working' })
    void release(target.workspaceId).then((reply) => {
      if (reply.ok) setState({ status: 'done', result: reply.value })
      else setState({ status: 'failed', message: reply.error.message })
    }, (error: unknown) => {
      setState({ status: 'failed', message: error instanceof Error ? error.message : String(error) })
    })
  }, [working, release, target.workspaceId])
  const done = state.status === 'done'
  return <Modal
    open
    title={t('release.title', { title: target.title })}
    description={done ? t('release.done', { count: String(state.result.stopped) }) : t('release.description')}
    closeLabel={t('action.dismiss')}
    onClose={close}
    footer={<>
      <Button variant="ghost" disabled={working} onClick={close} data-modal-autofocus="">{done ? t('action.dismiss') : t('release.cancel')}</Button>
      {!done && <Button variant="primary" disabled={working} onClick={stop}>{working ? t('release.working') : t('release.action')}</Button>}
    </>}
  >
    {state.status === 'failed' && <p className={css.message} role="alert">{t('issue.failed', { message: state.message })}</p>}
    {done && state.result.libraries === null && <p className={css.message} role="alert">{t('release.unknown')}</p>}
    {done && state.result.libraries !== null && state.result.libraries.length > 0 && <>
      <p className={css.message} role="status">{t('release.held')}</p>
      <ul className={css.libraries}>
        {state.result.libraries.map(item => <li key={JSON.stringify([item.pid, item.file])}>
          <strong>{t('release.process', { name: item.process, pid: String(item.pid) })}</strong>
          <code>{item.file}</code>
        </li>)}
      </ul>
    </>}
  </Modal>
}
