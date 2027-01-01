/**
 * A connected agent creates a game project through WASD Engine's MCP server in the shipped Web composition: the
 * server instructions, which are the overview with every shipped plugin, fit in the 4,096 characters that Claude Code
 * keeps, limit no application's sessions, so that helper agents all start at once, and put a fitting download before
 * Nano Banana and ElevenLabs, a plugin's guide comes from `search_game_tools`, the bundled game-look skill and an
 * add-on's guide with the files it links come from `game_addons`, and `create_game_project` makes the folder in WASD
 * Engine's folder for game projects with a Git repository and its one commit, as the Create game project dialog does,
 * and registers it with no Session, its result ends with the new game guidance of WASD Engine's game tools overlay, the
 * window's sidebar lists it as a game project, and the project's credits hold the model the agent named. The agent then
 * gives WASD Engine's own agent a task in such a project with `agent_send`: it hears what that agent will do and gets its
 * report, while the window shows the task on the project's tile, and in the task's chat that the message came from it.
 */
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser } from 'playwright'
import { afterEach, expect, it, onTestFailed, vi } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { listeningGameMcp, shippedNewGameGuidance, writeGameMcpPatch } from './game-mcp-support.ts'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const NAME = 'Space Frogs'

const TASK_PROVIDER = 'game-mcp-task-web-test'
const FIRST_WORDS = 'OK, I\'ll check what makes the frames drop.'
const REPORT = 'The frames no longer drop: the fog in the swamp drew 40 planes on top of each other, and is one volume now.'

/** WASD Engine's agent at a task: it says what it will do, looks at the project, and reports once {@link finish} runs. */
class TaskAdapter extends LlmAdapter {
  finish!: () => void
  private readonly finished = new Promise<void>((resolve) => { this.finish = resolve })
  private steps = 0

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    // A request with a purpose is not the conversation's, such as the one for a title.
    if (options.purpose !== undefined) {
      yield* textResponse('Frogs')
      return
    }
    this.steps += 1
    if (this.steps === 1) {
      yield* toolCallResponse('look', 'read', { file_path: 'project.godot' }, FIRST_WORDS)
      return
    }
    await this.finished
    yield* textResponse(REPORT)
  }
}

let scaffold: WebScaffold | undefined
let browser: Browser | undefined
let client: Client | undefined
let data: string | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await client?.close()
  client = undefined
  await browser?.close()
  browser = undefined
  await scaffold?.close()
  scaffold = undefined
  if (data !== undefined) await rm(data, { recursive: true, force: true })
  data = undefined
})

it('creates a game project for a connected agent, which the window lists as a game project with no Session', async () => {
  data = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-project-'))
  const guidance = shippedNewGameGuidance()
  scaffold = await launchWebScaffold({ extraOverlayPath: await writeGameMcpPatch(data, guidance) })
  const ctx = scaffold.ctx
  const { url, token } = await listeningGameMcp(ctx, data)

  browser = await chromium.launch()
  const page = await newEnglishPage(browser)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-game-mcp-project'))
  const tripwire = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  const sessions = page.getByRole('tree', { name: 'Sessions' })
  await sessions.waitFor({ timeout: 30_000 })
  const liveSessions = ctx.sessions.list().length

  client = new Client({ name: 'claude-code', version: '2.1.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))

  // Claude Code passes its model the first 4,096 characters of the instructions: the overview, with every shipped
  // plugin, is the whole of them and fits, so nothing is cut, and the plugins' guides are one search away.
  const overview = client.getInstructions() ?? ''
  expect(overview.length).toBeGreaterThan(0)
  expect(overview.length).toBeLessThanOrEqual(4096)
  for (const plugin of ['godot', 'blender', 'game', 'graphics', 'image', 'elevenlabs']) {
    expect(overview).toContain(`\n- ${plugin}: `)
  }
  // An add-on installs only into a folder that has project.godot, so the plan writes it first.
  expect(overview).toContain('write project.godot, install the add-ons that fit (game_addons action search)')
  // The overview limits no application's sessions, so an agent starts all its helper agents in one message, in the
  // background where its agent tool can, at high effort, and helpers write the code too.
  expect(overview).not.toMatch(/sessions? at once/u)
  expect(overview).toContain('\n2. Make, 25 minutes: start all helper agents in one message, in the background if your agent tool can; helpers write the code too. ')
  expect(overview).toContain(' Start every helper agent at high effort.\n')
  // Each asset comes from a fitting download first, then from Nano Banana and ElevenLabs.
  for (const preference of [
    'and 3D models to download. Look here before you make an asset.\n',
    'and HDRI skies to download.\n',
    'many images in one call. Prefer it to drawing 2D art yourself.\n',
    'clone the user\'s own voices.\n',
  ]) {
    expect(overview).toContain(preference)
  }
  // What to do comes before the plugin list, and the last line tells an agent that it has the instructions whole.
  expect(overview).toContain('start no helpers, and reply in at most 10 lines.\n\nWhat each plugin adds, by the id that starts its tools\' names:\n')
  expect(overview.endsWith('\n\nThese are the whole instructions.')).toBe(true)
  const guide = await client.callTool({ name: 'search_game_tools', arguments: { plugin: 'blender' } })
  expect((guide.content as { type: string; text?: string }[])[0]?.text)
    .toContain('Blender guide (where it names one of the tools below without the blender_ prefix, add the prefix):\n\nBlender runs headless')

  // A connected agent has no skills: it reads the bundled game-look skill, which the add-ons' guide names, and each
  // add-on's guide with the files it links through game_addons, with the Blender tool named as this server offers it.
  const textOf = (called: Awaited<ReturnType<Client['callTool']>>): string =>
    (called.content as { type: string; text?: string }[]).flatMap(block => block.type === 'text' ? [block.text ?? ''] : []).join('\n')
  const addons = textOf(await client.callTool({ name: 'search_game_tools', arguments: { plugin: 'game' } }))
  expect(addons).toContain('game_create_human')
  expect(addons).toContain('game_create_character')
  expect(addons).toContain('read it with action guide and its name as id:\n- game-look: Make a 3D Godot game look finished')
  expect(textOf(await client.callTool({ name: 'game_addons', arguments: { action: 'guide', id: 'game-look' } }))).toContain('# The look of a 3D game')
  const mpfb = textOf(await client.callTool({ name: 'game_addons', arguments: { action: 'guide', id: 'mpfb' } }))
  expect(mpfb).toContain('`blender_execute_python`')
  expect(mpfb).toContain('wasd_addons.enable("mpfb")')
  expect(mpfb).toContain('m.create(')
  expect(mpfb).toContain('The file references/asset-packs.md, which this guide links:\n\n# Customize a human')
  expect(mpfb).not.toContain('mcp__')
  const packs = textOf(await client.callTool({ name: 'game_addons', arguments: { action: 'guide', id: 'mpfb', reference: 'references/asset-packs.md' } }))
  expect(packs).toContain('The file references/asset-packs.md, which the guide mpfb links:\n\n# Customize a human')
  expect(packs).not.toContain('mcp__')

  // The agent names the model it is, which WASD Engine cannot see, so the game's page can credit it.
  const result = await client.callTool({ name: 'create_game_project', arguments: { name: NAME, model: 'Claude Fable 5.2' } })
  const text = (result.content as { type: string; text?: string }[]).flatMap(block => block.type === 'text' ? [block.text ?? ''] : []).join('\n')
  expect(result.isError, text).toBeFalsy()

  // The folder sits in WASD Engine's folder for game projects, with the repository the dialog makes.
  const path = join(scaffold.workspaceCwd, 'Documents', 'WASD Engine', NAME)
  expect(text).toBe(`Created the game project "${NAME}" in ${path}, which WASD Engine lists among the user's game projects. `
    + 'The folder holds a Git repository with one empty commit and no game files yet. '
    + 'Before you write code, plan the game around the plugins that the server instructions list. '
    + 'Make the game in this folder, and write its project.godot before you install add-ons into it: config/features starting with "4.8", '
    + 'renderer/rendering_method="forward_plus" for desktop 3D ("gl_compatibility" for a Web-first game) '
    + 'and limits/opengl/max_renderable_lights=128 under [rendering], '
    + '3d/physics_engine="Jolt Physics" under [physics], '
    + 'window/size/viewport_width=1280, window/size/viewport_height=720, window/stretch/mode="canvas_items" ("viewport" for pixel art), '
    + 'and window/stretch/aspect="expand" under [display], and the input actions the plan names, so that helpers need not edit it. '
    + `Where a game tool takes project, pass this folder's absolute path.\n\n${guidance}`)
  expect(guidance).toMatch(/^These additional instructions are the recommended prompt for building games with WASD Engine\./u)
  expect(execFileSync('git', ['-C', path, 'log', '--format=%s'], { encoding: 'utf8' }).trim()).toBe(`Create ${NAME}`)
  const workspace = ctx.workspaceRegistry.list().find(entry => entry.path === path)
  expect(await readFile(join(path, '.wasdengine', 'visuals.pending'), 'utf8')).toBe('wasd-look')
  expect(workspace?.title).toBe(NAME)
  expect(workspace?.sessionIds).toEqual([])
  expect(ctx.sessions.list()).toHaveLength(liveSessions)
  // WASD Engine Plugins credits the new game with the named model, which a release from the window uploads later.
  await vi.waitFor(async () => {
    expect(JSON.parse(await readFile(join(path, '.wasdengine', 'credits.json'), 'utf8'))).toEqual({
      format: 1, models: [{ name: 'Claude Fable 5.2' }], tools: [], agents: [{ id: 'claude-code', model: 'Claude Fable 5.2' }],
    })
  }, { timeout: 10_000 })

  // The window lists the project as a game project, folded, and showing it opened no Session.
  const row = sessions.locator(`[role="treeitem"][data-row-key="workspace:${String(workspace?.id)}"]`)
  await row.waitFor({ timeout: 30_000 })
  expect(await row.textContent()).toContain(NAME)
  expect(await row.getAttribute('aria-expanded')).toBe('false')
  // A game project row shows its actions while hovered.
  await row.hover()
  await row.getByRole('button', { name: `Game project actions for ${NAME}` }).waitFor({ timeout: 10_000 })
  expect(ctx.sessions.list()).toHaveLength(liveSessions)
  expect(ctx.workspaceRegistry.list().find(entry => entry.path === path)?.sessionIds).toEqual([])
  expect(tripwire.pageErrors).toEqual([])
}, 180_000)

it('gives WASD Engine\'s own agent a task for a connected agent, which the window shows on the project\'s tile and in its chat', async () => {
  data = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-task-'))
  scaffold = await launchWebScaffold({ extraOverlayPath: await writeGameMcpPatch(data, '') })
  const ctx = scaffold.ctx
  const adapter = new TaskAdapter()
  ctx.effect(() => ctx.llm.registerAdapter([TASK_PROVIDER], adapter), 'game MCP task scripted model')
  await ctx.agentDefaultModel.saveSelection({ provider: TASK_PROVIDER, model: 'scripted' })
  // The window shows the user's game projects, as after the choice of another agent in the introduction.
  await ctx.settings.update('ui-settings-account', { workflow: 'agent' })
  const project = join(scaffold.workspaceCwd, NAME)
  await mkdir(project)
  await writeFile(join(project, 'project.godot'), `config_version=5\n\n[application]\n\nconfig/name="${NAME}"\n`)
  await ctx.workspaceRegistry.create(project)
  const { url, token } = await listeningGameMcp(ctx, data)

  browser = await chromium.launch()
  const page = await newEnglishPage(browser)
  onTestFailed(() => saveFailureShot(page, 'web-e2e-game-mcp-task'))
  const tripwire = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })

  client = new Client({ name: 'muse', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const { content } = await client!.callTool({ name, arguments: args })
    return (content as { type: string; text?: string }[]).flatMap(block => block.type === 'text' ? [block.text ?? ''] : []).join('\n')
  }
  const message = 'The user hits frame drops in the swamp since the fog was added. Find out why, and fix it.'
  expect(await call('agent_send', { project, task: 'Frame drops', message })).toContain(FIRST_WORDS)

  // The project's tile lists the task while WASD Engine's agent works on it, and after its report.
  const task = page.getByRole('list', { name: `Tasks in ${NAME}` }).getByRole('button')
  await vi.waitFor(async () => { expect(await task.allInnerTexts()).toEqual(['Muse: Frame drops\nWASD Engine is working on it']) }, { timeout: 30_000 })
  adapter.finish()
  expect(await call('agent_wait', { project, task: 'Frame drops' })).toContain(REPORT)
  await vi.waitFor(async () => { expect(await task.allInnerTexts()).toEqual(['Muse: Frame drops\nEnded: see what it did']) }, { timeout: 30_000 })

  // Its chat holds both agents' messages and says who sent the first, and leaves out the note that WASD Engine's agent read.
  await task.click()
  await page.getByText(REPORT).waitFor({ timeout: 30_000 })
  const row = page.locator('[data-message-bubble]').filter({ hasText: message })
  expect(await row.count()).toBe(1)
  expect(await page.getByText('From Muse', { exact: true }).count()).toBe(1)
  expect(await page.getByText(FIRST_WORDS).count()).toBe(1)
  expect(await page.getByText('The next message comes from').count()).toBe(0)
  expect(tripwire.pageErrors).toEqual([])
}, 180_000)
