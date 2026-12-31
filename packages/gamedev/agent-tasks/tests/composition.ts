/**
 * A Host composition with the real Agent loop, helper agents, questions, and approvals on a scripted model, the plugin
 * loaded with its validated configuration, and connected agents whose tasks open real Sessions. A spec calls the
 * provider's tools through the MCP server's own catalog, as the server does.
 */
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { GameMcpCall, GameMcpClient, GameMcpProvider, GameMcpToolResult, JsonObject } from '@deepseek-ai/dsh-game-mcp'
import { GameToolCatalog, type McpCallResult } from '@deepseek-ai/dsh-game-mcp/src/catalog.ts'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as AskUser from '@deepseek-ai/dsh-tool-ask-user'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import UserQuestionService from '@deepseek-ai/dsh-user-questions'
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions/types'
import { onTestFinished } from 'vitest'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountLocalActivations } from '../../../subagent/subagent/tests/local-activation.ts'
import * as AgentTasksPlugin from '../src/index.ts'

/** A connected agent of the specs. */
export const MUSE: GameMcpClient = { id: 'muse', title: 'Muse' }

/** What the agent of a task tells its helper, by which the scripted model knows the helper's requests. */
export const HELPER_PROMPT = 'Profile the swamp.'

/** Short waits, so a spec that waits them out stays quick. */
const QUICK = { firstWordsMs: 1500, waitMs: 1500, maxWaitMs: 5000, stopMs: 1500, settleMs: 30 } as const

/** The scripted model's answers, in the order of the requests. */
export type Script = ConstructorParameters<typeof MockAdapter>[0]

/** A scripted model that answers the task's agents and their helpers from a script each. */
class ScriptedModel extends MockAdapter {
  constructor(script: Script, readonly helper: MockAdapter) {
    super(script)
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const first = options.messages.find(({ role }) => role === 'user')
    const forHelper = first !== undefined && extractTextContent(first.content).includes(HELPER_PROMPT)
    return forHelper ? this.helper.stream(options) : super.stream(options)
  }
}

/** What a spec composes besides the model's script. */
export interface ComposeOptions {
  /** Plugin configuration over the specs' short waits. */
  readonly config?: Parameters<typeof AgentTasksPlugin.Config>[0]
  /** The scripted answers to helper agents. */
  readonly helper?: Script
}

/** A running composition owned by one spec. */
export interface Composition {
  readonly ctx: Context
  /** The scripted model, with the requests of the task's agents. */
  readonly model: MockAdapter
  /** The scripted model of the helpers, with their requests. */
  readonly helper: MockAdapter
  /** The providers that the plugin offers the MCP server at the moment. */
  readonly providers: readonly GameMcpProvider[]
  /** What the MCP server reported about finished calls. */
  readonly finished: readonly GameMcpToolResult[]
  /** The agents of the tasks, by the task's title; once one is disposed, as by closing its chat, its task starts over. */
  readonly agents: ReadonlyMap<string, AgentHandle>
  /** What the scripted model's calls of the tool `work` do; without it they return at once. */
  work: (exec: ToolRunContext) => Promise<void>
  /**
   * The agent of a task.
   * @param title - the task's title.
   */
  agent(title: string): Agent
  /**
   * Call one tool of the provider as a connected agent does.
   * @param name - the tool.
   * @param args - its arguments, to which a `project` is added unless they hold one; `project: null` leaves it out.
   * @param options - the calling agent and its cancellation.
   */
  call(name: string, args: JsonObject, options?: { readonly client?: GameMcpClient; readonly signal?: AbortSignal }): Promise<McpCallResult>
  /** Dispose the plugin's fiber. */
  unload(): Promise<void>
}

/**
 * Compose the services and the plugin.
 * @param script - the model's answers to the task's agents, in the order of their requests.
 * @param options - the plugin's configuration and the helpers' script.
 * @returns the composition, which the test's end disposes.
 */
export async function compose(script: Script, options: ComposeOptions = {}): Promise<Composition> {
  const ctx = new Context()
  await mountLocalActivations(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(LocalJobRegistry, {})
  await ctx.plugin(ToolJobs, {})
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(Spawn, { providerName: 'spawn' })
  await ctx.plugin(UserQuestionService)
  await ctx.plugin(ApprovalService)
  await ctx.plugin(AskUser, {})
  const helper = new MockAdapter(options.helper ?? [])
  const model = new ScriptedModel(script, helper)
  ctx.llm.registerAdapter(['mock'], model)
  ctx.tools.register(defineTool({
    name: 'work',
    description: 'Work.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(_args, exec) {
      await composition.work(exec)
      return 'worked'
    },
  }))

  const providers: GameMcpProvider[] = []
  ctx.provide('gameMcp', {
    provide(provider: GameMcpProvider) {
      providers.push(provider)
      return () => { providers.splice(providers.indexOf(provider), 1) }
    },
  } as never)
  const fiber = ctx.plugin(AgentTasksPlugin, { ...QUICK, ...options.config })
  await fiber

  const agents = new Map<string, AgentHandle>()
  let created = 0
  const tasks: GameMcpCall['tasks'] = {
    async open(_directory, title) {
      const name = title.trim()
      const known = agents.get(name)?.agent
      if (known !== undefined && ctx.agents.get(known.id) === known) return { agent: known, startedOver: false }
      const handle = await ctx.agents.create({
        sessionId: brandString<SessionId>(`task-${++created}`), agentOptions: { provider: 'mock', model: 'mock' },
      })
      agents.set(name, handle)
      return { agent: handle.agent, startedOver: known !== undefined }
    },
    find: (_directory, title) => {
      const agent = agents.get(title.trim())?.agent
      return Promise.resolve(agent === undefined ? { titles: [...agents.keys()].reverse() } : { agent, titles: [] })
    },
  }
  const finished: GameMcpToolResult[] = []
  const catalog = new GameToolCatalog(() => providers, (message) => { throw new Error(message) }, (result) => { finished.push(result) })
  const composition: Composition = {
    ctx, model, helper, providers, finished, agents,
    work: () => Promise.resolve(),
    agent(title) {
      const handle = agents.get(title)
      if (handle === undefined) throw new Error(`no task ${title}`)
      return handle.agent
    },
    async call(name, { project = '/games/frogs', ...args }, { client = MUSE, signal = new AbortController().signal } = {}) {
      const entry = catalog.tools().find(({ tool }) => tool.name === name)
      if (entry === undefined) throw new Error(`the provider offers no ${name}`)
      return catalog.run(entry, { ...project === null ? {} : { project }, ...args }, {
        client, signal, projects: [], tasks,
        session: () => Promise.reject(new Error('a task has a Session of its own')),
        reveal: () => { throw new Error('a task opens no window') },
      })
    },
    unload: () => fiber.dispose(),
  }
  return composition
}

/**
 * The text of a result.
 * @param result - the result.
 * @returns its text blocks, joined by an empty line.
 */
export function textOf(result: McpCallResult): string {
  return result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n\n')
}

/**
 * Listen as a window does, whose answers count behind the plugin's listeners.
 * @param ctx - the composition's context.
 * @param listen - installs the listeners.
 */
export async function openWindow(ctx: Context, listen: (window: Context) => void): Promise<void> {
  const fiber = ctx.plugin({ name: 'window', apply: listen })
  onTestFinished(() => fiber.dispose())
  await fiber
}

/**
 * Leave a question on the user's screen, as a window does until the user answers or the question is withdrawn.
 * @param signal - the question's signal.
 * @returns never an answer; rejects once the signal aborts.
 */
export function unanswered(signal: AbortSignal | undefined): Promise<AskUserQuestionAnswer> {
  return new Promise((_resolve, reject) => { signal?.addEventListener('abort', () => { reject(new Error('withdrawn')) }, { once: true }) })
}
