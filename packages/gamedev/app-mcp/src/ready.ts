/**
 * Calls of an app MCP server's tools that wait in the Host until the server has what it needs to run them, such as an
 * application that still downloads. The wait is no part of a call's time limit, which the MCP client counts from its
 * request to the server.
 *
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'

/**
 * Wait until the server can run a call. A rejection fails the call with its message, before the server hears of it.
 * @param signal - the call's cancellation.
 */
export type AppToolsReady = (signal: AbortSignal) => Promise<void>

/**
 * Make each Session's call of the server's tools wait, for the plugin's lifetime.
 * @param ctx - plugin context.
 * @param serverName - the server's MCP manager name.
 * @param ready - the wait.
 */
export function holdSessionCalls(ctx: Context, serverName: string, ready: AppToolsReady): void {
  const prefix = `mcp__${serverName}__`
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name.startsWith(prefix)) await ready(exec.signal)
    return await next()
  })
}
