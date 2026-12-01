/**
 * The game's devlog for the agent: `devlog_add` adds an entry for one substantive change to `devlog/DEVLOG.md` in the
 * Session's working directory, the game project's folder, under the computer's local date, and files the videos and
 * images that show the change in `devlog/videos/` and `devlog/images/`, named after the date and the entry's title, so
 * the user can make devlogs from it later. A `devlog` system prompt section asks for one short entry for each
 * substantive change, with a video of each change that shows on screen, recorded with `godot_record` while the Session
 * has it; agents connected through WASD Engine's MCP server get the same tool, which names the project folder, under the
 * provider `devlog`. One writer serves both, so the entries of one project are written one at a time.
 *
 * Function plugin: named exports `name`, `inject`, `Config`, and `apply`.
 * @module @deepseek-ai/dsh-devlog
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-game-mcp'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { Devlog, DEVLOG_ERROR } from './devlog.ts'
import { devlogMcpProvider } from './mcp.ts'
import { PROMPT_SECTION, sessionPrompt, TOOL_NAME } from './prompt.ts'
import { devlogToolDefinition } from './tools.ts'

export type { AddedEntry, FiledMedia } from './devlog.ts'

/** Cordis plugin name. */
export const name = 'devlog'

/** Services the plugin needs. */
export const inject = ['tools', 'workingDirectory']

/** Configuration of the `devlog` row; every field has a default. */
export interface Config {
  /** Most videos and images one entry keeps. */
  maxMedia: number
  /** Longest details text of one entry, in characters, which keeps entries short. */
  maxDetailsChars: number
}

export const Config: z<Partial<Config>, Config> = z.object({
  maxMedia: z.natural().min(1).default(4),
  maxDetailsChars: z.natural().min(200).default(2000),
})

/**
 * Register the tool and its system prompt section for this plugin's lifetime, and offer the tool to WASD Engine's MCP
 * server while it runs.
 * @param ctx - plugin context with the tool registry and the working directory service.
 * @param config - validated configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const devlog = new Devlog({ maxMedia: config.maxMedia, maxDetailsChars: config.maxDetailsChars })
  ctx.tools.register(devlogToolDefinition(devlog, async (exec) => {
    if (exec.agent === undefined) throw new HarnessError('devlog_add runs only inside a Session.', DEVLOG_ERROR.project)
    return await ctx.workingDirectory.ensure(exec.agent, exec.signal)
  }))
  // The section speaks only to a step that has the tool, and of videos only while the step has godot_record too.
  const text = ({ scope, toolSet }: AssembleContext): string => {
    const has = (tool: string): boolean => ctx.tools.get(tool, scope, toolSet) !== undefined
    return has(TOOL_NAME) ? sessionPrompt(has('godot_record')) : ''
  }
  ctx.inject(['systemPrompt'], (inner) => {
    // Beside the art references and graphics review sections, which also speak of the game's art.
    inner.systemPrompt.section({ name: PROMPT_SECTION, order: inner.systemPrompt.getSectionOrder('TOOL_WEB_FETCH'), text })
  })
  // Agents connected through WASD Engine's MCP server get the same tool, which writes through the same writer.
  ctx.inject(['gameMcp'], (inner) => {
    inner.effect(() => inner.gameMcp.provide(devlogMcpProvider(devlog)), 'devlog: game MCP tools')
  })
}
