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

describe('the provider', () => {
  it('offers three tools whose descriptions keep the other tools as the way to work', async () => {
    const { providers: [provider] } = await compose([], { config: { waitMs: 300_000, maxWaitMs: 1_800_000 } })
    expect(provider).toMatchObject({ id: 'agent', title: 'AI agent', spendsUsage: true })
    expect(await provider?.status(new AbortController().signal)).toEqual({ state: 'ready' })
    const tools = provider?.tools() ?? []
    expect(tools.map(({ name, readOnly }) => [name, readOnly])).toEqual([['agent_send', false], ['agent_wait', true], ['agent_stop', false]])
    expect(tools.map(({ definition }) => definition.name)).toEqual(tools.map(({ name }) => name))
    expect(provider?.description).toContain('Do the rest yourself.')
    expect(tools[0]?.definition.description).toContain('Do the work yourself with the other tools, unless the user asks for WASD Engine\'s agent')
    expect(provider?.instructions).toContain('Do the work yourself by default, with the other tools.')
    expect(JSON.stringify(tools[1]?.definition.parameters)).toContain('from 0, which only looks, to 1800. Default: 300.')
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
    ['agent_send', { task: 7, message: MESSAGE }, 'task'],
    ['agent_wait', { project: 7, task: TITLE }, 'project'],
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

describe('the configuration', () => {
  it('refuses a usual wait that is longer than the longest one', async () => {
    await expect(compose([], { config: { waitMs: 2000, maxWaitMs: 1000 } })).rejects.toThrow('waitMs must not be longer than maxWaitMs')
  })

  it('keeps the wait for the first words under the minute after which some agents end a call', () => {
    const { firstWordsMs, settleMs } = Config({})
    expect(firstWordsMs + settleMs).toBeLessThan(60_000)
  })
})
