/**
 * Who makes something with an app MCP server's tools: the AI model that a call of one of them comes from, and the
 * agent it works in. A plugin that keeps what a tool makes asks for it with {@link AppToolMakers}. A Session's call
 * runs on a model the Host knows; an agent connected through WASD Engine's MCP server names its own in `model`, which
 * `offerAppTools` adds to those tools' parameters and takes out of the arguments. The server never learns the maker,
 * and a Session's model never sees that anything asks for it. The calls of other tools that may make something can be
 * reported too, without asking for `model`. Each call is reported as it starts, with the Session whose worker runs it and
 * the absolute paths of its files, which the server's tools receive too, and with its end, so that the plugin can tell
 * which call made what a tool hands over.
 *
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type { TOOL_ABORTED_BEFORE_DISPATCH, ToolDispatchExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { absolutePaths } from './path-arguments.ts'

/** The error code of a call that ended before its tool ran; the plugin loads none of the tools package's values. */
const ABORTED_BEFORE_DISPATCH: typeof TOOL_ABORTED_BEFORE_DISPATCH = 'ABORTED_BEFORE_DISPATCH'

/** The agent that WASD Engine's own Sessions work in, as a maker names it. */
export const SESSION_AGENT = 'WASD Engine'

/** Who a call comes from. */
export interface AppToolMaker {
  /** Display name of the AI model, such as Claude Opus 5.5; empty when the Host does not know it or the agent named none. */
  readonly model: string
  /** Display name of the agent: {@link SESSION_AGENT}, or the connected agent's, such as Claude Code. */
  readonly agent: string
}

/** One call of a tool whose makers a plugin asked for, reported as it starts, before the server receives it. */
export interface AppToolCall {
  /** The tool's name as the server lists it, such as `build_models`. */
  readonly tool: string
  /** The arguments the tool receives, with the paths absolute that start from a known folder; the server has not checked them yet. */
  readonly args: unknown
  /** Who the call comes from; it never rejects. */
  readonly maker: Promise<AppToolMaker>
  /**
   * Id of the Session whose worker runs the call, which the server's tools receive as `AppToolDependencies.session`;
   * absent for a call that names no Session, which runs in the worker that such calls share.
   */
  readonly session?: string
  /**
   * Settles once the call has ended: false when it ended before its tool ran, such as a call cancelled first, and true
   * otherwise; it never rejects.
   */
  readonly ran: Promise<boolean>
}

/** The tools whose makers a plugin asks for, and what receives their calls. */
export interface AppToolMakers {
  /** Names of the tools as the server lists them; none of them may take an argument `model` of its own. */
  readonly tools: readonly string[]
  /**
   * Names of more tools whose calls are reported, for which no connected agent is asked to name its model: the maker of
   * such a call has the model that the agent named in its calls of `tools` before, and none while it named none or once it
   * named different ones, as an agent does whose helpers run on other models. Absent, none.
   */
  readonly alsoReported?: readonly string[]
  /**
   * Take in one call, which waits for nothing but this function's return.
   * @param call - the call.
   */
  called(call: AppToolCall): void
}

/**
 * The display name of the model a Session's agent runs on.
 * @param ctx - the plugin's context, with the optional model service.
 * @param exec - the Session's call.
 * @returns the name, the model's id when its provider cannot describe it, or an empty string without a model.
 */
async function sessionModel(ctx: Context, exec: ToolDispatchExecution): Promise<string> {
  const route = exec.agent?.model.current()
  if (route === undefined) return ''
  try {
    return (await ctx.get('llm')?.resolveModelInfo(route.provider, route.model, exec.signal))?.name ?? route.model
  } catch {
    // A provider that cannot describe the model, or a call cancelled meanwhile, leaves its id as the name.
    return route.model
  }
}

/**
 * A Session's arguments with absolute paths, as the server completes them from the folder that the MCP client names.
 * @param ctx - the plugin's context, with the optional working-directory service.
 * @param exec - the Session's call.
 * @param names - names of the arguments that hold paths.
 * @returns the arguments.
 */
function completedArguments(ctx: Context, exec: ToolDispatchExecution, names: ReadonlySet<string>): unknown {
  const { agent, arguments: args } = exec
  if (agent === undefined || typeof args !== 'object' || args === null) return args
  return absolutePaths(args, names, ctx.get('workingDirectory')?.get(agent.session)).args
}

/**
 * Report the Sessions' calls of the tools whose makers a plugin asks for, and of those also reported, for the plugin's
 * lifetime. A call counts as one that ran unless its result says that it was cancelled before its tool ran.
 * @param ctx - plugin context.
 * @param serverName - the server's MCP manager name.
 * @param makers - the tools, and what receives their calls.
 * @param pathArguments - names of the arguments that hold paths, at any depth.
 */
export function reportSessionCalls(ctx: Context, serverName: string, makers: AppToolMakers, pathArguments: readonly string[] = []): void {
  const prefix = `mcp__${serverName}__`
  const names = new Set(pathArguments)
  const reported = new Set([...makers.tools, ...makers.alsoReported ?? []])
  ctx.on('tools/execute', async (exec, next) => {
    const tool = exec.name.startsWith(prefix) ? exec.name.slice(prefix.length) : undefined
    if (tool === undefined || !reported.has(tool)) return await next()
    const maker = sessionModel(ctx, exec).then(model => ({ model, agent: SESSION_AGENT }))
    const ended = Promise.withResolvers<boolean>()
    const session = exec.agent === undefined ? {} : { session: exec.agent.id }
    makers.called({ tool, args: completedArguments(ctx, exec, names), maker, ...session, ran: ended.promise })
    try {
      const result = await next()
      ended.resolve(result.error?.info?.code !== ABORTED_BEFORE_DISPATCH)
      return result
    } catch (error) {
      // A later listener failed, so whether the tool ran is unknown: the call counts as one that ran.
      ended.resolve(true)
      throw error
    }
  })
}
