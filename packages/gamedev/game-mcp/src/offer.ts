/**
 * How a plugin whose tools the user can turn off gives them to agents: to every Session and, while WASD Engine's MCP
 * server runs, to the agents connected to it, for as long as the plugin's settings have them on. A service through which
 * the tools of other plugins do the same comes and goes with them.
 * @module @deepseek-ai/dsh-game-mcp/src/offer
 */
import type { Context } from '@deepseek-ai/cordis'
// Type-only: the Loader's `loader/volatile-update` event.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
// Type-only: `ctx.gameMcp`.
import type {} from './index.ts'
import type { GameMcpProvider } from './provider.ts'

/** A plugin's tools by its settings, which {@link offerTools} reads each time it offers them. */
export interface ToolOffer {
  /** @returns whether the settings have any of the tools on. */
  readonly on: () => boolean
  /** @returns the definitions that every Session gets, called only while {@link ToolOffer.on} is true. */
  readonly session: () => readonly ToolDefinition[]
  /** @returns the provider of the same tools for connected agents, called only while {@link ToolOffer.on} is true. */
  readonly connected: () => GameMcpProvider
  /**
   * Provide the service through which the tools of other plugins do what these tools do, called only while
   * {@link ToolOffer.on} is true, so that what the user turned off is off for them too.
   * @returns what withdraws the service.
   */
  readonly service?: () => () => void
}

/**
 * Offer a plugin's tools for the plugin's lifetime, and offer them anew after each change of its volatile settings, such
 * as a switch in Settings › General: what the settings turned off is withdrawn from Sessions, from connected agents, and
 * from the plugins that use its service alike, and a call of it that runs then goes on to its end.
 * @param ctx - the plugin's own context, which alone hears of its settings' changes, with the tool registry.
 * @param offer - the tools.
 */
export function offerTools(ctx: Context, offer: ToolOffer): void {
  const renewals = new Set<() => void>()
  const follow = (scope: Context, register: () => ReadonlyArray<() => void>): void => {
    let withdrawals: ReadonlyArray<() => void> = []
    const renew = (): void => {
      for (const withdraw of withdrawals) withdraw()
      withdrawals = offer.on() ? register() : []
    }
    scope.effect(() => {
      renewals.add(renew)
      return () => { renewals.delete(renew) }
    }, 'offerTools()')
    renew()
  }
  follow(ctx, () => [
    ...offer.session().map(definition => ctx.tools.register(definition)),
    ...offer.service === undefined ? [] : [offer.service()],
  ])
  ctx.inject(['gameMcp'], (inner) => {
    follow(inner, () => [inner.gameMcp.provide(offer.connected())])
  })
  ctx.on('loader/volatile-update', () => { for (const renew of renewals) renew() })
}
