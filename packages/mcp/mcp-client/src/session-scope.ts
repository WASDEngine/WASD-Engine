/**
 * Session scope of MCP tool calls, a WASD Engine extension: a server that lists
 * {@link SESSION_SCOPE_CAPABILITY} among its experimental capabilities receives,
 * in the `_meta` of each tool call that an agent makes, the id of that agent's
 * Session under {@link SESSION_SCOPE_META_KEY} and, where the Host tracks it,
 * the Session's working directory under {@link SESSION_FOLDER_META_KEY}. Such a
 * server can keep separate state for each Session, such as one application
 * worker per Session, and complete the relative paths of its calls, which the
 * Host may not change, since the Session log already holds them. A server
 * that does not list the capability never receives either, and a call made
 * without an agent carries none.
 *
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-working-directory'

/** Experimental server capability that asks for the calling Session's id in each tool call. */
export const SESSION_SCOPE_CAPABILITY = 'io.github.wasdengine/session-scope'

/** Key, in a tool call's `_meta`, of the calling Session's id. */
export const SESSION_SCOPE_META_KEY = 'io.github.wasdengine/session'

/** Key, in a tool call's `_meta`, of the calling Session's working directory, an absolute path. */
export const SESSION_FOLDER_META_KEY = 'io.github.wasdengine/folder'

/**
 * What a tool call tells a server that lists {@link SESSION_SCOPE_CAPABILITY} of the Session it comes from.
 * @param ctx - Host context with the optional working-directory service.
 * @param agent - the calling agent, if any.
 * @returns the call's `_meta` field, or nothing for a call without an agent.
 */
export function sessionScope(ctx: Context, agent: Agent | undefined): { readonly _meta?: Readonly<Record<string, string>> } {
  if (agent === undefined) return {}
  const folder = ctx.get('workingDirectory')?.get(agent.session)
  return { _meta: { [SESSION_SCOPE_META_KEY]: agent.id, ...folder === undefined ? {} : { [SESSION_FOLDER_META_KEY]: folder } } }
}
