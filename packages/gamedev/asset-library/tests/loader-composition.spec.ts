/**
 * REAL-composition proof: a test-only `cordis.yml` boots the model, Session, tool, prompt, executor, Agent, agent loop,
 * filesystem, working directory, local attachment, and Typert registry rows, a fake account sign-in, and the shipped
 * `asset-library` row through the vendored Loader. A scripted Session model that sees images, whose system prompt holds
 * the `asset-library` section, searches a fake site and downloads the first result: the model receives the results' text
 * with their pictures on one sheet, and the file lands in the game project with its record. While the site says that the
 * library is not open to the account, the Session's model gets neither the tools nor the section.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as AgentRegistry from '@deepseek-ai/dsh-agent'
import * as AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import * as LocalAttachments from '@deepseek-ai/dsh-attachment-local'
import * as LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as Llm from '@deepseek-ai/dsh-llm'
import { createUserMessage, type GenerateOptions, type LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import * as SessionStore from '@deepseek-ai/dsh-session-store'
import * as PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as SessionProjection from '@deepseek-ai/dsh-session-projection'
import * as SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as Tools from '@deepseek-ai/dsh-tools'
import * as TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import * as WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as AssetLibrary from '../src/index.ts'
import { SESSION_PROMPT } from '../src/prompt.ts'
import { FakeAccount, offered, TOOLS } from './composition.ts'
import { IDS, startFakeLibrary, TOKEN, type FakeLibrary } from './fixtures.ts'

/** The fork's overlay that inserts the shipped `asset-library` row. */
const GAME_TOOLS_OVERLAY = fileURLToPath(new URL('../../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml', import.meta.url))

/** A scripted model that takes images, so a tool result's picture reaches it. */
class SeeingAdapter extends MockAdapter {
  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { ...await super.resolveModel(provider, model), inputModalities: ['text', 'image'] }
  }
}

/** One booted composition. */
interface Booted {
  readonly ctx: Context
  /** The Godot project, the Agents' working directory. */
  readonly work: string
}

let root: string | undefined
let context: Context | undefined
let site: FakeLibrary | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await site?.close()
  site = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** The shipped `asset-library` row, as the game tools overlay inserts it. */
function shippedRow(): unknown {
  const row = loadOverlayPatches('asset-library', GAME_TOOLS_OVERLAY)
    .flatMap(patch => patch.insert ?? [])
    .find(entry => entry.id === 'asset-library')
  expect(row).toMatchObject({ id: 'asset-library', name: '@deepseek-ai/dsh-asset-library' })
  return row
}

/**
 * Boot the test composition through the Loader, signed in to a fake site.
 * @param fake - the site.
 * @returns the booted context and the game project.
 */
async function boot(fake: FakeLibrary): Promise<Booted> {
  root = await mkdtemp(join(tmpdir(), 'dsh-asset-library-loader-'))
  const work = join(root, 'game')
  await mkdir(work)
  await writeFile(join(work, 'project.godot'), '')
  const accountPlugin = {
    name: 'test-deepseek-account',
    apply(ctx: Context) {
      ctx.provide('deepseekAccount', new FakeAccount({ origin: fake.origin, token: TOKEN, userId: 'owner' }) as never)
    },
  }
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-llm', Llm],
    ['@deepseek-ai/dsh-session-store', SessionStore],
    ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionData],
    ['@deepseek-ai/dsh-session-projection', SessionProjection],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', Tools],
    ['@deepseek-ai/dsh-tool-registry-native', NativeToolRegistry],
    ['@deepseek-ai/dsh-agent', AgentRegistry],
    ['@deepseek-ai/dsh-agent-loop', AgentLoop],
    ['@deepseek-ai/dsh-fs-local', LocalFileSystem],
    ['@deepseek-ai/dsh-working-directory', WorkingDirectory],
    ['@deepseek-ai/dsh-attachment-local', LocalAttachments],
    ['@deepseek-ai/dsh-typert-registry', TypertRegistry],
    ['@test/deepseek-account', accountPlugin],
    ['@deepseek-ai/dsh-asset-library', AssetLibrary],
  ])
  const configPath = join(root, 'cordis.yml')
  // JSON is YAML, so each configuration and the shipped row keep their exact values.
  const row = (name: string, config?: unknown): string[] => [`- name: '${name}'`, ...config === undefined ? [] : [`  config: ${JSON.stringify(config)}`]]
  await writeFile(configPath, [
    ...row('@deepseek-ai/dsh-llm'),
    ...row('@deepseek-ai/dsh-session-store'),
    ...row('@deepseek-ai/dsh-session-data-persisted'),
    ...row('@deepseek-ai/dsh-session-projection'),
    ...row('@deepseek-ai/dsh-system-prompt'),
    ...row('@deepseek-ai/dsh-tools'),
    ...row('@deepseek-ai/dsh-tool-registry-native'),
    ...row('@deepseek-ai/dsh-agent'),
    ...row('@deepseek-ai/dsh-agent-loop'),
    ...row('@deepseek-ai/dsh-fs-local', { cwd: work }),
    ...row('@deepseek-ai/dsh-working-directory', { defaultDirectory: work }),
    ...row('@deepseek-ai/dsh-attachment-local', { dshHome: join(root, 'home') }),
    ...row('@deepseek-ai/dsh-typert-registry'),
    ...row('@test/deepseek-account'),
    `- ${JSON.stringify(shippedRow())}`,
    '',
  ].join('\n'))
  const ctx = new Context()
  context = ctx
  ctx.baseUrl = `${pathToFileURL(root).href}/`
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  // Entry trees call only the module loader's `import`; this one answers from the test's own imports.
  Reflect.set(ctx.loader, 'internal', {
    version: 'v2',
    import: (specifier: string): Promise<unknown> => modules.has(specifier)
      ? Promise.resolve(modules.get(specifier))
      : Promise.reject(new Error(`unexpected Loader import: ${specifier}`)),
  })
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  const unloaded = [...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)
  expect(unloaded.map(entry => entry.options.name)).toEqual([])
  return { ctx, work }
}

/** The text of a request's system message. */
function systemText(request: GenerateOptions | undefined): string {
  const content = request?.messages.find(entry => entry.role === 'system')?.content ?? []
  return typeof content === 'string' ? content : content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

/** The last tool message that a request carries. */
function lastToolMessage(request: GenerateOptions | undefined): { readonly text: string; readonly types: readonly string[] } {
  const content = request?.messages.findLast(entry => entry.role === 'tool')?.content ?? []
  return { text: content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'), types: content.map(block => block.type) }
}

/**
 * Run one turn of a Session.
 * @param booted - the composition.
 * @param model - the Session's scripted model.
 */
async function turn(booted: Booted, model: MockAdapter): Promise<void> {
  booted.ctx.llm.registerAdapter(['mock'], model)
  const { agent } = await booted.ctx.agents.create({
    sessionId: SessionId('library'), meta: { cwd: booted.work }, agentOptions: { provider: 'mock', model: 'mock' },
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Put a barrel into the tavern.' }], source: { kind: 'user' } }))
  await Promise.resolve()
  await agent.whenIdle()
}

describe('the Asset Library\'s tools in a Loader-booted composition', () => {
  it('shows the Session\'s model what a search finds, and saves the asset that it takes into the game project', async () => {
    const fake = await startFakeLibrary()
    site = fake
    const booted = await boot(fake)
    await vi.waitFor(() => { expect(offered(booted.ctx)).toEqual([...TOOLS]) })
    const model = new SeeingAdapter([
      toolCallResponse('search', 'library_search', { query: 'barrel', words: ['cask'] }),
      toolCallResponse('download', 'library_download', { id: IDS.barrel }),
      textResponse('The barrel stands in the tavern.'),
    ])
    await turn(booted, model)
    expect(model.requests).toHaveLength(3)

    const [first, second, third] = model.requests
    expect(systemText(first)).toContain(SESSION_PROMPT)
    expect(first?.tools?.map(tool => tool.name).filter(name => name.startsWith('library_')).toSorted()).toEqual([...TOOLS].toSorted())
    const found = lastToolMessage(second)
    expect(found.types).toEqual(['text', 'image'])
    expect(found.text).toContain(`1. ${IDS.barrel}: Wooden Barrel (3D model; featured;`)
    expect(lastToolMessage(third).text).toContain('assets/library/wooden-barrel.glb')

    const file = await readFile(join(booted.work, 'assets', 'library', 'wooden-barrel.glb'))
    expect(file).toEqual(fake.files.get('/files/wooden-barrel.glb')?.data)
    expect(JSON.parse(await readFile(join(booted.work, '.wasdengine', 'library.json'), 'utf8'))).toMatchObject({
      assets: [{ path: 'assets/library/wooden-barrel.glb', id: IDS.barrel, title: 'Wooden Barrel' }],
    })
    // The download counts for the search that found the asset.
    expect(fake.to(`/assets/${IDS.barrel}/download`)).toMatchObject([{ token: TOKEN, body: { by_agent: true, search_id: 'search-2' } }])
  })

  it('gives the Session\'s model neither the tools nor the section while the library is not open to the account', async () => {
    const fake = await startFakeLibrary()
    site = fake
    fake.open = false
    const booted = await boot(fake)
    await vi.waitFor(() => { expect(fake.to('')).not.toEqual([]) })
    const model = new SeeingAdapter([textResponse('I make one.')])
    await turn(booted, model)
    const [request] = model.requests
    expect(request?.tools?.filter(tool => tool.name.startsWith('library_')) ?? []).toEqual([])
    expect(systemText(request)).not.toContain('Asset Library')
  })
})
