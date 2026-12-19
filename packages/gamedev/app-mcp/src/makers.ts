/**
 * Who makes something with an app MCP server's tools: the AI model that a call of one of them comes from, and the
 * agent it works in. A plugin that keeps what a tool makes asks for it with {@link AppToolMakers}. A Session's call
 * runs on a model the Host knows; an agent connected through WASD Engine's MCP server names its own in `model`, which
 * `offerAppTools` adds to those tools' parameters and takes out of the arguments. The server never learns the maker,
 * and a Session's model never sees that anything asks for it.
 *
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type { ToolDispatchExecution } from '@deepseek-ai/dsh-tools'

/** The agent that WASD Engine's own Sessions work in, as a maker names it. */
export const SESSION_AGENT = 'WASD Engine'

/** Who a call comes from. */
export interface AppToolMaker {
  /** Display name of the AI model, such as Claude Opus 5.5; empty when the Host does not know it or the agent named none. */
  readonly model: string
  /** Display name of the agent: {@link SESSION_AGENT}, or the connected agent's, such as Claude Code. */
  readonly agent: string
}

/** One call of a tool whose makers a plugin asked for, reported before the server runs it. */
export interface AppToolCall {
  /** The tool's name as the server lists it, such as `build_models`. */
  readonly tool: string
  /** The arguments the server receives, which it has not checked yet. */
  readonly args: unknown
  /** Who the call comes from; it never rejects. */
  readonly maker: Promise<AppToolMaker>
}

/** The tools whose makers a plugin asks for, and what receives their calls. */
export interface AppToolMakers {
  /** Names of the tools as the server lists them; none of them may take an argument `model` of its own. */
  readonly tools: readonly string[]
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
 * Report the Sessions' calls of the tools whose makers a plugin asks for, for the plugin's lifetime.
 * @param ctx - plugin context.
 * @param serverName - the server's MCP manager name.
 * @param makers - the tools, and what receives their calls.
 */
export function reportSessionCalls(ctx: Context, serverName: string, makers: AppToolMakers): void {
  const prefix = `mcp__${serverName}__`
  ctx.on('tools/execute', async (exec, next) => {
    const tool = exec.name.startsWith(prefix) ? exec.name.slice(prefix.length) : undefined
    if (tool !== undefined && makers.tools.includes(tool)) {
      const maker = sessionModel(ctx, exec).then(model => ({ model, agent: SESSION_AGENT }))
      makers.called({ tool, args: exec.arguments, maker })
    }
    return await next()
  })
}
