/**
 * A Host composition with the real Agent, tool, prompt, executor, and Remote services, fake attachment, model, and
 * connection services, a signed-in account whose site is a fake one, and the Asset Library plugin loaded with its
 * validated configuration.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent, type Model } from '@deepseek-ai/dsh-agent'
import { createInboxStub, createUnpublishedSession, MemorySessionDataService, provideWorkingDirectoryFixture, registerTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { AttachmentId, type ImageAttachmentRef, type SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { vi } from 'vitest'
import AssetLibrary, { type Config } from '../src/index.ts'
import { startFakeLibrary, TOKEN, type FakeLibrary } from './fixtures.ts'

/** Input modalities of the fake model routes. */
const ROUTES: Readonly<Record<string, readonly string[]>> = { vision: ['text', 'image'], blind: ['text'] }

/** The names of the library's tools. */
export const TOOLS = ['library_search', 'library_asset', 'library_download', 'library_report'] as const

/** The account's sign-in, which a spec changes. */
export class FakeAccount {
  private readonly changes = new Set<() => void>()

  /** @param session - the sign-in; null while signed out. */
  constructor(private session: { readonly origin: string; readonly token: string; readonly userId: string } | null) {}

  /**
   * Sign in, or out.
   * @param session - the new sign-in.
   */
  become(session: { readonly origin: string; readonly token: string; readonly userId: string } | null): void {
    this.session = session
    for (const change of this.changes) change()
  }

  /** @returns what the MCP server asks before it lets agents call its tools. */
  getState(): Promise<{ readonly status: string }> {
    return Promise.resolve({ status: this.session === null ? 'signed-out' : 'credential-stored' })
  }

  /** @returns the sign-in. */
  getPlatformSession(): Promise<{ readonly origin: string; readonly token: string; readonly userId: string } | null> {
    return Promise.resolve(this.session)
  }

  /**
   * Follow the sign-in as the account plugin does: once at the start, then at each change.
   * @param signal - the end.
   */
  async* watch(signal: AbortSignal): AsyncGenerator<object> {
    let pending = 1
    let wake = (): void => {}
    const change = (): void => {
      pending += 1
      wake()
    }
    this.changes.add(change)
    signal.addEventListener('abort', change, { once: true })
    try {
      while (!signal.aborted) {
        if (pending === 0) await new Promise<void>((resolve) => { wake = resolve })
        pending = 0
        if (!signal.aborted) yield {}
      }
    } finally {
      this.changes.delete(change)
    }
  }
}

/** A running composition owned by one spec. */
export interface Composition {
  readonly ctx: Context
  readonly fake: FakeLibrary
  readonly account: FakeAccount
  /** The Agents' working directory, a Godot project. */
  readonly work: string
  /** Images the attachment store saved. */
  readonly saved: SaveImageAttachment[]
  /** The calling Agent, whose model accepts images. */
  readonly agent: Agent
  /** An Agent whose model accepts text only. */
  readonly blind: Agent
  readonly library: AssetLibrary
  /** The fetch routes that the plugin registered. */
  readonly routes: Map<string, (request: Request) => Promise<Response>>
  /** Dispose the plugin's fiber. */
  unload(): Promise<void>
  cleanup(): Promise<void>
}

async function fakeAgent(ctx: Context, id: string, model: string): Promise<Agent> {
  const scope = ctx.plugin(() => {})
  const sessionId = SessionId(id)
  const route = { provider: 'test', model }
  const selection: Model = { current: () => route, select: () => {} }
  const agent: Agent = {
    id: sessionId, options: {}, session: await createUnpublishedSession(ctx, { id: sessionId }), model: selection, inbox: createInboxStub(), status: 'idle', ctx: scope.ctx,
    send: () => {}, followup: () => {}, steer: () => {}, inject: () => {}, cancel() {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await registerTestAgent(ctx, agent)
  return agent
}

/**
 * Whether the library's tools are registered.
 * @param ctx - the composition's context.
 * @returns the names of those that are.
 */
export function offered(ctx: Context): string[] {
  return TOOLS.filter(name => ctx.tools.get(name) !== undefined)
}

/** What a composition starts with. */
export interface ComposeOptions {
  readonly config?: Partial<Config>
  /** Whether the library is open to the account; the composition then waits for its tools. Default: true. */
  readonly open?: boolean
  readonly signedIn?: boolean
}

/**
 * Compose the services, a fake site, a signed-in account, and the plugin.
 * @param options - the plugin's configuration and the account's state.
 * @returns the composition; call cleanup in teardown.
 */
export async function compose(options: ComposeOptions = {}): Promise<Composition> {
  const { config = {}, open = true, signedIn = true } = options
  const fake = await startFakeLibrary()
  fake.open = open
  const root = await mkdtemp(join(tmpdir(), 'dsh-asset-library-'))
  const work = join(root, 'game')
  await mkdir(work)
  await writeFile(join(work, 'project.godot'), '')
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, work)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(TypertRegistry)
  const saved: SaveImageAttachment[] = []
  ctx.provide('attachments', {
    async saveImages(inputs: readonly SaveImageAttachment[]): Promise<ImageAttachmentRef[]> {
      saved.push(...inputs)
      return inputs.map(input => ({
        attachmentId: AttachmentId(`a${String(saved.length)}`), mediaType: input.mediaType, bytes: input.data.byteLength, width: 512, height: 512,
        ...input.name === undefined ? {} : { name: input.name },
      }))
    },
  } as never)
  ctx.provide('llm', {
    async resolveModelInfo(_provider: string, model: string) {
      return { id: model, inputModalities: ROUTES[model] }
    },
  } as never)
  const routes: Composition['routes'] = new Map()
  ctx.provide('connection', {
    fetch: {
      register(route: { readonly path: string; readonly fetch: (request: Request) => Promise<Response> }) {
        routes.set(route.path, route.fetch)
        return () => { routes.delete(route.path) }
      },
    },
  } as never)
  const account = new FakeAccount(signedIn ? { origin: fake.origin, token: TOKEN, userId: 'owner' } : null)
  ctx.provide('deepseekAccount', account as never)
  const fiber = ctx.plugin(AssetLibrary, AssetLibrary.Config(config))
  await fiber
  const agent = await fakeAgent(ctx, 'owner', 'vision')
  const blind = await fakeAgent(ctx, 'blind', 'blind')
  if (open && signedIn) await vi.waitFor(() => { if (offered(ctx).length < TOOLS.length) throw new Error('the tools are not offered yet') })
  return {
    ctx, fake, account, work, saved, agent, blind, routes,
    library: ctx.get('assetLibrary') as AssetLibrary,
    unload: () => fiber.dispose(),
    async cleanup() {
      await ctx.fiber.dispose()
      await fake.close()
      await rm(root, { recursive: true, force: true })
    },
  }
}

let calls = 0

/**
 * Call a tool as an Agent of the composition.
 * @param composition - composition.
 * @param name - tool name.
 * @param args - arguments.
 * @param agent - calling Agent; the composition's image-capable Agent by default.
 * @returns the settled result.
 */
export function callTool(
  composition: Composition, name: string, args: Record<string, unknown> = {}, agent = composition.agent,
): Promise<ToolExecutionResult> {
  calls += 1
  return executeToolFixture(composition.ctx, { signal: new AbortController().signal, callId: ToolCallId(`library-${String(calls)}`), name, arguments: args, agent })
}

/**
 * Join a result's text blocks.
 * @param result - tool result.
 * @returns the text.
 */
export function text(result: ToolExecutionResult): string {
  return result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

/**
 * The class and code that a failed result records.
 * @param result - tool result.
 * @returns the failure's name and code, or undefined for a success or a failure without them.
 */
export function failure(result: ToolExecutionResult): { readonly name: string; readonly code: string } | undefined {
  if (!result.isError || result.error.info === undefined) return undefined
  return { name: result.error.info.name, code: result.error.info.code }
}
