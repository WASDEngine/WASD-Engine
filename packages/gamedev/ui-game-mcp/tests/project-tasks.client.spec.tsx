// @vitest-environment jsdom
/**
 * The tasks on a project's tile: a button for each with the task's title over what it does, which opens the task's chat
 * and says so for a few seconds when that failed; nothing without a task.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import { ProjectTasks } from '../src/client/ProjectTasks.tsx'
import type { ProjectTask, TaskStatus } from '../src/client/tasks.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const t = makeTranslate(en)

function task(id: string, status: TaskStatus): ProjectTask {
  return { sessionId: brandString<SessionId>(id), title: `Muse: ${id}`, status }
}

it('says what each task does and opens its chat', () => {
  const openTask = vi.fn(async () => true)
  const tasks = [task('Sounds', 'question'), task('Plan', 'decision'), task('Frame drops', 'working'), task('Trees', 'failed'), task('Menu', 'ended')]
  render(<ProjectTasks project="Racer" tasks={tasks} openTask={openTask} t={t} />)
  const rows = within(screen.getByRole('list', { name: 'Tasks in Racer' })).getAllByRole('button')
  expect(rows.map(row => row.textContent)).toEqual([
    'Muse: SoundsNeeds an answer',
    'Muse: PlanNeeds your decision',
    'Muse: Frame dropsWASD Engine is working on it',
    'Muse: TreesStopped by an error',
    'Muse: MenuEnded: see what it did',
  ])
  expect(rows.map(row => row.querySelector('[data-state]')?.getAttribute('data-state'))).toEqual(['warning', 'warning', 'ongoing', 'error', 'done'])
  fireEvent.click(rows[2]!)
  expect(openTask).toHaveBeenCalledExactlyOnceWith('Frame drops')
})

it('shows nothing without a task', () => {
  const { container } = render(<ProjectTasks project="Racer" tasks={[]} openTask={async () => true} t={t} />)
  expect(container.innerHTML).toBe('')
})

it.each(['refused', 'rejected'] as const)('says for a few seconds that a chat did not open when the window %s it', async (failure) => {
  vi.useFakeTimers()
  const openTask = vi.fn(async () => {
    if (failure === 'rejected') throw new Error('Disconnected')
    return false
  })
  render(<ProjectTasks project="Racer" tasks={[task('Frame drops', 'working')]} openTask={openTask} t={t} />)
  await act(async () => { fireEvent.click(screen.getByRole('button')) })
  expect(screen.getByRole('alert').textContent).toBe(en['tasks.openFailed'])
  expect(screen.getByRole('button').textContent).toBe(`Muse: Frame drops${en['tasks.openFailed']}`)
  act(() => { vi.advanceTimersByTime(5000) })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('button').textContent).toBe('Muse: Frame dropsWASD Engine is working on it')
})
