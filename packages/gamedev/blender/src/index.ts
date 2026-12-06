/**
 * Headless Blender tools for the agent. The Host plugin registers the `wasd_blender` MCP server with
 * the MCP server manager; the server process (`worker.ts`) starts a Session's Blender worker on its first
 * tool call, and runs `run_script` in Blender processes of their own. Activation never downloads, installs, or
 * starts Blender.
 *
 * Function plugin: named exports `name`, `inject`, `Config`, and `apply`.
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { AGENT_IMAGE_MAX_EDGE, AppMcpConfig, registerAppMcpPlugin } from '@deepseek-ai/dsh-app-mcp'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import { BPY_VERSION_PATTERN, PYTHON_VERSION_PATTERN } from './environment.ts'
import { BLENDER_GAME_MCP_DESCRIPTION, BLENDER_INSTRUCTIONS, BLENDER_SERVER_NAME } from './instructions.ts'
import type { BlenderBackend } from './types.ts'

export type { BlenderBackend, BlenderServerOptions } from './types.ts'

/** Cordis plugin name. */
export const name = 'blender'

/** Services the plugin needs. */
export const inject = ['mcpManager']

/** Deployment configuration of the Blender tools. */
export interface Config extends AppMcpConfig {
  /**
   * Absolute directory for the bpy environment, managed Python, the runtime that the Windows Desktop app unpacks,
   * previews, renders, and the worker script copy.
   */
  dataRoot: string
  /**
   * `auto` uses the bpy module that the Desktop app ships, then the one uv installs, then an installed Blender; `bpy`
   * uses only the bpy module and `app` only an installed Blender.
   */
  backend: BlenderBackend
  /**
   * bpy package version: the bpy module that the Desktop app ships runs only when it is this version, and uv installs
   * this version into the managed environment.
   */
  bpyVersion: string
  /** Python minor version of the managed environment; it must match the bpy release. */
  pythonVersion: string
  /** Absolute uv executable; empty searches PATH and the uv installers' default locations. */
  uvPath: string
  /** Absolute Blender executable; empty uses BLENDER_PATH, then the standard install locations. */
  blenderPath: string
  /** Budget for the MCP server and for each Blender worker start to become ready. */
  startupTimeoutMs: number
  /**
   * Absolute folder of the game add-on store, whose catalog add-ons `wasd_addons.enable(id)` enables in a worker;
   * empty leaves `wasd_addons` without add-ons.
   */
  addonStore: string
  /** Most `run_script` runs that run at once on any computer, whichever calls asked for them. */
  maxScripts: number
  /**
   * Bytes of the computer's physical memory for each `run_script` run: at most the computer's memory divided by this,
   * rounded to the nearest whole number, run at once; 0 leaves memory out of the limit.
   */
  scriptMemoryBytes: number
  /**
   * Logical processors for each `run_script` run: at most the computer's logical processors divided by this, rounded
   * down, run at once; 0 leaves processors out of the limit.
   */
  scriptCores: number
  /** Folders of `run_script` calls kept under `script-runs/` in `dataRoot`; a new call deletes the oldest beyond this. */
  keptScriptResults: number
  /** Most bytes of output that a `run_script` run keeps in its `output.log`; later output is left out. */
  scriptLogBytes: number
  /**
   * Edge in pixels of each view of the preview that `execute_python` renders after its code. Each image stays in the
   * agent's context, so the default is small enough for a preview with many calls, and `render_preview` takes a closer look.
   */
  executePreviewEdge: number
  /** Longest edge in pixels of the image of that preview, to which a preview of several views is scaled down. */
  executePreviewMaxEdge: number
}

/** Validates the configuration when the plugin loads. */
export const Config: z<Partial<Config>, Config> = z.object({
  dataRoot: z.string().min(1).required(),
  backend: z.union(['auto', 'bpy', 'app']).default('auto'),
  bpyVersion: z.string().pattern(BPY_VERSION_PATTERN).default('5.2.3'),
  pythonVersion: z.string().pattern(PYTHON_VERSION_PATTERN).default('3.13'),
  uvPath: z.string().default(''),
  blenderPath: z.string().default(''),
  startupTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(30_000),
  addonStore: z.string().default(''),
  maxScripts: z.natural().min(1).max(64).default(4),
  scriptMemoryBytes: z.natural().default(2 * 1024 ** 3),
  scriptCores: z.natural().default(2),
  keptScriptResults: z.natural().min(1).max(1000).default(20),
  scriptLogBytes: z.natural().min(1).default(16 * 1024 ** 2),
  executePreviewEdge: z.natural().min(64).max(AGENT_IMAGE_MAX_EDGE).default(512),
  executePreviewMaxEdge: z.natural().min(64).max(AGENT_IMAGE_MAX_EDGE).default(768),
  // Schemastery erases object field types on dict; the shared Config declares their output types.
  ...AppMcpConfig.dict as { [Key in keyof AppMcpConfig]: z<unknown, AppMcpConfig[Key]> },
})

/**
 * Register the Blender MCP server for this plugin's lifetime.
 * @param ctx - plugin context with the MCP server manager.
 * @param config - validated configuration.
 * @throws Error when dataRoot, uvPath, blenderPath, or addonStore is not absolute.
 */
export function apply(ctx: Context, config: Config): void {
  registerAppMcpPlugin(ctx, config, {
    app: 'Blender',
    serverName: BLENDER_SERVER_NAME,
    module: import.meta.url,
    paths: ['uvPath', 'blenderPath', 'addonStore'],
    options: [
      'backend', 'bpyVersion', 'pythonVersion', 'uvPath', 'blenderPath', 'startupTimeoutMs', 'addonStore',
      'maxScripts', 'scriptMemoryBytes', 'scriptCores', 'keptScriptResults', 'scriptLogBytes', 'executePreviewEdge',
      'executePreviewMaxEdge',
    ],
    gameMcp: {
      id: 'blender',
      title: 'Blender',
      description: BLENDER_GAME_MCP_DESCRIPTION,
      instructions: BLENDER_INSTRUCTIONS,
      limitHelpers: true,
    },
  })
}
