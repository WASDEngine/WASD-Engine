/**
 * 3D model generation for the agent: the `model_generate` tool makes a textured 3D model of the object in an image and
 * saves it as a .glb file in the game project, for every Session and, through WASD Engine's MCP server, for other agents
 * on the computer. The models come from the WASD Engine API at `apiOrigin`, which has Kandinsky3D make them on WASD
 * Engine's own servers and charges them to the signed-in account's plan, so the tool needs a signed-in account and no
 * key. Agents get the tool only once the user turned on 3D Models in Settings › General, which sets `enabled` while the
 * app runs. Activation makes no request.
 *
 * Function plugin: named exports `name`, `inject`, `Config`, and `apply`.
 * @module @deepseek-ai/dsh-model-generation
 */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import { accountAccess, gatewayOrigin, offerTools, sessionFiles } from '@deepseek-ai/dsh-game-mcp/kit'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { ModelApi } from './api.ts'
import type { ParameterTexts } from './call.ts'
import { refusal } from './errors.ts'
import { modelMcpProvider } from './mcp.ts'
import { AFTER_WAIT_MS } from './run.ts'
import { modelToolDefinition, type ModelToolHost } from './tools.ts'

export type * from './types.ts'

/** Cordis plugin name. */
export const name = 'model-generation'

/** Services the plugin needs. */
export const inject = ['tools', 'workingDirectory']

/** Configuration of the 3D model tool. */
export interface Config {
  /**
   * Give agents the tool. The 3D Models switch in Settings › General changes it while the app runs. Off by default, while
   * the models are being tested: a profile holds only the choice of a user who used the switch, so another default reaches
   * everyone else.
   */
  enabled: Volatile<boolean>
  /** Origin of the WASD Engine API, the inference origin that the account sign-in releases its token to. */
  apiOrigin: string
  /**
   * Longest time one call waits for its model, with the time that the model waits for its turn; a model takes a server
   * about 10 minutes. The call then has 5 more minutes to save it.
   */
  waitMs: number
  /** Time between two looks at a model that is being made, and before a failed download is tried again. */
  pollIntervalMs: number
  /**
   * Time before a waiting call tries to start its model again while the account has as many in the making as the API
   * allows. Each try sends the image.
   */
  busyPauseMs: number
}

/** The configuration as a profile writes it, before the Loader turns `enabled` into a reference. */
export type ConfigInput = Partial<Omit<Config, 'enabled'>> & { enabled?: boolean }

/** Validates the configuration when the plugin loads. */
export const Config: z<ConfigInput, Config> = z.object({
  enabled: z.boolean().default(false).volatile(),
  apiOrigin: z.string().pattern(/^https?:\/\/\S+$/u).default('https://api.wasdengine.com'),
  waitMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS - AFTER_WAIT_MS).default(3_600_000),
  pollIntervalMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(5_000),
  busyPauseMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(20_000),
})

/** How the parameters that name files read to the Session's own agent: paths relative to its working directory. */
const SESSION_TEXTS: ParameterTexts = {
  image: 'Path of the PNG or WebP image of the object, relative to the working directory, such as art/golem.png.',
  path: 'Path of the .glb file to write, relative to the working directory, such as models/golem.glb.',
}

/**
 * Offer the 3D model tool to every Session and to WASD Engine's MCP server while `enabled` is on.
 * @param ctx - plugin context with the tool registry and the working directory service.
 * @param config - validated configuration.
 * @throws Error when `apiOrigin` is not an HTTP or HTTPS origin.
 */
export function apply(ctx: Context, config: Config): void {
  const host: ModelToolHost = {
    api: new ModelApi({
      apiOrigin: gatewayOrigin(config.apiOrigin, '3D model generation'),
      fetch: (input, init) => fetch(input, init),
      access: accountAccess(ctx),
    }),
    waitMs: config.waitMs,
    pollIntervalMs: config.pollIntervalMs,
    busyPauseMs: config.busyPauseMs,
    file: sessionFiles(ctx, refusal),
  }
  offerTools(ctx, {
    on: () => config.enabled.get(),
    session: () => [modelToolDefinition(host, SESSION_TEXTS)],
    connected: () => modelMcpProvider(host),
  })
}
