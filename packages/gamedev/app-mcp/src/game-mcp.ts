/**
 * The tools of an app MCP server for agents connected through WASD Engine's MCP server: the tools that the MCP
 * client registered for the server, under the plugin's prefix, with the server's own results, images included, and
 * two parameters of their own. A call without either names no Session, so connected agents share one application
 * worker among themselves, apart from the worker of each WASD Engine Session. A call with `project`, a game project's
 * folder, runs in the connected agent's Session of that project, created on first use, and so in that Session's own
 * worker; with `session` too, a name, in the agent's Session of that name there, and agents that work at the same time
 * pass different names. The provider's guide, which `search_game_tools` returns, says so. A relative path in a call
 * starts from that folder, or, in a call without it, from the project folder that the agent's calls of any game tool
 * named, as long as it is certain which. The tools whose makers the plugin asks for (`makers.ts`) take a third, `model`,
 * the name of the AI model the agent is, which the server never receives; each of their calls, and of the tools that the
 * plugin wants reported besides, is reported to the plugin as its execution starts.
 *
 * @module
 */

import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { GameMcpCall, GameMcpContent, GameMcpPreparedCall, GameMcpProviderStatus, GameMcpTool } from '@deepseek-ai/dsh-game-mcp'
import type {} from '@deepseek-ai/dsh-game-mcp'
import type { McpManagedServerStatus } from '@deepseek-ai/dsh-mcp-manager'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { INVALID_ARGS } from './failure-code.ts'
import type { AppToolMaker, AppToolMakers } from './makers.ts'
import { absolutePaths, unresolvedPathsText } from './path-arguments.ts'
import type { AppToolsReady } from './ready.ts'
import type { JsonObject } from './types.ts'

/** How connected agents find an app's tools. */
export interface AppGameMcpIdentity {
  /** Lowercase provider id that prefixes the tool names, such as `blender`. */
  readonly id: string
  /** Display name, such as Blender. */
  readonly title: string
  /** One sentence on what the tools do. */
  readonly description: string
  /**
   * What connected agents read before the note on sessions, naming the tools without the prefix: the server's
   * instructions, or those followed by text for connected agents only, such as Blender's `wasd_model` reference.
   */
  readonly instructions: string
}

function isRecord(value: JsonValue | undefined): value is { [key: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The MCP content of the canonical value that the MCP client's tool returns: the server's text and image blocks,
 * and a notice for each block of another type.
 * @param value - `{ content, structuredContent? }` as the MCP client keeps it.
 * @returns the content.
 */
export function appToolContent(value: JsonValue): GameMcpContent[] {
  const blocks = isRecord(value) && Array.isArray(value.content) ? value.content : []
  return blocks.flatMap((block): GameMcpContent[] => {
    if (!isRecord(block)) return []
    if (block.type === 'text' && typeof block.text === 'string') return [{ type: 'text', text: block.text }]
    if (block.type === 'image' && typeof block.data === 'string' && typeof block.mimeType === 'string') {
      return [{ type: 'image', data: block.data, mimeType: block.mimeType }]
    }
    return [{ type: 'text', text: `[${typeof block.type === 'string' ? block.type : 'unknown'} content omitted]` }]
  })
}

/**
 * The provider readiness of an app MCP server from its manager status.
 * @param title - the app's display name.
 * @param status - the server's status, absent before the manager lists it.
 * @returns the readiness.
 */
export function appToolStatus(title: string, status: McpManagedServerStatus | undefined): GameMcpProviderStatus {
  switch (status?.state) {
    case 'connected':
      return { state: 'ready', message: `The first call starts ${title}.` }
    case undefined:
    case 'connecting':
    case 'reconnecting':
      return { state: 'starting', message: `${title}'s tools appear once its MCP server has started.` }
    case 'waiting-credentials':
    case 'waiting-authorization':
    case 'failed': {
      const lastError = 'lastError' in status ? status.lastError : undefined
      return { state: 'unavailable', message: `${title}'s MCP server is not running${lastError === undefined ? '' : `: ${lastError}`}.` }
    }
    case 'closed':
    case 'disabled':
      return { state: 'unavailable', message: `${title}'s MCP server is off.` }
  }
}

/**
 * What connected agents learn about the application sessions they share or keep apart.
 * @param identity - the provider id, such as `blender`, and the application's display name, such as Blender.
 * @returns the note that follows the identity's `instructions`.
 */
export function sessionNote(identity: Pick<AppGameMcpIdentity, 'id' | 'title'>): string {
  const { id, title } = identity
  return `Agents connected through WASD Engine's MCP server, such as you, share one ${title} session among themselves, `
    + 'apart from the sessions of WASD Engine\'s own conversations, so another connected agent can change its state between your calls. '
    + `Pass project, the absolute path of the game project folder, to every ${id}_* call to use a ${title} session kept for that project `
    + 'instead; relative paths start there. '
    + `Agents that work at the same time, such as the subagents of one session, each get a ${title} session of their own by also passing `
    + 'session, a name such as their task, to every call.'
}

/**
 * What connected agents learn about naming their AI model, which agents whose clients list few tools may never read in
 * a tool's parameters.
 * @param id - the provider id, such as `blender`.
 * @param makers - the tools whose makers the plugin asks for, if any.
 * @returns the note that follows the {@link sessionNote}, after a blank line; empty without such tools.
 */
function modelNote(id: string, makers: AppToolMakers | undefined): string {
  if (makers === undefined) return ''
  const names = makers.tools.map(tool => `${id}_${tool}`).join(', ')
  return `\n\nPass model, the full name of the AI model you are, such as Claude Opus 5.5, to every call of ${names}, so WASD Engine credits it.`
}

/**
 * The parameters that every offered tool adds to the server's own; the instructions say more, once.
 * @param identity - the application's display name.
 * @returns the JSON Schema properties `session` and `project`.
 */
function sessionParameters(identity: Pick<AppGameMcpIdentity, 'title'>): JsonObject {
  const { title } = identity
  return {
    session: {
      type: 'string',
      description: `Name of a ${title} session of your own, for agents that work at the same time. Default: the session of project, or without `
        + 'project the one that connected agents share.',
    },
    project: {
      type: 'string',
      description: `Absolute path of the game project folder, where relative paths start. Pass it in every call to use the ${title} session of `
        + 'that project.',
    },
  }
}

/**
 * The key of an agent's most recent project for one Session name.
 * @param client - the agent's id.
 * @param session - the Session name as the call gave it.
 * @returns the key; names that differ only in case or surrounding spaces share it, as they share the Session.
 */
function projectKey(client: string, session: string): string {
  return `${client}\n${session.trim().toLowerCase()}`
}

/** The parameter of the tools whose makers the plugin asks for. */
const MODEL_PARAMETER = {
  type: 'string',
  description: 'The full name of the AI model you are, as its maker writes it, with its family and whole version, such as Claude Opus 5.5 for the model id claude-opus-5-5, not Opus 5.5 or Opus 5; never the application you run in, such as Claude Code or Cursor. WASD Engine credits it for what this call makes.',
} as const

/**
 * The input schema of one offered tool: the server's schema with `session` and `project` added, and `model` for a tool
 * whose makers the plugin asks for. The schema requires `model`, since agents leave out what they may leave out, while
 * a call without it runs all the same ({@link takeModel}): its maker is then unknown.
 * @param definition - the tool that the MCP client registered.
 * @param identity - the application's display name.
 * @param namesModel - whether the tool takes `model`.
 * @returns the schema.
 */
function offeredSchema(definition: ToolDefinition, identity: Pick<AppGameMcpIdentity, 'title'>, namesModel: boolean): JsonObject {
  // The MCP client registers the server's input schema, a JSON object schema, as the definition's parameters.
  const schema = definition.parameters as JsonObject
  const properties = { ...isRecord(schema.properties) ? schema.properties : {}, ...sessionParameters(identity) }
  if (!namesModel) return { ...schema, properties }
  const required = Array.isArray(schema.required) ? schema.required : []
  return { ...schema, properties: { ...properties, model: MODEL_PARAMETER }, required: [...required, 'model'] }
}

/** What the calls of one app's offered tools share. */
interface CallScope {
  /** Names of the arguments that hold a file path or a list of them, at any depth. */
  readonly paths: ReadonlySet<string>
  /** Each agent's most recent project under its id, and for each Session name under {@link projectKey}. */
  readonly projects: Map<string, string>
}

/**
 * The folder that the relative paths of a call without a project start from: the only project folder that the agent's
 * calls named or, among several, the only one that holds a file or folder of these paths. Another folder may be the one
 * that the agent means, so none is guessed.
 * @param args - the server's arguments.
 * @param names - names of the arguments that hold paths.
 * @param folders - the project folders that the agent's calls named.
 * @returns the folder, or undefined when it is not certain.
 */
function certainFolder(args: JsonObject, names: ReadonlySet<string>, folders: readonly string[]): string | undefined {
  if (folders.length < 2) return folders[0]
  const [folder, ...others] = folders.filter(candidate => absolutePaths(args, names, candidate).completed.some(path => existsSync(path)))
  return others.length === 0 ? folder : undefined
}

/**
 * Choose the Session that one call runs in, make its paths absolute, and remove `session` and `project` from its
 * arguments.
 * @param args - the agent's arguments.
 * @param call - the calling agent, its game projects, and the Session operations.
 * @param scope - the path arguments, and the projects of earlier calls, to which a call that names one adds it.
 * @returns the server's arguments, and the Agent of the Session for a call with `project` or `session`.
 * @throws Error that tells the agent what to pass, for a `session` or `project` that is not a string, a relative
 *   `project`, a `session` whose project is unknown, or a relative path that starts from no certain folder; the errors
 *   of `call.session`.
 */
async function prepareCall(args: JsonObject, call: GameMcpCall, { paths, projects }: CallScope): Promise<GameMcpPreparedCall> {
  const { session, project, ...rest } = args
  if (session !== undefined && typeof session !== 'string') throw new Error('session must be a string.')
  if (project !== undefined && typeof project !== 'string') throw new Error('project must be a string.')
  let agent: GameMcpPreparedCall['agent']
  let folder = project
  if (session !== undefined || project !== undefined) {
    const key = session === undefined ? undefined : projectKey(call.client.id, session)
    // A name's first call without project uses the agent's most recent project under any name.
    if (key !== undefined) folder ??= projects.get(key)
    folder ??= projects.get(call.client.id) ?? certainFolder(rest, paths, call.projects)
    if (folder === undefined) throw new Error('Pass project, the absolute path of the game project folder, with your first call that names a session.')
    if (!isAbsolute(folder)) throw new Error(`project must be an absolute path, got ${JSON.stringify(folder)}.`)
    agent = await call.session(folder, session)
    if (key !== undefined) projects.set(key, folder)
    projects.set(call.client.id, folder)
  }
  const absolute = absolutePaths(rest, paths, folder ?? certainFolder(rest, paths, call.projects))
  if (absolute.unresolved.length > 0) {
    const instead = project === undefined ? ', or pass project, the absolute path of the game project folder' : ''
    throw new HarnessError(unresolvedPathsText(absolute.unresolved, instead), INVALID_ARGS)
  }
  return { args: absolute.args, ...agent === undefined ? {} : { agent } }
}

/**
 * Take `model` out of a call of a tool whose makers the plugin asks for.
 * @param args - the agent's arguments.
 * @returns the other arguments, and the model's name without the spaces around it, empty when the call names none.
 * @throws Error for a `model` that is not a string.
 */
function takeModel(args: JsonObject): { readonly rest: JsonObject; readonly model: string } {
  const { model, ...rest } = args
  if (model !== undefined && typeof model !== 'string') throw new Error('model must be a string.')
  return { rest, model: model?.trim() ?? '' }
}

/**
 * The definition of a tool whose calls the plugin wants reported, as connected agents' calls run it: each call that
 * `prepare` prepared is reported to `makers` once its execution starts, with the Session it runs as, and ends when the
 * execution does. A call cancelled before its execution starts ends there, never sent to the server, and counts as one
 * that did not run, as a Session's call that ends with `ABORTED_BEFORE_DISPATCH` does.
 * @param definition - the tool that the MCP client registered.
 * @param tool - the tool's name as the server lists it.
 * @param makers - what receives the calls.
 * @param prepared - the maker of each prepared call, under the arguments that its execution receives.
 * @returns the definition.
 */
function reportingDefinition(
  definition: ToolDefinition, tool: string, makers: AppToolMakers, prepared: WeakMap<object, AppToolMaker>,
): ToolDefinition {
  return {
    ...definition,
    execute: async (args, exec) => {
      const key = typeof args === 'object' && args !== null ? args : undefined
      const maker = key === undefined ? undefined : prepared.get(key)
      if (key === undefined || maker === undefined) return await definition.execute(args, exec)
      prepared.delete(key)
      const ended = Promise.withResolvers<boolean>()
      makers.called({
        tool, args, maker: Promise.resolve(maker), ...exec.agent === undefined ? {} : { session: exec.agent.id }, ran: ended.promise,
      })
      if (exec.signal.aborted) ended.resolve(false)
      try {
        exec.signal.throwIfAborted()
        return await definition.execute(args, exec)
      } finally {
        ended.resolve(true)
      }
    },
  }
}

/**
 * Offer an app MCP server's tools to connected agents while WASD Engine's MCP server exists. Each tool takes the
 * server's parameters, which must not include `session` or `project`, and those two, which choose the Session whose
 * worker runs the call and the folder where relative paths start (see the module documentation). Each call waits for
 * `ready` first. A tool whose makers the plugin asks for also takes `model`. Each of its calls, and of a tool that is
 * also reported, is reported to `makers` as its execution starts.
 * @param ctx - plugin context that injects `mcpManager`.
 * @param serverName - the server's MCP manager name.
 * @param identity - provider id, display name, description, and instructions.
 * @param calls - what each call waits for, the tools whose makers the plugin asks for, and the names of the arguments
 *   that hold paths, at any depth, which a call may give relative; absent, none of them.
 */
export function offerAppTools(
  ctx: Context, serverName: string, identity: AppGameMcpIdentity,
  calls: { readonly makers?: AppToolMakers; readonly ready?: AppToolsReady; readonly pathArguments?: readonly string[] } = {},
): void {
  const { makers, ready } = calls
  const prefix = `mcp__${serverName}__`
  const scope: CallScope = { paths: new Set(calls.pathArguments), projects: new Map() }
  // The maker of each call that prepare prepared and whose execution has not started, under its arguments.
  const prepared = new WeakMap<object, AppToolMaker>()
  // The model that each agent named in its calls so far, under its id; empty once it named different ones.
  const named = new Map<string, string>()
  ctx.inject(['gameMcp', 'tools'], (inner) => {
    const tools = (): GameMcpTool[] => inner.tools.getAll()
      .filter(definition => definition.name.startsWith(prefix))
      .map((definition) => {
        const tool = definition.name.slice(prefix.length)
        const asking = makers?.tools.includes(tool) === true
        const reporting = asking || makers?.alsoReported?.includes(tool) === true ? makers : undefined
        return {
          name: `${identity.id}_${tool}`,
          definition: reporting === undefined ? definition : reportingDefinition(definition, tool, reporting, prepared),
          inputSchema: offeredSchema(definition, identity, asking),
          prepare: async (args, call) => {
            await ready?.(call.signal)
            if (reporting === undefined) return await prepareCall(args, call, scope)
            const { id, title } = call.client
            const { rest, model } = asking ? takeModel(args) : { rest: args, model: '' }
            const made = await prepareCall(rest, call, scope)
            if (model !== '') named.set(id, (named.get(id) ?? model) === model ? model : '')
            prepared.set(made.args, { model: asking ? model : named.get(id) ?? '', agent: title })
            return model === '' ? made : { ...made, model }
          },
          content: value => appToolContent(value),
        }
      })
    inner.effect(() => inner.gameMcp.provide({
      ...identity,
      instructions: `${identity.instructions}\n\n${sessionNote(identity)}${modelNote(identity.id, makers)}`,
      tools,
      status: () => {
        const server = ctx.mcpManager.list().find(candidate => candidate.name === serverName)
        return Promise.resolve(appToolStatus(identity.title, server?.status))
      },
    }), `app-mcp: ${serverName} game MCP tools`)
  })
}
