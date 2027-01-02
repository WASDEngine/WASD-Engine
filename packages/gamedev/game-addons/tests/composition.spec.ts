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
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chmod, cp, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { Context, type Events } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent, type Model } from '@deepseek-ai/dsh-agent'
import { createGodotProject, newGodotProject } from '@deepseek-ai/dsh-godot/src/new-project.ts'
import { createInboxStub, createUnpublishedSession, MemorySessionDataService, provideWorkingDirectoryFixture, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type {
  CharacterFiles, CharacterSpec, GameMcpProvider, GameMcpTool, HumanSpec, MakeCharacterResult, MakeHumanResult, UnrealHumanResult,
} from '@deepseek-ai/dsh-game-mcp'
import ToolSetup, { type ToolSetupView } from '@deepseek-ai/dsh-game-tool-setup'
import ToolRuntime, { type ToolExecutionResult, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog } from '../src/catalog.ts'
import { fileHashes } from '../src/files.ts'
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
  ctx.provide('godot', {
    importProject: (projectDir: string) => { imports.push(projectDir); return Promise.resolve({ issues: [] }) },
    createProject: (projectDir: string) => createGodotProject(projectDir, '4.8'),
  } as never)
  const asked: ApprovalRequest[] = []
  ctx.provide('approval', { config: { policy: 'ask' }, overrideOf: () => undefined, request: (request: ApprovalRequest) => { asked.push(request); return Promise.resolve('rejected') } } as never)
  // The user has images on, which the character tool needs.
  const turnOffImages = ctx.provide('gameImages', {})
  const providers: string[] = []
  const mcpTools = new Map<string, GameMcpTool>()
  const instructions = new Map<string, string | undefined>()
  /** The names of the tools that connected agents have now. */
  let connectedTools = (): string[] => []
  ctx.provide('gameMcp', {
    provide: (provider: GameMcpProvider) => {
      connectedTools = () => provider.tools().map(tool => tool.name)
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
  return {
    ctx, fiber, project, agent, downloads, imports, config, providers, mcpTools, instructions, asked, turnOffImages,
    connectedTools: () => connectedTools(),
  }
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

  it('keeps manual copies in place for MCP and applies just the removal or update the owner reviewed', async () => {
    const { ctx: context, project, mcpTools } = await compose()
    const id = 'test-camera'
    const file = join(project, 'addons', 'test_camera', 'mine.gd')
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, 'my own script')
    const review = await context.gameAddons.review(project, id, 'install', signal)
    expect(review.verified).toBe(false)
    const mine = review.changes.find(item => item.path === 'mine.gd')
    expect(mine?.change).toBe('delete')
    expect(mine?.patch).toContain('-my own script')
    for (const action of ['install', 'remove']) {
      const tool = mcpTools.get(TOOL_NAME)!
      const args = { action, id, project, replace: true, reviewed: { id, fingerprint: review.fingerprint } }
      await expect(tool.definition.execute(args, { signal } as ToolRunContext)).rejects.toMatchObject({ code: 'GAME_ADDON_LOCALLY_MODIFIED' })
    }
    const owner = context.gameAddons
    await expect(owner.applyReview(project, id, 'remove', review.fingerprint, signal)).rejects.toMatchObject({ code: 'GAME_ADDON_REVIEW_STALE' })
    await expect(owner.applyReview(project, id, 'install', '', signal)).rejects.toMatchObject({ code: 'game-addons/invalid-review' })
    expect(await readFile(file, 'utf8')).toBe('my own script')
    expect((await owner.applyReview(project, id, 'install', review.fingerprint, signal)).join(' ')).toContain('.wasdengine/backups/test-camera/')
    await writeFile(file, 'another change')
    const removal = await owner.review(project, id, 'remove', signal)
    expect(removal.verified).toBe(true)
    const [backup] = await owner.applyReview(project, id, 'remove', removal.fingerprint, signal)
    expect(await readFile(join(project, backup!, 'addons/test_camera/mine.gd'), 'utf8')).toBe('another change')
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
    const { args } = await tool.prepare!({ action: 'install', id: 'test-trees', project: game }, { signal, client, session: vi.fn(), reveal: vi.fn(), projects: [], tasks: { open: vi.fn(), find: vi.fn() } })
    const connected = await tool.definition.execute(args, { signal } as ToolRunContext)
    expect(connected).toMatchObject({ action: 'install', projectDir: game, install: { imported: false } })
    expect(await guideNames(context, project, agent)).toEqual(['test-trees'])
    expect(downloads.requests).toEqual([URLS.trees])
    expect(imports).toEqual([])
    expect(await readFile(join(game, 'Coast.uproject'), 'utf8')).toBe('{}')
    expect(await readdir(game)).not.toContain('project.godot')
  })

  it('starts a Godot project for a game without one, in the working directory or the folder that a call names, and keeps the add-on\'s settings in it', async () => {
    const { ctx: context, project, agent, imports, mcpTools } = await compose()
    await rm(join(project, 'project.godot'))
    await mkdir(join(project, 'scripts'))
    const file = join(project, 'project.godot')
    const { text: fresh, settings } = newGodotProject('game', '4.8')
    const installed = await call(context, agent, TOOL_NAME, { action: 'install', id: 'test-camera' })
    expect(installed.isError).toBe(false)
    expect(text(installed)).toContain(`Wrote project.godot in ${project}, which had none, with ${settings}. Edit that file`)
    const written = await readFile(file, 'utf8')
    expect(written.startsWith(fresh.trimEnd())).toBe(true)
    expect(written).toContain('TestCameraManager="*res://addons/test_camera/manager.gd"')
    expect(imports).toEqual([project, project])
    expect(await guideNames(context, project, agent)).toEqual(['test-camera'])
    expect(text(await call(context, agent, TOOL_NAME, { action: 'install', id: 'test-rig' }))).not.toContain('Wrote project.godot')

    // A folder of the game that holds none is no new game; a connected agent names a new one by its absolute path.
    const inside = await call(context, agent, TOOL_NAME, { action: 'install', id: 'test-camera', project: 'scripts' })
    expect(inside.isError && inside.error.info).toMatchObject({ name: 'NoGameProjectError', code: 'GAME_ADDON_PROJECT_NOT_FOUND' })
    expect(text(inside)).toContain('lies in the game project')
    const other = join(project, '..', 'second game')
    await mkdir(other)
    const tool = mcpTools.get(TOOL_NAME)!
    for (const named of [other, join(other, 'project.godot')]) {
      await rm(join(other, 'project.godot'), { force: true })
      const { args } = await tool.prepare!({ action: 'install', id: 'test-rig', project: named }, { signal, client: { id: 'agent', title: 'Agent' }, session: vi.fn(), reveal: vi.fn(), projects: [], tasks: { open: vi.fn(), find: vi.fn() } })
      expect(await tool.definition.execute(args, { signal } as ToolRunContext)).toMatchObject({ action: 'install', projectDir: other, install: { started: settings } })
      expect(await readFile(join(other, 'project.godot'), 'utf8')).toBe(newGodotProject('second game', '4.8').text)
    }
  })

  it('takes the project that it started away again when it installed nothing, unless something changed it', async () => {
    const { ctx: context, project, agent, mcpTools } = await compose()
    const file = join(project, 'project.godot')
    await rm(file)
    const unknown = await call(context, agent, TOOL_NAME, { action: 'install', id: 'nope' })
    expect(unknown.isError && unknown.error.info).toMatchObject({ code: 'GAME_ADDON_NOT_FOUND' })
    expect(await readdir(project)).not.toContain('project.godot')
    // The download fails, and the agent edits the file while it runs.
    vi.mocked(globalThis.fetch).mockImplementation(async () => {
      await writeFile(file, `${await readFile(file, 'utf8')}\n[wasd]\n`)
      return new Response('gone', { status: 404 })
    })
    await expect(mcpTools.get(TOOL_NAME)!.definition.execute({ action: 'install', id: 'test-camera', project }, { signal } as ToolRunContext)).rejects.toMatchObject({ code: 'GAME_ADDON_DOWNLOAD_FAILED' })
    expect(await readFile(file, 'utf8')).toMatch(/\n\[wasd\]\n$/u)
  })

  it('goes on in the project that another call started meanwhile, and leaves it there', async () => {
    const { ctx: context, project, agent } = await compose()
    const file = join(project, 'project.godot')
    await rm(file)
    vi.spyOn(context.get('godot') as { createProject: (dir: string) => Promise<unknown> }, 'createProject').mockImplementation(async (projectDir) => {
      await createGodotProject(projectDir, '4.8')
      return undefined
    })
    const failed = await call(context, agent, TOOL_NAME, { action: 'install', id: 'nope' })
    expect(failed.isError && failed.error.info).toMatchObject({ code: 'GAME_ADDON_NOT_FOUND' })
    expect(await readFile(file, 'utf8')).toBe(newGodotProject('game', '4.8').text)
    const installed = await call(context, agent, TOOL_NAME, { action: 'install', id: 'test-camera' })
    expect(installed.isError).toBe(false)
    expect(text(installed)).not.toContain('Wrote project.godot')
  })

  it.each([
    { engines: ['unreal'], id: 'test-camera', starts: false },
    { engines: ['unreal'], id: 'test-trees', starts: false },
    { engines: ['godot', 'unreal'], id: 'test-trees', starts: false },
    { engines: ['godot', 'unreal'], id: 'test-camera', starts: true },
    { engines: ['godot'], id: 'test-trees', starts: true },
  ])('starts a Godot project for $id with the tools of $engines: $starts', async ({ engines, id, starts }) => {
    const { ctx: context, project, agent, downloads } = await compose()
    context.provide('gameEngines', { offers: (engine: string) => engines.includes(engine) } as never)
    await rm(join(project, 'project.godot'))
    const result = await call(context, agent, TOOL_NAME, { action: 'install', id })
    expect([result.isError, (await readdir(project)).includes('project.godot')]).toEqual([!starts, starts])
    if (starts) return
    expect(result.isError && result.error.info).toMatchObject({ code: 'GAME_ADDON_PROJECT_NOT_FOUND' })
    expect(text(result)).toContain('No project.godot or .uproject file')
    expect(downloads.requests).toEqual([])
  })

  it('requires a single nearest game before installing a Blender add-on', async () => {
    const { ctx: context, project, agent, downloads } = await compose()
    context.provide('gameEngines', { offers: () => true } as never)
    await rm(join(project, 'project.godot'))
    const install = { action: 'install', id: 'test-trees' }
    const absent = await call(context, agent, TOOL_NAME, install)
    expect(absent.isError && absent.error.info).toMatchObject({ name: 'NoGameProjectError', code: 'GAME_ADDON_PROJECT_NOT_FOUND' })
    expect(text(absent)).toContain('No project.godot or .uproject file')
    // A game without a project has no add-ons, which a list says instead of failing.
    const listed = await call(context, agent, TOOL_NAME, { action: 'list' })
    expect([listed.isError, text(listed)]).toEqual([false, `No project.godot or .uproject file in ${project} or the 3 folder levels below it. Pass the project folder. A game without a project has no add-ons yet; action search finds some.`])
    await writeFile(join(project, 'A.uproject'), '{}')
    await writeFile(join(project, 'B.uproject'), '{}')
    const ambiguous = await call(context, agent, TOOL_NAME, { ...install, project })
    expect(ambiguous.isError && ambiguous.error.info).toMatchObject({ name: 'GameAddonError', code: 'GAME_ADDON_PROJECT_NOT_FOUND' })
    expect(text(ambiguous)).toContain('Several game projects')
    expect((await context.gameAddons.project(project, signal)).projectDir).toBeUndefined()
    expect(downloads.requests).toEqual([])
    expect(await readdir(project)).not.toContain('.wasdengine')
  })

  it('takes the first of two game projects side by side, for the tool, the guides, and the Add-ons dialog alike', async () => {
    const { ctx: context, project, agent } = await compose()
    await rm(join(project, 'project.godot'))
    await writeProject(join(project, 'server'))
    const client = await writeProject(join(project, 'client'))
    const installed = await call(context, agent, TOOL_NAME, { action: 'install', id: 'test-rig' })
    expect(installed.isError).toBe(false)
    expect(text(installed)).toContain(client)
    expect(await guideNames(context, project, agent)).toEqual(['test-rig'])
    const view = await context.gameAddons.project(project, signal)
    expect(view.projectDir).toBe(client)
    expect(view.addons.find(addon => addon.id === 'test-rig')?.presence?.state).toBe('installed')
  })

  it.each(['\\\\host\\share', '//host/share'])('opens no project %s on another computer, for the Session and for a connected agent', async (project) => {
    const { ctx: context, agent, mcpTools, downloads } = await compose()
    const human = { name: 'Ari', project }
    const addons = ['install', 'remove', 'list', 'api'].map(action => ({ action, project, ...action === 'list' ? {} : { id: 'test-trees' } }))
    for (const [name, args] of [['game_create_human', human], ...addons.map(args => [TOOL_NAME, args] as const)] as const) {
      const refused = await call(context, agent, name, args)
      expect(refused.isError && refused.error.info).toMatchObject({ code: 'INVALID_ARGS' })
      expect(text(refused)).toContain(`${project} is a network path; pass a folder on this computer.`)
      await expect(mcpTools.get(name)!.definition.execute(args, { signal } as ToolRunContext)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    }
    // These only add what the project has, so they go on without one.
    for (const args of [{ action: 'search' }, { action: 'guide', id: 'test-trees' }]) {
      const shown = await call(context, agent, TOOL_NAME, { ...args, project })
      expect(shown.isError).toBe(false)
      expect(text(shown)).not.toContain('share')
    }
    expect(downloads.requests).toEqual([])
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
    expect(context.tools.get('game_create_character')).toBeUndefined()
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
      const calls = [{ prefix: TOOL_NAME, naming: ['test-camera'] }]
      await vi.waitFor(() => { expect(seen.at(-1)).toEqual({ items: [{ id: 'animations', state: 'downloading', receivedBytes: 0, totalBytes: CAMERA_ARCHIVE.byteLength, calls }] }) })
      serve()
      expect((await installing).isError).toBe(false)
      await vi.waitFor(() => { expect(seen.at(-1)?.items).toMatchObject([{ id: 'animations', state: 'ready' }]) })
      expect(downloads.requests).toEqual([URLS.camera])
      // The character tool names no add-on in its arguments and waits for MakeHuman all the same.
      expect((await call(context, agent, TOOL_NAME, { action: 'install', id: 'test-trees' })).isError).toBe(false)
      await vi.waitFor(() => {
        expect(seen.at(-1)?.items[0]).toMatchObject({
          id: 'makehuman', state: 'ready', calls: [{ prefix: TOOL_NAME, naming: ['test-trees'] }, { prefix: 'game_create_human' }],
        })
      })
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
  async function cast(unreal = true, enabled = true, helpers?: Record<string, boolean>) {
    const catalog = await scratch('cast')
    const rig = editableCatalogEntries()['test-rig']!
    let current
    try {
      const folder = await writeCatalog(catalog.root, { mpfb: { ...rig, id: 'mpfb' } })
      for (const id of Object.keys(helpers ?? {})) await cp(join(CATALOG_DIR, id), join(folder, id), { recursive: true })
      current = await compose(folder, undefined, { mpfb: enabled, ...helpers })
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
    const build = vi.fn(async (path: string, _engine: string, spec: HumanSpec): Promise<MakeHumanResult> => {
      await writeFile(path, 'glTF')
      return { path, bones: 55, expressions: spec.quality === 'crowd' ? 0 : 67, triangles: 12345, bytes: 4, credit: 'Asset credit' }
    })
    context.on('game-mcp/make-human', build)
    const blender = vi.fn(async (_signal: AbortSignal): Promise<true | undefined> => await Promise.resolve(true))
    context.on('game-mcp/check-make-human', blender)
    /** Let Unreal import a GLB as `imports` does; its Creator has no preset for anyone, which the result counts. */
    const importsOnly = (imports: Events['game-mcp/unreal-human']) => {
      const creator = vi.fn(() => ({ ok: false, reason: 'No local rig' } as const))
      context.on('game-mcp/unreal-human', async (folder, spec, glb, convert, signal) =>
        glb === undefined ? creator() : await imports(folder, spec, glb, convert, signal))
      return creator
    }
    const run = async (args: Record<string, unknown> = {}, signal?: AbortSignal) =>
      await call(context, agent, 'game_create_human', { name: 'Ari', ...args }, signal)
    /** Return once the calls so far have found the one that makes Ari, which refuses several later characters, one after another. */
    const allWait = async () => {
      for (let later = 0; later < 3; later++) {
        const refused = await call(context, agent, 'game_create_character', { name: 'Ari', description: 'A green orc.' })
        expect(text(refused)).toContain('Another call is still making Ari. Wait until it is done, or choose another name.')
      }
    }
    return { ...current, allWait, blender, build, importsOnly, run }
  }

  it('defaults to cinematic with Epic enabled and still honors explicit quality choices', async () => {
    const { ctx: context, run } = await cast()
    context.provide('gameEngines', { offers: () => true, usesMetaHumanCloud: () => true } as never)
    const qualities: string[] = []
    context.on('game-mcp/unreal-human', async (_folder, spec) => {
      qualities.push(spec.quality)
      return { ok: true, character: '/Game/Ada', blueprint: '/Game/BP_Ada' } as const
    })
    expect(JSON.parse(text(await run()))).toMatchObject({ creator: 'metahuman', quality: 'cinematic' })
    expect(JSON.parse(text(await run({ quality: 'hero' })))).toMatchObject({ quality: 'hero' })
    expect(JSON.parse(text(await run({ quality: 'crowd' })))).toMatchObject({ quality: 'crowd' })
    expect(qualities).toEqual(['cinematic', 'hero', 'crowd'])
  })

  it('honors an explicit MakeHuman choice even with a prepared MetaHuman available', async () => {
    const { ctx: context, project, run, build, imports } = await cast(true, true, { 'wasd-face': true, 'wasd-materials': true })
    const paths: (string | undefined)[] = []
    context.on('game-mcp/unreal-human', (_folder, _spec, glb) => {
      paths.push(glb)
      if (glb === undefined) return Promise.resolve({ ok: true, character: '/Game/Ada', blueprint: '/Game/BP_Ada' })
      return Promise.resolve({ ok: true, mesh: '/Game/People/Ari/SK_Ari' })
    })
    // The result names the GLB in the folder that the call knows, such as Z:\\game for \\\\nas\\game.
    const path = join(project, 'models/people/Ari.glb')
    const result: unknown = JSON.parse(text(await run({ creator: 'makehuman' })))
    expect(result).toMatchObject({ creator: 'makehuman', quality: 'hero', bones: 55, expressions: 67, mesh: '/Game/People/Ari/SK_Ari', path })
    expect(result).not.toHaveProperty('fallback')
    expect(build).toHaveBeenCalledOnce()
    expect(paths).toEqual([await realpath(path)])
    expect(imports).toEqual([])
    expect(await readdir(project)).not.toContain('addons')
  })

  it.each([
    { options: {}, makehuman: true },
    { options: { creator: 'auto' }, makehuman: false },
    { options: { creator: 'metahuman' }, makehuman: false },
  ])('uses a prepared MetaHuman without installing Blender add-ons for $options', async ({ options, makehuman }) => {
    const { ctx: context, project, agent, run, build, downloads } = await cast(true, makehuman)
    const reply = { ok: true, character: '/Game/MetaHumans/Ari/Source/Ari', blueprint: '/Game/MetaHumans/Ari/BP_Ari', preset: 'Ada' } as const
    const create = vi.fn(async () => await Promise.resolve(reply))
    context.on('game-mcp/unreal-human', create)
    const result = await run(options)
    expect(create).toHaveBeenCalledOnce()
    expect(create).toHaveBeenCalledWith(project, {
      name: 'Ari', preset: 'lead', quality: 'hero', seed: 1405058614, age: 29, eyes: 'hazel', gender: 'female', hair_color: 'brown', outfit: 'casual',
    }, undefined, false, expect.any(AbortSignal))
    expect(JSON.parse(text(result))).toEqual({ creator: 'metahuman', quality: 'hero', seed: 1405058614, character: reply.character, blueprint: reply.blueprint, preset: 'Ada' })
    expect(build).not.toHaveBeenCalled()
    expect(downloads.requests).toEqual([])
    expect(await readdir(project)).not.toContain('models')
    expect(await guideNames(context, project, agent)).toEqual([])
  })

  it('gives another MetaHuman of a name the next number, and the same call again the one that is there', async () => {
    const { ctx: context, project, run } = await cast()
    const asset = (name: string): string => join(project, `Content/MetaHumans/${name}/BP_${name}.uasset`)
    const create = vi.fn(async (_folder: string, spec: HumanSpec): Promise<UnrealHumanResult> => {
      const folder = `/Game/MetaHumans/${spec.name}`
      if (existsSync(asset(spec.name))) return { ok: false, reason: `${folder} already exists. Choose a new name.`, fallback: false, taken: folder }
      await mkdir(dirname(asset(spec.name)), { recursive: true })
      await writeFile(asset(spec.name), 'asset')
      return { ok: true, character: `${folder}/Source/${spec.name}`, blueprint: `${folder}/BP_${spec.name}`, preset: 'Ada', note: 'The preset retains its age.' }
    })
    context.on('game-mcp/unreal-human', create)
    const person = async (args: Record<string, unknown>) => JSON.parse(text(await run(args))) as Record<string, unknown>
    const ari = await person({})
    expect(ari).toMatchObject({ creator: 'metahuman', blueprint: '/Game/MetaHumans/Ari/BP_Ari', note: 'The preset retains its age.' })
    const green = await person({ eyes: 'green', creator: 'metahuman' })
    expect(green).toMatchObject({
      blueprint: '/Game/MetaHumans/Ari_2/BP_Ari_2', seed: ari.seed, note: '/Game/MetaHumans/Ari exists, so this person is Ari_2. The preset retains its age.',
    })
    expect(create).toHaveBeenCalledTimes(3)
    // Nothing asks the editor for the person that an earlier call made.
    expect(await person({})).toEqual(ari)
    expect(create).toHaveBeenCalledTimes(3)
    expect(await person({ eyes: 'green', creator: 'metahuman' })).toEqual(green)
    expect(create).toHaveBeenCalledTimes(4)
    // Once the user deleted the person, the same call makes it again.
    await rm(asset('Ari'))
    expect(await person({})).toEqual(ari)
    expect(create).toHaveBeenCalledTimes(5)
  })

  it('gives a MakeHuman the next number when the Unreal project has another person of the name, and a character a refusal', async () => {
    const { ctx: context, agent, importsOnly, run, build } = await cast()
    context.on('game-mcp/check-unreal-human', (_folder, name) => Promise.resolve(name === 'Ari' ? '/Game/People/Ari' : undefined))
    importsOnly((_folder, spec) => Promise.resolve({ ok: true, mesh: `/Game/People/${spec.name}/${spec.name}` }))
    expect(JSON.parse(text(await run()))).toMatchObject({
      creator: 'makehuman', mesh: '/Game/People/Ari_2/Ari_2', note: '/Game/People/Ari exists, so this person is Ari_2.',
    })
    expect(build).toHaveBeenCalledOnce()
    const orc = await call(context, agent, 'game_create_character', { name: 'Ari', description: 'A green orc.' })
    expect(text(orc)).toContain('/Game/People/Ari exists. Choose a new name.')
  })

  it('tries the requested look in Creator, then imports a MakeHuman with the original choices when no local preset matches', async () => {
    const { ctx: context, project, run, build } = await cast()
    const spec = { name: 'Ari', preset: 'runner', age: 34, seed: 77, eyes: 'blue', quality: 'cinematic' }
    const mesh = '/Game/People/Ari/SK_Ari'
    const path = join(await realpath(project), 'models/people/Ari.glb')
    const editor = vi.fn(async (_folder: string, _spec: HumanSpec, glb: string | undefined) => {
      if (glb === undefined) return { ok: false, reason: 'No local rig', fallback: true } as const
      return { ok: true, mesh } as const
    })
    context.on('game-mcp/unreal-human', editor)
    const result = await run({ creator: 'auto', ...spec })
    expect(editor).toHaveBeenCalledTimes(2)
    expect(editor).toHaveBeenNthCalledWith(1, project, { ...spec, gender: 'female', hair_color: 'black', outfit: 'sport' }, undefined, false, expect.any(AbortSignal))
    expect(editor).toHaveBeenNthCalledWith(2, project, spec, path, false, expect.any(AbortSignal))
    expect(JSON.parse(text(result))).toMatchObject({ creator: 'makehuman', quality: 'cinematic', seed: 77, credit: 'Include the text of models/people/Ari.glb.credits.txt in game credits.', mesh })
    expect(await readFile(path, 'utf8')).toBe('glTF')
    expect(await readFile(join(project, 'models/people/Ari.glb.credits.txt'), 'utf8')).toBe('Asset credit\n')
    expect(build).toHaveBeenCalledOnce()
    expect(build).toHaveBeenCalledWith(path, 'unreal', spec, expect.anything())
    // Another person of that name gets a number, and Creator has said of it already that it has no preset.
    expect(JSON.parse(text(await run()))).toMatchObject({ creator: 'makehuman', mesh, note: 'models/people/Ari.glb exists, so this person is Ari_2.' })
    expect(editor).toHaveBeenCalledTimes(4)
    expect(editor).toHaveBeenLastCalledWith(
      project, { name: 'Ari_2', preset: 'lead', quality: 'hero', seed: 1405058614 }, path.replace('Ari.glb', 'Ari_2.glb'), false, expect.any(AbortSignal))
  })

  it('makes a MakeHuman beside unsaved work in the Unreal editor and says how to get the MetaHuman, but none for an explicit choice', async () => {
    const { ctx: context, run, build } = await cast()
    const mesh = '/Game/People/Ari/Ari'
    const reason = 'Save the project with unreal_python first.'
    const editor = vi.fn(async (_folder: string, _spec: HumanSpec, glb: string | undefined): Promise<UnrealHumanResult> =>
      await Promise.resolve(glb === undefined ? { ok: false, reason, unsaved: true } : { ok: true, mesh }))
    context.on('game-mcp/unreal-human', editor)
    const strict = await run({ creator: 'metahuman' })
    expect(strict.isError && strict.error.info).toMatchObject({ code: 'GAME_HUMAN_CREATOR_FAILED' })
    expect(text(strict)).toContain(reason)
    expect(build).not.toHaveBeenCalled()
    expect(JSON.parse(text(await run()))).toMatchObject({
      creator: 'makehuman', mesh, note: `Unreal made no MetaHuman. ${reason} The same call with creator: metahuman then tries again, and leaves this human in the project.`,
    })
    // The advice stays before what is left of the import.
    editor.mockResolvedValueOnce({ ok: false, reason, unsaved: true }).mockResolvedValueOnce({ ok: false, reason: 'No rig' })
    expect(JSON.parse(text(await run({ name: 'Sam' })))).toMatchObject({
      note: `Unreal made no MetaHuman. ${reason} The same call with creator: metahuman then tries again, and leaves this human in the project. `
        + 'GLB saved. Import pending. No rig. The same call imports it without building it again.',
    })
    // What the agent cannot change needs no word: the result names the creator.
    editor.mockResolvedValueOnce({ ok: false, reason: 'No local rig' })
    expect(JSON.parse(text(await run({ name: 'Lee' })))).not.toHaveProperty('note')
  })

  it('keeps the rigged GLB when the Unreal provider is absent', async () => {
    const { project, run } = await cast()
    expect(JSON.parse(text(await run()))).toMatchObject({ creator: 'makehuman', note: expect.stringContaining('Import pending') as string })
    expect(await readFile(join(project, 'models/people/Ari.glb'), 'utf8')).toBe('glTF')
  })

  it('stops automatic creation after an unsafe, unexpected, interrupted or cancelled Creator response', async () => {
    const { ctx: context, run, project, build } = await cast()
    const controller = new AbortController()
    const editor = vi.fn()
      .mockResolvedValueOnce({ ok: false, reason: 'Partial assembly', fallback: false })
      .mockResolvedValueOnce({ ok: true, mesh: '/Game/People/Ari/SK_Ari' })
      .mockRejectedValueOnce(new Error('Lost editor connection'))
      .mockImplementationOnce(() => {
        controller.abort()
        return Promise.resolve({ ok: false, reason: 'No local rig', fallback: true })
      })
    context.on('game-mcp/unreal-human', editor)
    expect(text(await run())).toContain('Partial assembly')
    expect(text(await run())).toContain('no assembled Blueprint')
    expect((await run()).isError).toBe(true)
    expect((await run({}, controller.signal)).isError).toBe(true)
    expect(editor).toHaveBeenCalledTimes(4)
    expect(build).not.toHaveBeenCalled()
    expect(await readdir(project)).not.toContain('models')
  })

  it('uses MakeHuman directly for Godot and returns the imported resource path', async () => {
    const { ctx: context, project, imports, run, build } = await cast(false)
    const unreal = vi.fn()
    context.on('game-mcp/unreal-human', unreal)
    expect(JSON.parse(text(await run()))).toMatchObject({ creator: 'makehuman', path: 'res://models/people/Ari.glb', bones: 55, expressions: 67 })
    expect(imports).toEqual([project])
    expect(unreal).not.toHaveBeenCalled()
    expect((await run({ creator: 'metahuman' })).isError).toBe(true)
    expect(build).toHaveBeenCalledOnce()
  })

  it('leaves the project as it is without the Blender tools, and waits for them with no time limit of its own', async () => {
    const { ctx: context, project, run, blender, build } = await cast(false)
    const before = await readdir(project, { recursive: true })
    blender.mockResolvedValueOnce(undefined)
    expect(text(await run())).toContain('MakeHuman needs the WASD Engine Blender tools.')
    blender.mockRejectedValueOnce(new Error('Blender could not be downloaded.'))
    expect(text(await run())).toContain('MakeHuman failed. Blender could not be downloaded.')
    // MakeHuman is an add-on of the project, which its record names.
    expect(await readdir(project, { recursive: true })).toEqual(before)
    expect(build).not.toHaveBeenCalled()
    expect((await run()).isError).toBeFalsy()
    expect(await readFile(join(project, '.wasdengine/addons.json'), 'utf8')).toContain('"mpfb"')
    // Blender and Unreal end what takes too long, and a person may wait for another one first.
    expect(context.tools.get('game_create_human')?.timeoutMs).toBeUndefined()
  })

  it.each(['models', 'Models', 'Models/People', 'models/PEOPLE'])('names the person as the disk does where the project has the folder %s', async (folder) => {
    const { project, run } = await cast(false)
    await mkdir(join(project, folder), { recursive: true })
    const made = JSON.parse(text(await run())) as { path: string; credit: string }
    const names = (await readdir(project, { recursive: true })).map(name => name.split(sep).join('/'))
    // An exported game finds a file only by its exact name, also one that the disk finds by another letter case.
    expect(names).toContain(made.path.slice('res://'.length))
    expect(names).toContain(/^Include the text of (.+) in game credits\.$/u.exec(made.credit)?.[1])
    const other = JSON.parse(text(await run({ preset: 'runner' }))) as { path: string; note: string }
    expect(other.path).toBe(made.path.replace('Ari.glb', 'Ari_2.glb'))
    expect(names).toContain(/^(\S+) exists, so this person is Ari_2\.$/u.exec(other.note)?.[1])
  })

  it('gives another person of a name the next number, and the same call again the person that is there', async () => {
    const { ctx: context, agent, imports, run, build } = await cast(false)
    const person = async (args: Record<string, unknown>) => JSON.parse(text(await run(args))) as Record<string, unknown>
    const ari = await person({})
    expect(ari).not.toHaveProperty('note')
    const green = await person({ eyes: 'green' })
    // The face is the one that the name asked for gives.
    expect(green).toMatchObject({ path: 'res://models/people/Ari_2.glb', seed: ari.seed, note: 'models/people/Ari.glb exists, so this person is Ari_2.' })
    expect(await person({ eyes: 'blue' })).toMatchObject({ path: 'res://models/people/Ari_3.glb', note: 'models/people/Ari.glb exists, so this person is Ari_3.' })
    expect(await person({ name: 'Guard1' })).not.toHaveProperty('note')
    expect(await person({ name: 'Guard1', preset: 'mechanic' })).toMatchObject({ path: 'res://models/people/Guard1_2.glb' })
    const long = `A${'b'.repeat(31)}`
    await person({ name: long })
    expect(await person({ name: long, age: 40 })).toMatchObject({ path: `res://models/people/${long.slice(0, 30)}_2.glb` })
    expect(build).toHaveBeenCalledTimes(7)
    expect(imports).toHaveLength(7)
    expect(await person({})).toEqual(ari)
    expect(await person({ eyes: 'green' })).toEqual(green)
    // A character is drawn anew each time, so it has to get a name of its own.
    const orc = await call(context, agent, 'game_create_character', { name: 'Ari', description: 'A green orc.' })
    expect(text(orc)).toContain('models/people/Ari.glb exists. Choose a new name.')
    expect(build).toHaveBeenCalledTimes(7)
    expect(imports).toHaveLength(7)
  })

  it('gives a person the next number while another call makes a person or a character of its name', async () => {
    const { ctx: context, agent, run, build } = await cast(false)
    const built = Promise.withResolvers<undefined>()
    const make = build.getMockImplementation()!
    build.mockImplementationOnce(async (...args) => {
      await built.promise
      return await make(...args)
    })
    const first = run()
    await vi.waitFor(() => { expect(build).toHaveBeenCalledOnce() })
    const others = await Promise.all(['green', 'blue'].map(eyes => run({ eyes })))
    const made = others.map(result => JSON.parse(text(result)) as { path: string; note: string })
    expect(made.map(({ path }) => path).sort()).toEqual(['res://models/people/Ari_2.glb', 'res://models/people/Ari_3.glb'])
    for (const { path, note } of made) expect(note).toBe(`Another call is still making Ari, so this person is ${basename(path, '.glb')}.`)
    built.resolve(undefined)
    expect(JSON.parse(text(await first))).toMatchObject({ path: 'res://models/people/Ari.glb' })
    const drawn = Promise.withResolvers<never>()
    const draw = vi.fn(() => drawn.promise)
    context.on('game-mcp/make-character', draw)
    const orc = call(context, agent, 'game_create_character', { name: 'Orc', description: 'A green orc.' })
    await vi.waitFor(() => { expect(draw).toHaveBeenCalledOnce() })
    expect(JSON.parse(text(await run({ name: 'Orc' })))).toMatchObject({
      path: 'res://models/people/Orc_2.glb', note: 'Another call is still making Orc, so this person is Orc_2.',
    })
    drawn.reject(new Error('The image service is unavailable.'))
    expect((await orc).isError).toBe(true)
  })

  it('imports the finished Godot rig with the two bundled helpers once and keeps subsequent project edits', async () => {
    const { ctx: context, project, run } = await cast(false, true, { 'wasd-face': true, 'wasd-materials': true, 'wasd-character': true })
    const face = join(project, 'addons/wasd_face/face_3d.gd')
    const materials = join(project, 'addons/wasd_materials/surface.gd')
    const importer = vi.spyOn(context.get('godot')!, 'importProject').mockImplementationOnce(async () => {
      expect(await readFile(join(project, 'models/people/Ari.glb'), 'utf8')).toBe('glTF')
      expect(await readFile(face, 'utf8')).toContain('func apply_capture')
      expect(await readFile(materials, 'utf8')).toContain('class_name WasdSurface')
      return { issues: [{ level: 'warning', message: 'Material warning' }] }
    })
    expect(JSON.parse(text(await run()))).toMatchObject({
      path: 'res://models/people/Ari.glb', note: expect.stringContaining('Material warning') as string,
      addons: ['Face', 'Materials'].map(name => expect.stringMatching(new RegExp(`^Added WASD ${name} [\\d.]+ \\(CC0-1\\.0\\)\\.$`, 'u')) as string),
    })
    expect(importer).toHaveBeenCalledOnce()
    await writeFile(face, 'Project edits')
    const second = await run({ name: 'Sam' })
    expect(second.isError).toBeFalsy()
    expect(JSON.parse(text(second))).not.toHaveProperty('addons')
    expect(importer).toHaveBeenCalledTimes(2)
    expect(await readFile(face, 'utf8')).toBe('Project edits')
  })

  /** Record a helper in a project as an installation of WASD Engine at a version. */
  async function recordHelpers(project: string, versions: Readonly<Record<string, string>>, pristine = false): Promise<void> {
    const addons = Object.entries(versions).map(([id, version]) => ({
      id, title: id, host: 'godot', version, license: 'CC0-1.0', paths: [`addons/${id.replace('-', '_')}`], installedAt: '2026-12-20T10:00:00.000Z',
    }))
    await mkdir(join(project, '.wasdengine'), { recursive: true })
    await writeFile(join(project, '.wasdengine/addons.json'), JSON.stringify({ format: 1, addons }))
    if (pristine) {
      const entries = await Promise.all(addons.map(async ({ id, version, installedAt, paths }) => {
        const files = await fileHashes(join(project, paths[0]!), true, signal)
        return [id, { version, installedAt, files: Object.fromEntries(files) }] as const
      }))
      await writeFile(join(project, '.wasdengine/addon-files.json'), JSON.stringify({ format: 1, addons: Object.fromEntries(entries) }))
    }
  }

  /** Leave an older copy of WASD Materials with a known shader. */
  async function leaveOlderMaterials(project: string, recorded = true): Promise<string> {
    const shader = join(project, 'addons/wasd_materials/eye.gdshader')
    await mkdir(join(shader, '..'), { recursive: true })
    await writeFile(shader, 'my own eyes')
    if (recorded) await recordHelpers(project, { 'wasd-materials': '1.6.0' }, true)
    return shader
  }

  it.each(['modified', 'unverified'])('leaves a %s helper in place during implicit installation and tells the agent who must review it', async (kind) => {
    const { project, run } = await cast(false, true, { 'wasd-materials': true })
    const shader = await leaveOlderMaterials(project)
    if (kind === 'unverified') await rm(join(project, '.wasdengine/addon-files.json'))
    await writeFile(shader, 'a change the user made')
    const made = JSON.parse(text(await run({ quality: 'crowd' }))) as { note: string }
    expect(made).not.toHaveProperty('addons')
    expect(made.note).toContain('Ask the user to review it in Add-ons')
    expect(await readFile(shader, 'utf8')).toBe('a change the user made')
  })

  it.each(['hero', 'crowd'])('brings the helper of an earlier version up to date for a %s person, and says where the old version is', async (quality) => {
    const { project, run, imports } = await cast(false, true, { 'wasd-face': true, 'wasd-materials': true })
    const shader = await leaveOlderMaterials(project)
    const made = JSON.parse(text(await run({ quality }))) as { addons: string[] }
    const updated = made.addons.at(-1)
    expect(updated).toMatch(/^Updated WASD Materials from 1\.6\.0 to [\d.]+ \(CC0-1\.0\)\. The addons\/wasd_materials folder it replaced /u)
    const backup = / is kept in (\S+)\.$/u.exec(updated!)![1]!
    expect(await readFile(join(project, backup, 'eye.gdshader'), 'utf8')).toBe('my own eyes')
    expect(await readFile(shader, 'utf8')).toBe(await readFile(join(CATALOG_DIR, 'wasd-materials/addon/eye.gdshader'), 'utf8'))
    // A crowd rig has no face to move.
    expect(await readdir(join(project, 'addons'))).toEqual(quality === 'crowd' ? ['wasd_materials'] : ['wasd_face', 'wasd_materials'])
    expect(imports).toHaveLength(1)
    expect(JSON.parse(text(await run({ name: 'Sam', quality })))).not.toHaveProperty('addons')
  })

  it('brings an older WASD Character up to date, which would leave the hair of a new person stiff, except for a crowd', async () => {
    const { project, run } = await cast(false, true, { 'wasd-character': true })
    const script = join(project, 'addons/wasd_character/secondary_motion.gd')
    await mkdir(join(script, '..'), { recursive: true })
    await writeFile(script, 'my own motion')
    await recordHelpers(project, { 'wasd-character': '1.3.1' }, true)
    // A crowd person's hair has nothing that sways.
    expect(JSON.parse(text(await run({ name: 'Afar', quality: 'crowd' })))).not.toHaveProperty('addons')
    expect(await readFile(script, 'utf8')).toBe('my own motion')
    const { addons } = JSON.parse(text(await run())) as { addons: string[] }
    expect(addons).toHaveLength(1)
    expect(addons[0]).toMatch(/^Updated WASD Character from 1\.3\.1 to [\d.]+ \(CC0-1\.0\)\. .* is kept in .*\.$/u)
    expect(await readFile(script, 'utf8')).toBe(await readFile(join(CATALOG_DIR, 'wasd-character/addon/secondary_motion.gd'), 'utf8'))
  })

  it.each([
    ['of the project\'s own', false, 'If it is older, the person\'s hair does not sway: ask the user to review wasd-character in Add-ons'],
    ['that cannot be replaced', true, 'Without current helper add-ons the person\'s hair does not sway. '],
  ])('says that the hair stays stiff with a WASD Character %s', async (_what, recorded, said) => {
    const { project, run } = await cast(false, true, { 'wasd-character': true })
    const addons = join(dir!.root, 'shared-addons')
    await mkdir(join(addons, 'wasd_character'), { recursive: true })
    await writeFile(join(addons, 'wasd_character/secondary_motion.gd'), 'my own motion')
    // The installer changes nothing in a folder outside the project.
    await symlink(addons, join(project, 'addons'), 'junction')
    if (recorded) await recordHelpers(project, { 'wasd-character': '1.3.1' })
    const { note } = JSON.parse(text(await run())) as { note: string }
    expect(note).toContain(said)
    expect(note).not.toContain('face or eyes')
    expect(await readdir(join(addons, 'wasd_character'))).toEqual(['secondary_motion.gd'])
  })

  it.each([
    ['without a record', false, true, 'addons/wasd_materials has no WASD Engine record and differs from WASD Materials ', 'review wasd-materials in Add-ons'],
    ['that the user turned off', true, false, 'WASD Materials is turned off in Add-ons, so the project\'s copy was not updated', 'Ask the user to turn it on'],
  ])('leaves an older helper %s alone and says what to do about it', async (_what, recorded, allowed, left, advice) => {
    const { project, run, imports } = await cast(false, true, { 'wasd-materials': allowed })
    const shader = await leaveOlderMaterials(project, recorded)
    const { note } = JSON.parse(text(await run())) as { note: string }
    expect(note).toContain(left)
    expect(note).toContain('the person\'s face or eyes can look wrong')
    expect(note).toContain(advice)
    expect(await readFile(shader, 'utf8')).toBe('my own eyes')
    expect(imports).toEqual([project])
  })

  it('leaves a helper alone, without a word, that is newer than the app\'s, that a crowd person does not use, or that is current', async () => {
    const { project, run } = await cast(false, true, { 'wasd-face': true, 'wasd-materials': true })
    const mine = { face: join(project, 'addons/wasd_face/face_3d.gd'), eyes: join(project, 'addons/wasd_materials/eye.gdshader') }
    for (const file of Object.values(mine)) {
      await mkdir(join(file, '..'), { recursive: true })
      await writeFile(file, 'mine')
    }
    const quiet = async (name: string, quality: string): Promise<void> => {
      const made = JSON.parse(text(await run({ name, quality }))) as object
      expect(made).not.toHaveProperty('addons')
      expect(made).not.toHaveProperty('note')
    }
    await recordHelpers(project, { 'wasd-face': '99.0.0', 'wasd-materials': '99.0.0' })
    await quiet('Newer', 'hero')
    await recordHelpers(project, { 'wasd-face': '1.0.0', 'wasd-materials': '99.0.0' })
    await quiet('Afar', 'crowd')
    for (const file of Object.values(mine)) expect(await readFile(file, 'utf8')).toBe('mine')
    // A copy that nothing records says nothing of its version, and Git may have given its files the line ends of Windows.
    for (const id of ['wasd-face', 'wasd-materials']) {
      const source = join(CATALOG_DIR, id, 'addon')
      for (const file of await readdir(source)) {
        const lines = (await readFile(join(source, file), 'utf8')).split('\n')
        await writeFile(join(project, 'addons', id.replace('-', '_'), file), lines.join('\r\n'))
      }
    }
    await rm(join(project, '.wasdengine'), { recursive: true })
    await quiet('Current', 'hero')
  })

  it.each([
    [['wasd-materials'], 'leads outside the project'],
    [['wasd-face', 'wasd-materials'], 'None of the 2 add-ons was installed'],
  ])('imports the person also when none of its helpers %j can be installed, and says why', async (helpers, reason) => {
    const { project, run, imports } = await cast(false, true, Object.fromEntries(helpers.map(id => [id, true])))
    await symlink(dir!.root, join(project, 'addons'), 'junction')
    const made = await run()
    expect(made.isError).toBeFalsy()
    const { note, ...rest } = JSON.parse(text(made)) as { note: string }
    expect(rest).toMatchObject({ path: 'res://models/people/Ari.glb' })
    expect(rest).not.toHaveProperty('addons')
    expect(note).toContain('Without current helper add-ons the person\'s face or eyes can look wrong.')
    expect(note).toContain(reason)
    expect(note).toContain(`Install ${helpers.join(' and ')} with game_addons once that is solved.`)
    expect(imports).toEqual([project])
  })

  it('leaves disabled and hand-installed Godot helpers alone and skips both for a crowd rig', async () => {
    const { imports, project, run } = await cast(false, true, { 'wasd-face': true, 'wasd-materials': false })
    expect((await run({ quality: 'crowd' })).isError).toBeFalsy()
    expect(await readdir(project)).not.toContain('addons')
    const face = join(project, 'addons/wasd_face')
    await mkdir(face, { recursive: true })
    await writeFile(join(face, 'custom.gd'), 'Custom face')
    expect((await run({ name: 'Sam', quality: 'game' })).isError).toBeFalsy()
    expect(await readdir(join(project, 'addons'))).toEqual(['wasd_face'])
    expect(await readdir(face)).toEqual(['custom.gd'])
    expect(imports).toEqual([project, project])
  })

  it('does not retry a cancelled batch import or discard the completed GLB', async () => {
    const { ctx: context, run, project } = await cast(false, true, { 'wasd-face': true })
    const controller = new AbortController()
    const importer = vi.spyOn(context.get('godot')!, 'importProject').mockImplementation(() => {
      controller.abort()
      return Promise.resolve({ issues: [] })
    })
    expect((await run({}, controller.signal)).isError).toBe(true)
    expect(importer).toHaveBeenCalledOnce()
    expect(await readFile(join(project, 'models/people/Ari.glb'), 'utf8')).toBe('glTF')
  })

  it('says with the next same call which helper it replaced when it was stopped during the import that followed, once', async () => {
    const { ctx: context, project, run, build } = await cast(false, true, { 'wasd-materials': true })
    await leaveOlderMaterials(project)
    const controller = new AbortController()
    const importer = vi.spyOn(context.get('godot')!, 'importProject')
      .mockImplementationOnce(() => {
        controller.abort()
        return Promise.reject(new Error('stopped'))
      })
      .mockRejectedValueOnce(new Error('Too little free memory to start Godot'))
    expect((await run({}, controller.signal)).isError).toBe(true)
    const told = JSON.parse(text(await run())) as { addons: string[]; note: string }
    expect(told.addons).toHaveLength(1)
    expect(told.addons[0]).toMatch(/^Updated WASD Materials from 1\.6\.0 to .* is kept in .*\.$/u)
    expect(told.note).toBe('GLB saved. Import pending. Too little free memory to start Godot. The same call imports it without building it again.')
    const last = JSON.parse(text(await run())) as object
    expect(last).not.toHaveProperty('addons')
    expect(last).not.toHaveProperty('note')
    expect(importer).toHaveBeenCalledTimes(3)
    expect(build).toHaveBeenCalledOnce()
  })

  it('cuts a long reason between two words and ends it as a sentence', async () => {
    const { ctx: context, run } = await cast()
    context.on('game-mcp/unreal-human', () => Promise.resolve({ ok: false, reason: `${'Interchange failed '.repeat(60)}at the end` }))
    const { note } = JSON.parse(text(await run())) as { note: string }
    expect(note).toMatch(/^GLB saved\. Import pending\. (?:Interchange failed )+(?:Interchange )?… The same call imports it /u)
    expect(note.length).toBeLessThan(1100)
  })

  it('asks Unreal before it builds anything, and passes on that the user agreed to convert the project', async () => {
    const { ctx: context, project, importsOnly, run, build } = await cast()
    const refusal = 'Ask the user whether to convert this project. To convert it, call again with convert: true.'
    const checked: unknown[] = []
    context.on('game-mcp/check-unreal-human', (folder, name, built, convert) => {
      checked.push([folder, name, built, convert])
      return convert ? Promise.resolve(undefined) : Promise.reject(new HarnessError(refusal, 'UNREAL_PROJECT'))
    })
    const editor = vi.fn(async () => await Promise.resolve({ ok: true, mesh: '/Game/People/Ari/Ari' } as const))
    importsOnly(editor)
    const refused = await run()
    expect(refused.isError && refused.error.info).toMatchObject({ code: 'UNREAL_PROJECT' })
    expect(text(refused)).toContain(refusal)
    expect(build).not.toHaveBeenCalled()
    expect(await readdir(project)).toEqual(['Cast.uproject'])
    expect(JSON.parse(text(await run({ convert: true })))).toMatchObject({ mesh: '/Game/People/Ari/Ari' })
    expect(checked).toEqual([[project, 'Ari', false, false], [project, 'Ari', false, true]])
    const glb: unknown = expect.stringMatching(/Ari\.glb$/u)
    expect(editor).toHaveBeenCalledExactlyOnceWith(project, expect.anything(), glb, true, expect.any(AbortSignal))
  })

  it('gives the same call again the person that the first one is making, and refuses its name to a character meanwhile', async () => {
    const { allWait, project, mcpTools, importsOnly, run, build } = await cast()
    const mesh = '/Game/People/Ari/Ari'
    const imported = Promise.withResolvers<UnrealHumanResult>()
    const editor = vi.fn(() => imported.promise)
    importsOnly(editor)
    const built = Promise.withResolvers<undefined>()
    const make = build.getMockImplementation()!
    build.mockImplementationOnce(async (...args) => {
      await built.promise
      return await make(...args)
    })
    const calls = [run({ eyes: 'blue' })]
    await vi.waitFor(() => { expect(build).toHaveBeenCalledOnce() })
    calls.push(run({ eyes: 'blue' }))
    // A connected agent asks for the same with an absolute path.
    const connected = mcpTools.get('game_create_human')!.definition.execute({ project, name: 'Ari', eyes: 'blue' }, { signal } as ToolRunContext)
    await allWait()
    built.resolve(undefined)
    await vi.waitFor(() => { expect(editor).toHaveBeenCalledOnce() })
    calls.push(run({ eyes: 'blue' }))
    await allWait()
    imported.resolve({ ok: true, mesh })
    const [first, ...rest] = (await Promise.all(calls)).map(result => JSON.parse(text(result)) as object)
    expect(first).toMatchObject({ mesh })
    expect(first).not.toHaveProperty('note')
    for (const same of rest) expect(same).toEqual(first)
    expect(await connected).toMatchObject({ mesh })
    expect(build).toHaveBeenCalledOnce()
    expect(editor).toHaveBeenCalledOnce()
  })

  it('gives the same call again the MetaHuman that the first one is making', async () => {
    const { ctx: context, allWait, run, build } = await cast()
    const made = Promise.withResolvers<UnrealHumanResult>()
    const editor = vi.fn(() => made.promise)
    context.on('game-mcp/unreal-human', editor)
    const calls = [run(), run()]
    await vi.waitFor(() => { expect(editor).toHaveBeenCalledOnce() })
    await allWait()
    made.resolve({ ok: true, character: '/Game/MetaHumans/Ari/Source/Ari', blueprint: '/Game/MetaHumans/Ari/BP_Ari' })
    const [first, second] = (await Promise.all(calls)).map(result => JSON.parse(text(result)) as object)
    expect(first).toMatchObject({ creator: 'metahuman', blueprint: '/Game/MetaHumans/Ari/BP_Ari' })
    expect(second).toEqual(first)
    expect(editor).toHaveBeenCalledOnce()
    expect(build).not.toHaveBeenCalled()
  })

  it('gives the same call that waits the MetaHuman that the editor finished for a stopped one, and nobody one that failed', async () => {
    const { ctx: context, allWait, run } = await cast()
    const blueprint = '/Game/MetaHumans/Ari/BP_Ari'
    const editor = vi.fn<(...args: unknown[]) => Promise<UnrealHumanResult>>()
    context.on('game-mcp/unreal-human', editor)
    const stoppedBeside = async (result: UnrealHumanResult): Promise<ToolExecutionResult> => {
      const controller = new AbortController()
      const made = Promise.withResolvers<UnrealHumanResult>()
      editor.mockClear().mockImplementationOnce(() => made.promise)
      const first = run({}, controller.signal)
      await vi.waitFor(() => { expect(editor).toHaveBeenCalledOnce() })
      const second = run()
      await allWait()
      controller.abort(new Error('stopped'))
      expect((await first).isError).toBe(true)
      made.resolve(result)
      return await second
    }
    const finished = await stoppedBeside({ ok: true, character: '/Game/MetaHumans/Ari/Source/Ari', blueprint })
    expect(JSON.parse(text(finished))).toMatchObject({ creator: 'metahuman', blueprint })
    expect(editor).toHaveBeenCalledOnce()
    // The same call then asks for its own.
    editor.mockResolvedValue({ ok: false, reason: 'Occupied', fallback: false })
    expect(text(await stoppedBeside({ ok: false, reason: 'No clothes', fallback: false }))).toContain('Occupied')
    expect(editor).toHaveBeenCalledTimes(2)
  })

  it.each(['build', 'import'])('leaves the person of a call that is stopped during its %s to the same call that waits', async (step) => {
    const { importsOnly, run, build } = await cast()
    const mesh = '/Game/People/Ari/Ari'
    const controller = new AbortController()
    const { signal: stopped } = controller
    const untilStopped = async (): Promise<never> => {
      await once(stopped, 'abort')
      // The program ends a little later.
      await new Promise(resolve => setTimeout(resolve, 20))
      throw stopped.reason
    }
    const editor = vi.fn(() => Promise.resolve({ ok: true, mesh } as const))
    importsOnly(editor)
    const began = step === 'build' ? build.mockImplementationOnce(untilStopped) : editor.mockImplementationOnce(untilStopped)
    const first = run({}, stopped)
    await vi.waitFor(() => { expect(began).toHaveBeenCalledOnce() })
    const second = run()
    controller.abort(new Error('stopped'))
    expect((await first).isError).toBe(true)
    expect(JSON.parse(text(await second))).toMatchObject({ mesh })
    expect(build).toHaveBeenCalledTimes(step === 'build' ? 2 : 1)
    expect(editor).toHaveBeenCalledTimes(step === 'build' ? 1 : 2)
  })

  it('lets a stopped call go at once that waits for the person of another one', async () => {
    const { allWait, run, build } = await cast(false)
    const built = Promise.withResolvers<undefined>()
    const make = build.getMockImplementation()!
    build.mockImplementationOnce(async (...args) => {
      await built.promise
      return await make(...args)
    })
    const first = run()
    await vi.waitFor(() => { expect(build).toHaveBeenCalledOnce() })
    const controller = new AbortController()
    const second = run({}, controller.signal)
    await allWait()
    controller.abort(new Error('stopped'))
    expect((await second).isError).toBe(true)
    built.resolve(undefined)
    expect(JSON.parse(text(await first))).toMatchObject({ bones: 55 })
    expect(build).toHaveBeenCalledOnce()
  })

  it('gives the next same call the person that Unreal finished for a stopped one, unless it is gone again', async () => {
    const { ctx: context, project, importsOnly, run, build } = await cast()
    const mesh = '/Game/People/Ari/Ari/SkeletalMeshes/Ari'
    const asset = join(project, 'Content/People/Ari/Ari/SkeletalMeshes/Ari.uasset')
    const checked: boolean[] = []
    context.on('game-mcp/check-unreal-human', (_folder, _name, built) => {
      checked.push(built)
      return Promise.resolve(undefined)
    })
    const editor = vi.fn((..._args: unknown[]): Promise<UnrealHumanResult> => Promise.resolve({ ok: true, mesh }))
    const creator = importsOnly(editor)
    const finishLater = async (name: string): Promise<void> => {
      const controller = new AbortController()
      const imported = Promise.withResolvers<UnrealHumanResult>()
      editor.mockImplementationOnce(() => imported.promise)
      const call = run({ name }, controller.signal)
      await vi.waitFor(() => { expect(editor.mock.lastCall?.[1]).toMatchObject({ name }) })
      controller.abort(new Error('stopped'))
      // The caller hears of the stop at once, and the editor goes on.
      expect((await call).isError).toBe(true)
      imported.resolve({ ok: true, mesh })
      await vi.waitFor(async () => { expect(await readFile(join(project, `.wasdengine/human-${name}.json`), 'utf8')).toContain(mesh) })
    }
    await finishLater('Ari')
    await mkdir(join(asset, '..'), { recursive: true })
    await writeFile(asset, 'mesh')
    expect(JSON.parse(text(await run()))).toMatchObject({ mesh, bones: 55 })
    expect(creator).toHaveBeenCalledOnce()
    expect(editor).toHaveBeenCalledOnce()
    expect(checked).toEqual([false])
    expect(JSON.parse(text(await run()))).toMatchObject({ mesh, bones: 55 })
    expect(editor).toHaveBeenCalledOnce()
    // Somebody deleted this one in the editor, so the GLB is imported again.
    await rm(asset)
    await finishLater('Sam')
    expect(JSON.parse(text(await run({ name: 'Sam' })))).toMatchObject({ mesh })
    expect(editor).toHaveBeenCalledTimes(3)
    expect(checked).toEqual([false, false, true])
    expect(build).toHaveBeenCalledTimes(2)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports a finished person also when it cannot delete the record of the GLB that waited', async () => {
    const { project, importsOnly, run } = await cast()
    const state = join(project, '.wasdengine')
    importsOnly(async () => {
      // As on Windows while another program holds the file.
      await chmod(state, 0o555)
      return { ok: true, mesh: '/Game/People/Ari/Ari' }
    })
    const made = await run()
    await chmod(state, 0o755)
    expect(await readdir(state)).toContain('human-Ari.json')
    expect(JSON.parse(text(made))).toMatchObject({ mesh: '/Game/People/Ari/Ari', bones: 55 })
  })

  it('only imports a finished GLB that waits for its import, once and for the same choices', async () => {
    const { project, importsOnly, run, build } = await cast()
    const mesh = '/Game/People/Ari/Ari'
    const editor = vi.fn(async (): Promise<UnrealHumanResult> => await Promise.resolve({ ok: true, mesh }))
      .mockResolvedValueOnce({ ok: false, reason: 'Unreal Engine is still downloading. Try again in a few minutes.' })
    const creator = importsOnly(editor)
    const first = JSON.parse(text(await run({ eyes: 'blue' }))) as Record<string, unknown>
    expect(first.note).toBe('GLB saved. Import pending. Unreal Engine is still downloading. Try again in a few minutes. The same call imports it without building it again.')
    // Another person of that name is not the one that waits, and a MetaHuman comes from Creator alone.
    expect(JSON.parse(text(await run({ eyes: 'green' })))).toMatchObject({ mesh, note: 'models/people/Ari.glb exists, so this person is Ari_2.' })
    expect(text(await run({ eyes: 'blue', creator: 'metahuman' }))).toContain('No local rig')
    expect(creator).toHaveBeenCalledTimes(3)
    const { note: _note, ...measured } = first
    expect(JSON.parse(text(await run({ eyes: 'blue' })))).toEqual({ ...measured, mesh })
    expect(creator).toHaveBeenCalledTimes(3)
    expect(build).toHaveBeenCalledTimes(2)
    expect(editor).toHaveBeenCalledTimes(3)
    // Creator may have a preset by the time that the same call comes again, whose person is imported.
    const asset = join(project, `Content${mesh.slice('/Game'.length)}.uasset`)
    await mkdir(join(asset, '..'), { recursive: true })
    await writeFile(asset, 'mesh')
    expect(JSON.parse(text(await run({ eyes: 'blue' })))).toEqual({ ...measured, mesh })
    expect(creator).toHaveBeenCalledTimes(4)
    expect(build).toHaveBeenCalledTimes(2)
    expect(editor).toHaveBeenCalledTimes(3)
  })

  it('imports with the next same call the GLB that was finished just as a call was stopped', async () => {
    const { run, build } = await cast(false)
    const controller = new AbortController()
    const make = build.getMockImplementation()!
    build.mockImplementationOnce(async (...args) => {
      const made = await make(...args)
      controller.abort(new Error('stopped'))
      return made
    })
    expect((await run({}, controller.signal)).isError).toBe(true)
    expect(JSON.parse(text(await run()))).toMatchObject({ path: 'res://models/people/Ari.glb', bones: 55 })
    expect(build).toHaveBeenCalledOnce()
  })

  it('promises that the same call imports a GLB only where it could write down which one waits', async () => {
    const { project, run, build } = await cast()
    const make = build.getMockImplementation()!
    build.mockImplementationOnce(async (...args) => {
      // No file can take the place of a folder, as none can be written on a full disk.
      await mkdir(join(project, '.wasdengine/human-Ari.json'))
      return await make(...args)
    })
    const unwritten = 'Its record in .wasdengine could not be written, so delete the GLB before you call again.'
    expect(JSON.parse(text(await run()))).toMatchObject({
      note: `GLB saved. Import pending. Unreal Engine tools are unavailable in this Host. ${unwritten}`,
    })
    const { note } = JSON.parse(text(await run())) as { note: string }
    expect(note).toMatch(/^models\/people\/Ari\.glb exists, so this person is Ari_2\. GLB saved\./u)
    await rm(join(project, 'models/people/Ari.glb'))
    await rm(join(project, '.wasdengine/human-Ari.json'), { recursive: true })
    expect(JSON.parse(text(await run()))).toMatchObject({
      note: 'GLB saved. Import pending. Unreal Engine tools are unavailable in this Host. The same call imports it without building it again.',
    })
  })

  it('imports a Godot person again after an import that failed, also for a call that was stopped', async () => {
    const { ctx: context, project, run, build } = await cast(false)
    const controller = new AbortController()
    const importer = vi.spyOn(context.get('godot')!, 'importProject')
      .mockRejectedValueOnce(new Error('Too little free memory to start Godot.'))
      .mockImplementationOnce(() => {
        controller.abort()
        return Promise.reject(new Error('stopped'))
      })
    expect(JSON.parse(text(await run()))).toMatchObject({ note: 'GLB saved. Import pending. Too little free memory to start Godot. The same call imports it without building it again.' })
    expect((await run({}, controller.signal)).isError).toBe(true)
    const made = JSON.parse(text(await run())) as Record<string, unknown>
    expect(made).toMatchObject({ path: 'res://models/people/Ari.glb', bones: 55, credit: 'Include the text of models/people/Ari.glb.credits.txt in game credits.' })
    expect(made).not.toHaveProperty('note')
    expect(importer).toHaveBeenCalledTimes(3)
    expect(build).toHaveBeenCalledOnce()
    // A file that took the GLB's place is not the one that was built.
    importer.mockRejectedValueOnce(new Error('Too little free memory to start Godot.'))
    expect(JSON.parse(text(await run({ name: 'Lee' })))).toHaveProperty('note')
    await writeFile(join(project, '.wasdengine/human-Sam.json'), '{')
    for (const name of ['Lee', 'Sam', 'Max']) await writeFile(join(project, `models/people/${name}.glb`), 'mine, not that one')
    for (const name of ['Lee', 'Sam', 'Max']) {
      expect(JSON.parse(text(await run({ name })))).toMatchObject({ note: `models/people/${name}.glb exists, so this person is ${name}_2.` })
      expect(await readFile(join(project, `models/people/${name}.glb`), 'utf8')).toBe('mine, not that one')
    }
  })

  it('says what the build changed beside the model, before what is left of the import and again with the call that finishes it', async () => {
    const { ctx: context, run, build } = await cast(false)
    const changed = 'Ari.glb.import now has Godot compress the maps.'
    build.mockImplementationOnce(async (path) => {
      await writeFile(path, 'glTF')
      return { path, bones: 55, expressions: 67, triangles: 12345, bytes: 4, note: changed }
    })
    vi.spyOn(context.get('godot')!, 'importProject').mockRejectedValueOnce(new Error('Too little free memory to start Godot.'))
    expect(JSON.parse(text(await run()))).toMatchObject({
      note: `${changed} GLB saved. Import pending. Too little free memory to start Godot. The same call imports it without building it again.`,
    })
    expect(JSON.parse(text(await run()))).toMatchObject({ note: changed })
    expect(build).toHaveBeenCalledOnce()
  })

  it('requires absolute project folders over MCP and honors named presets, explicit MakeHuman and automatic fallback', async () => {
    const { ctx: context, project, mcpTools, build } = await cast()
    const tool = mcpTools.get('game_create_human')!.definition
    const exec = { signal } as ToolRunContext
    for (const path of [undefined, 'relative']) {
      await expect(tool.execute({ name: 'Ari', ...path === undefined ? {} : { project: path } }, exec)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    }
    const editor = vi.fn(async () => await Promise.resolve({ ok: false, reason: 'Offline' } as const))
    context.on('game-mcp/unreal-human', editor)
    await expect(tool.execute({ project, name: 'Ari', metahuman_preset: 'Ada' }, exec)).rejects.toMatchObject({ code: 'GAME_HUMAN_CREATOR_FAILED' })
    expect(editor).toHaveBeenCalledWith(project, { name: 'Ari', preset: 'lead', seed: 1405058614, quality: 'hero', metahuman_preset: 'Ada' }, undefined, false, signal)
    expect(build).not.toHaveBeenCalled()
    editor.mockClear()
    const result = await tool.execute({ project, name: 'Ari', creator: 'makehuman' }, exec)
    expect(result).toMatchObject({ creator: 'makehuman', note: expect.stringContaining('Offline') as string })
    expect(editor).toHaveBeenCalledOnce()
    expect(editor).toHaveBeenCalledWith(project, expect.anything(), expect.stringMatching(/Ari\.glb$/u), false, signal)
    editor.mockClear()
    const crowd = await tool.execute({ project, name: 'Rin', quality: 'crowd' }, exec)
    expect(crowd).toMatchObject({ creator: 'makehuman', expressions: 0, bones: 55 })
    expect(editor).toHaveBeenCalledTimes(2)
    expect(editor).toHaveBeenNthCalledWith(1, project, expect.objectContaining({ name: 'Rin', quality: 'crowd' }), undefined, false, signal)
    expect(editor).toHaveBeenNthCalledWith(2, project, expect.anything(), expect.stringMatching(/Rin\.glb$/u), false, signal)
  })

  it('rejects bad names and dimensions, occupied native paths, strict Creator failure and cancellation without substituting another human', async () => {
    const { ctx: context, run, build } = await cast()
    const controller = new AbortController()
    const editor = vi.fn()
      .mockResolvedValueOnce({ ok: false, reason: 'Already exists' })
      .mockResolvedValueOnce({ ok: false, reason: 'Offline' })
      .mockImplementationOnce(() => {
        controller.abort()
        return Promise.resolve({ ok: false, reason: 'Offline' })
      })
    context.on('game-mcp/unreal-human', editor)
    for (const args of [{ name: '../Escape' }, { name: 'NUL' }, { age: 128 }, { seed: 2147483648 }, { metahuman_preset: '../Escape' }, { creator: 'makehuman', metahuman_preset: 'Ada' }]) {
      const result = await run(args)
      expect(result.isError && result.error.info).toMatchObject({ code: 'INVALID_ARGS' })
    }
    expect(editor).not.toHaveBeenCalled()
    for (const args of [{ metahuman_preset: 'Ada' }, { creator: 'metahuman' }]) {
      const failed = await run(args)
      expect(failed.isError && failed.error.info).toMatchObject({ code: 'GAME_HUMAN_CREATOR_FAILED' })
    }
    expect((await run({ creator: 'metahuman' }, controller.signal)).isError).toBe(true)
    expect(build).not.toHaveBeenCalled()
  })

  it('varies unnamed seeds across the cast and preserves an existing credits file', async () => {
    const { run, project } = await cast(false)
    const folder = join(project, 'models/people')
    await mkdir(folder, { recursive: true })
    const path = join(folder, 'Ari.glb.credits.txt')
    await writeFile(path, 'Credits in progress')
    expect(JSON.parse(text(await run()))).toMatchObject({ seed: 1405058614, credit: 'Asset credit' })
    expect(await readFile(path, 'utf8')).toBe('Credits in progress')
    expect(JSON.parse(text(await run({ name: 'Rowan' })))).toMatchObject({ seed: 812872263 })
  })

  it('respects the MakeHuman switch for explicit and fallback creation', async () => {
    const { ctx: context, run, build } = await cast(true, false)
    const editor = vi.fn().mockResolvedValue({ ok: false, reason: 'No local preset' })
    context.on('game-mcp/unreal-human', editor)
    const direct = await run({ creator: 'makehuman' })
    expect(direct.isError && direct.error.info).toMatchObject({ code: 'GAME_ADDON_PERMISSION_DENIED' })
    expect(text(direct)).toContain('MakeHuman is turned off')
    expect(editor).not.toHaveBeenCalled()
    const fallback = await run()
    expect(fallback.isError && fallback.error.info).toMatchObject({ code: 'GAME_ADDON_PERMISSION_DENIED' })
    expect(text(fallback)).toContain('Unreal made no MetaHuman. No local preset. MakeHuman is turned off in Add-ons.')
    expect(editor).toHaveBeenCalledOnce()
    expect(build).not.toHaveBeenCalled()
  })

  it.each([
    ['cannot run', new HarnessError('Blender is still downloading.', 'APP_NOT_READY'), 'APP_NOT_READY', 'Blender is still downloading.'],
    ['fails', new Error('Missing local face asset'), 'GAME_HUMAN_CREATOR_FAILED', 'MakeHuman failed. Missing local face asset'],
  ])('says why Unreal made no MetaHuman also when MakeHuman %s then', async (_what, failure, code, said) => {
    const { ctx: context, run, build } = await cast()
    context.on('game-mcp/unreal-human', () => Promise.resolve({ ok: false, reason: 'No local preset' }))
    build.mockRejectedValueOnce(failure)
    const result = await run()
    expect(result.isError && result.error.info).toMatchObject({ code })
    expect(text(result)).toContain(`Unreal made no MetaHuman. No local preset. ${said}`)
  })

  it('gives a failure without a code the one of a failed creator when Unreal made no MetaHuman before', async () => {
    const { ctx: context, project, run, build, blender } = await cast()
    context.on('game-mcp/unreal-human', () => Promise.resolve({ ok: false, reason: 'No local preset' }))
    blender.mockImplementationOnce(async () => {
      await writeFile(join(project, 'models'), 'a file in place of the folder')
      return true
    })
    const result = await run()
    expect(result.isError && result.error.info).toMatchObject({ code: 'GAME_HUMAN_CREATOR_FAILED' })
    expect(text(result)).toMatch(/Unreal made no MetaHuman\. No local preset\. E[A-Z]+: /u)
    expect(build).not.toHaveBeenCalled()
  })

  it('reports a local rig failure without starting Unreal or substituting a MetaHuman', async () => {
    const { ctx: context, run, build } = await cast()
    const editor = vi.fn()
    context.on('game-mcp/unreal-human', editor)
    build.mockRejectedValueOnce(new Error('Missing local face asset'))
    const result = await run({ creator: 'makehuman' })
    expect(result.isError && result.error.info).toMatchObject({ code: 'GAME_HUMAN_CREATOR_FAILED' })
    expect(text(result)).toContain('Missing local face asset')
    expect(editor).not.toHaveBeenCalled()
  })
})

describe('game_create_character', () => {
  const ORC = { name: 'Orc', description: 'A broad green orc in leather armor, painted like a storybook.' }
  const SHEET = Buffer.from('a picture of the orc')
  /** What the Blender tools report of the orc. */
  const RIG = {
    size: [2.1, 0.6, 2.2], bones: 53, triangles: 24800, bytes: 4, models: ['drawer-1'], notes: ['Its eyes do not move.'],
  } as const

  /** The composition with an Unreal project in place of the Godot one on request, and Blender tools that make the orc. */
  async function stage(unreal = false) {
    const current = await compose()
    const { ctx: context, agent, project, mcpTools } = current
    if (unreal) {
      await rm(join(project, 'project.godot'))
      await writeFile(join(project, 'Cast.uproject'), '{}')
    }
    const build = vi.fn(async ({ glb, sheet }: CharacterFiles, { tail, cape }: CharacterSpec): Promise<MakeCharacterResult> => {
      await writeFile(glb, 'glTF')
      await writeFile(sheet, SHEET)
      return { ...RIG, parts: [...tail ? ['tail' as const] : [], ...cape ? ['cape' as const] : []] }
    })
    const stop = context.on('game-mcp/make-character', build)
    const run = async (args: Record<string, unknown> = {}, signal?: AbortSignal) =>
      await call(context, agent, 'game_create_character', { ...ORC, ...args }, signal)
    const connected = mcpTools.get('game_create_character')!
    return { ...current, build, connected, run, stop }
  }

  /** The fields that the calling model reads. */
  function told(result: ToolExecutionResult): Record<string, unknown> & { readonly note: string } {
    return JSON.parse(text(result)) as Record<string, unknown> & { readonly note: string }
  }

  /** The records of finished characters that wait for their import. */
  async function waiting(project: string): Promise<string[]> {
    return (await readdir(join(project, '.wasdengine'))).filter(name => name.startsWith('character-'))
  }

  it('makes a character in the nearest Godot project, imports it once, and says how it moves', async () => {
    const { project, imports, run, build } = await stage()
    const result = await run({ description: `  ${ORC.description}\n` })
    const root = await realpath(project)
    expect(told(result)).toEqual({
      path: 'res://models/people/Orc.glb', size: RIG.size, bones: 53, triangles: 24800, bytes: 4, parts: [],
      sheet: join(project, '.wasdengine/sheets/Orc.jpg'),
      note: 'Its eyes do not move. It faces +Z and plays the clips of universal-animation-library as imported, without retarget.gd. Its skeleton, '
        + '%GeneralSkeleton, has the bone names of Godot\'s humanoid profile, such as RightHand.',
    })
    // The image models are for the game's credits, not for the calling model.
    expect(result.meta).toEqual({ models: ['drawer-1'] })
    expect(build.mock.calls.map(([files, spec]) => [files, spec])).toEqual([[
      { glb: join(root, 'models/people/Orc.glb'), sheet: join(root, '.wasdengine/sheets/Orc.jpg'), resource: 'res://models/people/Orc.glb' },
      { ...ORC, height: 1.8, quality: 'game', tail: false, cape: false },
    ]])
    expect(imports).toEqual([project])
    expect(await waiting(project)).toEqual([])
  })

  it('passes every choice on, and says what lets a tail and a cape swing, which no clip moves', async () => {
    const { run, build } = await stage()
    const made = told(await run({ height: 3, quality: 'crowd', tail: true, cape: true }))
    expect(build.mock.calls[0]?.[1]).toEqual({ ...ORC, height: 3, quality: 'crowd', tail: true, cape: true })
    expect(made.parts).toEqual(['tail', 'cape'])
    expect(made.note).toContain('No clip moves its tail, bones tail_01 to tail_05: to let it swing, add a SpringBoneSimulator3D to the skeleton with one '
      + 'setting, root bone tail_01, end bone tail_05, stiffness 4, drag 0.5, gravity 0.')
    expect(made.note).toContain('No clip moves its cape, bones cloth_cape_0_0 to cloth_cape_0_3: to let it hang and fly, install wasd-cloth and add a '
      + 'WasdClothChains3D with fabric canvas to the skeleton.')
  })

  it('imports a character into an Unreal project, whose mannequins have the names of its bones', async () => {
    const { ctx: context, project, imports, run, build } = await stage(true)
    const mesh = '/Game/People/Orc/Orc'
    const editor = vi.fn(async () => await Promise.resolve({ ok: true, mesh } as const))
    context.on('game-mcp/unreal-human', editor)
    const check = vi.fn()
    context.on('game-mcp/check-unreal-human', check)
    const made = told(await run({ tail: true, cape: true, convert: true }))
    const glb = join(project, 'models/people/Orc.glb')
    expect(made).toMatchObject({ path: glb, mesh })
    expect(made.note).toBe('Its eyes do not move. Its bones have the names of Unreal\'s mannequins, such as hand_r. To retarget clips to it, let '
      + 'IKRigController.apply_auto_generated_retarget_definition set up its IK Rig. '
      + 'No clip moves its tail, bones tail_01 to tail_05: to let it swing, simulate them in its Animation Blueprint. '
      + 'No clip moves its cape, bones cloth_cape_0_0 to cloth_cape_0_3: to let it swing, simulate them in its Animation Blueprint.')
    expect(build.mock.calls[0]?.[0]).not.toHaveProperty('resource')
    expect(check).toHaveBeenCalledWith(project, 'Orc', false, true, signal)
    // Without the controls of a face, which an import looks for in a person of any other quality.
    expect(editor).toHaveBeenCalledWith(project, expect.objectContaining({ name: 'Orc', quality: 'crowd' }), await realpath(glb), true, signal)
    expect(imports).toEqual([])
  })

  it('is there only while the user has images on, and finishes a character that it began before', async () => {
    const { ctx: context, connectedTools, turnOffImages, run, build } = await stage()
    const offered = (): readonly [boolean, boolean] =>
      [context.tools.get('game_create_character') !== undefined, connectedTools().includes('game_create_character')]
    expect(offered()).toEqual([true, true])
    const drawn = Promise.withResolvers<undefined>()
    const make = build.getMockImplementation()!
    build.mockImplementation(async (...args) => {
      await drawn.promise
      return await make(...args)
    })
    const running = run()
    await vi.waitFor(() => { expect(build).toHaveBeenCalledOnce() })
    turnOffImages()
    await vi.waitFor(() => { expect(offered()).toEqual([false, false]) })
    expect(connectedTools()).toEqual([TOOL_NAME, 'game_create_human'])
    drawn.resolve(undefined)
    expect(told(await running)).toMatchObject({ path: 'res://models/people/Orc.glb' })
    expect(text(await run({ name: 'Imp' }))).toBe('Error: unknown tool "game_create_character"')
    context.provide('gameImages', {})
    await vi.waitFor(() => { expect(offered()).toEqual([true, true]) })
  })

  it('draws nothing for a project that cannot take the character', async () => {
    const { ctx: context, run, build } = await stage(true)
    context.on('game-mcp/check-unreal-human', () => Promise.reject(new HarnessError('The project is of an older Unreal Engine.', 'UNREAL_PROJECT_OLDER')))
    const result = await run()
    expect(result.isError && result.error.info).toMatchObject({ code: 'UNREAL_PROJECT_OLDER' })
    expect(build).not.toHaveBeenCalled()
  })

  it('draws nothing for choices that no character can be made from', async () => {
    const { project, run, build } = await stage()
    const longest = { description: 'x'.repeat(1500), height: 0.1 }
    for (const args of [
      { name: '../Escape' }, { name: 'NUL' }, { name: 'x'.repeat(33) }, { description: ' \n' }, { description: 'x'.repeat(1501) },
      { height: 0.09 }, { height: 50.1 }, { quality: 'cinematic' }, { picture: 'art/missing.png' }, { picture: 'art' }, { picture: '//host/share/orc.png' },
      { picture: '\\\\host\\share\\orc.png' },
    ]) {
      await mkdir(join(project, 'art'), { recursive: true })
      const result = await run(args)
      expect(result.isError && result.error.info, JSON.stringify(args)).toMatchObject({ code: 'INVALID_ARGS' })
    }
    expect(build).not.toHaveBeenCalled()
    expect((await run(longest)).isError).toBe(false)
  })

  it('takes a picture by its path in the working directory or by an absolute one', async () => {
    const { project, run, build } = await stage()
    const picture = join(project, 'art', 'orc.png')
    await mkdir(join(project, 'art'))
    await writeFile(picture, 'concept art')
    await run({ picture: 'art/orc.png' })
    await run({ name: 'Ogre', picture })
    expect(build.mock.calls.map(([, spec]) => spec.picture)).toEqual([picture, picture])
  })

  it('shows the picture to a model that takes images, and goes without where it cannot', async () => {
    const { ctx: context, agent, run, build } = await stage()
    let inputModalities: readonly string[] | undefined = ['text', 'image']
    context.provide('llm', { resolveModelInfo: (_provider: string, id: string) => Promise.resolve({ id, inputModalities }) } as never)
    const stored = { attachmentId: 'a1', mediaType: 'image/jpeg', bytes: SHEET.length, width: 1680, height: 1120, name: 'Orc.jpg' }
    const saveImages = vi.fn((_images: readonly object[]) => Promise.resolve([stored]))
    context.provide('attachments', { saveImages } as never)
    const shown = await run()
    expect(shown.content.slice(1)).toEqual([{ type: 'image', attachment: stored }])
    expect(told(shown)).not.toHaveProperty('picture')
    expect(saveImages).toHaveBeenCalledExactlyOnceWith([{ data: SHEET, mediaType: 'image/jpeg', name: 'Orc.jpg' }])
    // The store is full.
    saveImages.mockRejectedValueOnce(new Error('ENOSPC'))
    const unstored = await run({ name: 'Ogre' })
    expect([unstored.isError, unstored.content.length]).toEqual([false, 1])
    for (const blind of [['text'], undefined]) {
      inputModalities = blind
      expect((await run({ name: blind === undefined ? 'Troll' : 'Giant' })).content).toHaveLength(1)
    }
    expect(saveImages).toHaveBeenCalledTimes(2)
    // A picture that the Blender tools could not write.
    inputModalities = ['image']
    build.mockImplementationOnce(async ({ glb }) => {
      await writeFile(glb, 'glTF')
      return { ...RIG, parts: [] }
    })
    const pictureless = await call(context, agent, 'game_create_character', { ...ORC, name: 'Imp' })
    expect(pictureless.content).toHaveLength(1)
    expect(told(pictureless)).not.toHaveProperty('sheet')
  })

  it('imports with the same call a character whose import failed, without drawing it again', async () => {
    const { ctx: context, project, run, build } = await stage()
    const controller = new AbortController()
    const importer = vi.spyOn(context.get('godot')!, 'importProject')
      .mockRejectedValueOnce(new Error('Too little free memory to start Godot.'))
      .mockImplementationOnce(() => {
        controller.abort()
        return Promise.reject(new Error('stopped'))
      })
    const first = told(await run({ cape: true }))
    expect(first.note).toContain('GLB saved. Import pending. Too little free memory to start Godot. The same call imports it without building it again.')
    expect(await waiting(project)).toEqual(['character-Orc.json'])
    // A character of other choices is not the one that waits.
    const other = await run({ cape: false })
    expect(other.isError && other.error.info).toMatchObject({ code: 'INVALID_ARGS' })
    expect(text(other)).toContain('models/people/Orc.glb exists. Choose a new name.')
    expect((await run({ cape: true }, controller.signal)).isError).toBe(true)
    const made = told(await run({ cape: true }))
    expect({ ...made, note: undefined }).toEqual({ ...first, note: undefined })
    expect(made.note).not.toContain('pending')
    expect(importer).toHaveBeenCalledTimes(3)
    expect(build).toHaveBeenCalledOnce()
    expect(await waiting(project)).toEqual([])
    expect(text(await run({ cape: true }))).toContain('models/people/Orc.glb exists. Choose a new name.')
  })

  it('imports with the next same call the character that was finished just as a call was stopped', async () => {
    const { imports, run, build } = await stage()
    const controller = new AbortController()
    const make = build.getMockImplementation()!
    build.mockImplementationOnce(async (files, spec) => {
      const made = await make(files, spec)
      controller.abort(new Error('stopped'))
      return made
    })
    expect((await run({}, controller.signal)).isError).toBe(true)
    expect(imports).toEqual([])
    expect(told(await run())).toMatchObject({ path: 'res://models/people/Orc.glb', bones: 53 })
    expect(build).toHaveBeenCalledOnce()
  })

  it('gives the same call the character that another one is making, and refuses that name to other choices meanwhile', async () => {
    const { project, connected, run, build } = await stage()
    const drawn = Promise.withResolvers<undefined>()
    const make = build.getMockImplementation()!
    build.mockImplementationOnce(async (files, spec) => {
      await drawn.promise
      return await make(files, spec)
    })
    const first = run()
    await vi.waitFor(() => { expect(build).toHaveBeenCalledOnce() })
    const same = [run(), run({ height: 1.8 })]
    const elsewhere = connected.definition.execute({ ...ORC, project }, { signal } as ToolRunContext)
    const busy = 'Another call is still making Orc. Wait until it is done, or choose another name.'
    expect(text(await run({ tail: true }))).toContain(busy)
    drawn.resolve(undefined)
    const made = told(await first)
    for (const other of same) expect(told(await other)).toEqual(made)
    expect(await elsewhere).toMatchObject(made)
    expect(build).toHaveBeenCalledOnce()
  })

  it('says why a character could not be made, and keeps the codes of the image tools', async () => {
    const { project, run, build, stop } = await stage()
    build.mockRejectedValueOnce(new HarnessError('This account\'s AI usage is used up.', 'IMAGE_USAGE_LIMIT'))
    const unpaid = await run()
    expect(unpaid.isError && unpaid.error.info).toMatchObject({ code: 'IMAGE_USAGE_LIMIT' })
    build.mockRejectedValueOnce(new Error('The image service declined to draw it. Describe it in other words.'))
    const declined = await run()
    expect(declined.isError && declined.error.info).toMatchObject({ code: 'GAME_CHARACTER_CREATOR_FAILED' })
    expect(text(declined)).toContain('The image service declined to draw it. Describe it in other words.')
    stop()
    const without = await run()
    expect(without.isError && without.error.info).toMatchObject({ code: 'TOOL_CONTEXT_UNAVAILABLE' })
    expect(text(without)).toContain('Characters need the WASD Engine Blender tools.')
    expect(await readdir(join(project, 'models/people'))).toEqual([])
  })

  it('takes absolute paths alone from connected agents, and returns the picture to them as image bytes', async () => {
    const { project, connected, build } = await stage()
    const exec = { signal } as ToolRunContext
    expect([connected.readOnly, connected.spendsUsage]).toEqual([false, true])
    for (const args of [ORC, { ...ORC, project: 'game' }, { ...ORC, project, picture: 'art/orc.png' }]) {
      await expect(connected.definition.execute(args, exec)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    }
    expect(build).not.toHaveBeenCalled()
    const args = { ...ORC, project }
    const value = await connected.definition.execute(args, exec) as JsonValue
    const [described, picture, ...rest] = await connected.content!(value, args, exec)
    expect(described?.type === 'text' && JSON.parse(described.text)).toMatchObject({ path: 'res://models/people/Orc.glb' })
    expect(picture).toEqual({ type: 'image', data: SHEET.toString('base64'), mimeType: 'image/jpeg' })
    expect(rest).toEqual([])
    // A call that got no picture, here one whose execution the tool has never seen, has the text alone.
    expect(await connected.content!(value, args, { signal } as ToolRunContext)).toEqual([described])
  })
})
