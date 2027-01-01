/**
 * The `game_addons`, `game_create_human`, and `game_create_character` tools for agents connected through WASD Engine's
 * MCP server: the Session's own definitions with projects named by absolute path, a description of `game_addons` that
 * asks for the catalog's index before a game is planned, and the add-on judgment in the plugin's guide, which
 * `search_game_tools` returns, while the server instructions say what the add-ons add. Connected agents have no WASD
 * Engine skills, so they read an add-on's guide, and the guides that go with the add-ons, such as `game-look` and
 * `game-ui`, with the `guide` action, as the plugin's guide and the install and list results say, with the names this
 * server gives the Blender tools. They decide when to install an add-on as the Session's agent does; WASD Engine asks
 * nobody, and their own harness applies its own approval rules.
 * @module @deepseek-ai/dsh-game-addons/src/mcp
 */
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { GameMcpProvider, GameMcpTool } from '@deepseek-ai/dsh-game-mcp'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { connectedCharacterTool } from './character.ts'
import { humanTool } from './human.ts'
import { mcpInstructions } from './prompt.ts'
import { gameAddonToolDefinition, type GameAddonToolHost, type GameAddonToolWording } from './tools.ts'

/** Provider id; it prefixes the tool name. */
export const MCP_PROVIDER_ID = 'game'

/**
 * A Session's name of a Blender tool, which reaches it from the MCP server `wasd_blender` of Blender's plugin as
 * `mcp__wasd_blender__<tool>`; this server offers the same tool as `blender_<tool>`.
 */
const SESSION_BLENDER_TOOL = /\bmcp__wasd_blender__(?=[A-Za-z0-9])/gu

/** Wording for connected agents, which name projects by absolute path and read guides with the guide action. */
export const MCP_WORDING: GameAddonToolWording = {
  project: 'Absolute path of the folder that holds project.godot or one .uproject file (Blender add-ons only for Unreal). Required for install, remove, and list; install writes a project.godot for a game whose folder has none. With search and guide it adds whether the project has each add-on, and api reads the scripts of the project\'s copy.',
  installed: (ids, scripted) => {
    const [id] = ids
    if (ids.length === 1 && id !== undefined) {
      return scripted
        ? 'Whoever writes the code that uses it reads two things first, in one message: its guide (action guide, id) and what its scripts declare (action api, id). Do not search an add-on\'s source for names.'
        : `Read its guide with action guide and id ${id} before using the add-on.`
    }
    return scripted
      ? 'Whoever writes the code that uses them reads two things first, in one message: their guides (action guide, ids) and what their scripts declare (action api, ids). Do not search an add-on\'s source for names.'
      : 'Read their guides with action guide and ids before using the add-ons.'
  },
  guideOf: id => `action guide, id ${id}`,
  toolNames: text => text.replace(SESSION_BLENDER_TOOL, 'blender_'),
}

/**
 * What the add-ons add, as the server instructions list it. Those instructions say in their own words when an agent
 * reads the catalog's index and installs what fits, so this line names only the jobs the add-ons do.
 */
export const MCP_DESCRIPTION = 'Godot add-ons and Blender tools for Godot and Unreal Engine, from rigged characters and terrain '
  + 'to light, AI, cameras, menus, and HUD.'

/** The sentence that the tool's description adds for connected agents, which have no catalog in a system prompt. */
const CATALOG_FIRST = 'Before you plan a game, read the catalog\'s index with action search and no query.'

/**
 * The add-on provider of WASD Engine's MCP server.
 * @param host - the manager and project resolution; `project` must accept an absolute path without an Agent.
 * @param ctx - the creators of people and characters and the project importer.
 * @returns the provider.
 */
export function gameAddonMcpProvider(host: GameAddonToolHost, ctx: Context): GameMcpProvider {
  const definition = gameAddonToolDefinition(host, MCP_WORDING)
  const tool: GameMcpTool = {
    name: definition.name,
    definition,
    description: `${definition.description} ${CATALOG_FIRST}`,
    readOnly: false,
    prepare(args) {
      const project = args.project
      if (project !== undefined && (typeof project !== 'string' || !isAbsolute(project))) {
        return Promise.reject(new ToolArgsError(['project must be an absolute path.']))
      }
      const action = args.action
      if ((action === 'install' || action === 'remove' || action === 'list') && project === undefined) {
        return Promise.reject(new ToolArgsError([`action ${action} needs project, the absolute folder that holds project.godot or one .uproject file.`]))
      }
      return Promise.resolve({ args })
    },
  }
  const human = humanTool(ctx, host, true)
  const character = connectedCharacterTool(ctx, host)
  return {
    id: MCP_PROVIDER_ID,
    title: 'Game add-ons',
    description: MCP_DESCRIPTION,
    instructions: mcpInstructions([...host.guides.values()]),
    tools: () => [
      tool, { name: human.name, definition: human, readOnly: false },
      // As in Sessions, a character needs the images that the user can turn off.
      ...ctx.get('gameImages') === undefined ? [] : [character],
    ],
    status: () => Promise.resolve({ state: 'ready' }),
  }
}
