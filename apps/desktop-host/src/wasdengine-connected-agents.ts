/**
 * WASD Engine: the tool calls of connected agents, such as Claude Code or Codex, which the question before a quit and
 * the update installation count as running tasks beside the Sessions' own (fork-owned; `wasdengine/FORK.md` lists the
 * fork changes). Stopping the Host cuts such a call off for good. The other work that `ctx.gameMcp.activity()` collects
 * for the automatic update restart does not count: a game that runs from the library outlives the app, the user can
 * start an install from the library again, and the project history finishes its work while the Host stops or takes it up
 * again in a later run. The answer does not wait for that work either: to find a running game, the library reads the
 * system's list of processes, which on Windows can take longer than the two seconds that the shell waits before a quit.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-game-mcp'

/**
 * Whether stopping the Host now would cut off a tool call of a connected agent, such as a Blender build or a release.
 * @param ctx - Booted Desktop profile context.
 * @returns true while such a call runs; false without WASD Engine's MCP server, whose plugin can be switched off.
 */
export function hasConnectedAgentCalls(ctx: Context): boolean {
  return ctx.get('gameMcp')?.callsRunning() ?? false
}
