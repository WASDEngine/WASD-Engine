/**
 * The MCP protocol face of the server: a handler that serves the 2026-07-28 revision and, statelessly, the 2025
 * revisions, from one low-level MCP server per request whose tool list and instructions come from the catalog at
 * that moment. `tools/call` answers the search and call tools itself, hands the create tool to the service, and runs
 * every other name through the catalog, once the service lets this call run: WASD Engine refuses every call while no
 * one is signed in. The caller's identity reaches each request as its authentication information.
 *
 * The server advertises no `tools.listChanged`, so an agent holds no request open between its calls. Claude Code
 * subscribes to the list changes of a server that advertises them with a `subscriptions/listen` stream; when WASD Engine
 * quits, it tries that server again for about 13 minutes and then stops using it for the rest of its session. Without
 * the stream, an agent's first call after WASD Engine opens again reaches the new run. An agent keeps the tool list it
 * received when it connected, and `call_game_tool` calls a tool that its list lacks.
 *
 * The response to every request is an event stream that starts as soon as the request arrives and carries keep-alive
 * comments every 15 seconds, so an agent that waits a fixed time for a response to begin, as Claude Code waits 60
 * seconds, keeps waiting for a tool call that runs longer, such as a release that uploads a large build. While a call
 * runs, an agent that asked for progress gets a progress notification every `progressIntervalMs`, so an agent that
 * gives up on a call that reports nothing for minutes, as Claude Code does after 5, keeps waiting too.
 *
 * A call whose tool names a confirmation page, such as a purchase the user confirms on the WASD Engine site, reaches a
 * client that declared URL-mode elicitation (`elicitation.url`) on the 2026-07-28 revision as an input-required
 * result with that page; the client shows it to the user and retries the call, which then returns the call's content
 * and how the user answered without running the tool again. The content travels in `requestState`, sealed with a
 * per-process HMAC key, bound to the method and the calling agent, and valid for 30 minutes; a retry whose state does
 * not verify, as after a restart, gets an error result that asks the agent to call the tool again. Other clients, and
 * every client of the stateless 2025 revisions, get the content alone, which names the page.
 *
 * A tool that spends the account's AI usage fails once that usage is used up, and every other tool still runs. The agent
 * then reads, in place of the failure's line that says so, why, that the other tools keep working, and the page where the
 * user gets more usage (`usage-limit.ts`), from any client: no page is put to the user, since a client holds the agent's
 * work up until they answer one.
 * @module @deepseek-ai/dsh-game-mcp/src/server
 */
import { randomBytes } from 'node:crypto'
import {
  CLIENT_CAPABILITIES_META_KEY, createMcpHandler, createRequestStateCodec, inputRequired, Server, type AuthInfo, type CallToolResult,
  type InputRequiredResult, type McpHttpHandler, type ServerContext, type Tool,
} from '@modelcontextprotocol/server'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { CALL_TOOL, CREATE_PROJECT_TOOL, SEARCH_TOOL, type GameToolCatalog, type McpCallResult } from './catalog.ts'
import { MAX_BODY_BYTES } from './http.ts'
import type { GameMcpCall, GameMcpClient, GameMcpContent, JsonObject } from './provider.ts'
import { UNKNOWN_CLIENT } from './clients.ts'
import { saysUsageLimit } from './usage-limit.ts'

/** Name the server reports to agents. */
export const SERVER_NAME = 'wasd-engine'

/** Version of the server's tool surface, reported to agents. */
export const SERVER_VERSION = '1.0.0'

/** Key of a call's confirmation page among its input requests. */
export const CONFIRM_INPUT = 'confirm'

/** Seconds a call that waits for its confirmation page can be retried. */
const CONFIRMATION_SECONDS = 1800

/** What a call that waits for its confirmation page carries to its retry. */
interface ConfirmationState {
  readonly content: GameMcpContent[]
}

/**
 * What a retry reads in place of a state that did not verify: one that expired, was sealed before WASD Engine
 * restarted, names another agent, or was changed.
 */
interface RefusedState {
  readonly refused: true
}

/** The state a retry reads. */
type RetryState = ConfirmationState | RefusedState

const REFUSED: RefusedState = { refused: true }

/** What the protocol face needs from the service. */
export interface GameMcpServing {
  /** The tools and instructions. */
  readonly catalog: GameToolCatalog
  /**
   * Decide whether a tool call may run now, as far as the sign-in goes.
   * @returns undefined to run it, or the text of the error result that refuses it.
   */
  refusal(): Promise<string | undefined>
  /**
   * Count one `tools/call` request as running, from its arrival until the returned value is disposed, refused calls and
   * the retries after a confirmation page included, for the connected agents' entry of `game-mcp/activity`.
   * @returns the disposable that ends the count.
   */
  running(): Disposable
  /**
   * Bind one call to its agent and cancellation.
   * @param client - calling agent.
   * @param signal - the request's cancellation.
   * @returns the call.
   */
  call(client: GameMcpClient, signal: AbortSignal): GameMcpCall
  /**
   * Remember that an agent works in a game project, for the `projects` of its later calls.
   * @param client - calling agent.
   * @param project - the folder that its call named.
   */
  usedProject(client: GameMcpClient, project: string): void
  /**
   * Run one call of the create tool, which creates a game project without a Session.
   * @param args - the agent's arguments.
   * @param call - the calling agent and the call's cancellation.
   * @returns the MCP result; a refused or failed creation is an error result whose text says why.
   */
  createProject(args: JsonObject, call: GameMcpCall): Promise<McpCallResult>
  /**
   * What the agent reads in place of a failure's line that says the account's AI usage is used up.
   * @returns the text, or undefined to return the failure as it is.
   */
  usageLimitText(): Promise<string | undefined>
  /** Interval in milliseconds of the progress notifications a running tool call sends to an agent that asked for progress. */
  readonly progressIntervalMs: number
}

/**
 * The authentication information that carries a request's caller to its handlers.
 * @param token - the verified access token.
 * @param client - the agent that sent the request.
 * @param remote - whether a private proxy credential admitted the request.
 * @returns the information.
 */
export function authInfoFor(token: string, client: GameMcpClient, remote = false): AuthInfo {
  return { token, clientId: client.id, scopes: [], extra: { title: client.title, remote } }
}

function clientOf(info: AuthInfo | undefined): GameMcpClient {
  const title = info?.extra?.title
  return info === undefined || typeof title !== 'string' ? UNKNOWN_CLIENT : { id: info.clientId, title }
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Names under which agents give `call_game_tool` a tool's arguments, besides `arguments`. */
const ARGUMENTS_NAMES: readonly string[] = ['args', 'input', 'parameters', 'params']

/**
 * An object that an agent sent as it is or as JSON text.
 * @param value - what the agent sent.
 * @returns the object, or undefined for anything else.
 */
function sentObject(value: JsonValue | undefined): JsonObject | undefined {
  if (isObject(value)) return value
  if (typeof value !== 'string') return undefined
  let parsed: JsonValue
  try {
    parsed = JSON.parse(value) as JsonValue
  } catch {
    // SyntaxError: the text is no JSON, so it holds no object.
    return undefined
  }
  return isObject(parsed) ? parsed : undefined
}

/**
 * The arguments that a call of `call_game_tool` holds for its tool: its `arguments`, else the object under one of
 * {@link ARGUMENTS_NAMES} when it stands alone beside `name`, else every field beside `name`, so that none is dropped
 * and the tool says what it lacks or does not take.
 * @param args - the arguments of `call_game_tool` as the agent sent them.
 * @returns the tool's arguments, or undefined when `arguments` holds no object.
 */
function targetArguments(args: JsonObject): JsonObject | undefined {
  const { name: _tool, arguments: named, ...beside } = args
  if (named !== undefined) return sentObject(named)
  const fields = Object.keys(beside)
  const [only] = fields
  return fields.length === 1 && only !== undefined && ARGUMENTS_NAMES.includes(only) ? sentObject(beside[only]) ?? beside : beside
}

function errorResult(text: string): McpCallResult {
  return { isError: true, content: [{ type: 'text', text }] }
}

/**
 * Whether the request's client declared URL-mode elicitation: only a 2026-07-28 request carries its client's
 * capabilities, in its `_meta` envelope.
 * @param context - the request's context.
 * @returns true when the capabilities name `elicitation.url`.
 */
function declaresUrlElicitation(context: ServerContext): boolean {
  const envelope = context.mcpReq.envelope as Readonly<Record<string, unknown>> | undefined
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY]
  if (typeof capabilities !== 'object' || capabilities === null) return false
  const elicitation = (capabilities as { readonly elicitation?: unknown }).elicitation
  return typeof elicitation === 'object' && elicitation !== null && (elicitation as { readonly url?: unknown }).url !== undefined
}

/**
 * How the user answered a page that a call's input request showed them.
 * @param response - the client's elicitation result.
 * @returns `accept` or `decline`, or undefined for a dismissed page and anything else.
 */
function actionOf(response: unknown): 'accept' | 'decline' | undefined {
  const action = typeof response === 'object' && response !== null ? (response as { readonly action?: unknown }).action : undefined
  return action === 'accept' || action === 'decline' ? action : undefined
}

/**
 * The note a retried call adds after the user answered its confirmation page.
 * @param response - the client's elicitation result.
 * @returns the note.
 */
function confirmationNote(response: unknown): string {
  switch (actionOf(response)) {
    case 'accept': return 'The user opened the confirmation page. It takes effect once they confirm there; nothing is charged or changed before that.'
    case 'decline': return 'The user declined to open the confirmation page, so nothing was charged or changed.'
    default: return 'The user dismissed the confirmation page, so nothing was charged or changed.'
  }
}

/**
 * A failed call of a tool that spends the account's AI usage, once that usage is used up: the line that says so gives way
 * to the service's text, and the rest of the failure stays, such as what the tool still does without usage, or the work it
 * saved before.
 * @param serving - the service.
 * @param failed - the failed call's result.
 * @returns the result for the agent; `failed` for another failure.
 */
async function withUsageLimit(serving: GameMcpServing, failed: McpCallResult): Promise<McpCallResult> {
  const at = failed.content.findIndex(block => block.type === 'text' && saysUsageLimit(block.text))
  const block = failed.content[at]
  if (block?.type !== 'text') return failed
  const text = await serving.usageLimitText()
  if (text === undefined) return failed
  const lines = block.text.split('\n')
  const line = lines.findIndex(saysUsageLimit)
  const rest = lines.slice(line + 1).filter(other => !saysUsageLimit(other))
  const paragraphs = [lines.slice(0, line).join('\n'), text, rest.join('\n')].filter(paragraph => paragraph.trim() !== '')
  return { ...failed, content: failed.content.with(at, { type: 'text', text: paragraphs.join('\n\n') }) }
}

/**
 * Tell an agent that asked for progress, every `intervalMs` until disposed, that its call still runs. The progress
 * value counts the notifications, so it grows with each one as the protocol requires; the message gives the time.
 * @param context - the call's request context; without a progress token, nothing is sent.
 * @param intervalMs - interval between notifications.
 * @param report - receives a notification that could not be sent.
 * @returns the disposable that stops the notifications.
 */
function progressWhileRunning(context: ServerContext, intervalMs: number, report: (error: Error) => void): Disposable {
  const progressToken = context.mcpReq._meta?.progressToken
  if (progressToken === undefined) return { [Symbol.dispose]() {} }
  const started = Date.now()
  let progress = 0
  const timer = setInterval(() => {
    progress++
    const seconds = Math.round((Date.now() - started) / 1000)
    context.mcpReq.notify({ method: 'notifications/progress', params: { progressToken, progress, message: `Still running after ${String(seconds)} s.` } })
      .catch((error: unknown) => { report(error instanceof Error ? error : new Error(String(error))) })
  }, intervalMs)
  return { [Symbol.dispose]() { clearInterval(timer) } }
}

/**
 * Run one `tools/call`.
 * @param serving - the service.
 * @param name - tool name.
 * @param args - arguments as the agent sent them.
 * @param call - the bound call.
 * @param remote - whether a private proxy credential admitted the request.
 * @returns the MCP result.
 */
async function callTool(
  serving: GameMcpServing, name: string, args: JsonObject, call: GameMcpCall, remote: boolean,
): Promise<McpCallResult> {
  const catalog = serving.catalog
  if (name === SEARCH_TOOL) {
    const query = typeof args.query === 'string' ? args.query : ''
    const plugin = typeof args.plugin === 'string' ? args.plugin : undefined
    return { content: [{ type: 'text', text: await catalog.search(query, plugin, call.signal, remote) }] }
  }
  if (name === CREATE_PROJECT_TOOL) return serving.createProject(args, call)
  let target = name
  let targetArgs = args
  if (name === CALL_TOOL) {
    if (typeof args.name !== 'string') return errorResult(`${CALL_TOOL} needs name, the tool to call.`)
    const given = targetArguments(args)
    if (given === undefined) return errorResult(`${CALL_TOOL}: arguments must be an object.`)
    target = args.name
    targetArgs = given
    if (target === SEARCH_TOOL || target === CALL_TOOL || target === CREATE_PROJECT_TOOL) {
      return callTool(serving, target, targetArgs, call, remote)
    }
  }
  const entry = catalog.tools().find(candidate => candidate.tool.name === target)
  if (entry === undefined) return errorResult(`WASD Engine has no game tool named ${JSON.stringify(target)}; ${SEARCH_TOOL} lists the tools.`)
  const result = await catalog.run(entry, targetArgs, call)
  // Every game tool that takes a game project's folder calls it project.
  if (result.isError !== true && typeof targetArgs.project === 'string') serving.usedProject(call.client, targetArgs.project)
  const spends = entry.provider.spendsUsage === true || entry.tool.spendsUsage === true
  return spends && result.isError === true ? await withUsageLimit(serving, result) : result
}

/**
 * Create the MCP handler.
 * @param serving - the service.
 * @param report - receives protocol errors and rejected requests.
 * @returns the web-standard handler.
 */
export function createGameMcpHandler(serving: GameMcpServing, report: (error: Error) => void): McpHttpHandler {
  // One key per server process: a retry that reaches another process, as after a restart, is refused.
  const confirmations = createRequestStateCodec<ConfirmationState>({
    key: randomBytes(32),
    ttlSeconds: CONFIRMATION_SECONDS,
    bind: context => `${context.mcpReq.method}\0${context.http?.authInfo?.clientId ?? ''}`,
  })
  // A state that fails verification reaches the handler as refused, which answers it with an error result the agent can
  // act on; thrown, it would become the SDK's protocol error `Invalid or expired requestState`.
  async function verify(state: string, context: ServerContext): Promise<RetryState> {
    try {
      return await confirmations.verify(state, context)
    } catch (error) {
      report(new Error(`requestState verification rejected ${context.mcpReq.method}: ${error instanceof Error ? error.message : String(error)}`))
      return REFUSED
    }
  }
  return createMcpHandler(({ authInfo, requestInfo }) => {
    const catalog = serving.catalog
    const remote = authInfo?.extra?.remote === true
    // oxlint-disable-next-line typescript/no-deprecated -- unlike McpServer, the low-level Server lists JSON Schemas unchanged.
    const server = new Server({ name: SERVER_NAME, title: 'WASD Engine', version: SERVER_VERSION }, {
      capabilities: { tools: {} },
      instructions: catalog.instructions(remote),
      requestState: { verify },
    })
    // Every listed schema is an object schema: the catalog's own, `defineTool`'s, or one an MCP server listed.
    server.setRequestHandler('tools/list', () => ({ tools: catalog.listing().map(tool => ({ ...tool, inputSchema: tool.inputSchema as Tool['inputSchema'] })) }))
    function answer(result: McpCallResult): CallToolResult {
      return server.projectCallToolResult({
        ...result.isError === true ? { isError: true } : {},
        content: [...result.content],
        ...result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent },
      }, undefined)
    }
    server.setRequestHandler('tools/call', async (request, context): Promise<CallToolResult | InputRequiredResult> => {
      using _running = serving.running()
      const refused = await serving.refusal()
      if (refused !== undefined) return answer(errorResult(refused))
      const responses = context.mcpReq.inputResponses
      if (responses !== undefined && CONFIRM_INPUT in responses) {
        // The retry after the user answered the confirmation page: the call already ran.
        const state = context.mcpReq.requestState<RetryState>()
        if (state === undefined || 'refused' in state) return answer(errorResult('This confirmation is no longer valid; call the tool again.'))
        return answer({ content: [...state.content, { type: 'text', text: confirmationNote(responses[CONFIRM_INPUT]) }] })
      }
      // The SDK parsed the arguments from the request's JSON body.
      const args = (request.params.arguments ?? {}) as JsonObject
      const signal = remote && requestInfo !== undefined
        ? AbortSignal.any([context.mcpReq.signal, requestInfo.signal])
        : context.mcpReq.signal
      if (signal.aborted) return answer(errorResult('The request was cancelled.'))
      const call = serving.call(clientOf(context.http?.authInfo), signal)
      using _progress = progressWhileRunning(context, serving.progressIntervalMs, report)
      const result = await callTool(serving, request.params.name, args, call, remote)
      if (result.confirmation !== undefined && result.isError !== true && declaresUrlElicitation(context)) {
        return inputRequired({
          inputRequests: {
            [CONFIRM_INPUT]: inputRequired.elicitUrl({ message: result.confirmation.message, url: result.confirmation.url }),
          },
          requestState: await confirmations.mint({ content: result.content }, context),
        })
      }
      return answer(result)
    })
    return server
  }, {
    legacy: 'stateless',
    // The stateless serving of the 2025 revisions streams every response already; this makes the 2026-07-28
    // revision's responses stream from the start too, instead of sending one JSON body once the call ends.
    responseMode: 'sse',
    onerror: report,
    maxRequestBodySize: MAX_BODY_BYTES,
  })
}
