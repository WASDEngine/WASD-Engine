/** The texts that connected agents read: lengths of time, long words, and the list of the user's game projects. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import type { TaskState } from '../src/projection.ts'
import type { TaskProgress } from '../src/tasks.ts'
import { duration, progressText, projectsText, sentText } from '../src/text.ts'

const state: TaskState = {
  from: 0, agent: { id: 'muse', title: 'Muse' }, read: [brandString<MessageId>('m1')], startedAt: 10_000,
  answered: false, latest: null, report: null, followed: false, ended: null,
}
const working: TaskProgress = { kind: 'working' }

it.each([
  [-5, '0 s'], [400, '0 s'], [59_400, '59 s'], [59_600, '1 min'], [200_000, '3 min 20 s'], [3_599_600, '1 h'], [7_500_000, '2 h 5 min'], [90_000_000, '25 h'],
])('writes %d ms as %s', (ms, text) => {
  expect(duration(ms)).toBe(text)
})

describe('progressText', () => {
  it('shortens the words of an agent that still works, and gives its report whole', () => {
    const latest = { text: 'word '.repeat(2000).trim(), at: 20_000 }
    const news = progressText('A', { progress: working, state: { ...state, latest } }, 70_000)
    expect(news).toContain('still working on "A", for 1 min so far. It last said, 50 s ago:\n\nword word')
    expect(news.length).toBeLessThan(2300)
    expect(news).toContain('word…\n\nCall agent_wait again for its report.')
    const report = progressText('A', { progress: { kind: 'ended', end: { kind: 'finished', at: 70_000 } }, state: { ...state, latest } }, 80_000)
    expect(report).toBe(`WASD Engine's agent finished "A" in 1 min. Its report:\n\n${latest.text}`)
  })

  it('says why a task did not go on, without words that nobody said', () => {
    const ended = (end: Extract<TaskProgress, { kind: 'ended' }>['end']): string => progressText('A', { progress: { kind: 'ended', end }, state }, 80_000)
    const goOn = '\n\nWhat it changed so far stays. To have it go on, call agent_send with the same task.'
    expect(ended({ kind: 'stopped', at: 1 })).toBe(`WASD Engine's agent was stopped while it worked on "A".${goOn}`)
    expect(ended({ kind: 'interrupted', at: 1 })).toBe(`WASD Engine was closed while its agent worked on "A".${goOn}`)
    expect(ended({ kind: 'failed', at: 1 })).toBe(`WASD Engine's agent could not go on with "A".${goOn}`)
    expect(progressText('A', { progress: { kind: 'idle' }, state }, 1)).toBe('WASD Engine\'s agent has not started on "A". Send it what to do with agent_send.')
    expect(progressText('A', { progress: { kind: 'closed' }, state }, 1)).toBe('The chat of "A" was closed in WASD Engine, which ended the work on it.')
  })

  it('names no service that runs a model when that is what failed', () => {
    const failed = (message: string, code: string): string =>
      progressText('A', { progress: { kind: 'ended', end: { kind: 'failed', at: 1, failure: { message, code } } }, state }, 80_000).split('\n', 1)[0]!
    expect(failed('DeepSeek Messages transport failed', 'TRANSPORT')).toBe('WASD Engine\'s agent could not go on with "A": It could not reach its AI model.')
    expect(failed('DeepSeek Messages returned no response body', 'EMPTY_RESPONSE')).toBe('WASD Engine\'s agent could not go on with "A": Its AI model failed (EMPTY_RESPONSE).')
    expect(failed('Your account is on the waitlist.', 'AUTH')).toBe('WASD Engine\'s agent could not go on with "A": Your account is on the waitlist.')
  })

  it('says what the user has the agent do after its report, without words that it has not said', () => {
    const followed: TaskState = { ...state, startedAt: 60_000, report: { text: 'Fixed.', at: 50_000 }, followed: true }
    expect(progressText('A', { progress: working, state: followed }, 70_000)).toBe([
      'WASD Engine\'s agent was done with "A". Its report:\n\nFixed.',
      'Then the user wrote to it in WASD Engine. WASD Engine\'s agent is still working on "A", for 10 s so far. It has not said anything about that yet.',
      'Call agent_wait again for its report.',
    ].join('\n\n'))
  })

  it('names the commands that hold back an agent, also one that said nothing', () => {
    expect(progressText('A', { progress: { kind: 'waiting', commands: ['npm run dev'] }, state }, 1)).toBe([
      'WASD Engine\'s agent ended its turn on "A", and goes on once a command that it left running ends:',
      '- npm run dev',
      'Call agent_wait again to wait for what comes of it. A command that runs on, such as a server, does not end by itself: then what it said last is its report.',
    ].join('\n\n'))
  })

  it('writes a title as the agent named it, also one with quotes', () => {
    expect(sentText('The "big" jump', { sent: 'message', words: null, task: { progress: working, state } }, 10_000)).toContain('your message about "The \\"big\\" jump". It has not said anything about it yet.')
  })
})

describe('projectsText', () => {
  it('lists the game projects with their folders, or says that there are none', () => {
    expect(projectsText([{ title: 'Frogs', path: '/games/frogs' }, { title: 'Karts', path: '/games/karts' }])).toBe(
      'Nothing was sent. Call agent_send again with the project that the task is about. The user\'s game projects, the latest first:\n\n- Frogs: /games/frogs\n- Karts: /games/karts',
    )
    expect(projectsText([])).toMatch(/^Nothing was sent\. The user has no game project in WASD Engine yet/u)
  })
})
