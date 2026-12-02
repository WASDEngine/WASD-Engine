/**
 * A Host composition with the real Agent, tool, prompt, and executor services, a fake account sign-in, a fake WASD
 * Engine API, and the image generation plugin loaded with its validated configuration.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent, type Model } from '@deepseek-ai/dsh-agent'
import { createInboxStub, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import * as ImageGeneration from '../src/index.ts'
import { startFakeImageApi, type FakeImageApi } from './fixtures.ts'

/** The token the fake sign-in releases to the API origin. */
export const TOKEN = 'wasd-token-for-tests'

/** The fake account sign-in: whether it is signed in, and what the plugin asked of it. */
export interface FakeAccount {
  signedIn: boolean
  /** URLs the plugin asked a token for. */
  readonly resolved: string[]
  /** Tokens the plugin reported as refused. */
  readonly rejected: string[]
}

/** A running composition owned by one spec. */
export interface Composition {
  readonly ctx: Context
  readonly api: FakeImageApi
  readonly account: FakeAccount
  /** The Agent's working directory. */
  readonly work: string
  /** The calling Agent. */
  readonly agent: Agent
  /** Dispose the image generation plugin's fiber. */
  unload(): Promise<void>
  cleanup(): Promise<void>
}

async function fakeAgent(ctx: Context, id: string): Promise<Agent> {
  const scope = ctx.plugin(() => {})
  const sessionId = SessionId(id)
  const route = { provider: 'test', model: 'test' }
  const selection: Model = { current: () => route, select: () => {} }
  const agent: Agent = {
    id: sessionId, options: {}, session: Session.create(sessionId), model: selection, inbox: createInboxStub(), status: 'idle', ctx: scope.ctx,
    send: () => {}, followup: () => {}, steer: () => {}, inject: () => {}, cancel() {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await ctx.agents.register(agent)
  return agent
}

/**
 * Compose the services, a fake API, a signed-in account whose token goes only to the fake's origin, and the plugin.
 * @param config - plugin configuration beside the fake's origin.
 * @returns the composition; call cleanup in teardown.
 */
export async function compose(config: Partial<ImageGeneration.Config> = {}): Promise<Composition> {
  const api = await startFakeImageApi()
  const work = await mkdtemp(join(tmpdir(), 'dsh-image-generation-work-'))
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, work)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  const account: FakeAccount = { signedIn: true, resolved: [], rejected: [] }
  ctx.provide('deepseekAccount', {
    async getState() {
      return { status: account.signedIn ? 'credential-stored' : 'signed-out', links: { usageUrl: `${api.origin}/usage`, topUpUrl: `${api.origin}/top_up` }, attempt: null }
    },
    async resolveRequestCredential(url: string) {
      account.resolved.push(url)
      if (!account.signedIn || new URL(url).origin !== api.origin) return undefined
      return {
        headers: { 'x-dsh-auth-token': TOKEN },
        revoked: new AbortController().signal,
        async reject() { account.rejected.push(TOKEN) },
      }
    },
  } as never)
  const fiber = ctx.plugin(ImageGeneration, ImageGeneration.Config({ apiOrigin: api.origin, ...config }))
  await fiber
  const agent = await fakeAgent(ctx, 'owner')
  return {
    ctx, api, account, work, agent,
    unload: () => fiber.dispose(),
    async cleanup() {
      await ctx.fiber.dispose()
      await api.close()
      await rm(work, { recursive: true, force: true })
    },
  }
}

let calls = 0

/**
 * Call a tool as the composition's Agent.
 * @param composition - composition.
 * @param name - tool name.
 * @param args - arguments.
 * @returns the settled result.
 */
export function callTool(composition: Composition, name: string, args: Record<string, unknown> = {}): Promise<ToolExecutionResult> {
  calls += 1
  return executeToolFixture(composition.ctx, { signal: new AbortController().signal, callId: ToolCallId(`image-${calls}`), name, arguments: args, agent: composition.agent })
}

/**
 * Join a result's text blocks.
 * @param result - tool result.
 * @returns the text.
 */
export function text(result: ToolExecutionResult): string {
  return result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}
