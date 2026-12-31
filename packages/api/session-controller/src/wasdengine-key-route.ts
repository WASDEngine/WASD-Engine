/**
 * WASD Engine's account route in place of the API-key route (fork-owned; `wasdengine/FORK.md` lists the fork changes).
 * The WASD Engine service took API tokens through v1.3.3 and answers only the account sign-in since, so a default model
 * and Sessions that still name the API-key route would fail each request for want of a key. While that route has no key,
 * they go on with the same model and reasoning effort on the account's route.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-llm'

/** Provider route of the signed-in account. */
const ACCOUNT_ROUTE = 'deepseek-account'

/** Provider route that takes an API key. */
const KEY_ROUTE = 'deepseek-official'

/**
 * Move a selection off the API-key route while that route has no key, which is when its catalog is empty.
 * @param ctx - Host context carrying the provider routes.
 * @param selection - default model or a Session's selection.
 * @returns the selection on the account's route, or undefined when the given one stays.
 */
async function onAccountRoute(ctx: Context, selection: ModelSelection): Promise<ModelSelection | undefined> {
  if (selection.provider !== KEY_ROUTE) return undefined
  const routes = new Set(ctx.llm.listProviders().map(route => route.id))
  if (!routes.has(KEY_ROUTE) || !routes.has(ACCOUNT_ROUTE)) return undefined
  if ((await ctx.llm.listModels(KEY_ROUTE)).length > 0) return undefined
  return { ...selection, provider: ACCOUNT_ROUTE }
}

/**
 * Move the default model once the profile has loaded, and each Session's selection as its Agent starts. A failure is
 * logged and leaves the selection as it was, so the Session still opens.
 * @param ctx - Host context carrying the model registry, the default model, and the Agents.
 */
export function leaveKeyRoute(ctx: Context): void {
  let closed = false
  ctx.effect(() => () => { closed = true }, 'session-controller: default model off the API-key route')
  const failed = (what: string, error: unknown): void => {
    ctx.logger.warn(`session-controller: ${what} stays on the API-key route: ${String(error)}`)
  }
  ctx.on('agent/created', async ({ agent }) => {
    try {
      const current = agent.model.current()
      const moved = current === undefined ? undefined : await onAccountRoute(ctx, current)
      if (moved !== undefined) agent.model.select(moved)
    } catch (error) { failed(`the model of Session "${agent.id}"`, error) }
  })
  void ctx.get('loader')?.await().then(async () => {
    if (closed) return
    const moved = await onAccountRoute(ctx, ctx.agentDefaultModel.currentSelection())
    if (moved !== undefined) await ctx.agentDefaultModel.saveSelection(moved)
  }).catch((error: unknown) => { failed('the default model', error) })
}
