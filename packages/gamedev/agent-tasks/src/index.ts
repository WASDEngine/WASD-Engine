/**
 * Lets agents connected through WASD Engine's MCP server give WASD Engine's own agent tasks. The provider `agent` offers
 * them `agent_send`, `agent_wait`, and `agent_stop`. Each task has a Session of its own in the game project, titled with
 * the connected agent and the task, where the user follows the work, answers, or takes over as in any other Session. A
 * connected agent's message enters the Session as the user's, with the agent as its sender (`principal`), behind a note
 * that tells WASD Engine's agent whose message it is; the note's `agent-task-note` source lets the conversation leave it
 * out. A question that WASD Engine's agent asks in such a Session goes to the connected agent as well as to the user, and
 * the first answer counts; approvals and plan reviews stay with the user.
 *
 * Function plugin: named exports `name`, `inject`, `Config`, and `apply`.
 * @module @deepseek-ai/dsh-agent-tasks
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-game-mcp'
import type {} from '@deepseek-ai/dsh-session-projection'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type {} from '@deepseek-ai/dsh-workspace'
import z from '@deepseek-ai/schemastery'
import { withNotes } from './note.ts'
import { taskProjection } from './projection.ts'
import { AgentTasks } from './tasks.ts'
import type { GameProject } from './text.ts'
import { taskProvider } from './tools.ts'

export type * from './types.ts'

/** Cordis plugin name. */
export const name = 'agent-tasks'

/** Services the plugin needs. */
export const inject = ['agents', 'sessionProjections']

/** Plugin configuration; every time is in milliseconds. */
export interface Config {
  /**
   * Longest wait of `agent_send` for what WASD Engine's agent says first. It stays under the 60 seconds after which some
   * agents end a tool call.
   */
  firstWordsMs: number
  /** Longest wait of `agent_wait` when the call sets none. */
  waitMs: number
  /** Longest wait that a call of `agent_wait` may set. */
  maxWaitMs: number
  /** Longest wait of `agent_stop` until the work ended. */
  stopMs: number
  /**
   * How long the end of a turn, a question, or a decision has to last before a call reports it, since an agent may start
   * its next turn right after one, and a plugin may answer at once.
   */
  settleMs: number
  /** Most game projects that `agent_send` lists for a call without a project. */
  maxProjects: number
}

const time = (value: number): z<number> => z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(value)

/** Schemastery configuration. */
export const Config: z<Partial<Config>, Config> = z.object({
  firstWordsMs: time(45_000),
  waitMs: time(5 * 60_000),
  maxWaitMs: time(30 * 60_000),
  stopMs: time(10_000),
  settleMs: time(1000),
  maxProjects: z.number().step(1).min(1).default(20),
})

/**
 * The user's game projects.
 * @param ctx - plugin context.
 * @param most - most projects to return.
 * @returns the projects, the one that changed last first; none on a Host that keeps none.
 */
function gameProjects(ctx: Context, most: number): GameProject[] {
  return [...ctx.get('workspaceRegistry')?.list() ?? []]
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .slice(0, most)
    .map(({ title, path }) => ({ title, path }))
}

/**
 * Register the state of tasks, the note ahead of connected agents' messages, and, while WASD Engine's MCP server runs,
 * its `agent` provider.
 * @param ctx - plugin context with every {@link inject} service.
 * @param config - validated {@link Config}.
 * @returns after the projection is registered and the listeners are installed.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  if (config.waitMs > config.maxWaitMs) {
    throw /* plain-error: a wrong configuration, which only stops the plugin as it loads. */ new TypeError('agent-tasks: waitMs must not be longer than maxWaitMs')
  }
  const projection = await ctx.sessionProjections.register(taskProjection)
  const tasks = new AgentTasks(ctx, session => projection.stateOf(session), config)
  // Prepended, so the note goes directly ahead of the message, behind whatever context other listeners add.
  ctx.on('agent/pre-step', async ({ agent }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject') return decision
    const messages = withNotes(decision.messages, projection.stateOf(agent.session).read.length > 0)
    return messages === decision.messages ? decision : { ...decision, messages: [...messages] }
  }, { prepend: true })
  ctx.inject(['gameMcp'], (inner) => {
    inner.effect(() => inner.gameMcp.provide(taskProvider({
      tasks,
      projects: () => gameProjects(ctx, config.maxProjects),
      waitMs: config.waitMs,
      maxWaitMs: config.maxWaitMs,
    })), 'agent-tasks: game MCP tools')
  })
}
