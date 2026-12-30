/**
 * Which tasks of connected agents a project's tile lists, and what it says about each: only Sessions with such a task that
 * the user did not archive, while their agent or one of its helpers works, waits for an answer, or ended its work since
 * the user last looked; those that wait first, and the latest first among those that say the same.
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { describe, expect, it } from 'vitest'
import { projectTasks } from '../src/client/tasks.ts'
import { asks, project, sessionList, sessionStatuses, withTasks } from './projects-fixture.client.ts'

const NONE_ARCHIVED: ReadonlySet<SessionId> = new Set()

/** What the tile of a project says about its one task, or undefined without a row. */
function told(statuses: Parameters<typeof sessionStatuses>[0], helpers: readonly string[] = []): string | undefined {
  const sessions = withTasks(sessionList([['helper', 1]]), [{ id: 'task', title: 'Muse: Frame drops', helpers }])
  return projectTasks(project('Racer', '', ['task']), sessions, sessionStatuses(statuses), NONE_ARCHIVED)[0]?.status
}

describe('projectTasks', () => {
  it.each([
    ['its agent works', { task: { running: true } }, 'working'],
    ['its agent asks something', { task: asks('task', 'question') }, 'question'],
    ['a tool of its agent needs the user\'s approval', { task: asks('task', 'approval') }, 'decision'],
    ['its agent\'s plan needs the user\'s review', { task: asks('task', 'plan-review') }, 'decision'],
    ['its agent ended the work', { task: { completionUnread: true } }, 'ended'],
    ['an error ended the work', { task: { completionUnread: true, completionFailed: true } }, 'failed'],
    ['its agent works again after an unread end', { task: { running: true, completionUnread: true, completionFailed: true } }, 'working'],
    ['the user saw how it ended', { task: {} }, undefined],
    ['nothing is known of it', {}, undefined],
  ] as const)('says what a task does while %s', (_name, statuses, expected) => {
    expect(told(statuses)).toBe(expected)
  })

  it('counts a task as worked on while a helper of its agent runs in the background', () => {
    expect(told({ task: { completionUnread: true }, helper: { running: true } }, ['helper'])).toBe('working')
    expect(told({ task: { completionUnread: true }, helper: {} }, ['helper'])).toBe('ended')
  })

  it('takes the Session list\'s word on what runs until the status table has the Session', () => {
    const sessions = withTasks(sessionList([]), [{ id: 'task', title: 'Muse: Frame drops' }])
    const id = brandString<SessionId>('task')
    const running = { ...sessions, byId: { [id]: { ...sessions.byId[id]!, running: true } } }
    expect(projectTasks(project('Racer', '', ['task']), running, new Map(), NONE_ARCHIVED).map(task => task.status)).toEqual(['working'])
  })

  it('lists the tasks that wait for an answer first, and the latest first among those that say the same', () => {
    const sessions = withTasks(sessionList([['chat', 9]]), [
      { id: 'old', title: 'Muse: Old', updatedAt: 1 },
      { id: 'new', title: 'Muse: New', updatedAt: 2 },
      { id: 'done', title: 'Muse: Done', updatedAt: 9 },
      { id: 'broken', title: 'Muse: Broken', updatedAt: 3 },
      { id: 'approve', title: 'Muse: Approve', updatedAt: 4 },
      { id: 'asks', title: 'Muse: Asks', updatedAt: 0 },
    ])
    const statuses = sessionStatuses({
      old: { running: true }, new: { running: true }, chat: { running: true }, done: { completionUnread: true },
      broken: { completionUnread: true, completionFailed: true }, approve: asks('approve', 'approval'), asks: asks('asks', 'question'),
    })
    const racer = project('Racer', '', ['chat', 'old', 'new', 'done', 'broken', 'approve', 'asks', 'not-listed-yet'])
    expect(projectTasks(racer, sessions, statuses, NONE_ARCHIVED)).toEqual([
      { sessionId: 'asks', title: 'Muse: Asks', status: 'question' },
      { sessionId: 'approve', title: 'Muse: Approve', status: 'decision' },
      { sessionId: 'new', title: 'Muse: New', status: 'working' },
      { sessionId: 'old', title: 'Muse: Old', status: 'working' },
      { sessionId: 'broken', title: 'Muse: Broken', status: 'failed' },
      { sessionId: 'done', title: 'Muse: Done', status: 'ended' },
    ])
    // An archived chat has no row, whatever its agent does, and neither has another project's.
    expect(projectTasks(racer, sessions, statuses, new Set([brandString<SessionId>('asks')])).map(task => task.sessionId)).not.toContain('asks')
    expect(projectTasks(project('Asteroids', '', ['chat']), sessions, statuses, NONE_ARCHIVED)).toEqual([])
  })
})
