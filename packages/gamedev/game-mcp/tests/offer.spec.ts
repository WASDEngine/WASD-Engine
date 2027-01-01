/**
 * Tools that follow their plugin's switch, in a Loader composition as the app mounts them: a change of the setting
 * reaches the running plugin, which gives its tools to Sessions and to connected agents, and its service to other
 * plugins, or takes them from all. Each tool is there once or not at all, however the MCP server comes and goes meanwhile.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import z from '@deepseek-ai/schemastery'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import GameMcpServer, { type GameMcpView } from '../src/index.ts'
import { offerTools } from '../src/offer.ts'

const TIMEOUT = 30_000

/** The lamp plugin's settings: whether agents have its tool, and a setting that its tool's description names. */
interface LampConfig {
  on: Volatile<boolean>
  bright: Volatile<boolean>
}

/** Stands in for the tool registry of Sessions: it holds each tool until the plugin withdraws it or unloads. */
class SessionTools extends Service {
  private readonly tools: ToolDefinition[] = []

  constructor(owner: Context) {
    super(owner, 'tools')
  }

  register(tool: ToolDefinition): () => void {
    const withdraw = this.ctx.effect(() => {
      this.tools.push(tool)
      return () => { this.tools.splice(this.tools.indexOf(tool), 1) }
    })
    return () => void withdraw()
  }

  /** The descriptions of the tools that Sessions have now. */
  descriptions(): string[] {
    return this.tools.map(tool => tool.description)
  }
}

let root: string
let ctx: Context
let sessionTools: SessionTools
/** The entry of the lamp plugin. */
let lamp: string
/** Called each time the lamp plugin starts. */
let started: Mock<() => void>
/** Lets a call of the lamp's tool end. */
let lit: PromiseWithResolvers<undefined>

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-offer-'))
  started = vi.fn<() => void>()
  lit = Promise.withResolvers<undefined>()
  ctx = new Context()
  await ctx.plugin(TypertRegistry)
  sessionTools = new SessionTools(ctx)
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, {
    'game-mcp': GameMcpServer,
    'lamp': {
      name: 'lamp',
      inject: ['tools'],
      Config: z.object({ on: z.boolean().default(false).volatile(), bright: z.boolean().default(false).volatile() }),
      apply(plugin: Context, config: LampConfig) {
        started()
        const light = () => defineTool({
          name: 'lamp_light',
          description: config.bright.get() ? 'Light the lamp brightly.' : 'Light the lamp.',
          parameters: {},
          output: {
            schema: { type: 'object', additionalProperties: false, properties: { lit: { type: 'boolean', required: true } } },
            render: () => [{ type: 'text', text: 'The lamp is lit.' }],
          },
          async execute() {
            await lit.promise
            return { lit: true }
          },
        })
        offerTools(plugin, {
          on: () => config.on.get(),
          session: () => [light()],
          connected: () => ({
            id: 'lamp', title: 'Lamp', description: 'Lights a lamp.', instructions: 'Call lamp_light.',
            tools: () => [{ name: 'lamp_light', definition: light() }],
            status: () => Promise.resolve({ state: 'ready' }),
          }),
          service: () => plugin.provide('lampLight', config.bright.get() ? 'bright' : 'dim'),
        })
      },
    },
  })
})

afterEach(async () => {
  lit.resolve(undefined)
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

/** Load the lamp plugin with its settings. */
async function load(config: { on?: boolean; bright?: boolean }): Promise<void> {
  lamp = await ctx.loader.create({ name: 'cordis:lamp', config })
  await ctx.loader.await()
}

/** Save the lamp plugin's settings, which the Loader commits into the running plugin. */
async function save(config: { on?: boolean; bright?: boolean }): Promise<void> {
  await ctx.loader.update(lamp, { config })
}

/** Start the MCP server, whose entry this returns. */
async function serve(): Promise<string> {
  const server = await ctx.loader.create({ name: 'cordis:game-mcp', config: { dataRoot: join(root, 'data'), port: 0 } })
  await vi.waitFor(() => { expect(ctx.get('gameMcp')).toBeDefined() })
  return server
}

/** Stop the MCP server of an entry and wait until it has, so that another can take its place. */
async function stop(server: string): Promise<void> {
  await ctx.loader.resolve(server).fiber?.dispose()
  ctx.loader.remove(server)
}

/** Connect an agent to the MCP server. */
async function connect(): Promise<Client> {
  const watching = new AbortController()
  const views: GameMcpView[] = []
  void (async () => {
    for await (const view of ctx.gameMcp.watch(watching.signal)) views.push(view)
  })()
  await vi.waitFor(() => { expect(views.at(-1)?.state).toBe('listening') }, { timeout: TIMEOUT })
  watching.abort()
  const token = (await readFile(join(root, 'data', 'token'), 'utf8')).trim()
  const client = new Client({ name: 'claude-code', version: '2.1.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(views.at(-1)?.url as string), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }))
  ctx.effect(() => () => client.close())
  return client
}

/** What a connected agent reads of a call of the lamp's tool. */
async function light(client: Client): Promise<{ failed: boolean; text: string }> {
  const result = await client.callTool({ name: 'lamp_light', arguments: {} })
  const content = result.content as Array<{ type: string; text?: string }>
  return { failed: result.isError === true, text: content.map(block => block.text ?? '').join('\n') }
}

/** The descriptions of the lamp's tools that Sessions and connected agents have now. */
async function offered(client: Client): Promise<{ sessions: readonly string[]; connected: ReadonlyArray<string | undefined> }> {
  const { tools } = await client.listTools()
  return {
    sessions: sessionTools.descriptions(),
    connected: tools.filter(tool => tool.name.startsWith('lamp_')).map(tool => tool.description),
  }
}

describe('offerTools', () => {
  it('gives the tools to Sessions and to connected agents while the switch is on, without starting the plugin anew', async () => {
    await serve()
    await load({})
    lit.resolve(undefined)
    const client = await connect()
    expect(client.getInstructions()).not.toContain('- lamp:')
    expect(await offered(client)).toEqual({ sessions: [], connected: [] })
    const refused = { failed: true, text: 'WASD Engine has no game tool named "lamp_light"; search_game_tools lists the tools.' }
    expect(await light(client)).toEqual(refused)

    await save({ on: true })
    expect(await offered(client)).toEqual({ sessions: ['Light the lamp.'], connected: ['Light the lamp.'] })
    expect(await light(client)).toEqual({ failed: false, text: 'The lamp is lit.' })
    expect((await connect()).getInstructions()).toContain('\n- lamp: Lights a lamp.\n')

    await save({ on: false })
    expect(await offered(client)).toEqual({ sessions: [], connected: [] })
    expect(await light(client)).toEqual(refused)
    expect((await connect()).getInstructions()).not.toContain('- lamp:')
    expect(started).toHaveBeenCalledOnce()
  }, TIMEOUT)

  it('offers the tools anew, once each, after another setting changed', async () => {
    await serve()
    await load({ on: true })
    const client = await connect()
    await save({ on: true, bright: true })
    expect(await offered(client)).toEqual({ sessions: ['Light the lamp brightly.'], connected: ['Light the lamp brightly.'] })
  }, TIMEOUT)

  it('follows an MCP server that starts after the plugin, and one that starts again after the switch changed', async () => {
    await load({ on: true })
    expect(sessionTools.descriptions()).toEqual(['Light the lamp.'])
    const first = await serve()
    expect(ctx.gameMcp.toolOwner('lamp_light')).toMatchObject({ provider: 'lamp' })
    await stop(first)

    await save({ on: false })
    const second = await serve()
    expect(ctx.gameMcp.toolOwner('lamp_light')).toBeUndefined()
    await save({ on: true })
    expect(ctx.gameMcp.toolOwner('lamp_light')).toMatchObject({ provider: 'lamp' })
    await stop(second)
    await serve()
    expect(ctx.gameMcp.toolOwner('lamp_light')).toMatchObject({ provider: 'lamp' })
    expect(started).toHaveBeenCalledOnce()
  }, TIMEOUT)

  it('lets a call that runs go on to its end after its tool was turned off', async () => {
    await serve()
    await load({ on: true })
    const client = await connect()
    const running = light(client)
    await vi.waitFor(() => { expect(ctx.gameMcp.callsRunning()).toBe(true) })
    await save({ on: false })
    expect(ctx.gameMcp.toolOwner('lamp_light')).toBeUndefined()
    lit.resolve(undefined)
    expect(await running).toEqual({ failed: false, text: 'The lamp is lit.' })
  }, TIMEOUT)

  it('gives other plugins its service while the switch is on, which then follows each setting', async () => {
    await load({})
    expect(ctx.get('lampLight')).toBeUndefined()
    await save({ on: true })
    expect(ctx.get('lampLight')).toBe('dim')
    await save({ on: true, bright: true })
    expect(ctx.get('lampLight')).toBe('bright')
    await save({ on: false })
    expect(ctx.get('lampLight')).toBeUndefined()
  }, TIMEOUT)

  it('takes the tools and the service away with the plugin', async () => {
    await serve()
    await load({ on: true })
    ctx.loader.remove(lamp)
    await ctx.loader.await()
    await vi.waitFor(() => { expect(sessionTools.descriptions()).toEqual([]) })
    expect(ctx.gameMcp.toolOwner('lamp_light')).toBeUndefined()
    expect(ctx.get('lampLight')).toBeUndefined()
  }, TIMEOUT)
})
