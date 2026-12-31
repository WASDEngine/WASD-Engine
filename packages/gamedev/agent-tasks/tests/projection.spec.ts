/** What a Session's log says about its task: the sender, the agent's last words since the latest message, its report, and its end. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createUserMessage, type MessageSource } from '@deepseek-ai/dsh-llm'
import { SessionLogOffset, SessionSeq, type SessionEvent, type SessionHeader, type TurnEndReason } from '@deepseek-ai/dsh-session'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { describe, expect, it } from 'vitest'
import { connectedSender, MAX_WORDS_CHARS, taskProjection, type TaskState } from '../src/projection.ts'

let seq = 0

function event<K extends SessionEvent['type']>(type: K, data: SessionEvent<K>['data'], time = 1000): SessionEvent {
  return { type, seq: SessionSeq(seq++), time, data } as SessionEvent
}

function from(title: string, id = title.toLowerCase()): MessageSource {
  return { kind: 'user', rpcId: brandString<SessionRequestId>('r1'), principal: { kind: 'connected-agent', id, title } }
}

function message(source: MessageSource, time?: number): SessionEvent {
  return event('user/message', createUserMessage({ content: [{ type: 'text', text: 'Fix it.' }], source }), time)
}

/** Messages that entered the agent's queue, of a user or a connected agent each. */
function queued(sources: readonly MessageSource[], time?: number): SessionEvent {
  const inserted = sources.map(source => createUserMessage({ content: [{ type: 'text', text: 'Fix it.' }], source }))
  return event('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted }, time)
}

function says(text: string, time?: number): SessionEvent {
  const said = createAssistantMessage({ content: [{ type: 'text', text }], source: { provider: 'mock', model: 'mock' } })
  return event('assistant/message', { turn: 1, step: 1, message: said } as SessionEvent<'assistant/message'>['data'], time)
}

const start = (): SessionEvent => event('turn/start', { turn: 1 })
const end = (reason: TurnEndReason, time?: number): SessionEvent => event('turn/end', { turn: 1, reason }, time)

/** The state after events, from the first own one on. */
function after(events: readonly SessionEvent[], inherited = 0): TaskState {
  return events.reduce(taskProjection.apply, taskProjection.init({} as SessionHeader, SessionLogOffset(inherited)))
}

describe('the state of a task', () => {
  it('holds the sender, the last words since its latest message, and the end of the last turn', () => {
    const first = message(from('Muse'), 2000)
    const working = after([start(), first, says('I will look.', 3000), says('', 3500)])
    expect(working).toMatchObject({
      agent: { id: 'muse', title: 'Muse' }, read: [(first.data as { id: string }).id], startedAt: 2000, latest: { text: 'I will look.', at: 3000 }, ended: null,
    })
    const finished = [says('Fixed.', 4000), end({ kind: 'completed' }, 5000)].reduce(taskProjection.apply, working)
    expect(finished).toMatchObject({ latest: { text: 'Fixed.' }, ended: { kind: 'finished', at: 5000 } })
    // The next message starts over, and the client view stays the same object while the same agent writes.
    const again = [start(), message(from('Muse'), 6000)].reduce(taskProjection.apply, finished)
    expect(again).toMatchObject({ startedAt: 6000, latest: null, ended: null })
    expect(again.read).toHaveLength(2)
    expect(taskProjection.wire.view(again)).toBe(taskProjection.wire.view(working))
    expect(taskProjection.wire.view(taskProjection.apply(again, message(from('Codex'))))).toEqual({ id: 'codex', title: 'Codex' })
  })

  it('counts the work from the message that set the agent going, of whoever wrote it', () => {
    const working = after([start(), message(from('Muse'), 2000), message({ kind: 'agent-task-note' }, 2000), says('', 3000)])
    // A message that came while the agent worked clears its words, not the time that it worked.
    const more = taskProjection.apply(taskProjection.apply(working, says('I will look.', 4000)), message(from('Muse'), 5000))
    expect(more).toMatchObject({ startedAt: 2000, latest: null })
    expect(taskProjection.apply(more, message({ kind: 'user' }, 5500))).toMatchObject({ startedAt: 2000 })
    // The result of a helper goes on with the same work, and the user's own message starts anew.
    const over = [end({ kind: 'completed' }, 6000), start(), message({ kind: 'agent-task-note' }, 7000)].reduce(taskProjection.apply, more)
    expect(over).toMatchObject({ startedAt: 2000 })
    expect(taskProjection.apply(over, message({ kind: 'user' }, 9000))).toMatchObject({ startedAt: 9000, agent: { id: 'muse' } })
  })

  it('begins with the message that the agent has yet to read, also when the turn that would read it fails', () => {
    const waiting = after([queued([from('Muse')], 2000)])
    expect(waiting).toMatchObject({ agent: { id: 'muse', title: 'Muse' }, read: [], startedAt: 2000, latest: null, ended: null })
    const failure = { message: 'No model.', code: 'MODEL_DOWN' }
    // The turn gives the message back before it ends.
    const failed = [start(), queued([from('Muse')], 3000), end({ kind: 'error', error: failure }, 3000)].reduce(taskProjection.apply, waiting)
    expect(failed).toMatchObject({ read: [], startedAt: 2000, ended: { kind: 'failed', at: 3000, failure } })
    // The next message, of whoever writes it, starts the work anew.
    expect(taskProjection.apply(failed, queued([from('Muse')], 4000))).toMatchObject({ startedAt: 4000 })
    expect(taskProjection.apply(failed, queued([{ kind: 'user' }], 5000))).toMatchObject({ agent: { id: 'muse' }, startedAt: 5000 })
    // A notice does not, nor does a change of the queue that adds nothing.
    expect(taskProjection.apply(failed, queued([{ kind: 'agent-task-note' }], 6000))).toBe(failed)
    expect(taskProjection.apply(failed, queued([], 6000))).toBe(failed)
  })

  it('counts a message that comes while the agent works from when that work began', () => {
    const working = after([queued([from('Muse')], 2000), start(), message(from('Muse'), 2100), says('I will look.', 3000)])
    expect(taskProjection.apply(working, queued([from('Muse')], 4000))).toBe(working)
    expect(taskProjection.apply(working, queued([from('Codex')], 4000))).toMatchObject({ agent: { id: 'codex' }, startedAt: 2100, latest: { text: 'I will look.' } })
  })

  it('keeps the report while the user has the agent go on, until a connected agent writes again', () => {
    const done = after([start(), message(from('Muse'), 2000), says('Fixed.', 3000), end({ kind: 'completed' }, 4000)])
    expect(done).toMatchObject({ report: { text: 'Fixed.' }, followed: false })
    // What the agent makes of a helper's result belongs to the report.
    const more = [start(), message({ kind: 'agent-task-note' }, 5000), says('Fixed for good.', 6000), end({ kind: 'completed' }, 7000)].reduce(taskProjection.apply, done)
    expect(more).toMatchObject({ report: { text: 'Fixed for good.' }, followed: false })
    const asked = [start(), message({ kind: 'user' }, 8000)].reduce(taskProjection.apply, more)
    expect(asked).toMatchObject({ startedAt: 8000, latest: null, report: { text: 'Fixed for good.' }, followed: true })
    const answered = [says('Night it is.', 9000), end({ kind: 'max-tokens' }, 9500)].reduce(taskProjection.apply, asked)
    expect(answered).toMatchObject({ latest: { text: 'Night it is.' }, report: { text: 'Fixed for good.' }, followed: true, ended: { kind: 'cut' } })
    const again = [start(), message({ kind: 'user' }, 9600)].reduce(taskProjection.apply, answered)
    expect(again).toMatchObject({ latest: null, report: { text: 'Fixed for good.' }, followed: true })
    expect(taskProjection.apply(again, message(from('Muse'), 9900))).toMatchObject({ latest: null, report: null, followed: false })
  })

  it('has no report beside the user\'s message before the agent was done', () => {
    const stopped = after([start(), message(from('Muse'), 2000), says('I will look.', 3000), end({ kind: 'aborted', reason: { kind: 'user' } }, 4000)])
    expect(stopped.report).toBeNull()
    // The user has it go on with the task, so its next words are about the task.
    const more = [start(), message({ kind: 'user' }, 5000), says('Fixed.', 6000), end({ kind: 'completed' }, 7000)].reduce(taskProjection.apply, stopped)
    expect(more).toMatchObject({ report: { text: 'Fixed.' }, followed: false })
  })

  it('counts a turn that had nothing left to read as stopped, not as done', () => {
    expect(after([queued([from('Muse')], 2000), start(), end({ kind: 'completed' }, 3000)])).toMatchObject({ report: null, ended: { kind: 'stopped', at: 3000 } })
  })

  it('remembers the last messages that the agent read', () => {
    const messages = Array.from({ length: 10 }, () => message(from('Muse')))
    const ids = messages.map(({ data }) => (data as { id: string }).id)
    expect(after([start(), ...messages]).read).toEqual(ids.slice(2).reverse())
  })

  it('stays what it was in every other Session, whoever writes there', () => {
    const initial = after([])
    const events = [
      queued([{ kind: 'user' }]), start(), message({ kind: 'user' }), message({ kind: 'agent-task-note' }), says('Hello.'), end({ kind: 'completed' }),
      message({ kind: 'user', rpcId: brandString<SessionRequestId>('r2'), principal: { kind: 'share-viewer', viewerId: 'v1', displayName: 'Sam' } as never }),
    ]
    expect(events.reduce(taskProjection.apply, initial)).toBe(initial)
    expect(taskProjection.wire.view(initial)).toBeNull()
  })

  it('leaves out the history that a fork inherited: a copy of a task\'s chat is the user\'s own', () => {
    seq = 0
    const inherited = [queued([from('Muse')]), start(), message(from('Muse')), says('I will look.'), end({ kind: 'forked' })]
    expect(after([...inherited, start(), message({ kind: 'user' }), says('Hello.')], inherited.length).agent).toBeNull()
  })

  it.each([
    [{ kind: 'completed' }, { kind: 'finished' }],
    [{ kind: 'max-tokens' }, { kind: 'cut' }],
    [{ kind: 'aborted', reason: { kind: 'user' } }, { kind: 'stopped' }],
    [{ kind: 'interrupted' }, { kind: 'interrupted' }],
    [{ kind: 'blocked' }, { kind: 'failed' }],
    [{ kind: 'error', error: { message: 'No model.', code: 'MODEL_DOWN' } }, { kind: 'failed', failure: { message: 'No model.', code: 'MODEL_DOWN' } }],
  ] as const)('reads the turn end %j as %j', (reason, expected) => {
    expect(after([message(from('Muse')), says(''), end(reason as TurnEndReason, 7000)]).ended).toEqual({ ...expected, at: 7000 })
  })

  it('keeps a bounded part of long words and failures, never half a character', () => {
    const { latest } = after([message(from('Muse')), says('x'.repeat(MAX_WORDS_CHARS - 2) + '🎮🎮')])
    expect(latest?.text).toBe('x'.repeat(MAX_WORDS_CHARS - 2) + '…')
    expect(after([message(from('Muse')), says('x'.repeat(MAX_WORDS_CHARS))]).latest?.text).toHaveLength(MAX_WORDS_CHARS)
    expect(after([message(from('Muse')), end({ kind: 'error', error: { message: 'x'.repeat(600), code: 'LONG' } })]).ended?.failure?.message).toBe(`${'x'.repeat(499)}…`)
  })

  it('survives storage, as after a restart of the app', () => {
    const state = after([
      start(), message(from('Muse')), says('Fixed.'), end({ kind: 'completed' }),
      start(), message({ kind: 'user' }), says('I will look.'), end({ kind: 'error', error: { message: 'No model.', code: 'MODEL_DOWN' } }),
    ])
    expect(taskProjection.stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
    expect(taskProjection.stateSchema.parse(JSON.parse(JSON.stringify(after([]))))).toEqual(after([]))
  })
})

describe('connectedSender', () => {
  it('names the connected agent that sent a message, and nobody for any other message', () => {
    expect(connectedSender(from('Muse'))).toEqual({ kind: 'connected-agent', id: 'muse', title: 'Muse' })
    expect(connectedSender({ kind: 'user' })).toBeUndefined()
    expect(connectedSender({ kind: 'agent-task-note' })).toBeUndefined()
  })
})
