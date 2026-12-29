/**
 * The prompt that sets another agent up to use the server: the user pastes it into Claude Code, Codex, or another
 * agent on the same computer, which then adds the server to its own MCP configuration.
 * @module @deepseek-ai/dsh-game-mcp/src/prompt
 */
import type { GameEngineProvider } from './catalog.ts'

/** Name under which the prompt asks agents to configure the server. */
export const SERVER_KEY = 'wasd-engine'

/**
 * The time limit of one tool call, in seconds, that the prompt asks an agent to allow. An agent stops a call at a limit
 * of its own, Codex after 60 seconds, unless the server's entry raises it, and one release call exports the builds of a
 * game and uploads them one after another, which takes more than an hour for large builds on a slow connection.
 */
export const TOOL_TIMEOUT_SECONDS = 7200

/**
 * Write the setup prompt.
 * @param url - the MCP endpoint.
 * @param token - the access token.
 * @param engines - the providers of the game engines whose tools agents get, which the prompt names.
 * @returns the prompt, in English, with the setup for Claude Code and Codex, and what any other agent sets where it can.
 */
export function setupPrompt(url: string, token: string, engines: readonly GameEngineProvider[]): string {
  const claude = JSON.stringify({ type: 'http', url, headers: { Authorization: `Bearer ${token}` } })
  const titles = engines.map(({ title }) => title).join(' and ')
  const games = engines.length === 0 ? 'games' : `games in ${titles}`
  return [
    'Set up the WASD Engine MCP server, so you can use the game tools of WASD Engine, the game development app open on this computer: '
    + (engines.length === 0 ? '' : `${titles} to run, test, and play my game, `)
    + 'Blender for 3D models, and tools that make images, voices, sound effects, and music.',
    '',
    `Server name: ${SERVER_KEY}`,
    'Transport: Streamable HTTP',
    `URL: ${url}`,
    `Header: Authorization: Bearer ${token}`,
    '',
    'Add it to your own MCP configuration, for every project:',
    `- Claude Code: run claude mcp add-json ${SERVER_KEY} '${claude}' --scope user`,
    '- Codex: add to ~/.codex/config.toml:',
    `  [mcp_servers.${SERVER_KEY}]`,
    `  url = "${url}"`,
    `  http_headers = { "Authorization" = "Bearer ${token}" }`,
    `  tool_timeout_sec = ${String(TOOL_TIMEOUT_SECONDS)}`,
    '- Another agent: add a Streamable HTTP MCP server with this URL and header. Where your settings have them, also set:',
    `  - the time limit of one tool call, to ${String(TOOL_TIMEOUT_SECONDS)} seconds or more, because a long render or a large release can take that long`,
    '  - the server as optional, so that you still start while WASD Engine is closed',
    `  - what the server is for: "Make, run, and play ${games}, model in Blender, and make game art, voices, sound effects, and music"`,
    '',
    'Then load the server; if you load MCP servers only when you start, tell me to restart you. Call search_game_tools to see the tools '
    + 'and whether each one is ready. '
    + (engines.length === 0 ? '' : `Games you start with ${engines.map(({ engine }) => engine.runTool).join(' or ')} play inside the WASD Engine window, `
      + `where I can watch and play them, so test them with ${engines.map(({ engine }) => engine.playTool).join(' or ')}, which shows you their shots. `)
    + 'WASD Engine must stay open while you use its tools.',
  ].join('\n')
}
