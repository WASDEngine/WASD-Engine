/**
 * The three tools of the provider `agent` as the MCP server offers and calls them: what connected agents read about
 * them, calls without a project, wrong arguments, and unknown tasks, whose errors hold nothing that anyone wrote.
 */
import { SEARCH_TOOL } from '@deepseek-ai/dsh-game-mcp/src/catalog.ts'
import { describe, expect, it } from 'vitest'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { Config } from '../src/index.ts'
import { compose, textOf } from './composition.ts'

const TITLE = 'Secret weapon'
const MESSAGE = 'The secret weapon misses.'

/** The guide that a connected agent reads before it hands over work. */
const GUIDE = `WASD Engine's own AI agent makes and fixes games in WASD Engine. It works by itself in the game project, with its files, a command line, and the same game tools that you have, in a chat that the user sees in WASD Engine.

Do the work yourself by default, with the other tools. Hand it over when the user asks for WASD Engine's agent, when you lack something that the work needs, such as access to the project's files or commands on that computer, or for separate work beside your own that touches other files. It spends the user's WASD Engine AI usage.

To hand over a task:
1. Tell the user that you give it to WASD Engine's agent.
2. Call agent_send with the project's folder, or your Git worktree of it, a short title, and a message. The agent sees nothing of your conversation, so write down what the user wants or sees, what you found and tried, the files involved, and what to leave as it is.
3. Tell the user that the agent has started and what it said.
4. Leave the files it works on alone, and call agent_wait for its report. When it asks something, answer with agent_send if you know the answer, else ask the user first.
5. Tell the user what it did. Look at the result yourself when it matters, such as by running the game.

The same title and folder go on with a task, also after its end: the agent still knows all of it. A new title starts a new task with an agent that knows nothing of the others. agent_stop ends the work on a task.`

/** What a connected agent reads of each tool: its description, its parameters', and which of them it has to pass. */
const DECLARATIONS = [
  [
    'Give WASD Engine\'s own AI agent a task in a game project, or write to it again about a task you gave it. It works by itself, with the project\'s files, a command line, and WASD Engine\'s game tools, in a chat that the user sees in WASD Engine. Do the work yourself with the other tools, unless the user asks for WASD Engine\'s agent, you lack something that the work needs, such as access to the project\'s files, or it is separate work that touches other files than yours. It spends the user\'s WASD Engine AI usage. Returns what the agent says first, such as what it will do, or what it asks.',
    [
      ['project', 'Absolute path of the folder that the agent works in: the game project\'s, or your own Git worktree of it. Leave it out when you don\'t know it: nothing is sent then, and the result lists the user\'s game projects.'],
      ['task', 'Short title of the task, 1 to 40 characters, such as Frame drops. The same title and folder write to the agent again about that task; a new title starts a new task in a new chat.'],
      ['message', 'What the agent should do, or your answer to its question. It sees nothing of your conversation, so write down all it needs: what the user said, what you found and tried, the files involved, and what to leave as it is.'],
    ],
    ['task', 'message'],
  ],
  [
    'Wait until WASD Engine\'s agent is done with a task you gave it, or needs an answer, and get its report or its question. A task can take from a minute to an hour: do other work in the meantime, and call this again while the agent still works. Once it is done, every call returns its report.',
    [
      ['project', 'Absolute path of the folder, as in agent_send.'],
      ['task', 'Title of the task, as in agent_send.'],
      ['seconds', 'Longest wait in seconds, from 0, which only looks, to 1800. Default: 300. Pass 50 or less if your tool calls are cut off after a minute.'],
    ],
    ['project', 'task'],
  ],
  [
    'Stop the work of WASD Engine\'s agent on a task you gave it, with the commands it left running, when the user no longer wants it or it goes wrong. What it changed so far stays, and agent_send with the same task has it go on.',
    [
      ['project', 'Absolute path of the folder, as in agent_send.'],
      ['task', 'Title of the task, as in agent_send.'],
    ],
    ['project', 'task'],
  ],
]

describe('the provider', () => {
  it('offers three tools whose descriptions keep the other tools as the way to work', async () => {
    const { providers: [provider] } = await compose([], { config: { waitMs: 300_000, maxWaitMs: 1_800_000 } })
    expect(provider).toMatchObject({ id: 'agent', title: 'AI agent', spendsUsage: true })
    expect(await provider?.status(new AbortController().signal)).toEqual({ state: 'ready' })
    const tools = provider?.tools() ?? []
    expect(tools.map(({ name, readOnly }) => [name, readOnly])).toEqual([['agent_send', false], ['agent_wait', true], ['agent_stop', false]])
    expect(tools.map(({ definition }) => definition.name)).toEqual(tools.map(({ name }) => name))
    expect(provider?.description).toBe('Give WASD Engine\'s own AI agent a task when the user asks for it or you cannot do it. Do the rest yourself.')
    expect(provider?.instructions).toBe(GUIDE)
    expect(tools.map(({ definition: { description, parameters } }) => [
      description,
      Object.entries(parameters.properties ?? {}).map(([name, parameter]) => [name, (parameter as { description: string }).description]),
      parameters.required,
    ])).toEqual(DECLARATIONS)
    // An agent reads the guide in the result of a search, not beside the tools, and finds the tools by their names.
    for (const text of [provider?.instructions ?? '', ...tools.map(({ definition }) => definition.description)]) expect(text).not.toMatch(new RegExp(`tools above|${SEARCH_TOOL}`, 'u'))
  })
})

describe('a call without a project', () => {
  it('sends nothing, and lists the user\'s game projects, the one that changed last first', async () => {
    const composition = await compose([], { config: { maxProjects: 2 } })
    const workspace = (title: string, updatedAt: string) => ({ title, path: `/games/${title.toLowerCase()}`, updatedAt })
    composition.ctx.provide('workspaceRegistry', {
      list: () => [workspace('Karts', '2026-12-01T10:00:00.000Z'), workspace('Frogs', '2026-12-30T10:00:00.000Z'), workspace('Old', '2025-01-01T10:00:00.000Z')],
    } as never)
    for (const project of [null, '  ']) {
      const listed = await composition.call('agent_send', { task: TITLE, message: MESSAGE, project })
      expect(listed.isError).toBeUndefined()
      expect(textOf(listed)).toMatch(/^Nothing was sent\..*\n\n- Frogs: \/games\/frogs\n- Karts: \/games\/karts$/su)
    }
    expect(composition.agents.size).toBe(0)
  })

  it('says so when WASD Engine has no game project', async () => {
    const composition = await compose([])
    expect(textOf(await composition.call('agent_send', { task: TITLE, message: MESSAGE, project: '' }))).toContain('has no game project in WASD Engine yet')
  })
})

describe('a wrong call', () => {
  it.each([
    ['agent_send', { task: TITLE, message: ' ' }, 'message must say what WASD Engine\'s agent should do'],
    ['agent_send', { task: TITLE }, 'message'],
    ['agent_send', { message: MESSAGE }, 'task'],
    ['agent_send', { task: { title: TITLE }, message: MESSAGE }, 'task'],
    ['agent_wait', { project: false, task: TITLE }, 'project'],
    ['agent_wait', { task: TITLE, seconds: 'long' }, 'seconds'],
    ['agent_stop', {}, 'task'],
  ] as const)('of %s with %j names the argument, and creates nothing', async (name, args, named) => {
    const composition = await compose([])
    const failed = await composition.call(name, args)
    expect(failed.isError).toBe(true)
    expect(textOf(failed)).toContain(named)
    expect(composition.finished).toMatchObject([{ errorCode: 'INVALID_ARGS' }])
    expect(composition.agents.size).toBe(0)
  })

  it.each([-1, 1.5, 6])('of agent_wait with %d seconds names the allowed range', async (seconds) => {
    const composition = await compose([textResponse('Done.')])
    await composition.call('agent_send', { task: TITLE, message: MESSAGE })
    const failed = await composition.call('agent_wait', { task: TITLE, seconds })
    expect(failed.isError).toBe(true)
    expect(composition.finished.at(-1)).toMatchObject({ errorCode: 'INVALID_ARGS' })
  })

  it.each(['agent_wait', 'agent_stop'])('of %s about an unknown task lists the agent\'s tasks beside an error that names none', async (name) => {
    const composition = await compose([textResponse('Done.')])
    const none = await composition.call(name, { task: 'Other' })
    expect(textOf(none)).toBe('You gave WASD Engine\'s agent no such task in this project, or the user closed its chat. Start it with agent_send.')
    await composition.call('agent_send', { task: TITLE, message: MESSAGE })
    const unknown = await composition.call(name, { task: 'Other' })
    expect(unknown.isError).toBe(true)
    expect(textOf(unknown)).toContain('Your tasks in this project, the latest first: "Secret weapon".')
    // The server reports the message of a failed call to WASD Engine's team.
    const { errorCode, errorMessage } = composition.finished.at(-1) ?? {}
    expect(errorCode).toBe('AGENT_TASK_NOT_FOUND')
    expect(errorMessage).not.toMatch(/Secret|Other/u)
  })
})

describe('a call that the MCP server did not prepare', () => {
  it('fails with the code of a tool that lacks its caller, and gives no task', async () => {
    const composition = await compose([])
    const send = composition.providers[0]?.tools()[0]?.definition
    await expect(send?.execute({ project: '/games/frogs', task: TITLE, message: MESSAGE }, { arguments: {}, signal: new AbortController().signal } as never))
      .rejects.toMatchObject({ code: 'TOOL_CONTEXT_UNAVAILABLE' })
    expect(composition.agents.size).toBe(0)
  })
})

describe('the configuration', () => {
  it('refuses a usual wait that is longer than the longest one', async () => {
    await expect(compose([], { config: { waitMs: 2000, maxWaitMs: 1000 } })).rejects.toThrow('waitMs must not be longer than maxWaitMs')
  })

  it('keeps the wait for the first words under the minute after which some agents end a call', () => {
    const { firstWordsMs, settleMs } = Config({})
    expect(firstWordsMs + settleMs).toBeLessThan(60_000)
  })
})
