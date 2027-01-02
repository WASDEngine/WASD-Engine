/**
 * Agents connected through WASD Engine's MCP server make 3D models: the whole chain from the official MCP client over
 * HTTP, through the game MCP server and the plugin's provider, to a fake WASD Engine API, with the model written to the
 * absolute path the agent names and charged to the account the app is signed in to. The declaration and the guide that
 * these agents read, and those of a Session's agent, are pinned here, with the sizes that the package README gives.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import GameMcpServer, { SIGNED_OUT_MESSAGE, type GameMcpView } from '@deepseek-ai/dsh-game-mcp'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MCP_INSTRUCTIONS } from '../src/mcp.ts'
import { compose, TOKEN, type Composition } from './composition.ts'
import { cutout, taskId } from './fixtures.ts'

const TIMEOUT = 60_000

let composition: Composition | undefined

afterEach(async () => {
  await composition?.cleanup()
  composition = undefined
})

/** The composition with the game MCP server and an official MCP client connected to it. */
async function connected() {
  const current = composition = await compose()
  const { ctx, work } = current
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(GameMcpServer, GameMcpServer.Config({ dataRoot: join(work, '.game-mcp'), port: 0 }))
  const server = ctx.get('gameMcp') as GameMcpServer
  const views: GameMcpView[] = []
  const stop = new AbortController()
  void (async () => {
    for await (const view of server.watch(stop.signal)) views.push(view)
  })()
  ctx.effect(() => () => { stop.abort() })
  await vi.waitFor(() => { expect(views.at(-1)?.state).toBe('listening') }, { timeout: TIMEOUT })
  const token = (await readFile(join(work, '.game-mcp', 'token'), 'utf8')).trim()
  const client = new Client({ name: 'claude-code', version: '2.1.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(views.at(-1)?.url as string), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  ctx.effect(() => () => client.close())
  return { ...current, client }
}

type CallResult = Awaited<ReturnType<Client['callTool']>>

function text(result: CallResult): string {
  return (result.content as Array<{ type: string; text?: string }>).flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

/** `model_generate` as a Session's agent and as a connected agent read it. */
async function declarations({ ctx, client }: Awaited<ReturnType<typeof connected>>) {
  const definition = ctx.tools.get('model_generate')
  if (definition === undefined) throw new Error('model_generate is not registered')
  const listed = (await client.listTools()).tools.find(tool => tool.name === 'model_generate')
  return {
    session: { name: definition.name, description: definition.description, parameters: definition.parameters },
    connected: { name: listed?.name, description: listed?.description, inputSchema: listed?.inputSchema },
  }
}

/** A count as the README rounds it: to two significant digits, with thousands separated by commas. */
function about(count: number): string {
  return Number(count.toPrecision(2)).toLocaleString('en-US')
}

describe('the 3D model tool over WASD Engine\'s MCP server', () => {
  it('lists model_generate as a tool that writes, with the plugin\'s line in the instructions and its guide on request', async () => {
    const { client } = await connected()
    expect(client.getInstructions()).toContain('\n- model: Make 3D creatures and ornate props from images.\n')
    expect(client.getInstructions()).not.toContain(MCP_INSTRUCTIONS)
    const tools = (await client.listTools()).tools.filter(tool => tool.name.startsWith('model_'))
    expect(tools.map(tool => [tool.name, tool.annotations?.readOnlyHint ?? false])).toEqual([['model_generate', false]])
    const plugin = text(await client.callTool({ name: 'search_game_tools', arguments: { plugin: 'model' } }))
    // The service chooses the model, so the provider goes by none.
    expect(plugin).toContain('- 3D model generation (model_*, ready, 1 tools)')
    expect(plugin).toContain(MCP_INSTRUCTIONS)
  }, TIMEOUT)

  it('starts a model with the app\'s account, and saves it at the absolute path of a later call', async () => {
    const { client, api, work } = await connected()
    const image = join(work, 'golem.png')
    const path = join(work, 'models', 'golem.glb')
    await writeFile(image, await cutout().png().toBuffer())
    const started = await client.callTool({ name: 'model_generate', arguments: { image, path, height: 2, wait: false } })
    expect(started.isError).toBeFalsy()
    expect(text(started)).toContain(`then call model_generate with task_id "${taskId(1)}" and path "${path}": that call waits until the model is finished`)
    const saved = await client.callTool({ name: 'call_game_tool', arguments: { name: 'model_generate', arguments: { task_id: taskId(1), path } } })
    expect(saved.isError).toBeFalsy()
    expect(text(saved)).toContain(`Saved ${path} (`)
    expect(await readFile(path)).toEqual(api.file)
    expect(api.requests.map(request => [request.line, request.token])).toEqual([
      ['POST /v1/3d/generate', TOKEN], [`GET /v1/3d/tasks/${taskId(1)}`, TOKEN], [`GET /files/${taskId(1)}.glb`, undefined],
    ])
    expect(api.requests[0]?.body).toMatchObject({ height: 2 })
  }, TIMEOUT)

  it('starts relative paths from the game project that holds the call\'s absolute ones, refuses them without one, and refuses every call while WASD Engine is signed out', async () => {
    const { client, api, account, work } = await connected()
    const image = join(work, 'golem.png')
    await writeFile(image, await cutout().png().toBuffer())
    const relativeImage = await client.callTool({ name: 'model_generate', arguments: { image: 'golem.png', path: join(work, 'golem.glb') } })
    expect(relativeImage.isError).toBe(true)
    expect(text(relativeImage)).toBe('WASD Engine cannot tell which folder image starts from. Pass its absolute path.')
    const relativePath = await client.callTool({ name: 'model_generate', arguments: { image, path: 'golem.glb' } })
    expect(relativePath.isError).toBe(true)
    expect(text(relativePath)).toBe('WASD Engine cannot tell which folder path starts from. Pass its absolute path.')
    account.signedIn = false
    const signedOut = await client.callTool({ name: 'model_generate', arguments: { image, path: join(work, 'golem.glb') } })
    expect(signedOut.isError).toBe(true)
    expect(text(signedOut)).toContain(SIGNED_OUT_MESSAGE)
    expect(api.requests).toEqual([])
  }, TIMEOUT)

  it('offers connected agents the tool only while the user has 3D models on', async () => {
    const { client, api, work, save } = await connected()
    await writeFile(join(work, 'golem.png'), await cutout().png().toBuffer())
    const call = { name: 'model_generate', arguments: { image: join(work, 'golem.png'), path: join(work, 'golem.glb') } }
    const found = async (): Promise<string> => text(await client.callTool({ name: 'search_game_tools', arguments: { plugin: 'model' } }))
    await save({ enabled: false })
    expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('model_generate')
    expect(await found()).not.toContain(MCP_INSTRUCTIONS)
    const refused = await client.callTool(call)
    expect(refused.isError).toBe(true)
    expect(text(refused)).toBe('WASD Engine has no game tool named "model_generate"; search_game_tools lists the tools.')
    expect(api.requests).toEqual([])
    // An agent that was connected before finds the tool by a search.
    await save({ enabled: true })
    expect(await found()).toContain(MCP_INSTRUCTIONS)
    expect(text(await client.callTool(call))).toContain('Saved ')
  }, TIMEOUT)
})

describe('what agents read about model_generate', () => {
  it('pins the description, and both declarations', async () => {
    const { session, connected: listed } = await declarations(await connected())
    expect(session.description).toBe('Make a textured 3D model of one object from an image and save it as a .glb file. Use it for organic and richly detailed things '
      + 'that are hard to build from shapes, such as creatures, stylized characters, statues, and ornate props. Build simple, modular, and mechanical '
      + 'things, and whatever must fit or move exactly, with the Blender tools, realistic people with game_create_human if you have it, and characters '
      + 'that stand upright and move with game_create_character, which gives them a skeleton, if you have it. A model '
      + 'takes about 10 minutes, longer while others wait before it, and far more of the user\'s AI usage than an image, so make only the few that '
      + 'matter most, and get the image right first. Make the image with image_generate and transparent: true if you have that tool, or use one from the '
      + 'user: one whole object, nothing cut off or in front of it, evenly lit, without a shadow on the ground; a character from the front with its arms '
      + 'away from its body, anything else turned a little to one side and seen slightly from above. Look at it before you use it: the model copies what '
      + 'it shows and makes up the rest. Pass '
      + 'wait: false to do other work meanwhile, then save the model with its task_id. The model is one mesh with color, roughness, and metallic '
      + 'textures; it stands on the ground at its origin and faces +Z. It has no skeleton: a character that has to move needs one, which you add in '
      + 'Blender.')
    expect(listed.description).toBe(session.description)
    expect(session).toMatchSnapshot('session declaration')
    expect(listed).toMatchSnapshot('connected declaration')
  }, TIMEOUT)

  it('pins the guide word for word', () => {
    expect(MCP_INSTRUCTIONS).toBe('model_generate turns an image of one object into a textured 3D model. Use it for the few organic or ornate things '
      + 'that matter most in the game, such as its creatures and statues, and make everything else with blender_build_models.\n\n'
      + 'For each model:\n'
      + '1. Make its image with image_generate or, without that tool, ask the user for one, in the game\'s art style and as model_generate\'s '
      + 'description says. Look at it, and make it again until it shows what the model should be: a model takes far more time and AI usage than an '
      + 'image.\n'
      + '2. Call model_generate with image, path, height, and wait: false, and go on with other work. At most two models can be in the making at once.\n'
      + '3. After about 10 minutes, call it with path and the task_id that the result named, which waits until the model is finished and saves it. If '
      + 'your tool calls are cut off early, pass wait: false there too, and call again until the model is saved.\n'
      + '4. Look at the model with asset_view, from the front and the back. If it is close, fix it in Blender rather than making it again.\n\n'
      + 'A failed model costs nothing. When the tool says that the service is not available, build the model in Blender and don\'t wait for it.')
  })

  it('measures the declaration and the guide as the README gives them', async () => {
    const { session } = await declarations(await connected())
    const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8')
    expect(readme).toContain(`The Session's declaration comes to about ${about(JSON.stringify(session).length)} characters of JSON: `
      + `a ${session.description.length.toLocaleString('en-US')}-character description and about ${about(JSON.stringify(session.parameters).length)} characters of parameters.`)
    expect(readme).toContain(`and its guide, about ${about(MCP_INSTRUCTIONS.length)}, comes in the result of \`search_game_tools\``)
  }, TIMEOUT)
})
