/**
 * Agents connected through WASD Engine's MCP server use the library's tools: the whole chain from the official MCP client
 * over HTTP, through the game MCP server and the library's provider, to a fake site, with the sheet sent as image bytes
 * and downloads written to the absolute folder that the agent names. The tools come and go with the account's access.
 */
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import GameMcpServer, { type GameMcpView } from '@deepseek-ai/dsh-game-mcp'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MCP_DESCRIPTION, MCP_INSTRUCTIONS } from '../src/prompt.ts'
import { compose, type ComposeOptions, type Composition } from './composition.ts'
import { IDS } from './fixtures.ts'

const TIMEOUT = 60_000

let composition: Composition | undefined

afterEach(async () => {
  await composition?.cleanup()
  composition = undefined
})

/** The composition with the game MCP server and an official MCP client connected to it. */
async function connected(options: ComposeOptions = {}): Promise<Composition & { readonly client: Client }> {
  const current = composition = await compose(options)
  const { ctx, work } = current
  const dataRoot = join(work, '..', 'game-mcp')
  await ctx.plugin(GameMcpServer, GameMcpServer.Config({ dataRoot, port: 0 }))
  const server = ctx.get('gameMcp') as GameMcpServer
  const views: GameMcpView[] = []
  const stop = new AbortController()
  void (async () => {
    for await (const view of server.watch(stop.signal)) views.push(view)
  })()
  ctx.effect(() => () => { stop.abort() })
  await vi.waitFor(() => { expect(views.at(-1)?.state).toBe('listening') }, { timeout: TIMEOUT })
  const token = (await readFile(join(dataRoot, 'token'), 'utf8')).trim()
  const client = new Client({ name: 'claude-code', version: '2.1.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(views.at(-1)?.url as string), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  ctx.effect(() => () => client.close())
  return { ...current, client }
}

type CallResult = Awaited<ReturnType<Client['callTool']>>

function text(result: CallResult): string {
  return (result.content as Array<{ type: string; text?: string }>).flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

async function toolNames(client: Client): Promise<string[]> {
  return (await client.listTools()).tools.map(tool => tool.name).filter(name => name.startsWith('library_'))
}

describe('the library\'s tools over WASD Engine\'s MCP server', () => {
  it('list their tools with an absolute download folder that connected agents must pass, and ask to look here first', async () => {
    const { client } = await connected()
    expect(client.getInstructions()).toContain(`\n- library: ${MCP_DESCRIPTION}\n`)
    const tools = (await client.listTools()).tools.filter(tool => tool.name.startsWith('library_'))
    expect(tools.map(tool => [tool.name, tool.annotations?.readOnlyHint ?? false])).toEqual([
      ['library_search', true], ['library_asset', true], ['library_download', false], ['library_report', false],
    ])
    expect(tools[2]?.inputSchema.required).toEqual(['id', 'directory'])
    const plugin = text(await client.callTool({ name: 'search_game_tools', arguments: { plugin: 'library' } }))
    expect(plugin).toContain('- Asset Library (library_*, ready, 4 tools)')
    expect(plugin).toContain(MCP_INSTRUCTIONS)
  }, TIMEOUT)

  it('search without a Session with the sheet after the text, and save into the folder that the agent names', async () => {
    const { client, saved, work, fake } = await connected()
    const search = await client.callTool({ name: 'library_search', arguments: { query: 'barrel', words: ['cask'] } })
    expect(search.isError).toBeFalsy()
    expect(text(search)).toContain('Showing 1–1, with their pictures on the sheet under the same numbers.')
    expect((search.content as Array<{ type: string; mimeType?: string }>).map(block => [block.type, block.mimeType])).toEqual([['text', undefined], ['image', 'image/jpeg']])
    expect(saved).toEqual([])
    const relative = await client.callTool({ name: 'library_download', arguments: { id: IDS.barrel, directory: 'art' } })
    expect(text(relative)).toBe('invalid arguments: directory must be an absolute path.')
    const directory = join(work, 'art')
    const kept = await client.callTool({ name: 'library_download', arguments: { id: IDS.barrel, directory, name: 'keg' } })
    expect(text(kept)).toContain(`Saved "Wooden Barrel" (3D model ${IDS.barrel}) as ${join(directory, 'keg.glb')}, 4 KB.`)
    expect(await readdir(directory)).toEqual(['keg.glb'])
    expect(fake.to(`/assets/${IDS.barrel}/download`)[0]?.body).toEqual({ by_agent: true, search_id: 'search-2' })
  }, TIMEOUT)

  it('come and go with the account\'s access', async () => {
    const { client, fake } = await connected({ open: false, config: { refreshMs: 20 } })
    expect(await toolNames(client)).toEqual([])
    fake.open = true
    await vi.waitFor(async () => { expect(await toolNames(client)).toHaveLength(4) })
    fake.open = false
    await vi.waitFor(async () => { expect(await toolNames(client)).toEqual([]) })
  }, TIMEOUT)
})
