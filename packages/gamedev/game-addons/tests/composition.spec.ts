/**
 * The game add-ons plugin loaded into a Host composition with the real system prompt, tool runtime, executor, Agent
 * registry, skill registry, `skill` tool, and Remote registry: the system prompt lists the catalog, the Session's agent
 * installs and removes add-ons under the `ask` approval policy without a question to the user, a Session in a game
 * project sees an add-on's guide only once the add-on is installed and loads it through the `skill` tool, an add-on
 * that the user turned off stays out of the prompt, the tool, the guides, and the Blender index, a call that installs
 * several add-ons imports the project once, a store folder that an earlier catalog filled follows the catalog in the
 * background of the plugin's start, a store folder that cannot be read and a clean-up of earlier downloads that fails
 * stop neither the start nor the stop, a `batchChars` below `resultChars` stops the plugin's start, the Config
 * takes no `resultChars` below 1,024, the set-up of WASD Engine's tools shows what a call downloads and leaves out the
 * Godot add-ons while agents get no Godot tools, and the plugin's tool, prompt section, guides, game MCP provider, and
 * set-up leave with its fiber.
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent, type Model } from '@deepseek-ai/dsh-agent'
import { createInboxStub, createUnpublishedSession, MemorySessionDataService, provideWorkingDirectoryFixture, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { GameMcpProvider, GameMcpTool } from '@deepseek-ai/dsh-game-mcp'
import ToolSetup, { type ToolSetupView } from '@deepseek-ai/dsh-game-tool-setup'
import ToolRuntime, { type ToolExecutionResult, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog } from '../src/catalog.ts'
import GameAddons, { STORE_INDEX, TOOL_NAME } from '../src/index.ts'
import { GameAddonManager, STORE_MARKER, STORE_SETUP_DIR } from '../src/manager.ts'
import { PROMPT_SECTION, sessionPrompt } from '../src/prompt.ts'
import {
  CAMERA_ARCHIVE, editableCatalogEntries, entriesWithTreeAssets, fakeDownloads, pin, scratch, TREES_ARCHIVE, URLS, writeCatalog,
  writeProject, type Scratch,
} from './fixtures.ts'
import { CATALOG_DIR } from './shipped-catalog.ts'

let dir: Scratch | undefined
let ctx: Context | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await ctx?.fiber.dispose()
  ctx = undefined
  await dir?.cleanup()
  dir = undefined
})

const signal = new AbortController().signal

/**
 * @param catalogDir - the catalog folder; the test catalog by default.
 * @param before - runs with the configuration before the plugin starts, such as to leave a store from an earlier version.
 * @param allowed - the user's switches; every add-on is on by default.
 * @param guides - the `SKILL.md` files of the guides that go with the add-ons; none by default.
 * @param limits - the result limits, and the wait of a first run for another one; the Config's defaults by default.
 */
async function compose(
  catalogDir?: string,
  before?: (config: { readonly dataRoot: string; readonly blenderStore: string }) => Promise<void>,
  allowed?: Record<string, boolean>,
  guides?: readonly string[],
  limits?: { readonly resultChars?: number; readonly batchChars?: number; readonly prepareWaitMs?: number },
) {
  dir = await scratch('compose')
  const project = await writeProject(join(dir.root, 'work', 'game'))
  const downloads = fakeDownloads()
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => downloads.fetch(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, { headers: {}, signal: init?.signal ?? signal }))
  ctx = new Context()
  provideWorkingDirectoryFixture(ctx, project)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(ToolSkill)
  const imports: string[] = []
  ctx.provide('godot', { importProject: (projectDir: string) => { imports.push(projectDir); return Promise.resolve({ issues: [] }) } } as never)
  const asked: ApprovalRequest[] = []
  ctx.provide('approval', { config: { policy: 'ask' }, overrideOf: () => undefined, request: (request: ApprovalRequest) => { asked.push(request); return Promise.resolve('rejected') } } as never)
  const providers: string[] = []
  const mcpTools = new Map<string, GameMcpTool>()
  const instructions = new Map<string, string | undefined>()
  ctx.provide('gameMcp', {
    provide: (provider: GameMcpProvider) => {
      for (const tool of provider.tools()) mcpTools.set(tool.name, tool)
      providers.push(provider.id)
      instructions.set(provider.id, provider.instructions)
      return () => { providers.splice(providers.indexOf(provider.id), 1) }
    },
  } as never)
  const config = { catalogDir: catalogDir ?? await writeCatalog(dir.root), dataRoot: join(dir.root, 'data'), blenderStore: join(dir.root, 'data', 'blender') }
  await before?.(config)
  // The fiber resolves the raw configuration, which turns `allowed` into its live reference.
  const fiber = ctx.plugin(GameAddons, {
    ...config, ...allowed === undefined ? {} : { allowed }, ...guides === undefined ? {} : { guides: [...guides] }, ...limits,
  })
  await fiber
  const scope = ctx.plugin(() => {})
  const route = { provider: 'test', model: 'm' }
  const selection: Model = { current: () => route, select: () => {} }
  const agent: Agent = {
    id: SessionId('owner'), options: {}, session: await createUnpublishedSession(ctx, { id: SessionId('owner') }), model: selection, inbox: createInboxStub(), status: 'idle', ctx: scope.ctx,
    send: () => {}, followup: () => {}, steer: () => {}, inject: () => {}, cancel() {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await registerTestAgent(ctx, agent)
  return { ctx, fiber, project, agent, downloads, imports, config, providers, mcpTools, instructions, asked }
}

/** Leave in the store the trees extension as an earlier catalog's version 1.0.0 put it there. */
async function leaveEarlierTrees(blenderStore: string): Promise<void> {
  const installed = join(blenderStore, 'test_trees')
  await mkdir(installed, { recursive: true })
  await writeFile(join(installed, STORE_MARKER), `${JSON.stringify({ id: 'test-trees', version: '1.0.0', sha256: 'older' })}\n`)
  await writeFile(join(installed, '__init__.py'), '# version 1\n')
}

/** The warnings logged so far, oldest first. */
function warnings(context: Context): string[] {
  return context.logger.buffer.filter(message => message.type === 'warn').map(message => String(message.args[0]))
}

/** The text of the plugin's system prompt section, or undefined when the prompt has none. */
async function promptSection(context: Context): Promise<string | undefined> {
  return (await context.systemPrompt.assemble()).sections.find(section => section.name === PROMPT_SECTION)?.text
}

let calls = 0

function call(context: Context, agent: Agent, name: string, args: Record<string, unknown>, stopped = signal): Promise<ToolExecutionResult> {
  calls += 1
  return executeToolFixture(context, { signal: stopped, callId: ToolCallId(`compose-${calls}`), name, arguments: args, agent })
}

/**
 * A composition with the set-up of WASD Engine's tools, whose catalog names two of its tools, and a window that follows it.
 * @param root - folder for the catalog.
 * @returns the composition, the views that the window saw, and the release of the downloads, which wait for it.
 */
async function composeWithSetup(root: string) {
  const entries = editableCatalogEntries()
  entries['test-camera']!.toolSetup = 'animations'
  entries['test-trees']!.toolSetup = 'makehuman'
  const composed = await compose(await writeCatalog(root, entries))
  await composed.ctx.plugin(ToolSetup)
  const closed = new AbortController()
  const seen: ToolSetupView[] = []
  const following = (async () => { for await (const view of composed.ctx.toolSetup.follow(closed.signal)) seen.push(view) })()
  const held = Promise.withResolvers<undefined>()
  const served = vi.mocked(globalThis.fetch).getMockImplementation()!
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    await held.promise
    return await served(input, init)
  })
  return {
    ...composed,
    seen,
    serve: () => { held.resolve(undefined) },
    closeWindow: async () => {
      closed.abort()
      await following
    },
  }
}

function text(result: ToolExecutionResult): string {
  return result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

async function guideNames(context: Context, project: string, agent: Agent): Promise<string[]> {
  return (await context.skills.list({ cwd: project, scope: agent })).filter(skill => skill.provider === 'game-addons').map(skill => skill.name)
}

describe('game add-ons plugin', () => {
  it('lists the whole catalog in the system prompt', async () => {
    const { ctx: context, config } = await compose()
    expect(await promptSection(context)).toBe(sessionPrompt((await loadCatalog(config.catalogDir)).entries))
  })

  it('lists an add-on\'s guide only after an installation that asked nobody, loads it through the skill tool, and drops it on removal', async () => {
    const { ctx: context, project, agent, downloads, imports, config, asked } = await compose()
    expect(context.tools.get(TOOL_NAME)).toBeDefined()
    expect((JSON.parse(await readFile(join(config.blenderStore, STORE_INDEX), 'utf8')) as { addons: Record<string, unknown> }).addons['test-rig']).toEqual({ module: 'rigify', kind: 'core', version: '5.2.3' })
    expect(await guideNames(context, project, agent)).toEqual([])
    expect(text(await call(context, agent, 'skill', { name: 'test-camera' }))).toMatch(/unknown|not available/iu)
    const installed = await call(context, agent, TOOL_NAME, { action: 'install', id: 'test-camera' })
    expect(installed.isError).toBe(false)
    expect(downloads.requests).toEqual([URLS.camera])
    expect(imports).toEqual([project, project])
    expect(await guideNames(context, project, agent)).toEqual(['test-camera'])
    const guide = text(await call(context, agent, 'skill', { name: 'test-camera' }))
    expect(guide).toContain('<skill_content name="test-camera">')
    expect(guide).toContain('Use it like this.')
    expect((await call(context, agent, TOOL_NAME, { action: 'remove', id: 'test-camera' })).isError).toBe(false)
    expect(await guideNames(context, project, agent)).toEqual([])
    expect(asked).toEqual([])
  })

  it('installs Blender add-ons for an Unreal game through the Session and MCP, without a Godot import', async () => {
    const { ctx: context, project, agent, imports, downloads, mcpTools } = await compose()
    await rm(join(project, 'project.godot'))
    const game = join(project, 'Coast')
    await mkdir(game)
    await writeFile(join(game, 'Coast.uproject'), '{}')
    await writeFile(join(game, '._Coast.uproject'), '')
    await writeProject(join(game, 'Example'))
    // A folder in the Unreal game with the name of a Godot add-on must never be offered or removed.
    const camera = join(game, 'addons', 'test_camera')
    await mkdir(camera, { recursive: true })
    const installed = await call(context, agent, TOOL_NAME, { action: 'install', id: 'test-trees' })
    expect(installed.isError).toBe(false)
    expect(text(installed)).toContain(game)
    expect(await guideNames(context, project, agent)).toEqual(['test-trees'])
    expect(text(await call(context, agent, 'skill', { name: 'test-trees' }))).toContain('Use it like this.')
    const view = await context.gameAddons.project(project, signal)
    expect(view.projectDir).toBe(game)
    expect(view.addons.find(addon => addon.id === 'test-trees')?.presence?.state).toBe('installed')
    expect(view.addons.find(addon => addon.id === 'test-camera')?.presence?.state).toBe('absent')
    expect(text(await call(context, agent, TOOL_NAME, { action: 'list', project: 'Coast' }))).toContain('Test Trees')

    for (const action of ['install', 'remove']) {
      const denied = await call(context, agent, TOOL_NAME, { action, id: 'test-camera', project: game })
      expect(denied.isError && denied.error.info).toMatchObject({ name: 'GameAddonError', code: 'GAME_ADDON_PROJECT_NOT_FOUND' })
      expect(text(denied)).toContain('Unreal projects support only Blender add-ons')
    }
    expect(await readdir(camera)).toEqual([])
    expect(text(await call(context, agent, TOOL_NAME, { action: 'remove', id: 'test-trees' }))).toBe('Removed test-trees from the project.')
    expect(await guideNames(context, project, agent)).toEqual([])

    const tool = mcpTools.get(TOOL_NAME)!
    const client = { id: 'agent', title: 'Agent' }
    const { args } = await tool.prepare!({ action: 'install', id: 'test-trees', project: game }, { signal, client, session: vi.fn(), reveal: vi.fn() })
    const connected = await tool.definition.execute(args, { signal } as ToolRunContext)
    expect(connected).toMatchObject({ action: 'install', projectDir: game, install: { imported: false } })
    expect(await guideNames(context, project, agent)).toEqual(['test-trees'])
    expect(downloads.requests).toEqual([URLS.trees])
    expect(imports).toEqual([])
    expect(await readFile(join(game, 'Coast.uproject'), 'utf8')).toBe('{}')
    expect(await readdir(game)).not.toContain('project.godot')
  })

  it('requires a single nearest game before installing a Blender add-on', async () => {
    const { ctx: context, project, agent, downloads } = await compose()
    await rm(join(project, 'project.godot'))
    const install = { action: 'install', id: 'test-trees' }
    const absent = await call(context, agent, TOOL_NAME, install)
    expect(absent.isError && absent.error.info).toMatchObject({ name: 'GameAddonError', code: 'GAME_ADDON_PROJECT_NOT_FOUND' })
    expect(text(absent)).toContain('No project.godot or .uproject file')
    await writeFile(join(project, 'A.uproject'), '{}')
    await writeFile(join(project, 'B.uproject'), '{}')
    const ambiguous = await call(context, agent, TOOL_NAME, { ...install, project })
    expect(ambiguous.isError && ambiguous.error.info).toMatchObject({ name: 'GameAddonError', code: 'GAME_ADDON_PROJECT_NOT_FOUND' })
    expect(text(ambiguous)).toContain('Several game projects')
    expect((await context.gameAddons.project(project, signal)).projectDir).toBeUndefined()
    expect(downloads.requests).toEqual([])
    expect(await readdir(project)).not.toContain('.wasdengine')
  })

  it('installs several add-ons in one call with one import of the project, and lists each one\'s guide as a skill', async () => {
    const { ctx: context, project, agent, imports, asked } = await compose()
    const installed = await call(context, agent, TOOL_NAME, { action: 'install', ids: ['test-camera', 'test-rig', 'test-trees'] })
    expect(installed.isError).toBe(false)
    expect(text(installed)).toMatch(new RegExp(`^Installed 3 add-ons in ${project.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&')} and imported the project once\\.\n`, 'u'))
    // The camera's entry asks for a second pass of the one import.
    expect(imports).toEqual([project, project])
    expect((await guideNames(context, project, agent)).sort()).toEqual(['test-camera', 'test-rig', 'test-trees'])
    expect(asked).toEqual([])
  })

  it('does not start with a batchChars below its resultChars, and takes no resultChars below 1,024', async () => {
    await expect(compose(undefined, undefined, undefined, undefined, { resultChars: 9000, batchChars: 8192 }))
      .rejects.toThrow('Game add-ons plugin: batchChars (8192) must be at least resultChars (9000), since a result that joins several add-ons holds one whole result each.')
    const required = { catalogDir: '/unused/catalog', dataRoot: '/unused/data', blenderStore: '/unused/store' }
    expect(() => GameAddons.Config({ ...required, resultChars: 1023, batchChars: 2048 })).toThrow('$.resultChars expected number >= 1024 but got 1023')
    expect(GameAddons.Config({ ...required, resultChars: 1024, batchChars: 2048 }).resultChars).toBe(1024)
  })

  it('serves the Add-ons dialog: every add-on with its switch, and its presence in the Workspace folder\'s project when there is one', async () => {
    const { ctx: context, project, agent } = await compose()
    const workspace = join(project, '..')
    await call(context, agent, TOOL_NAME, { action: 'install', id: 'test-rig' })
    const view = await context.gameAddons.project(workspace, signal)
    expect(view.projectDir).toBe(project)
    expect(view.addons.map(addon => [addon.id, addon.allowed, addon.presence?.state])).toEqual([
      ['other-camera', true, 'absent'], ['test-camera', true, 'absent'], ['test-rig', true, 'installed'], ['test-trees', true, 'absent'],
    ])
    const empty = join(dir!.root, 'empty')
    await mkdir(empty)
    const outside = await context.gameAddons.project(empty, signal)
    expect(outside.projectDir).toBeUndefined()
    expect(outside.addons.map(addon => [addon.id, addon.presence])).toEqual([
      ['other-camera', undefined], ['test-camera', undefined], ['test-rig', undefined], ['test-trees', undefined],
    ])
    await expect(context.gameAddons.project('relative', signal)).rejects.toThrow(/absolute path/u)
    await expect(context.gameAddons.setAllowed('nope', false)).rejects.toMatchObject({ code: 'game-addons/unknown-addon' })
    // Without the Loader's Settings service, a switch cannot be saved.
    await expect(context.gameAddons.setAllowed('test-camera', false)).rejects.toMatchObject({ code: 'game-addons/settings-unavailable' })
  })

  it('keeps an add-on that the user turned off out of the prompt, the tool, the guides, the Blender index, and the graphics review\'s list', async () => {
    const { ctx: context, project, agent, config, downloads } = await compose(undefined, undefined, { 'test-camera': false, 'test-rig': false, 'test-trees': true })
    const entries = (await loadCatalog(config.catalogDir)).entries
    expect(await promptSection(context)).toBe(sessionPrompt(entries.filter(entry => entry.id !== 'test-camera' && entry.id !== 'test-rig')))
    expect(context.gameAddons.allowedEntries().map(entry => entry.id)).toEqual(['other-camera', 'test-trees'])
    const refused = await call(context, agent, TOOL_NAME, { action: 'install', id: 'test-camera' })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain('The user turned Test Camera (test-camera) off in WASD Engine\'s Add-ons dialog, so agents cannot use it.')
    expect(downloads.requests).toEqual([])
    // A copy that someone put into addons/ by hand gets no guide either.
    await mkdir(join(project, 'addons', 'test_camera'), { recursive: true })
    expect(await guideNames(context, project, agent)).toEqual([])
    const index = JSON.parse(await readFile(join(config.blenderStore, STORE_INDEX), 'utf8')) as { addons: Record<string, Record<string, unknown>> }
    expect(index.addons['test-rig']).toMatchObject({ allowed: false })
    expect(index.addons['test-trees']).not.toHaveProperty('allowed')
  })

  it('withdraws its tool, prompt section, guides, and game MCP provider with its fiber', async () => {
    const { ctx: context, fiber, project, agent, providers } = await compose()
    expect(providers).toEqual(['game'])
    await call(context, agent, TOOL_NAME, { action: 'install', id: 'test-rig' })
    expect(await guideNames(context, project, agent)).toEqual(['test-rig'])
    expect(await promptSection(context)).toBeDefined()
    await fiber.dispose()
    expect(context.tools.get(TOOL_NAME)).toBeUndefined()
    expect(context.tools.get('game_create_human')).toBeUndefined()
    expect(await promptSection(context)).toBeUndefined()
    expect(await guideNames(context, project, agent)).toEqual([])
    expect(providers).toEqual([])
  })

  it('replaces at its start a store index that names setup scripts in the catalog, as earlier versions wrote it', async () => {
    const root = await scratch('setup-catalog')
    try {
      const catalogDir = await writeCatalog(root.root, entriesWithTreeAssets())
      await writeFile(join(catalogDir, 'test-trees', 'setup.py'), 'def setup(module, assets):\n    pass\n')
      // 0.1.1 and 0.1.2 indexed the catalog file, which the Desktop app keeps inside app.asar, where Blender's Python
      // cannot read it.
      const stale = '/Applications/WASD Engine.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-web-app/wasdengine/addons/test-trees/setup.py'
      const { config } = await compose(catalogDir, async ({ blenderStore }) => {
        await mkdir(blenderStore, { recursive: true })
        await writeFile(join(blenderStore, STORE_INDEX), `${JSON.stringify({ format: 1, addons: { 'test-trees': { module: 'test_trees', kind: 'extension', version: '2.0.0', setup: stale } } })}\n`)
      })
      const setup = (JSON.parse(await readFile(join(config.blenderStore, STORE_INDEX), 'utf8')) as { addons: Record<string, { setup?: string }> }).addons['test-trees']?.setup
      expect(setup).toBe(join(config.blenderStore, STORE_SETUP_DIR, 'test-trees', 'setup.py'))
      expect(await readFile(setup ?? '', 'utf8')).toBe('def setup(module, assets):\n    pass\n')
    } finally {
      await root.cleanup()
    }
  })

  it('brings a store folder that an earlier catalog filled up to the catalog in the background of its start', async () => {
    const held = Promise.withResolvers<undefined>()
    const { ctx: context, config, downloads } = await compose(undefined, async ({ blenderStore }) => {
      await leaveEarlierTrees(blenderStore)
      const served = vi.mocked(globalThis.fetch).getMockImplementation()!
      vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
        await held.promise
        return await served(input, init)
      })
    })
    const installed = join(config.blenderStore, 'test_trees')
    // The start did not wait for the download.
    expect(await readFile(join(installed, '__init__.py'), 'utf8')).toBe('# version 1\n')
    held.resolve(undefined)
    await vi.waitFor(async () => { expect(JSON.parse(await readFile(join(installed, STORE_MARKER), 'utf8'))).toMatchObject({ version: '2.0.0' }) })
    expect(await readFile(join(installed, '__init__.py'), 'utf8')).toBe('def register():\n    pass\n\ndef unregister():\n    pass\n')
    expect(downloads.requests).toEqual([URLS.trees])
    expect(warnings(context)).toEqual([])
  })

  it('ends the store\'s refresh when it stops, leaving the folder as it was', async () => {
    const { fiber, config } = await compose(undefined, async ({ blenderStore }) => {
      await leaveEarlierTrees(blenderStore)
      // A download that only a cancellation ends.
      vi.mocked(globalThis.fetch).mockImplementation(async (_input, init) => await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(init.signal?.reason as Error) }, { once: true })
      }))
    })
    await vi.waitFor(() => { expect(globalThis.fetch).toHaveBeenCalled() })
    await fiber.dispose()
    const installed = join(config.blenderStore, 'test_trees')
    expect(await readFile(join(installed, '__init__.py'), 'utf8')).toBe('# version 1\n')
    expect((await readdir(config.blenderStore)).filter(name => name.startsWith('.staging-'))).toEqual([])
  })

  it('keeps a store folder that could not follow the catalog, and logs which', async () => {
    const { ctx: context, config } = await compose(undefined, async ({ blenderStore }) => {
      await leaveEarlierTrees(blenderStore)
      vi.mocked(globalThis.fetch).mockRejectedValue(new Error('offline'))
    })
    // A download tries twice, a second apart.
    await vi.waitFor(() => {
      expect(warnings(context)).toEqual([
        `game-addons: the Blender add-on store keeps an earlier version of Test Trees, which could not be updated to 2.0.0: Cannot reach the archive at ${URLS.trees}: offline`,
      ])
    }, { timeout: 4000 })
    expect(await readFile(join(config.blenderStore, 'test_trees', '__init__.py'), 'utf8')).toBe('# version 1\n')
  })

  it('starts and stops beside a store folder that it cannot read, and deletes what nothing needs of earlier downloads', async () => {
    const leftPart = (sha256: string): string => `${sha256}.zip.${2 ** 30}.part`
    const trees = leftPart(pin(URLS.trees, TREES_ARCHIVE, '').sha256)
    const { ctx: context, fiber, config } = await compose(undefined, async ({ dataRoot, blenderStore }) => {
      // A folder where the trees extension's marker belongs.
      await mkdir(join(blenderStore, 'test_trees', STORE_MARKER), { recursive: true })
      await mkdir(join(dataRoot, 'archives'), { recursive: true })
      for (const name of [trees, leftPart('a'.repeat(64))]) await writeFile(join(dataRoot, 'archives', name), 'part')
    })
    await vi.waitFor(async () => { expect(await readdir(join(config.dataRoot, 'archives'))).toEqual([trees]) })
    const kept = /^game-addons: the Blender add-on store keeps an earlier version of Test Trees, /u
    await vi.waitFor(() => { expect(warnings(context)).toEqual([expect.stringMatching(kept)]) })
    await fiber.dispose()
  })

  it('logs a clean-up of earlier downloads that failed, and still stops', async () => {
    vi.spyOn(GameAddonManager.prototype, 'removeAbandonedDownloads').mockRejectedValue(new Error('EIO: i/o error, scandir'))
    const { ctx: context, fiber } = await compose()
    await vi.waitFor(() => {
      expect(warnings(context)).toEqual(['game-addons: what earlier runs left of downloads in the archive cache could not be deleted: EIO: i/o error, scandir'])
    })
    await fiber.dispose()
  })

  it('shows the set-up of WASD Engine\'s tools what a call downloads, and withdraws its tools with its fiber', async () => {
    const root = await scratch('game-tool-setup-catalog')
    try {
      const { ctx: context, fiber, agent, downloads, seen, serve, closeWindow } = await composeWithSetup(root.root)
      // Nothing installs by itself here, so the set-up shows nothing until a call needs a tool.
      await vi.waitFor(() => { expect(seen).toEqual([{ items: [] }]) })
      const installing = call(context, agent, TOOL_NAME, { action: 'install', id: 'test-camera' })
      const calls = { prefix: TOOL_NAME, naming: ['test-camera'] }
      await vi.waitFor(() => { expect(seen.at(-1)).toEqual({ items: [{ id: 'animations', state: 'downloading', receivedBytes: 0, totalBytes: CAMERA_ARCHIVE.byteLength, calls }] }) })
      serve()
      expect((await installing).isError).toBe(false)
      await vi.waitFor(() => { expect(seen.at(-1)?.items).toMatchObject([{ id: 'animations', state: 'ready' }]) })
      expect(downloads.requests).toEqual([URLS.camera])
      await fiber.dispose()
      await vi.waitFor(() => { expect(seen.at(-1)).toEqual({ items: [] }) })
      await closeWindow()
    } finally {
      await root.cleanup()
    }
  })

  it('goes on with the set-up\'s download after the user stopped the call that began it', async () => {
    const root = await scratch('game-tool-setup-stopped')
    try {
      const { ctx: context, agent, downloads, seen, serve, closeWindow } = await composeWithSetup(root.root)
      const stop = new AbortController()
      const installing = call(context, agent, TOOL_NAME, { action: 'install', id: 'test-camera' }, stop.signal)
      await vi.waitFor(() => { expect(seen.at(-1)?.items).toMatchObject([{ id: 'animations', state: 'downloading' }]) })
      stop.abort(new Error('The user pressed Stop.'))
      expect((await installing).isError).toBe(true)
      serve()
      await vi.waitFor(() => { expect(seen.at(-1)?.items).toMatchObject([{ id: 'animations', state: 'ready' }]) })
      expect(downloads.requests).toEqual([URLS.camera])
      await closeWindow()
    } finally {
      await root.cleanup()
    }
  })

  it('leaves the Godot add-ons out of the set-up while agents get no Godot tools, and installs them once the choice changes', async () => {
    const root = await scratch('game-tool-setup-engines')
    try {
      const entries = editableCatalogEntries()
      entries['test-camera']!.toolSetup = 'animations'
      const { ctx: context, downloads } = await compose(await writeCatalog(root.root, entries))
      let godot = false
      context.provide('gameEngines', { offers: (id: string) => id !== 'godot' || godot } as never)
      // As in the Desktop app, what is missing installs once a window follows the set-up.
      await context.plugin(ToolSetup, { background: true })
      const closed = new AbortController()
      const seen: ToolSetupView[] = []
      const following = (async () => { for await (const view of context.toolSetup.follow(closed.signal)) seen.push(view) })()
      await vi.waitFor(() => { expect(seen.at(-1)).toEqual({ items: [] }) })
      expect(downloads.requests).toEqual([])
      godot = true
      context.emit('game-engines/changed')
      await vi.waitFor(() => { expect(seen.at(-1)?.items).toMatchObject([{ id: 'animations', state: 'ready' }]) })
      expect(downloads.requests).toEqual([URLS.camera])
      closed.abort()
      await following
    } finally {
      await root.cleanup()
    }
  })

  it('shows a guide that goes with the add-ons through its tool and lists it in the game MCP provider\'s instructions', async () => {
    const root = await scratch('guides')
    try {
      await mkdir(join(root.root, 'look'))
      await writeFile(join(root.root, 'look', 'SKILL.md'), '---\nname: test-look\ndescription: Make a game look finished.\n---\n\nFrame it with `test-camera`.\n')
      const { ctx: context, agent, instructions } = await compose(undefined, undefined, undefined, [join(root.root, 'look', 'SKILL.md')])
      expect(text(await call(context, agent, TOOL_NAME, { action: 'guide', id: 'test-look' }))).toBe('Frame it with `test-camera`.')
      expect(text(await call(context, agent, TOOL_NAME, { action: 'search' }))).toContain('\n- test-look: Make a game look finished.')
      expect(instructions.get('game')).toContain('read it with action guide and its name as id:\n- test-look: Make a game look finished.')
    } finally {
      await root.cleanup()
    }
  })

  it('does not start with a guide it cannot read', async () => {
    await expect(compose(undefined, undefined, undefined, ['/nonexistent/look/SKILL.md'])).rejects.toThrow(/Cannot read the guide \/nonexistent\/look\/SKILL\.md/u)
  })

  it('does not start with an invalid catalog', async () => {
    const root = await scratch('bad-catalog')
    try {
      const entries = editableCatalogEntries()
      ;(entries['test-camera'] as Record<string, unknown>).conflicts = ['missing']
      const catalogDir = await writeCatalog(root.root, entries)
      await expect(compose(catalogDir)).rejects.toThrow(/conflict missing is not another catalog add-on/u)
    } finally {
      await root.cleanup()
    }
  })
})

/**
 * Hold a new project's preparation as another run of this process does.
 * @returns the path of the lock file, whose removal ends it.
 */
async function holdPreparation(project: string): Promise<string> {
  const lock = join(project, '.wasdengine', 'visuals.pending.lock')
  await writeFile(lock, `${String(process.pid)}\n`)
  return lock
}

describe('first play with the shipped lighting add-on', () => {
  it('leaves imported projects alone and installs once across concurrent first runs in new folders', async () => {
    const game = await compose(CATALOG_DIR)
    const file = join(game.project, 'project.godot')
    const original = await readFile(file, 'utf8')
    const prepare = () => game.ctx.parallel('godot/prepare-project', game.project, signal)
    await prepare()
    expect(await readFile(file, 'utf8')).toBe(original)
    await game.ctx.parallel('workspace/game-project-created', game.project)
    await Promise.all([prepare(), prepare()])
    const configured = await readFile(file, 'utf8')
    expect(configured.match(/WasdVisuals="\*res:\/\/addons\/wasd_look\/visuals.gd"/gu)).toHaveLength(1)
    expect(game.imports).toEqual([game.project])
    for (const name of ['landscape.gd', 'daylight.gd', 'composition.gd', 'outdoors.gd', 'shot_review.gd', 'leaf.gdshader', 'ground.gdshader']) {
      expect(await readFile(join(game.project, 'addons', 'wasd_look', name), 'utf8')).toBe(
        await readFile(join(CATALOG_DIR, 'wasd-look', 'addon', name), 'utf8'),
      )
    }
    await writeFile(file, original)
    await prepare()
    expect(await readFile(file, 'utf8')).toBe(original)
    expect(game.imports).toHaveLength(1)
  })

  it('lets a run wait while another one installs and imports, for longer than file work takes', async () => {
    const game = await compose(CATALOG_DIR)
    const imported = Promise.withResolvers<undefined>()
    const importProject = vi.spyOn(game.ctx.get('godot')!, 'importProject').mockImplementation(async () => {
      await imported.promise
      return { issues: [] }
    })
    await game.ctx.parallel('workspace/game-project-created', game.project)
    const prepare = () => game.ctx.parallel('godot/prepare-project', game.project, signal)
    const first = prepare()
    await vi.waitFor(() => { expect(importProject).toHaveBeenCalledOnce() })
    // The clock moves by a second each time the waiting run looks at it.
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => { now += 1000; return now })
    const second = prepare()
    const settled = vi.fn()
    void second.then(settled, settled)
    await vi.waitFor(() => { expect(clock.mock.calls.length > 6 || settled.mock.calls.length > 0).toBe(true) }, { timeout: 4000 })
    expect(settled).not.toHaveBeenCalled()
    imported.resolve(undefined)
    await Promise.all([first, second])
    expect(importProject).toHaveBeenCalledOnce()
    await expect(readFile(join(game.project, '.wasdengine', 'visuals.pending'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('installs in the run that waited when the other one ended without installing', async () => {
    const game = await compose(CATALOG_DIR)
    await game.ctx.parallel('workspace/game-project-created', game.project)
    const lock = await holdPreparation(game.project)
    const waiting = game.ctx.parallel('godot/prepare-project', game.project, signal)
    await rm(lock)
    await waiting
    expect(game.imports).toEqual([game.project])
  })

  it('fails a run that waited prepareWaitMs for another one', async () => {
    const game = await compose(CATALOG_DIR, undefined, undefined, undefined, { prepareWaitMs: 50 })
    await game.ctx.parallel('workspace/game-project-created', game.project)
    await holdPreparation(game.project)
    await expect(game.ctx.parallel('godot/prepare-project', game.project, signal)).rejects.toMatchObject({
      errors: [expect.objectContaining({ code: 'FILE_LOCK_TIMEOUT' })],
    })
    expect(game.imports).toEqual([])
  })

  it('respects the add-on switch', async () => {
    const game = await compose(CATALOG_DIR, undefined, { 'wasd-look': false })
    await game.ctx.parallel('workspace/game-project-created', game.project)
    await game.ctx.parallel('godot/prepare-project', game.project, signal)
    expect(game.imports).toEqual([])
    await expect(readFile(join(game.project, '.wasdengine', 'visuals.pending'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps a project that explicitly disables lighting unchanged', async () => {
    const game = await compose(CATALOG_DIR)
    const file = join(game.project, 'project.godot')
    const manual = '[wasd]\nvisuals/enabled=false\n'
    await writeFile(file, manual)
    await game.ctx.parallel('workspace/game-project-created', game.project)
    await game.ctx.parallel('godot/prepare-project', game.project, signal)
    expect(await readFile(file, 'utf8')).toBe(manual)
    expect(game.imports).toEqual([])
  })
})

describe('game_create_human', () => {
  async function cast(unreal = true, enabled = true) {
    const catalog = await scratch('cast')
    const rig = editableCatalogEntries()['test-rig']!
    let current
    try {
      current = await compose(await writeCatalog(catalog.root, { mpfb: { ...rig, id: 'mpfb' } }), undefined, { mpfb: enabled })
    } catch (error) {
      await catalog.cleanup()
      throw error
    }
    current.ctx.effect(() => () => catalog.cleanup(), 'cast test catalog')
    const { ctx: context, agent, project } = current
    if (unreal) {
      await rm(join(project, 'project.godot'))
      await writeFile(join(project, 'Cast.uproject'), '{}')
    }
    const build = vi.fn(async (path: string) => {
      await writeFile(path, 'glTF')
      return { path, bones: 55, expressions: 15, triangles: 12345, bytes: 4, credit: 'Asset credit' }
    })
    context.on('game-mcp/make-human', build)
    const run = async (args: Record<string, unknown> = {}, signal?: AbortSignal) =>
      await call(context, agent, 'game_create_human', { name: 'Ari', ...args }, signal)
    return { ...current, build, run }
  }

  it('selects Creator for Unreal, supplies a complete character and returns the verified assets without installing Blender add-ons', async () => {
    const { ctx: context, project, agent, run, build } = await cast(true, false)
    const reply = { ok: true, character: '/Game/MetaHumans/Ari/Source/Ari', blueprint: '/Game/MetaHumans/Ari/BP_Ari', preset: 'Ada' } as const
    const create = vi.fn(async () => await Promise.resolve(reply))
    context.on('game-mcp/unreal-human', create)
    const result = await run()
    expect(create).toHaveBeenCalledWith(project, {
      name: 'Ari', preset: 'lead', quality: 'hero', seed: 1405058614, age: 29, eyes: 'hazel', gender: 'female', hair_color: 'brown', outfit: 'casual',
    }, undefined, expect.any(AbortSignal))
    expect(JSON.parse(text(result))).toEqual({ creator: 'metahuman', quality: 'hero', seed: 1405058614, character: reply.character, blueprint: reply.blueprint, preset: 'Ada' })
    expect(build).not.toHaveBeenCalled()
    expect(await guideNames(context, project, agent)).toEqual([])
  })

  it('uses the same project and appearance in a single automatic fallback, saves credit and imports the resulting skeletal mesh', async () => {
    const { ctx: context, project, run, build } = await cast()
    const mesh = '/Game/People/Ari/SK_Ari'
    context.on('game-mcp/unreal-human', async (folder, spec, glb) => {
      expect(folder).toBe(project)
      expect(spec).toMatchObject({ name: 'Ari', preset: 'runner', seed: 77, eyes: 'blue', age: 34 })
      if (!glb) return { ok: false, reason: 'Install Core Data.' }
      expect(await readFile(glb, 'utf8')).toBe('glTF')
      return { ok: true, mesh }
    })
    const result = await run({ preset: 'runner', age: 34, seed: 77, eyes: 'blue', quality: 'cinematic' })
    expect(JSON.parse(text(result))).toMatchObject({ creator: 'makehuman', quality: 'hero', fallback: 'Install Core Data.', seed: 77, credit: 'Include the text of Models/People/Ari.glb.credits.txt in game credits.', mesh })
    expect(await readFile(join(project, 'Models/People/Ari.glb.credits.txt'), 'utf8')).toBe('Asset credit\n')
    expect(build).toHaveBeenCalledOnce()
    expect(build).toHaveBeenCalledWith(expect.stringMatching(/Ari\.glb$/u), 'unreal', expect.objectContaining({ preset: 'runner', eyes: 'blue' }), expect.anything())
    expect((await run()).isError).toBe(true)
    expect(build).toHaveBeenCalledOnce()
  })

  it('uses MakeHuman directly for Godot and returns the imported resource path', async () => {
    const { ctx: context, project, imports, run, build } = await cast(false)
    const unreal = vi.fn()
    context.on('game-mcp/unreal-human', unreal)
    expect(JSON.parse(text(await run()))).toMatchObject({ creator: 'makehuman', path: 'res://Models/People/Ari.glb', bones: 55, expressions: 15 })
    expect(imports).toEqual([project])
    expect(unreal).not.toHaveBeenCalled()
    expect((await run({ creator: 'metahuman' })).isError).toBe(true)
    expect(build).toHaveBeenCalledOnce()
  })

  it('requires absolute project folders over MCP, keeps named presets intact, and honors local-only requests', async () => {
    const { ctx: context, project, mcpTools, build } = await cast()
    const tool = mcpTools.get('game_create_human')!.definition
    const exec = { signal } as ToolRunContext
    for (const path of [undefined, 'relative']) {
      await expect(tool.execute({ name: 'Ari', ...path === undefined ? {} : { project: path } }, exec)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    }
    const editor = vi.fn(async () => await Promise.resolve({ ok: false, reason: 'Offline' } as const))
    context.on('game-mcp/unreal-human', editor)
    await expect(tool.execute({ project, name: 'Ari', metahuman_preset: 'Ada' }, exec)).rejects.toMatchObject({ code: 'GAME_HUMAN_CREATOR_FAILED' })
    expect(editor).toHaveBeenCalledWith(project, { name: 'Ari', preset: 'lead', seed: 1405058614, quality: 'hero', metahuman_preset: 'Ada' }, undefined, signal)
    expect(build).not.toHaveBeenCalled()
    editor.mockClear()
    const result = await tool.execute({ project, name: 'Ari', creator: 'makehuman' }, exec)
    expect(result).toMatchObject({ creator: 'makehuman', note: expect.stringContaining('Offline') as string })
    expect(editor).toHaveBeenCalledOnce()
    expect(editor).toHaveBeenCalledWith(project, expect.anything(), expect.stringMatching(/Ari\.glb$/u), signal)
  })

  it('rejects bad names and dimensions, occupied native paths, strict Creator failure and cancellation without substituting another human', async () => {
    const { ctx: context, run, build } = await cast()
    const controller = new AbortController()
    const editor = vi.fn()
      .mockResolvedValueOnce({ ok: false, reason: 'Already exists', fallback: false })
      .mockResolvedValueOnce({ ok: false, reason: 'Offline' })
      .mockImplementationOnce(() => {
        controller.abort()
        return Promise.resolve({ ok: false, reason: 'Offline' })
      })
    context.on('game-mcp/unreal-human', editor)
    for (const args of [{ name: '../Escape' }, { name: 'NUL' }, { age: 128 }, { seed: 2147483648 }, { creator: 'makehuman', metahuman_preset: 'Ada' }]) {
      const result = await run(args)
      expect(result.isError && result.error.info).toMatchObject({ code: 'INVALID_ARGS' })
    }
    expect(editor).not.toHaveBeenCalled()
    for (const args of [{}, { creator: 'metahuman' }]) {
      const failed = await run(args)
      expect(failed.isError && failed.error.info).toMatchObject({ code: 'GAME_HUMAN_CREATOR_FAILED' })
    }
    expect((await run({}, controller.signal)).isError).toBe(true)
    expect(build).not.toHaveBeenCalled()
  })

  it('varies unnamed seeds across the cast and preserves an existing credits file', async () => {
    const { run, project } = await cast(false)
    const folder = join(project, 'Models/People')
    await mkdir(folder, { recursive: true })
    const path = join(folder, 'Ari.glb.credits.txt')
    await writeFile(path, 'Credits in progress')
    expect(JSON.parse(text(await run()))).toMatchObject({ seed: 1405058614, credit: 'Asset credit' })
    expect(await readFile(path, 'utf8')).toBe('Credits in progress')
    expect(JSON.parse(text(await run({ name: 'Rowan' })))).toMatchObject({ seed: 812872263 })
  })

  it('respects the MakeHuman switch even when the Unreal provider is absent', async () => {
    const { run, build } = await cast(true, false)
    const result = await run()
    expect(result.isError && result.error.info).toMatchObject({ code: 'GAME_ADDON_PERMISSION_DENIED' })
    expect(text(result)).toContain('MakeHuman is turned off')
    expect(build).not.toHaveBeenCalled()
  })
})
