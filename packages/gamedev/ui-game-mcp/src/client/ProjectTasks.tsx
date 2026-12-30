/**
 * The tasks on a game project's tile that connected agents gave WASD Engine's own agent: a button for each with the
 * task's title, which names the agent that gave it, over what it does. A button opens the task's chat, where the user
 * reads along, answers, or stops the agent; the window then shows the chats of WASD Engine's agent, as after its choice
 * in the switch at the view's top.
 */
import { useEffect, useState } from 'react'
import { StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { NS } from './locales.ts'
import type { ProjectTask, TaskStatus } from './tasks.ts'
import css from './ProjectTasks.module.css'

/** How long a row says that its chat did not open, in milliseconds. */
const FAILED_MS = 5000

const DOTS = {
  question: 'warning',
  decision: 'warning',
  working: 'ongoing',
  failed: 'error',
  ended: 'done',
} satisfies Record<TaskStatus, StateDotState>

/** Registration-side operation of the tasks. */
export interface ProjectTasksInjected {
  /**
   * Show a task's chat in the main column.
   * @param sessionId - the task's Session.
   * @returns whether the window shows it.
   */
  readonly openTask: (sessionId: SessionId) => Promise<boolean>
}

function TaskRow({ task, openTask, t }: { readonly task: ProjectTask } & ProjectTasksInjected & PropsLocale<typeof NS>) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!failed) return
    const timer = setTimeout(() => { setFailed(false) }, FAILED_MS)
    return () => { clearTimeout(timer) }
  }, [failed])
  const open = (): void => {
    void openTask(task.sessionId).then((opened) => { setFailed(!opened) }, () => { setFailed(true) })
  }
  return <li>
    <button type="button" className={css.task} data-task-status={task.status} title={task.title} onClick={open}>
      <span className={css.dot}><StateDot state={DOTS[task.status]} /></span>
      <span className={css.text}>
        <span className={css.title}>{task.title}</span>
        <span className={css.status}>{t(failed ? 'tasks.openFailed' : `tasks.${task.status}`)}</span>
      </span>
    </button>
    {failed && <span className={css.announcement} role="alert">{t('tasks.openFailed')}</span>}
  </li>
}

/**
 * Render the tasks of one project.
 * @param props - the project's title, its tasks, the opening of a task's chat, and copy.
 * @returns the list, or null without a task.
 */
export function ProjectTasks({ project, tasks, openTask, t }: {
  readonly project: string
  readonly tasks: readonly ProjectTask[]
} & ProjectTasksInjected & PropsLocale<typeof NS>) {
  if (tasks.length === 0) return null
  return <ul className={css.tasks} aria-label={t('tasks.list', { title: project })}>
    {tasks.map(task => <TaskRow key={task.sessionId} task={task} openTask={openTask} t={t} />)}
  </ul>
}
