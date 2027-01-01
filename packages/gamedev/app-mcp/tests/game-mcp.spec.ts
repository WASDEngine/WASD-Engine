/**
 * An app MCP server's tools reach agents connected through WASD Engine's MCP server: the MCP client's registered
 * tools, renamed under the plugin's prefix, with the server's text and images, the server's readiness, the `session`
 * and `project` parameters that run a call in the worker of a project's or a named Session, and relative paths, which
 * start from the agent's project folder.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { GameMcpCall, GameMcpProvider, GameMcpTool } from '@deepseek-ai/dsh-game-mcp'
import type { McpManagedServerView } from '@deepseek-ai/dsh-mcp-manager'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appToolContent, appToolStatus, offerAppTools, sessionNote } from '../src/game-mcp.ts'
import type { AppToolCall } from '../src/makers.ts'
import type { JsonObject } from '../src/types.ts'

/** A tool as the MCP client registers it, which adds the arguments of each call it sends to `sent`. */
function mcpTool(name: string, sent: unknown[] = []): ToolDefinition {
  return {
    name,
    description: `The ${name} tool.`,
    parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'], additionalProperties: false },
    output: { schema: {}, render: () => [{ type: 'text', text: name }] },
    execute: async (args) => {
      sent.push(args)
      return { content: [{ type: 'text', text: name }] }
    },
  }
}

let ctx: Context | undefined
/** A folder of its own for the specs that need project folders on disk, made on demand. */
let work: string | undefined

async function workFolder(): Promise<string> {
  return work ??= await mkdtemp(join(tmpdir(), 'game-mcp-'))
}

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  if (work !== undefined) await rm(work, { recursive: true, force: true })
  work = undefined
})

describe('offerAppTools', () => {
  it('offers the server\'s registered tools under the plugin prefix while both services exist', async () => {
    const root = ctx = new Context()
    await root.plugin(MemorySessionDataService)
    await root.plugin(SessionProjectionRegistry)
    await root.plugin(SystemPrompt)
    await root.plugin(ToolRuntime)
    await root.plugin(NativeToolRegistry)
    const servers: McpManagedServerView[] = [{ name: 'wasd_fake', configured: true, status: { state: 'connected', toolCount: 2, connectedAt: 1 } }]
    root.provide('mcpManager', { list: () => servers } as never)
    const provided: GameMcpProvider[] = []
    root.provide('gameMcp', {
      provide: (provider: GameMcpProvider) => {
        provided.push(provider)
        return () => { provided.splice(provided.indexOf(provider), 1) }
      },
    } as never)
    root.effect(() => root.tools.register(mcpTool('mcp__wasd_fake__scene_info')))
    root.effect(() => root.tools.register(mcpTool('mcp__other__scene_info')))
    const plugin = root.plugin({
      name: 'fake-app',
      inject: ['mcpManager'],
      apply(child: Context) {
        offerAppTools(child, 'wasd_fake', { id: 'fake', title: 'Fake', description: 'Fake tools.', instructions: 'Use scene_info.' })
      },
    })
    await plugin
    await expect.poll(() => provided.length).toBe(1)
    const provider = provided[0] as GameMcpProvider
    expect(provider).toMatchObject({ id: 'fake', title: 'Fake', description: 'Fake tools.', instructions: `Use scene_info.\n\n${sessionNote({ id: 'fake', title: 'Fake' })}` })
    // The provider names no worker count: the server instructions set no limit on the application's sessions.
    expect(Object.keys(provider).sort()).toEqual(['description', 'id', 'instructions', 'status', 'title', 'tools'])
    expect(sessionNote({ id: 'fake', title: 'Fake' })).toBe('Agents connected through WASD Engine\'s MCP server, such as you, share one Fake session among '
      + 'themselves, apart from the sessions of WASD Engine\'s own conversations, so another connected agent can change its state between your calls. '
      + 'Pass project, the absolute path of the game project folder, to every fake_* call to use a Fake session kept for that project instead; relative '
      + 'paths start there. Agents that work at the same time, such as the subagents of one session, each get a Fake session of their own by also '
      + 'passing session, a name such as their task, to every call.')
    expect(provider.tools().map(tool => tool.name)).toEqual(['fake_scene_info'])
    root.effect(() => root.tools.register(mcpTool('mcp__wasd_fake__render')))
    expect(provider.tools().map(tool => tool.name)).toEqual(['fake_scene_info', 'fake_render'])
    expect(await provider.status(new AbortController().signal)).toEqual({ state: 'ready', message: 'The first call starts Fake.' })
    servers.splice(0)
    expect(await provider.status(new AbortController().signal)).toMatchObject({ state: 'starting' })
    await plugin.dispose()
    expect(provided).toEqual([])
  })
})

describe('session and project', () => {
  /** Offer the tools `names` of a fake server, whose calls go to `sent`, and return them as connected agents find them. */
  async function offeredTools(
    names: readonly string[], calls?: Parameters<typeof offerAppTools>[3], sent: unknown[] = [],
  ): Promise<readonly GameMcpTool[]> {
    const root = ctx = new Context()
    await root.plugin(MemorySessionDataService)
    await root.plugin(SessionProjectionRegistry)
    await root.plugin(SystemPrompt)
    await root.plugin(ToolRuntime)
    await root.plugin(NativeToolRegistry)
    root.provide('mcpManager', { list: () => [] } as never)
    const provided: GameMcpProvider[] = []
    root.provide('gameMcp', { provide: (provider: GameMcpProvider) => { provided.push(provider); return () => {} } } as never)
    for (const name of names) root.effect(() => root.tools.register(mcpTool(`mcp__wasd_fake__${name}`, sent)))
    await root.plugin({
      name: 'fake-app',
      inject: ['mcpManager'],
      apply(child: Context) {
        offerAppTools(child, 'wasd_fake', { id: 'fake', title: 'Fake', description: 'Fake tools.', instructions: 'Use execute_python.' }, calls)
      },
    })
    await expect.poll(() => provided.length).toBe(1)
    return (provided[0] as GameMcpProvider).tools()
  }

  /** Offer one tool of a fake server as {@link offeredTools} does. */
  async function offeredTool(calls?: Parameters<typeof offerAppTools>[3], sent: unknown[] = []): Promise<GameMcpTool> {
    return (await offeredTools(['execute_python'], calls, sent))[0] as GameMcpTool
  }

  /**
   * A connected agent's call whose Sessions are fake Agents named by directory and Session name.
   * @param client - the agent.
   * @param projects - the project folders that its earlier calls named.
   */
  function agentCall(client = 'claude-code', projects: readonly string[] = []) {
    // The offer reads nothing of the Agent; its id names the directory and the Session name it was resolved for.
    const session = vi.fn((directory: string, name?: string) => Promise.resolve({ id: `${directory}#${name ?? ''}` } as never))
    const { signal } = new AbortController()
    const call: GameMcpCall = { client: { id: client, title: client }, signal, session, reveal: vi.fn(), projects }
    return { call, session }
  }

  it('adds session and project to the server\'s parameters', async () => {
    const tool = await offeredTool()
    expect(tool.name).toBe('fake_execute_python')
    expect(tool.inputSchema).toEqual({
      type: 'object',
      additionalProperties: false,
      required: ['code'],
      properties: {
        code: { type: 'string' },
        session: {
          type: 'string',
          description: 'Name of a Fake session of your own, for agents that work at the same time. Default: the session of project, or without '
            + 'project the one that connected agents share.',
        },
        project: {
          type: 'string',
          description: 'Absolute path of the game project folder, where relative paths start. Pass it in every call to use the Fake session of that project.',
        },
      },
    })
  })

  it('runs a call without session in the shared worker, without a Session', async () => {
    const tool = await offeredTool()
    const { call, session } = agentCall()
    expect(await tool.prepare!({ code: 'x = 1' }, call)).toEqual({ args: { code: 'x = 1' } })
    expect(session).not.toHaveBeenCalled()
  })

  it('prepares a call only once the server can run it, with the call\'s cancellation', async () => {
    const ready = vi.fn<(signal: AbortSignal) => Promise<void>>(() => Promise.resolve())
    const tool = await offeredTool({ ready })
    const { call, session } = agentCall()
    await tool.prepare!({ code: 'a', session: 'rigger', project: '/games/zombies' }, call)
    expect(ready.mock.calls).toEqual([[call.signal]])
    ready.mockRejectedValueOnce(new Error('Fake could not be downloaded.'))
    await expect(tool.prepare!({ code: 'b', session: 'rigger' }, call)).rejects.toThrow('Fake could not be downloaded.')
    expect(session).toHaveBeenCalledTimes(1)
  })

  it('runs a call with session in the agent\'s Session of that name, and remembers its project', async () => {
    const tool = await offeredTool()
    const { call, session } = agentCall()
    const first = await tool.prepare!({ code: 'a', session: ' Rigger ', project: '/games/zombies' }, call)
    expect(first).toEqual({ args: { code: 'a' }, agent: { id: '/games/zombies# Rigger ' } })
    // Names that differ only in case and spaces share the project, as they share the Session.
    expect(await tool.prepare!({ code: 'b', session: 'rigger' }, call)).toEqual({ args: { code: 'b' }, agent: { id: '/games/zombies#rigger' } })
    // A new name takes the agent's most recent project; another agent has none.
    await tool.prepare!({ code: 'c', session: 'animator', project: '/games/other' }, call)
    expect(await tool.prepare!({ code: 'd', session: 'checker' }, call)).toMatchObject({ agent: { id: '/games/other#checker' } })
    expect(await tool.prepare!({ code: 'e', session: 'rigger' }, call)).toMatchObject({ agent: { id: '/games/zombies#rigger' } })
    expect(session.mock.calls.map(([directory, name]) => [directory, name])).toEqual([
      ['/games/zombies', ' Rigger '], ['/games/zombies', 'rigger'], ['/games/other', 'animator'], ['/games/other', 'checker'], ['/games/zombies', 'rigger'],
    ])
    await expect(tool.prepare!({ code: 'f', session: 'rigger' }, agentCall('codex').call))
      .rejects.toThrow('Pass project, the absolute path of the game project folder, with your first call that names a session.')
  })

  it('adds model to a tool whose makers the plugin asks for, and reports each call that runs with the agent, the model it names, and its Session', async () => {
    const calls: AppToolCall[] = []
    const tool = await offeredTool({ makers: { tools: ['execute_python'], called: (made) => { calls.push(made) } } })
    expect((tool.inputSchema as { properties: Record<string, unknown> }).properties).toHaveProperty('model')
    // Agents leave out what they may leave out; a call without it still runs, as the next ones do.
    expect(tool.inputSchema).toHaveProperty('required', ['code', 'model'])
    const { call } = agentCall()
    const named = await tool.prepare!({ code: 'a', model: ' Claude Opus 5.5 ', session: 'rigger', project: '/games/zombies' }, call)
    expect(named).toEqual({ args: { code: 'a' }, agent: { id: '/games/zombies#rigger' }, model: 'Claude Opus 5.5' })
    const shared = await tool.prepare!({ code: 'b' }, call)
    expect(shared).toEqual({ args: { code: 'b' } })
    await tool.prepare!({ code: 'c', model: 'Claude Opus 5.5' }, call)
    await expect(tool.prepare!({ code: 'd', model: 5 }, call)).rejects.toThrow('model must be a string.')
    // The catalog runs each prepared call with its arguments and agent; a call is reported as that run starts, and ends
    // with it, and a call that never runs is not reported.
    expect(calls).toEqual([])
    const running = tool.definition.execute(named.args, { agent: named.agent, signal: call.signal } as never)
    expect(calls).toHaveLength(1)
    expect(await Promise.race([calls[0]!.ran, Promise.resolve('running')])).toBe('running')
    await running
    await tool.definition.execute(shared.args, { signal: call.signal } as never)
    expect(await Promise.all(calls.map(async made => ({ ...made, maker: await made.maker, ran: await made.ran })))).toEqual([
      { tool: 'execute_python', args: { code: 'a' }, maker: { model: 'Claude Opus 5.5', agent: 'claude-code' }, session: '/games/zombies#rigger', ran: true },
      { tool: 'execute_python', args: { code: 'b' }, maker: { model: '', agent: 'claude-code' }, ran: true },
    ])
  })

  it('reports the calls of the tools that are also reported as made by the model that the agent named before, which they do not ask for', async () => {
    const calls: AppToolCall[] = []
    const sent: unknown[] = []
    const [build, render, look] = await offeredTools(['build', 'render', 'look'], {
      makers: { tools: ['build'], alsoReported: ['render'], called: (made) => { calls.push(made) } },
    }, sent) as [GameMcpTool, GameMcpTool, GameMcpTool]
    for (const tool of [render, look]) expect(tool.inputSchema).not.toHaveProperty('properties.model')
    const run = async (tool: GameMcpTool, args: JsonObject, call: GameMcpCall): Promise<void> => {
      const prepared = await tool.prepare!(args, call)
      await tool.definition.execute(prepared.args, { signal: call.signal } as never)
    }
    const claude = agentCall().call
    await run(render, { code: 'before' }, claude)
    await run(build, { code: 'named', model: 'Claude Opus 5.5' }, claude)
    await run(build, { code: 'unnamed' }, claude)
    await run(render, { code: 'after' }, claude)
    await run(render, { code: 'another agent' }, agentCall('codex').call)
    // A helper of the agent runs on another model, so nothing tells any more which of them renders.
    await run(build, { code: 'helper', model: 'Claude Haiku 5' }, claude)
    await run(render, { code: 'either' }, claude)
    await run(look, { code: 'look' }, claude)
    expect(await Promise.all(calls.map(async ({ tool, args, maker }) => [tool, (args as { code: string }).code, await maker]))).toEqual([
      ['render', 'before', { model: '', agent: 'claude-code' }],
      ['build', 'named', { model: 'Claude Opus 5.5', agent: 'claude-code' }],
      ['build', 'unnamed', { model: '', agent: 'claude-code' }],
      ['render', 'after', { model: 'Claude Opus 5.5', agent: 'claude-code' }],
      ['render', 'another agent', { model: '', agent: 'codex' }],
      ['build', 'helper', { model: 'Claude Haiku 5', agent: 'claude-code' }],
      ['render', 'either', { model: '', agent: 'claude-code' }],
    ])
    expect(sent).toHaveLength(8)
  })

  it('reports a call that its agent cancelled before it started as one that did not run, and never sends it', async () => {
    const calls: AppToolCall[] = []
    const sent: unknown[] = []
    const tool = await offeredTool({ makers: { tools: ['execute_python'], called: (made) => { calls.push(made) } } }, sent)
    const { call } = agentCall()
    const prepared = await tool.prepare!({ code: 'a', model: 'Claude Opus 5.5' }, call)
    const cancelled = new AbortController()
    cancelled.abort(new Error('The agent cancelled the call.'))
    await expect(tool.definition.execute(prepared.args, { signal: cancelled.signal } as never)).rejects.toThrow('The agent cancelled the call.')
    expect(sent).toEqual([])
    expect(calls).toHaveLength(1)
    expect(await calls[0]!.ran).toBe(false)
  })

  it('runs a call with project alone in the agent\'s unnamed Session of that project', async () => {
    const tool = await offeredTool()
    const { call, session } = agentCall()
    expect(await tool.prepare!({ code: 'a', project: '/games/zombies' }, call)).toEqual({ args: { code: 'a' }, agent: { id: '/games/zombies#' } })
    expect(session.mock.calls).toEqual([['/games/zombies', undefined]])
    // A call that names neither keeps the shared worker, and a new name takes the project named last.
    expect(await tool.prepare!({ code: 'b' }, call)).toEqual({ args: { code: 'b' } })
    expect(await tool.prepare!({ code: 'c', session: 'rigger' }, call)).toMatchObject({ agent: { id: '/games/zombies#rigger' } })
  })

  it('gives a name\'s first call the project that the agent named for another game tool, when it is the only one', async () => {
    const tool = await offeredTool()
    const { call } = agentCall('claude-code', ['/games/zombies'])
    expect(await tool.prepare!({ code: 'a', session: 'rigger' }, call)).toMatchObject({ agent: { id: '/games/zombies#rigger' } })
    await expect(tool.prepare!({ code: 'a', session: 'rigger' }, agentCall('codex', ['/games/zombies', '/games/other']).call))
      .rejects.toThrow('Pass project, the absolute path of the game project folder, with your first call that names a session.')
  })

  it('starts relative paths from the call\'s project, or from the only project folder that the agent\'s calls named', async () => {
    const tool = await offeredTool({ pathArguments: ['script', 'glb'] })
    const zombies = resolve('/games/zombies')
    const args = { code: 'tools/a.py', models: [{ script: 'tools/crate.py', glb: resolve('/out/crate.glb') }] }
    const inZombies = { code: 'tools/a.py', models: [{ script: join(zombies, 'tools', 'crate.py'), glb: resolve('/out/crate.glb') }] }
    expect(await tool.prepare!({ ...args, project: zombies }, agentCall().call)).toEqual({ args: inZombies, agent: { id: `${zombies}#` } })
    // Without project, the call keeps the shared worker; only its paths start from the folder.
    expect(await tool.prepare!(args, agentCall('codex', [zombies]).call)).toEqual({ args: inZombies })
    expect(await tool.prepare!({ ...args, project: resolve('/games/other') }, agentCall('codex', [zombies]).call))
      .toMatchObject({ args: { models: [{ script: resolve('/games/other/tools/crate.py') }] } })
  })

  it('starts relative paths from the one of several project folders that holds a file they name, and refuses them otherwise', async () => {
    const tool = await offeredTool({ pathArguments: ['script', 'glb'] })
    const games = await workFolder()
    const [zombies, other] = [join(games, 'zombies'), join(games, 'other')]
    await mkdir(join(zombies, 'tools'), { recursive: true })
    await mkdir(other, { recursive: true })
    await writeFile(join(zombies, 'tools', 'crate.py'), '')
    const { call, session } = agentCall('claude-code', [other, zombies])
    const refusal = 'WASD Engine cannot tell which folder models[0].script and models[0].glb start from. Pass absolute paths, '
      + 'or pass project, the absolute path of the game project folder.'
    const args = { models: [{ script: 'tools/crate.py', glb: 'crate.glb' }] }
    expect(await tool.prepare!(args, call)).toEqual({ args: { models: [{ script: join(zombies, 'tools', 'crate.py'), glb: join(zombies, 'crate.glb') }] } })
    await expect(tool.prepare!({ models: [{ script: 'tools/gone.py', glb: 'gone.glb' }] }, call))
      .rejects.toMatchObject({ message: refusal, code: 'INVALID_ARGS' })
    await mkdir(join(other, 'tools'))
    await writeFile(join(other, 'tools', 'crate.py'), '')
    await expect(tool.prepare!(args, call)).rejects.toThrow(refusal)
    await expect(tool.prepare!(args, agentCall().call)).rejects.toThrow(refusal)
    expect(session).not.toHaveBeenCalled()
  })

  it('refuses a relative project and values that are not strings', async () => {
    const tool = await offeredTool()
    const { call, session } = agentCall()
    await expect(tool.prepare!({ code: 'a', session: 'rigger', project: 'games/zombies' }, call))
      .rejects.toThrow('project must be an absolute path, got "games/zombies".')
    await expect(tool.prepare!({ code: 'a', session: 7 }, call)).rejects.toThrow('session must be a string.')
    await expect(tool.prepare!({ code: 'a', session: 'rigger', project: ['/games'] }, call)).rejects.toThrow('project must be a string.')
    expect(session).not.toHaveBeenCalled()
  })

  it('does not remember the project of a call whose Session could not be resolved', async () => {
    const tool = await offeredTool()
    const { call } = agentCall()
    const failing: GameMcpCall = { ...call, session: () => Promise.reject(new Error('/games/gone does not exist.')) }
    await expect(tool.prepare!({ code: 'a', session: 'rigger', project: '/games/gone' }, failing)).rejects.toThrow('/games/gone does not exist.')
    await expect(tool.prepare!({ code: 'b', session: 'rigger' }, call))
      .rejects.toThrow('Pass project, the absolute path of the game project folder, with your first call that names a session.')
  })
})

describe('appToolContent', () => {
  it('passes the server\'s text and images on and names other blocks', () => {
    expect(appToolContent({
      content: [
        { type: 'text', text: 'Rendered.' },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        { type: 'resource_link', name: 'x', uri: 'file:///x' },
        'not a block',
        { type: 7 },
      ],
    })).toEqual([
      { type: 'text', text: 'Rendered.' },
      { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      { type: 'text', text: '[resource_link content omitted]' },
      { type: 'text', text: '[unknown content omitted]' },
    ])
    expect(appToolContent(null)).toEqual([])
  })
})

describe('appToolStatus', () => {
  it('maps the server status to readiness', () => {
    expect(appToolStatus('Blender', { state: 'connected', toolCount: 3, connectedAt: 1 }).state).toBe('ready')
    expect(appToolStatus('Blender', { state: 'reconnecting', attempt: 1, maxAttempts: 5, nextRetryAtMs: 2, lastError: 'exit 1' }).state).toBe('starting')
    expect(appToolStatus('Blender', { state: 'failed', reason: 'gave-up', lastError: 'spawn ENOENT' }))
      .toEqual({ state: 'unavailable', message: 'Blender\'s MCP server is not running: spawn ENOENT.' })
    expect(appToolStatus('Blender', { state: 'failed', reason: 'reconnect-disabled' })).toEqual({ state: 'unavailable', message: 'Blender\'s MCP server is not running.' })
    expect(appToolStatus('Blender', { state: 'disabled' })).toEqual({ state: 'unavailable', message: 'Blender\'s MCP server is off.' })
  })
})
