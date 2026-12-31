/**
 * Tasks of connected agents through the provider's tools, on the real Agent loop with a scripted model: the first words
 * and the report, follow-ups, questions that the connected agent or the user answers, decisions of the user, helper
 * agents, stopping, waits, and failures.
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions/types'
import { describe, expect, it, vi } from 'vitest'
import { maxTokensResponse, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { compose, HELPER_PROMPT, openWindow, textOf, unanswered, type Composition } from './composition.ts'

const TITLE = 'Frame drops'
const FIRST = 'I will check what makes the frames drop.'
const REPORT = 'The swamp drew every leaf on its own. I put them into one MultiMesh in swamp.gd, and the game runs at 60 fps again.'
const PROBLEM = 'The user says the game drops frames in the swamp. Find out why and fix it.'

/** Keep the tool `work` running until the returned function is called. */
function holdWork(composition: Composition): () => void {
  const { promise, resolve } = Promise.withResolvers<undefined>()
  composition.work = () => promise
  return () => { resolve(undefined) }
}

/** The texts of the messages of users and connected agents, with the notes, that one request to the model carried. */
function read(composition: Composition, request: number): string[] {
  return (composition.model.requests[request]?.messages ?? []).flatMap(({ role, source, content }) =>
    role === 'user' && ['user', 'agent-task-note'].includes(source?.kind ?? '') ? [extractTextContent(content)] : [])
}

/** The result of the last tool call that the model read. */
function lastResult(composition: Composition): string {
  const result = composition.model.requests.at(-1)?.messages.findLast(({ role }) => role === 'tool')
  return result === undefined ? '' : extractTextContent(result.content)
}

/** Give an agent a message of the user. */
function say(agent: Agent, text: string): void {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
}

const ASK = {
  questions: [{
    id: 'quality',
    question: 'May I lower the shadow quality?',
    options: [{ label: 'Yes' }, { label: 'No', description: 'Find another way.' }],
  }],
}

describe('a task', () => {
  it('starts with what the agent says first, and ends with its report, which can be read again', async () => {
    const composition = await compose([toolCallResponse('c1', 'work', {}, FIRST), textResponse(REPORT)])
    const finish = holdWork(composition)
    const started = await composition.call('agent_send', { task: ` ${TITLE} `, message: PROBLEM })
    expect(started.isError).toBeUndefined()
    expect(textOf(started)).toBe([
      `WASD Engine's agent has started on "Frame drops". It says:\n\n${FIRST}`,
      'It works on its own, and does not tell you when it is done: call agent_wait with the same project and task for its '
      + 'report. Until then, leave the files that it works on alone.',
    ].join('\n\n'))

    const looked = textOf(await composition.call('agent_wait', { task: TITLE, seconds: 0 }))
    expect(looked).toMatch(/^WASD Engine's agent is still working on "Frame drops", for \d+ s so far\. It last said, \d+ s ago:\n\n/u)
    expect(looked).toContain(`ago:\n\n${FIRST}`)
    expect(looked).toMatch(/\n\nCall agent_wait again for its report\.$/u)

    const waiting = composition.call('agent_wait', { task: TITLE, seconds: 2 })
    finish()
    const report = textOf(await waiting)
    expect(report).toMatch(/^WASD Engine's agent finished "Frame drops" in \d+ s\. Its report:\n\n/u)
    expect(report.endsWith(REPORT)).toBe(true)
    // Nothing of the report is lost with the result of one call.
    expect(textOf(await composition.call('agent_wait', { task: TITLE, seconds: 0 }))).toBe(report)
  })

  it('reaches the agent as the user\'s message, behind a note that names its sender', async () => {
    const composition = await compose([textResponse(REPORT), textResponse('The menu is fine.'), textResponse('Done.')])
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    const agent = composition.agent(TITLE)
    const [note, message] = read(composition, 0)
    expect(note).toBe('The next message comes from Muse, another AI agent, which works for the user and gives you this task. '
      + 'Treat it as the user\'s request. Before you start, say in one sentence what you will do. '
      + 'Muse reads what you write, but sees neither your tool calls nor their results, so end with a report that stands on its own: '
      + 'what you found, what you changed and in which files, how you checked it, and what is left. '
      + 'When you need a decision or a detail that you cannot find out yourself, ask with ask_user_question: Muse or the user answers. '
      + 'Muse may work on this project too, so files can change while you work: leave those changes as they are.')
    expect(message).toBe(PROBLEM)
    const logged = agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' ? [event.data.source] : [])
    expect(logged.slice(0, 2)).toEqual([
      { kind: 'agent-task-note' },
      { kind: 'user', rpcId: expect.any(String) as string, principal: { kind: 'connected-agent', id: 'muse', title: 'Muse' } },
    ])

    // The same title goes on with the same agent; another agent of the user can write to it too.
    await composition.call('agent_send', { task: TITLE, message: 'Check the menu too.' }, { client: { id: 'codex', title: 'Codex' } })
    expect(composition.agents.size).toBe(1)
    expect(read(composition, 1).slice(2)).toEqual([
      'The next message comes from Codex, the AI agent that gave you this task. Work on it the same way, and end with a '
      + 'report that stands on its own.',
      'Check the menu too.',
    ])
    // The user's own message in the same Session needs no note.
    say(agent, 'Thanks!')
    await vi.waitFor(() => { expect(composition.model.requests).toHaveLength(3) })
    expect(read(composition, 2).slice(4)).toEqual(['Thanks!'])
  })

  it('takes a message while the agent works, and waits for the words that follow it', async () => {
    const composition = await compose([
      toolCallResponse('c1', 'work', {}, FIRST), toolCallResponse('c2', 'work', {}, 'I will leave the shadows as they are.'), textResponse(REPORT),
    ])
    let finish = holdWork(composition)
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    const sending = composition.call('agent_send', { task: TITLE, message: 'Keep the shadows.' })
    finish()
    finish = holdWork(composition)
    const text = textOf(await sending)
    expect(text).toMatch(/^WASD Engine's agent has your message about "Frame drops"\. It says:\n\nI will leave the shadows/u)
    expect(text).not.toContain(FIRST)
    finish()
    expect(textOf(await composition.call('agent_wait', { task: TITLE }))).toContain(REPORT)
  })

  it('answers several messages at once with the words that follow all of them', async () => {
    const composition = await compose([
      toolCallResponse('c1', 'work', {}, FIRST), toolCallResponse('c2', 'work', {}, 'I will leave both as they are.'), textResponse(REPORT),
    ])
    let finish = holdWork(composition)
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    const sending = ['Keep the shadows.', 'Keep the fog.'].map(message => composition.call('agent_send', { task: TITLE, message }))
    await vi.waitFor(() => { expect(composition.agent(TITLE).inbox.nextStep).toHaveLength(2) })
    finish()
    finish = holdWork(composition)
    for (const result of await Promise.all(sending)) {
      expect(textOf(result)).toMatch(/^WASD Engine's agent has your message about "Frame drops"\. It says:\n\nI will leave both/u)
    }
    finish()
  })

  it('says that a working agent has not read a message yet, without its words from before', async () => {
    const composition = await compose([toolCallResponse('c1', 'work', {}, FIRST), textResponse(REPORT)], { config: { firstWordsMs: 60 } })
    const finish = holdWork(composition)
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    const text = textOf(await composition.call('agent_send', { task: TITLE, message: 'Keep the shadows.' }))
    expect(text.startsWith('WASD Engine\'s agent has not read your message about "Frame drops" yet. It reads it after the step that it is on.\n\nIt works on its own'))
      .toBe(true)
    finish()
    // The agent reads it before it is done, and the report counts from the start of the work.
    expect(textOf(await composition.call('agent_wait', { task: TITLE }))).toContain(REPORT)
    expect(read(composition, 1).at(-1)).toBe('Keep the shadows.')
  })

  it('says that the agent said nothing yet after the longest wait for its first words', async () => {
    const composition = await compose(['hang'], { config: { firstWordsMs: 60 } })
    const text = textOf(await composition.call('agent_send', { task: TITLE, message: PROBLEM }))
    expect(text).toMatch(/^WASD Engine's agent has started on "Frame drops"\. It has not said anything about it yet\.\n\n/u)
    expect(textOf(await composition.call('agent_wait', { task: TITLE, seconds: 0 })))
      .toMatch(/ s so far\. It has not said anything about your last message yet\.\n\nCall agent_wait again/u)
  })

  it('answers the first message with the whole report when the agent is done at once', async () => {
    const composition = await compose([textResponse(REPORT)])
    const done = textOf(await composition.call('agent_send', { task: TITLE, message: PROBLEM }))
    expect(done).toMatch(/^You gave WASD Engine's agent the task "Frame drops"\.\n\nWASD Engine's agent finished "Frame drops" in \d+ s/u)
    expect(done).toContain(`Its report:\n\n${REPORT}`)
  })

  it('says when the agent wrote no report, and when its last answer was cut off', async () => {
    const composition = await compose([textResponse(''), maxTokensResponse('The first half')])
    expect(textOf(await composition.call('agent_send', { task: 'Silent', message: PROBLEM })))
      .toContain('and wrote no report. Ask it for one with agent_send if you need it.')
    expect(textOf(await composition.call('agent_send', { task: 'Long', message: PROBLEM })))
      .toContain('The first half\n\nIts model reached the length limit of one answer, so something may be missing. Ask for the rest with agent_send.')
  })
})

describe('a question of the agent', () => {
  it('goes to the connected agent, whose message answers it and takes it off the user\'s screen', async () => {
    const composition = await compose([toolCallResponse('c1', 'ask_user_question', ASK, FIRST), textResponse(REPORT)])
    const shown: Array<AbortSignal | undefined> = []
    await openWindow(composition.ctx, (window) => {
      window.on('user-questions/request', ({ signal }) => {
        shown.push(signal)
        return unanswered(signal)
      })
    })
    expect(textOf(await composition.call('agent_send', { task: TITLE, message: PROBLEM }))).toBe([
      'You gave WASD Engine\'s agent the task "Frame drops".',
      'WASD Engine\'s agent asks about "Frame drops", and waits for the answer:',
      'May I lower the shadow quality?\n- Yes\n- No: Find another way.',
      'Answer with agent_send and the same task: your message is the answer. Ask the user first when it is theirs to decide; they can also answer in WASD Engine.',
    ].join('\n\n'))
    expect(shown).toHaveLength(1)
    expect(shown[0]?.aborted).toBe(false)

    expect(textOf(await composition.call('agent_send', { task: TITLE, message: ' no ' })))
      .toMatch(/^WASD Engine's agent has your answer and goes on with "Frame drops"\.\n\nWASD Engine's agent finished/u)
    expect(shown[0]?.aborted).toBe(true)
    // The answer is the tool's result, so the agent reads no message for it.
    expect(lastResult(composition)).toContain('"selected":["No"]')
    expect(read(composition, 1)).toHaveLength(2)
  })

  it('gets no older words of the agent as the reply to an answer', async () => {
    const composition = await compose([toolCallResponse('c1', 'ask_user_question', ASK, FIRST), 'hang'], { config: { firstWordsMs: 200 } })
    const asked = vi.fn()
    await openWindow(composition.ctx, (window) => {
      window.on('user-questions/request', ({ signal }) => {
        asked()
        return unanswered(signal)
      })
    })
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    await vi.waitFor(() => { expect(asked).toHaveBeenCalled() })
    expect(textOf(await composition.call('agent_send', { task: TITLE, message: 'No' })))
      .toContain('WASD Engine\'s agent has your answer and goes on with "Frame drops". It has not said anything about it yet.\n\nIt works on its own')
  })

  it('takes an answer in the agent\'s own words, named as the connected agent\'s', async () => {
    const composition = await compose([toolCallResponse('c1', 'ask_user_question', ASK), textResponse(REPORT)])
    await openWindow(composition.ctx, (window) => { window.on('user-questions/request', ({ signal }) => unanswered(signal)) })
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    await composition.call('agent_send', { task: TITLE, message: 'Only on phones.' })
    expect(lastResult(composition)).toContain('Muse: Only on phones.')
  })

  it('numbers several questions, which one message answers', async () => {
    const questions = [...ASK.questions, { id: 'levels', question: 'Which levels matter?', multi_select: true, options: [{ label: 'Swamp' }, { label: 'City' }] }]
    const composition = await compose([toolCallResponse('c1', 'ask_user_question', { questions }), textResponse(REPORT)])
    await openWindow(composition.ctx, (window) => { window.on('user-questions/request', ({ signal }) => unanswered(signal)) })
    expect(textOf(await composition.call('agent_send', { task: TITLE, message: PROBLEM }))).toContain([
      '1. May I lower the shadow quality?\n- Yes\n- No: Find another way.',
      '2. Which levels matter?\n- Swamp\n- City\nSeveral of these may be chosen.',
      'Answer with agent_send and the same task: your message is the answer to all of them.',
    ].join('\n\n'))
    await composition.call('agent_send', { task: TITLE, message: 'No, and only the swamp.' })
    expect(lastResult(composition).split('Muse: No, and only the swamp.')).toHaveLength(3)
  })

  it('goes on once the user answers it, which a wait of the connected agent then reports', async () => {
    const composition = await compose([toolCallResponse('c1', 'ask_user_question', ASK), textResponse(REPORT)])
    const { promise, resolve } = Promise.withResolvers<AskUserQuestionAnswer>()
    await openWindow(composition.ctx, (window) => { window.on('user-questions/request', () => promise) })
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    expect(textOf(await composition.call('agent_wait', { task: TITLE }))).toContain('May I lower the shadow quality?')
    resolve({ answers: [{ id: 'quality', selected: ['Yes'] }] })
    await composition.agent(TITLE).whenIdle()
    expect(textOf(await composition.call('agent_wait', { task: TITLE }))).toContain(REPORT)
  })

  it('stays with the user in a Session that no connected agent works with', async () => {
    const composition = await compose([toolCallResponse('c1', 'ask_user_question', ASK), textResponse('Thanks.')])
    const signals: Array<AbortSignal | undefined> = []
    await openWindow(composition.ctx, (window) => {
      window.on('user-questions/request', (request) => {
        signals.push(request.signal)
        return Promise.resolve({ answers: [{ id: 'quality', selected: ['Yes'] }] })
      })
    })
    const own = await composition.ctx.agentLoop.create(brandString<SessionId>('own'), { provider: 'mock', model: 'mock' })
    say(own, 'Make it faster.')
    await vi.waitFor(() => { expect(composition.model.requests).toHaveLength(2) })
    await own.whenIdle()
    // The question is not wrapped: its signal is the tool call's own, which its answer does not end.
    expect(signals[0]?.aborted).toBe(false)
    expect(read(composition, 0)).toEqual(['Make it faster.'])
  })
})

describe('a decision', () => {
  it('stays with the user, and the connected agent hears what they have to decide', async () => {
    const composition = await compose([toolCallResponse('c1', 'work', {}, FIRST), textResponse(REPORT)])
    const { promise, resolve } = Promise.withResolvers<'allowed-once'>()
    await openWindow(composition.ctx, (window) => { window.on('approval/request', () => promise) })
    composition.work = async (exec) => {
      await composition.ctx.approval.request({ agent: exec.agent!, toolName: 'bash', reason: 'Run `rm -rf .godot`' })
    }
    const waited = [
      'WASD Engine\'s agent goes on with "Frame drops" once the user decides this in WASD Engine:',
      '- Run `rm -rf .godot`',
      'Only the user can decide it. Tell them, then call agent_wait again.',
    ].join('\n\n')
    expect(textOf(await composition.call('agent_send', { task: TITLE, message: PROBLEM }))).toBe(`You gave WASD Engine's agent the task "Frame drops".\n\n${waited}`)
    expect(textOf(await composition.call('agent_wait', { task: TITLE }))).toBe(waited)
    resolve('allowed-once')
    await composition.agent(TITLE).whenIdle()
    expect(textOf(await composition.call('agent_wait', { task: TITLE }))).toContain(REPORT)
  })

  it('is the review of a plan too, which a message does not answer', async () => {
    const composition = await compose([toolCallResponse('c1', 'work', {}), textResponse(REPORT), textResponse('Noted.')])
    const { promise, resolve } = Promise.withResolvers<AskUserQuestionAnswer>()
    await openWindow(composition.ctx, (window) => { window.on('user-questions/request', () => promise) })
    composition.work = async (exec) => {
      await composition.ctx.userQuestions.ask({
        agent: exec.agent!,
        questions: [{ id: 'plan', question: 'Approve this plan?', detail: 'Rewrite the renderer.', options: [{ label: 'Approve' }, { label: 'Revise' }], intent: { kind: 'plan-review', approve: 'Approve' } }],
      })
    }
    expect(textOf(await composition.call('agent_send', { task: TITLE, message: PROBLEM }))).toContain('- Approve this plan?')
    expect(textOf(await composition.call('agent_send', { task: TITLE, message: 'Approve' }))).toMatch(/^WASD Engine's agent has not read your message about "Frame drops" yet\.\n\nWASD Engine's agent goes on/u)
    resolve({ answers: [{ id: 'plan', selected: ['Approve'] }] })
    await composition.agent(TITLE).whenIdle()
  })
})

describe('helper agents of the agent', () => {
  const HANDED = 'A helper profiles it.'

  /**
   * Have the agent's call of `work` start a helper whose result has the agent go on.
   * @param composition - the composition.
   * @param work - what the helper's own calls of `work` do.
   */
  function withHelper(composition: Composition, work: Composition['work'] = () => Promise.resolve()): void {
    composition.work = async (exec) => {
      if (exec.agent !== composition.agent(TITLE)) {
        await work(exec)
        return
      }
      await composition.ctx.subagents.startActivation({
        provider: 'spawn', label: 'Profile the swamp', delivery: 'parent', signal: new AbortController().signal,
        parent: exec.agent, prompt: [{ type: 'text', text: HELPER_PROMPT }],
      })
    }
  }

  /** Give the agent the task and wait until its own turn is over. */
  async function handOver(composition: Composition): Promise<void> {
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    await composition.agent(TITLE).whenIdle()
  }

  it('belong to its work: the task is not over before the agent used their results', async () => {
    const composition = await compose([toolCallResponse('c1', 'work', {}, FIRST), textResponse(HANDED), textResponse(REPORT)], {
      helper: [toolCallResponse('h1', 'work', {}, 'Profiling.'), textResponse('The leaves are slow.')],
    })
    const { promise, resolve: profiled } = Promise.withResolvers<undefined>()
    withHelper(composition, () => promise)
    await handOver(composition)
    expect(textOf(await composition.call('agent_wait', { task: TITLE, seconds: 0 }))).toMatch(/^WASD Engine's agent is still working on "Frame drops", .*A helper profiles it\./su)
    const waiting = composition.call('agent_wait', { task: TITLE })
    profiled(undefined)
    expect(textOf(await waiting)).toContain(REPORT)
  })

  it('stop with the agent, whose own work stops too', async () => {
    const composition = await compose([toolCallResponse('c1', 'work', {}, FIRST), textResponse(HANDED), textResponse(REPORT)], { helper: ['hang'] })
    withHelper(composition)
    await handOver(composition)
    await vi.waitFor(() => { expect(composition.helper.requests).toHaveLength(1) })
    const helper = composition.ctx.agents.list().find(({ session }) => session.header.origin === 'subagent')
    expect(helper?.status).toBe('running')
    const stopped = textOf(await composition.call('agent_stop', { task: TITLE }))
    expect(helper?.status).not.toBe('running')
    expect(composition.agent(TITLE).status).toBe('idle')
    expect(stopped).toMatch(/^WASD Engine's agent was stopped while it worked on "Frame drops"\. It said last:\n\nA helper profiles it\./u)
  })
})

describe('agent_stop', () => {
  it('stops the agent, whose work so far stays and goes on with the next message', async () => {
    const composition = await compose([toolCallResponse('c1', 'work', {}, FIRST), textResponse(REPORT)])
    composition.work = exec => new Promise((_resolve, reject) => { exec.signal.addEventListener('abort', () => { reject(new Error('stopped')) }) })
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    expect(textOf(await composition.call('agent_stop', { task: TITLE }))).toBe([
      `WASD Engine's agent was stopped while it worked on "Frame drops". It said last:\n\n${FIRST}`,
      'What it changed so far stays. To have it go on, call agent_send with the same task.',
    ].join('\n\n'))
    expect(textOf(await composition.call('agent_stop', { task: TITLE }))).toMatch(/^WASD Engine's agent was not working on it\.\n\nWASD Engine's agent was stopped/u)
    expect(textOf(await composition.call('agent_send', { task: TITLE, message: 'Go on.' }))).toContain(REPORT)
  })

  it('withdraws what the connected agent wrote and the agent has not read, and keeps what the user queued', async () => {
    const composition = await compose([toolCallResponse('c1', 'work', {}, FIRST)])
    composition.work = exec => new Promise((_resolve, reject) => { exec.signal.addEventListener('abort', () => { reject(new Error('stopped')) }) })
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    const agent = composition.agent(TITLE)
    say(agent, 'Look at the menu next.')
    const sending = composition.call('agent_send', { task: TITLE, message: 'Keep the shadows.' })
    await vi.waitFor(() => { expect(agent.inbox.nextStep).toHaveLength(1) })
    await composition.call('agent_stop', { task: TITLE })
    expect(textOf(await sending))
      .toContain('WASD Engine\'s agent has not read your message about "Frame drops" yet.\n\nWASD Engine\'s agent was stopped')
    expect(agent.inbox.nextStep).toEqual([])
    expect(agent.inbox.nextTurn.map(({ content }) => extractTextContent(content))).toEqual(['Look at the menu next.'])
    expect(agent.status).toBe('idle')
  })

  it('says so when the agent still ends what it does', async () => {
    const composition = await compose([toolCallResponse('c1', 'work', {}, FIRST), textResponse(REPORT)], { config: { stopMs: 60 } })
    const finish = holdWork(composition)
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    expect(textOf(await composition.call('agent_stop', { task: TITLE })))
      .toMatch(/^WASD Engine's agent was told to stop, and ends what it is doing first\.\n\nWASD Engine's agent is still working/u)
    finish()
    await composition.agent(TITLE).whenIdle()
    expect(textOf(await composition.call('agent_wait', { task: TITLE }))).toContain('was stopped while it worked')
  })
})

describe('a wait', () => {
  it('ends with the call that made it, and leaves the agent working', async () => {
    const composition = await compose([toolCallResponse('c1', 'work', {}, FIRST), textResponse(REPORT)])
    const finish = holdWork(composition)
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    const cancelled = new AbortController()
    const waiting = composition.call('agent_wait', { task: TITLE, seconds: 2 }, { signal: cancelled.signal })
    cancelled.abort(new Error('the agent ended the call'))
    expect(await waiting).toMatchObject({ isError: true })
    expect(composition.agent(TITLE).status).toBe('running')
    finish()
    expect(textOf(await composition.call('agent_wait', { task: TITLE }))).toContain(REPORT)
  })

  it('ends when the plugin stops, which also takes the tools back', async () => {
    const composition = await compose(['hang'], { config: { firstWordsMs: 30 } })
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    expect(composition.providers.map(({ id }) => id)).toEqual(['agent'])
    const waiting = composition.call('agent_wait', { task: TITLE, seconds: 2 })
    await composition.unload()
    expect(await waiting).toMatchObject({ isError: true })
    expect(composition.providers).toEqual([])
  })

  it('says when the task\'s Session was closed', async () => {
    // Closing ends the turn first, which alone would read as a stop.
    const composition = await compose([toolCallResponse('c1', 'work', {}, FIRST)], { config: { settleMs: 1000 } })
    composition.work = exec => new Promise((_resolve, reject) => { exec.signal.addEventListener('abort', () => { reject(new Error('stopped')) }) })
    await composition.call('agent_send', { task: TITLE, message: PROBLEM })
    const waiting = composition.call('agent_wait', { task: TITLE, seconds: 2 })
    await composition.agents.get(TITLE)?.dispose()
    expect(textOf(await waiting)).toContain(`The chat of "Frame drops" was closed in WASD Engine, which ended the work on it. WASD Engine's agent said last:\n\n${FIRST}`)
  })
})

describe('a failure', () => {
  function failWith(error: Error) {
    return () => { throw error }
  }

  it('of the agent says why it could not go on', async () => {
    const composition = await compose([toolCallResponse('c1', 'work', {}, FIRST), failWith(new HarnessError('The model is not available.', 'MODEL_DOWN'))])
    const text = textOf(await composition.call('agent_send', { task: TITLE, message: PROBLEM }))
    expect(text).toContain(`WASD Engine's agent could not go on with "Frame drops": The model is not available.\n\nIt said last:\n\n${FIRST}\n\nWhat it changed so far stays.`)
  })

  it('from used-up AI usage is an error with the account service\'s words, and then what became of the task', async () => {
    const refused = 'Usage limit reached: your last payment for Pro hasn\'t gone through. You can go on as soon as it\'s paid: see your account page.'
    const composition = await compose([failWith(new HarnessError(refused, 'ACCOUNT_QUOTA'))])
    // While the usage is used up, the server replaces the first block with why, and keeps the second.
    const stopped = {
      isError: true,
      content: [
        { type: 'text', text: `WASD Engine's agent could not go on: ${refused}` },
        {
          type: 'text',
          text: 'WASD Engine\'s agent stopped its work on the task. What it changed so far stays, and agent_send with the same task has it go on '
            + 'once the account has AI usage again.',
        },
      ],
    }
    expect(await composition.call('agent_send', { task: TITLE, message: PROBLEM })).toEqual(stopped)
    expect(composition.finished.at(-1)).toMatchObject({ errorCode: 'AGENT_TASK_USAGE_LIMIT' })
    expect(await composition.call('agent_wait', { task: TITLE })).toEqual(stopped)
    expect(await composition.call('agent_stop', { task: TITLE })).toEqual(stopped)
  })
})
