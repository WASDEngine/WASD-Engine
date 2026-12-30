/**
 * A test-only `cordis.yml` boots the Agent loop's Host rows, WASD Engine's MCP server, and the shipped `agent-tasks` row
 * through the vendored Loader, over a stand-in for the app's Workspaces and Sessions. An agent connects with the official
 * MCP client and hands WASD Engine's agent, which a scripted model drives, the example of the feature: it hears what the
 * agent will do, answers its question, and gets its report. Another connected agent sees none of that task.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader, { type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import * as AgentRegistry from '@deepseek-ai/dsh-agent'
import * as AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { brandString } from '@deepseek-ai/dsh-brand'
import * as GameMcp from '@deepseek-ai/dsh-game-mcp'
import type { GameMcpView } from '@deepseek-ai/dsh-game-mcp'
import * as Llm from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import * as SessionProjection from '@deepseek-ai/dsh-session-projection'
import * as SessionStore from '@deepseek-ai/dsh-session-store'
import * as SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as AskUser from '@deepseek-ai/dsh-tool-ask-user'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as Tools from '@deepseek-ai/dsh-tools'
import * as TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import * as UserQuestions from '@deepseek-ai/dsh-user-questions'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as AgentTasks from '../src/index.ts'
import { unanswered } from './composition.ts'

/** The fork's overlay that declares the shipped row. */
const GAME_TOOLS_OVERLAY = fileURLToPath(new URL('../../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml', import.meta.url))

const TIMEOUT = 30_000

/** What the Loader imports for each row of the test composition, as the module namespace a real import returns. */
const MODULES = new Map<string, unknown>([
  ['@deepseek-ai/dsh-llm', Llm],
  ['@deepseek-ai/dsh-session-store', SessionStore],
  ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionData],
  ['@deepseek-ai/dsh-session-projection', SessionProjection],
  ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
  ['@deepseek-ai/dsh-tools', Tools],
  ['@deepseek-ai/dsh-tool-registry-native', NativeToolRegistry],
  ['@deepseek-ai/dsh-agent', AgentRegistry],
  ['@deepseek-ai/dsh-agent-loop', AgentLoop],
  ['@deepseek-ai/dsh-typert-registry', TypertRegistry],
  ['@deepseek-ai/dsh-user-questions', UserQuestions],
  ['@deepseek-ai/dsh-tool-ask-user', AskUser],
  ['@deepseek-ai/dsh-game-mcp', GameMcp],
  ['@deepseek-ai/dsh-agent-tasks', AgentTasks],
])

let root: string
let ctx: Context

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-agent-tasks-loader-')))
  ctx = new Context()
})

afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

/** The shipped row, as the overlay declares it. */
function shippedRow(): EntryOptions {
  const row = loadOverlayPatches('agent-tasks', GAME_TOOLS_OVERLAY).flatMap(patch => patch.insert ?? []).find(({ id }) => id === 'agent-tasks')
  if (row === undefined) throw new Error('the game tools overlay has no agent-tasks row')
  return row
}

/**
 * Stand in for the app's Workspaces and Sessions: one game project, whose Sessions are real Agents on the scripted model.
 * @returns the titles that Sessions got.
 */
function provideApp(): string[] {
  const workspace = { id: 'frogs', title: 'Frogs', path: join(root, 'frogs'), updatedAt: '2026-12-30T10:00:00.000Z', sessionIds: [] as SessionId[] }
  ctx.provide('workspaceRegistry', { list: () => [workspace], archivedSessionIds: [] } as never)
  const titles: string[] = []
  ctx.provide('sessionController', {
    async create() {
      const sessionId = brandString<SessionId>(`session-${workspace.sessionIds.length + 1}`)
      await ctx.agents.create({ sessionId, meta: { cwd: workspace.path }, agentOptions: { provider: 'mock', model: 'mock' } })
      workspace.sessionIds.push(sessionId)
      return { sessionId }
    },
    resolveAgent: (sessionId: SessionId) => Promise.resolve({ agent: ctx.agents.get(sessionId) }),
    rename: ({ title }: { title: string }) => { titles.push(title) },
  } as never)
  return titles
}

/** Boot the test composition through the Loader. */
async function boot(): Promise<void> {
  const configPath = join(root, 'cordis.yml')
  const own = [...MODULES.keys()].filter(name => name !== '@deepseek-ai/dsh-agent-tasks')
  await writeFile(configPath, [
    ...own.map(name => JSON.stringify(name === '@deepseek-ai/dsh-game-mcp' ? { name, config: { dataRoot: join(root, 'data'), port: 0 } } : { name })),
    // JSON is YAML, so the shipped row keeps its exact values.
    JSON.stringify(shippedRow()),
  ].map(row => `- ${row}\n`).join(''))
  ctx.baseUrl = `${pathToFileURL(root).href}/`
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  // Entry trees call only the module loader's `import`; this one answers from the test's own imports.
  Reflect.set(ctx.loader, 'internal', {
    version: 'v2',
    import: (specifier: string): Promise<unknown> => MODULES.has(specifier)
      ? Promise.resolve(MODULES.get(specifier))
      : Promise.reject(new Error(`unexpected Loader import: ${specifier}`)),
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  const idle = [...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)
  expect(idle.map(entry => entry.options.name)).toEqual([])
}

/** Connect an agent, once the server listens, by the name that its application gives it. */
async function connect(name: string): Promise<Client> {
  const server = ctx.get('gameMcp')
  if (server === undefined) throw new Error('the game MCP server is not loaded')
  const watching = new AbortController()
  let view: GameMcpView | undefined
  void (async () => {
    for await (const next of server.watch(watching.signal)) view = next
  })()
  await vi.waitFor(() => { expect(view?.state).toBe('listening') }, { timeout: TIMEOUT })
  watching.abort()
  const token = (await readFile(join(root, 'data', 'token'), 'utf8')).trim()
  const client = new Client({ name, version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(view?.url as string), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  ctx.effect(() => () => client.close())
  return client
}

/** Call a tool, which must not fail, and join the texts of its result. */
async function call(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const result = await client.callTool({ name, arguments: args })
  const text = (result.content as Array<{ type: string; text?: string }>).map(block => block.text ?? '').join('\n')
  expect(result.isError, text).toBeFalsy()
  return text
}

it('hands a connected agent\'s task to WASD Engine\'s agent through the shipped row', async () => {
  const project = join(root, 'frogs')
  await mkdir(project)
  await writeFile(join(project, 'project.godot'), 'config_version=5\n')
  const titles = provideApp()
  await boot()
  const model = new MockAdapter([
    toolCallResponse('c1', 'ask_user_question', { questions: [{ id: 'shadows', question: 'May I lower the shadow quality?', options: [{ label: 'Yes' }, { label: 'No' }] }] }, 'OK, I\'ll check what makes the frames drop.'),
    textResponse('The shadows of the leaves cost 9 ms a frame. They are off now, and the game runs at 60 fps.'),
  ])
  ctx.llm.registerAdapter(['mock'], model)
  ctx.on('user-questions/request', ({ signal }) => unanswered(signal))

  const muse = await connect('Muse')
  expect(muse.getInstructions()).toContain('\n- agent: Give WASD Engine\'s own AI agent a task when the user asks for it or you cannot do it. Do the rest yourself.\n')
  expect((await muse.listTools()).tools.map(({ name }) => name)).toEqual(expect.arrayContaining(['agent_send', 'agent_wait', 'agent_stop']))
  expect(await call(muse, 'search_game_tools', { plugin: 'agent' })).toContain('AI agent guide')

  // The agent does not know the project's folder yet.
  const task = { task: 'Frame drops', message: 'The user says: "I\'m hitting frame drops." Find out why and fix it.' }
  expect(await call(muse, 'agent_send', task)).toContain(`- Frogs: ${project}`)
  const asked = await call(muse, 'agent_send', { ...task, project })
  expect(asked).toContain('You gave WASD Engine\'s agent the task "Frame drops".')
  expect(asked).toContain('May I lower the shadow quality?\n- Yes\n- No')
  expect(titles).toEqual(['Muse: Frame drops'])
  const answered = await call(muse, 'agent_send', { project, task: 'Frame drops', message: 'Yes' })
  expect(answered).toMatch(/^WASD Engine's agent has your answer and goes on with "Frame drops"\./u)
  expect(answered).toContain('The shadows of the leaves cost 9 ms a frame.')
  expect(await call(muse, 'agent_wait', { project, task: 'Frame drops' })).toContain('They are off now, and the game runs at 60 fps.')
  expect(JSON.stringify(model.requests[0]?.messages)).toContain('The next message comes from Muse, another AI agent')

  // A task belongs to the agent that gave it.
  const codex = await connect('codex')
  expect(await codex.callTool({ name: 'agent_wait', arguments: { project, task: 'Frame drops' } })).toMatchObject({ isError: true })
}, TIMEOUT)

it('keeps the function plugin\'s namespace free of a default export, which would make the Loader discard it', () => {
  expect('default' in AgentTasks).toBe(false)
})
