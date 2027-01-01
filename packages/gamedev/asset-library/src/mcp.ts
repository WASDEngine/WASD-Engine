/**
 * The library's tools for agents connected through WASD Engine's MCP server: the Session's own tool definitions, which
 * need no Session, with pictures sent as image bytes and the download folder named by its absolute path.
 * @module @deepseek-ai/dsh-asset-library/src/mcp
 */
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { GameMcpProvider } from '@deepseek-ai/dsh-game-mcp'
import { connectedLibraryTools } from '@deepseek-ai/dsh-game-mcp/kit'
import { LIBRARY_ERRORS } from './errors.ts'
import { MCP_DESCRIPTION, MCP_INSTRUCTIONS } from './prompt.ts'
import { libraryToolDefinitions, type LibraryToolHost } from './tools.ts'

/** Description of the download folder for connected agents. */
const DIRECTORY_PARAMETER = { type: 'string', description: 'Absolute path of the folder to save into, such as <game project>/assets/library.' } as const

/**
 * The library's provider of WASD Engine's MCP server.
 * @param host - plugin operations the tools call.
 * @returns the provider.
 */
export function libraryMcpProvider(host: LibraryToolHost): GameMcpProvider {
  const tools = connectedLibraryTools<ImageAttachmentRef>(
    surface => libraryToolDefinitions(host, surface), { tool: 'library_download', directory: DIRECTORY_PARAMETER, errors: LIBRARY_ERRORS },
  ).map(tool => tool.name === 'library_report' ? { ...tool, readOnly: false } : tool)
  return {
    id: 'library',
    title: 'Asset Library',
    description: MCP_DESCRIPTION,
    instructions: MCP_INSTRUCTIONS,
    tools: () => tools,
    status: () => Promise.resolve({ state: 'ready' }),
  }
}
