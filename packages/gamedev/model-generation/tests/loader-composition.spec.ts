/**
 * REAL-composition proof: a test-only `cordis.yml` boots the model, Session, tool, prompt, executor, Agent, agent loop,
 * filesystem, and working directory rows, a fake account sign-in, and the `model-generation` row with a loopback WASD
 * Engine API through the vendored Loader. A scripted Session model starts a 3D model, goes on, and saves it by its task:
 * the API receives one start with the account's token, and the file lands in the game project. Signed out, the tool
 * result asks for a sign-in before any request. The tool is there only while the switch of Settings › General, which
 * starts off, is on.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import * as AgentRegistry from '@deepseek-ai/dsh-agent'
import * as AgentLoop from '@deepseek-ai/dsh-agent-loop'
import * as LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import * as Llm from '@deepseek-ai/dsh-llm'
import { createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import * as SessionStore from '@deepseek-ai/dsh-session-store'
import * as PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as SessionProjection from '@deepseek-ai/dsh-session-projection'
import * as SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as Tools from '@deepseek-ai/dsh-tools'
import * as WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as ModelGeneration from '../src/index.ts'
import { cutout, startFakeModelApi, taskId, type FakeModelApi } from './fixtures.ts'

/** The account token the fake sign-in releases to the loopback API. */
const TOKEN = 'wasd-account-token'

/** One booted composition. */
interface Booted {
  readonly ctx: Context
  readonly api: FakeModelApi
  /** The fake account sign-in. */
  readonly account: { signedIn: boolean }
  /** The Godot project, the Agents' working directory. */
  readonly work: string
  /** Turn 3D models on or off, as the Settings page saves it into the row. */
  turn(on: boolean): Promise<void>
}

let root: string | undefined
let context: Context | undefined
let loopback: FakeModelApi | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await loopback?.close()
  loopback = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/**
 * Boot the test composition through the Loader.
 * @param enabled - the switch as the user saved it; undefined leaves the row without it, as it ships.
 * @returns the booted context, the loopback API, the fake sign-in, the game project, and the switch.
 */
async function boot(enabled?: boolean): Promise<Booted> {
  root = await mkdtemp(join(tmpdir(), 'dsh-model-generation-loader-'))
  const work = join(root, 'game')
  await mkdir(join(work, 'art'), { recursive: true })
  await writeFile(join(work, 'project.godot'), '')
  await writeFile(join(work, 'art', 'golem.png'), await cutout().png().toBuffer())
  const api = await startFakeModelApi()
  loopback = api
  const account = { signedIn: true }
  const accountPlugin = {
    name: 'test-deepseek-account',
    apply(ctx: Context) {
      ctx.provide('deepseekAccount', {
        resolveRequestCredential: (url: string) => Promise.resolve(account.signedIn && url.startsWith(api.origin)
          ? { headers: { 'x-dsh-auth-token': TOKEN }, revoked: new AbortController().signal, reject: () => Promise.resolve() }
          : undefined),
        getState: () => Promise.resolve({ status: account.signedIn ? 'credential-stored' : 'signed-out' }),
      } as never)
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
    ['@test/deepseek-account', accountPlugin],
    ['@deepseek-ai/dsh-model-generation', ModelGeneration],
  ])
  const configs = new Map<string, unknown>([
    ['@deepseek-ai/dsh-fs-local', { cwd: work }],
    ['@deepseek-ai/dsh-working-directory', { defaultDirectory: work }],
    ['@deepseek-ai/dsh-model-generation', { apiOrigin: api.origin, pollIntervalMs: 5, ...enabled === undefined ? {} : { enabled } }],
  ])
  const configPath = join(root, 'cordis.yml')
  // JSON is YAML, so each configuration keeps its exact values.
  await writeFile(configPath, `${JSON.stringify([...modules.keys()].map(name => ({ name, ...configs.has(name) ? { config: configs.get(name) } : {} })))}\n`)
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
  const row = [...ctx.loader.entries()].find(entry => entry.options.name === '@deepseek-ai/dsh-model-generation')
  return {
    ctx, api, account, work,
    async turn(on) { await row?.update({ config: { apiOrigin: api.origin, pollIntervalMs: 5, enabled: on } }) },
  }
}

/** The text of the last tool message that a model request carries. */
function toolText(request: GenerateOptions | undefined): string {
  const content = request?.messages.findLast(entry => entry.role === 'tool')?.content ?? []
  return content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

/** Turns run so far, which name the Session and the model route of the next. */
let turns = 0

/**
 * Run one turn of a Session whose scripted model calls `model_generate` once for each list of arguments, then answers.
 * @param booted - the composition.
 * @param calls - the arguments of each call.
 * @returns the Session model's requests.
 */
async function generateTurn(booted: Booted, calls: ReadonlyArray<Record<string, unknown>>): Promise<GenerateOptions[]> {
  turns += 1
  const id = `golem-${String(turns)}`
  const model = new MockAdapter([
    ...calls.map((args, index) => toolCallResponse(`call-${String(index)}`, 'model_generate', args)), textResponse('Done.'),
  ])
  booted.ctx.llm.registerAdapter([id], model)
  const { agent } = await booted.ctx.agents.create({
    sessionId: SessionId(id), meta: { cwd: booted.work }, agentOptions: { provider: id, model: 'mock' },
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Make the golem.' }], source: { kind: 'user' } }))
  await Promise.resolve()
  await agent.whenIdle()
  expect(model.requests).toHaveLength(calls.length + 1)
  return model.requests
}

describe('model_generate in a Loader-booted composition', () => {
  it('starts a model with the account\'s token, and saves it into the game project in a later call', async () => {
    const booted = await boot(true)
    const { api, work } = booted
    api.reports = [{ status: 'running', progress: 50 }, { status: 'success' }]
    const [first, started, saved] = await generateTurn(booted, [
      { image: 'art/golem.png', height: 2.4, wait: false }, { task_id: taskId(1), path: 'models/golem.glb' },
    ])
    expect(first?.tools?.some(tool => tool.name === 'model_generate')).toBe(true)
    expect(toolText(started)).toContain(`The model was started. It takes about 10 minutes, longer while others wait before it. Go on with other work, then call model_generate with task_id "${taskId(1)}"`)
    expect(toolText(saved)).toContain('Saved models/golem.glb (')
    expect(await readFile(join(work, 'models', 'golem.glb'))).toEqual(api.file)
    expect(api.requests.map(request => [request.line, request.token])).toEqual([
      ['POST /v1/3d/generate', TOKEN],
      [`GET /v1/3d/tasks/${taskId(1)}`, TOKEN],
      [`GET /v1/3d/tasks/${taskId(1)}`, TOKEN],
      [`GET /files/${taskId(1)}.glb`, undefined],
    ])
    expect(api.requests[0]?.body).toMatchObject({ faces: 30_000, height: 2.4 })
  })

  it('asks for a sign-in while signed out, before any request', async () => {
    const booted = await boot(true)
    booted.account.signedIn = false
    const [, followUp] = await generateTurn(booted, [{ image: 'art/golem.png', path: 'models/golem.glb' }])
    expect(toolText(followUp)).toBe('Error: WASD Engine is signed out, and 3D models are made through the signed-in account. Ask the user to sign in to WASD Engine, then try again.')
    expect(booted.api.requests).toEqual([])
    expect((await readdir(booted.work)).sort()).toEqual(['art', 'project.godot'])
  })

  it('gives a Session the tool only once the user turns 3D models on, and until the user turns them off', async () => {
    const booted = await boot()
    const { api, work } = booted
    const call = { image: 'art/golem.png', path: 'models/golem.glb' }
    const refused = async (): Promise<void> => {
      const [first, followUp] = await generateTurn(booted, [call])
      expect(first?.tools?.map(tool => tool.name) ?? []).not.toContain('model_generate')
      expect(toolText(followUp)).toBe('Error: unknown tool "model_generate"')
      expect(api.requests).toEqual([])
      expect((await readdir(work)).sort()).toEqual(['art', 'project.godot'])
    }
    await refused()
    await booted.turn(true)
    await booted.turn(false)
    await refused()

    await booted.turn(true)
    const [first, followUp] = await generateTurn(booted, [call])
    expect(first?.tools?.map(tool => tool.name)).toContain('model_generate')
    expect(toolText(followUp)).toContain('Saved models/golem.glb (')
  })

  it('finishes and saves a model that was being made when the user turned 3D models off', async () => {
    const booted = await boot(true)
    const { api, ctx, work } = booted
    api.reports = [{ status: 'running', progress: 50 }, { status: 'running', progress: 60 }, { status: 'success' }]
    const made = generateTurn(booted, [{ image: 'art/golem.png', path: 'models/golem.glb' }])
    await vi.waitFor(() => { expect(api.requests.length).toBeGreaterThan(0) })
    await booted.turn(false)
    expect(ctx.tools.get('model_generate')).toBeUndefined()
    expect(toolText((await made)[1])).toContain('Saved models/golem.glb (')
    expect(await readFile(join(work, 'models', 'golem.glb'))).toEqual(api.file)
  })
})
