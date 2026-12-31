/**
 * WASD Engine: a default model and Sessions on the API-key route, which an earlier version left there, go on with the
 * account's route while no key is set, with the same model and reasoning effort, and stay where they are otherwise.
 */
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { AgentModel, modelSelectionProjectionDefinition, type Agent, type ModelSelection } from '@deepseek-ai/dsh-agent'
import { createInboxStub, createLiveSession, MemorySessionDataService, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { LlmModelInfo, ReasoningEffortId, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { leaveKeyRoute } from '../src/wasdengine-key-route.ts'

const MAX = brandString<ReasoningEffortId>('max')
const ON_KEY_ROUTE: ModelSelection = { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: MAX }
const ON_ACCOUNT_ROUTE: ModelSelection = { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: MAX }

/** A provider route that lists the given models, as the API-key route lists its own only while it has a key. */
class ListingAdapter extends LlmAdapter {
  constructor(private readonly models: readonly string[] | Error) { super() }

  override providerInfo(provider: string) { return { id: provider, name: provider } }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return this.models instanceof Error
      ? Promise.reject(this.models)
      : Promise.resolve(this.models.map(id => ({ provider, id, name: id })))
  }

  override resolveModel(provider: string, model: string) { return Promise.resolve({ provider, id: model, name: model }) }

  override async *stream(): AsyncIterable<StreamChunk> {
    // These Sessions send no request.
  }
}

/** The routes of one computer: what the API-key route lists, and whether the account's route is there. */
interface Routes {
  readonly keyRoute: readonly string[] | Error
  readonly account?: boolean
}

function registerRoutes(ctx: Context, { keyRoute, account = true }: Routes): void {
  ctx.llm.registerAdapter(['deepseek-official'], new ListingAdapter(keyRoute))
  if (account) ctx.llm.registerAdapter(['deepseek-account'], new ListingAdapter([]))
}

const mounted = { name: 'leave-key-route', inject: ['llm', 'agentDefaultModel'], apply: leaveKeyRoute }

let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
})

describe('the default model on the API-key route', () => {
  async function defaultAfterStart(routes: Routes): Promise<ModelSelection> {
    const { ctx: host } = await configurationFixture({ hmr: false })
    await host.plugin(LlmRuntime)
    registerRoutes(host, routes)
    await host.agentDefaultModel.saveSelection(ON_KEY_ROUTE)
    const saved = vi.spyOn(host.agentDefaultModel, 'saveSelection')
    await host.plugin(mounted)
    // The move starts once the profile's rows have settled.
    await host.loader.await()
    await new Promise((resolve) => { setImmediate(resolve) })
    await Promise.all(saved.mock.results.map((result): unknown => result.value))
    return host.agentDefaultModel.currentSelection()
  }

  it('moves to the account\'s route, with its model and effort, while no key is set, also before anyone signed in', async () => {
    expect(await defaultAfterStart({ keyRoute: [] })).toEqual(ON_ACCOUNT_ROUTE)
  })

  it.each([
    { why: 'a key is set', routes: { keyRoute: ['deepseek-flash'] } },
    { why: 'the app has no account route', routes: { keyRoute: [], account: false } },
    { why: 'its catalog fails', routes: { keyRoute: new Error('credential read failed') } },
  ])('stays while $why', async ({ routes }) => {
    expect(await defaultAfterStart(routes)).toEqual(ON_KEY_ROUTE)
  })
})

describe('a Session on the API-key route', () => {
  /** Start the Agent of a Session whose log names `recorded`, and return what its next request uses. */
  async function modelAfterStart(recorded: ModelSelection | undefined, routes: Routes, fallback: ModelSelection = ON_ACCOUNT_ROUTE) {
    const context = ctx = new Context()
    await context.plugin(SessionStore)
    await context.plugin(MemorySessionDataService)
    await context.plugin(SessionProjectionRegistry)
    await context.plugin(LlmRuntime)
    await context.plugin(AgentRegistry)
    context.provide('agentDefaultModel', { currentSelection: () => fallback, saveSelection: () => Promise.resolve() } as never)
    registerRoutes(context, routes)
    await context.plugin(mounted)
    const session = await createLiveSession(context, { id: brandString<SessionId>('session-on-key-route') })
    if (recorded !== undefined) session.append('model/selection', recorded)
    const projection = await context.sessionProjections.register(modelSelectionProjectionDefinition)
    const agent: Agent = {
      id: session.id, session, options: fallback, model: new AgentModel(() => projection.stateOf(session), session, fallback),
      inbox: createInboxStub(), status: 'idle', ctx: context,
      followup: vi.fn(), steer: vi.fn(), send: vi.fn(), inject: vi.fn(), cancel: vi.fn(),
      whenIdle: () => Promise.resolve(), runMaintenance: () => Promise.reject(new Error('unexpected maintenance')),
    }
    await registerTestAgent(context, agent)
    return { current: agent.model.current(), selections: projection.stateOf(session).pending }
  }

  it('goes on with the account\'s route before its first request, and its log keeps the change', async () => {
    expect(await modelAfterStart(ON_KEY_ROUTE, { keyRoute: [] })).toEqual({ current: ON_ACCOUNT_ROUTE, selections: ON_ACCOUNT_ROUTE })
  })

  it('stays there while a key is set', async () => {
    expect((await modelAfterStart(ON_KEY_ROUTE, { keyRoute: ['deepseek-flash'] })).current).toEqual(ON_KEY_ROUTE)
  })

  it('opens although the route\'s catalog fails', async () => {
    expect((await modelAfterStart(ON_KEY_ROUTE, { keyRoute: new Error('credential read failed') })).current).toEqual(ON_KEY_ROUTE)
  })

  it('records nothing for a Session on another route, or for one that follows the default', async () => {
    const other: ModelSelection = { provider: 'my-provider', model: 'my-model' }
    expect(await modelAfterStart(other, { keyRoute: [] })).toEqual({ current: other, selections: other })
    await ctx?.fiber.dispose()
    expect(await modelAfterStart(undefined, { keyRoute: [] })).toEqual({ current: ON_ACCOUNT_ROUTE, selections: null })
  })
})
