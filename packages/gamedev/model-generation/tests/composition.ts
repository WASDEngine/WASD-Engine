/**
 * A Host composition with the real Agent, tool, prompt, and executor services, a fake account sign-in, a fake WASD Engine
 * API, and the 3D model generation plugin loaded with its validated configuration, with short pauses.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry, { type Agent, type Model } from '@deepseek-ai/dsh-agent'
import { createInboxStub, createUnpublishedSession, MemorySessionDataService, provideWorkingDirectoryFixture, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import * as ModelGeneration from '../src/index.ts'
import { startFakeModelApi, type FakeModelApi } from './fixtures.ts'

/** The token the fake sign-in releases to the API origin. */
export const TOKEN = 'wasd-token-for-tests'

/** The fake account sign-in: whether it is signed in, and what the plugin asked of it. */
export interface FakeAccount {
  signedIn: boolean
  /** Tokens the plugin reported as refused. */
  readonly rejected: string[]
}

/** A running composition owned by one spec. */
export interface Composition {
  readonly ctx: Context
  readonly api: FakeModelApi
  readonly account: FakeAccount
  /** The Agent's working directory. */
  readonly work: string
  /** The calling Agent. */
  readonly agent: Agent
  /** Save settings as the Settings page does: the Loader commits a changed switch into the running plugin. */
  readonly save: (change: Partial<ModelGeneration.ConfigInput>) => Promise<void>
  /** Dispose the plugin's fiber. */
  unload(): Promise<void>
  cleanup(): Promise<void>
}

async function fakeAgent(ctx: Context): Promise<Agent> {
  const scope = ctx.plugin(() => {})
  const id = SessionId('owner')
  const model: Model = { current: () => ({ provider: 'test', model: 'test' }), select: () => {} }
  const agent: Agent = {
    id, options: {}, session: await createUnpublishedSession(ctx, { id }), model, inbox: createInboxStub(), status: 'idle', ctx: scope.ctx,
    send: () => {}, followup: () => {}, steer: () => {}, inject: () => {}, cancel() {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await registerTestAgent(ctx, agent)
  return agent
}

/**
 * Compose the services, a fake API, a signed-in account whose token goes only to the fake's origin, and the plugin.
 * @param config - plugin configuration beside the fake's origin and the short pauses.
 * @returns the composition; call cleanup in teardown.
 */
export async function compose(config: Partial<ModelGeneration.ConfigInput> = {}): Promise<Composition> {
  const api = await startFakeModelApi()
  const work = await mkdtemp(join(tmpdir(), 'dsh-model-generation-'))
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, work)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  const account: FakeAccount = { signedIn: true, rejected: [] }
  ctx.provide('deepseekAccount', {
    async getState() {
      return { status: account.signedIn ? 'credential-stored' : 'signed-out', links: { usageUrl: `${api.origin}/usage`, topUpUrl: `${api.origin}/top_up` }, attempt: null }
    },
    async resolveRequestCredential(url: string) {
      if (!account.signedIn || new URL(url).origin !== api.origin) return undefined
      return {
        headers: { 'x-dsh-auth-token': TOKEN },
        revoked: new AbortController().signal,
        async reject() { account.rejected.push(TOKEN) },
      }
    },
  } as never)
  const quick = { pollIntervalMs: 5, busyPauseMs: 5 }
  let settings: Partial<ModelGeneration.ConfigInput> = { enabled: true, apiOrigin: api.origin, ...quick, ...config }
  await ctx.plugin(Loader)
  ctx.loader.builtins.plugin = ModelGeneration
  const entry = await ctx.loader.create({ name: 'cordis:plugin', config: settings })
  await ctx.loader.await()
  return {
    ctx, api, account, work, agent: await fakeAgent(ctx),
    async save(change) {
      settings = { ...settings, ...change }
      await ctx.loader.update(entry, { config: settings })
    },
    async unload() { await ctx.loader.resolve(entry).fiber?.dispose() },
    async cleanup() {
      await ctx.fiber.dispose()
      await api.close()
      await rm(work, { recursive: true, force: true })
    },
  }
}

let calls = 0

/**
 * Call `model_generate` as the composition's Agent.
 * @param composition - composition.
 * @param args - arguments.
 * @param signal - the caller's cancellation; none by default.
 * @returns the settled result.
 */
export function generate(
  composition: Composition, args: Record<string, unknown>, signal = new AbortController().signal,
): Promise<ToolExecutionResult> {
  calls += 1
  return executeToolFixture(composition.ctx, {
    signal, callId: ToolCallId(`model-${String(calls)}`), name: 'model_generate', arguments: args, agent: composition.agent,
  })
}

/**
 * Join a result's text blocks.
 * @param result - tool result.
 * @returns the text.
 */
export function text(result: ToolExecutionResult): string {
  return result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}
