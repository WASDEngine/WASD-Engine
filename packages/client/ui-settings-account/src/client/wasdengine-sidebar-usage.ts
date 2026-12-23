/**
 * WASD Engine's AI usage row, Pro offer, auto recharge card, game servers row, and promotion card at the sidebar foot,
 * and the balance reads that keep the account's usage, offer, servers, and usage resets current (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes). The account settings plugin reads the balance at sign-in and on each
 * Settings entry; while it has access to the account state, it also reads it shortly after an agent stops running, since
 * agents spend the usage and put games on servers, and when the window regains focus, at most once a minute, for usage
 * spent and servers confirmed while the user was elsewhere, such as by another agent through WASD Engine's game tools,
 * on another device, or on the website.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the forwarded Host events of `ctx.remote.$on`, `api-session/status` among them.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { AccountSnapshot } from './AccountSection.tsx'
import { WasdengineGameServersRow, type WasdengineGameServersRowInjected } from './wasdengine-game-servers-row.tsx'
import { WasdengineProOffer, type WasdengineProOfferInjected } from './wasdengine-pro-offer.tsx'
import { WasdenginePromotionCard, type WasdenginePromotionCardInjected } from './wasdengine-promotion-card.tsx'
import { WasdengineRechargeCard, type WasdengineRechargeCardInjected } from './wasdengine-recharge-card.tsx'
import { WasdengineUsageRow, type WasdengineUsageRowInjected } from './wasdengine-usage-row.tsx'

/** Id of the row in `sidebar.footer.action`. */
export const USAGE_ROW_ID = 'wasdengine-usage'

/** Order of the row: last among the sidebar foot's rows, after the Pro offer, so it rests on the account row. */
export const USAGE_ROW_ORDER = 20

/** Id of the Pro offer in `sidebar.footer.action`. */
export const PRO_OFFER_ID = 'wasdengine-pro-offer'

/** Order of the Pro offer: after the auto recharge card, and right above the AI usage row. */
export const PRO_OFFER_ORDER = 10

/** Id of the auto recharge card in `sidebar.footer.action`. */
export const RECHARGE_CARD_ID = 'wasdengine-recharge-card'

/** Order of the auto recharge card: after the game servers row, and above the Pro offer. */
export const RECHARGE_CARD_ORDER = 5

/** Id of the game servers row in `sidebar.footer.action`. */
export const GAME_SERVERS_ROW_ID = 'wasdengine-game-servers'

/**
 * Order of the game servers row: after the promotion card, and above the auto recharge card, so the AI usage row and the
 * card and offer about that usage stay together.
 */
export const GAME_SERVERS_ROW_ORDER = 3

/** Id of the promotion card in `sidebar.footer.action`. */
export const PROMOTION_CARD_ID = 'wasdengine-promotion'

/**
 * Order of the promotion card: after the rows that keep the default order, and above the game servers row, so it does not
 * part the rows under it, whose pictures and words line up.
 */
export const PROMOTION_CARD_ORDER = 2

/**
 * How long after the last agent stops running the balance is read: the account service books a model call's usage in
 * the background once its answer has gone out, so a read right away could miss the last call.
 */
export const AFTER_RUN_READ_MS = 2_000

/** The shortest time from one of these reads, or from the start of access, to a read that the window regaining focus starts. */
export const FOCUS_READ_INTERVAL_MS = 60_000

/**
 * Register the AI usage row last among the sidebar foot's rows.
 * @param ctx - the account settings plugin's Client context.
 * @param face - the plugin's account stream and the closed promotions, which the row reads, and the usage reset's dialog.
 * @returns the disposer that withdraws the row.
 */
export function wasdengineSidebarUsage(ctx: Context, face: WasdengineUsageRowInjected): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: USAGE_ROW_ID, order: USAGE_ROW_ORDER, locale: 'settings.account',
    inject: () => face,
  }, WasdengineUsageRow))
}

/**
 * Register the promotion card above the foot's other WASD Engine entries.
 * @param ctx - the account settings plugin's Client context.
 * @param face - the plugin's account stream and the closed promotions, which the card reads, and what its buttons do.
 * @returns the disposer that withdraws the card.
 */
export function wasdengineSidebarPromotionCard(ctx: Context, face: WasdenginePromotionCardInjected): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: PROMOTION_CARD_ID, order: PROMOTION_CARD_ORDER, locale: 'settings.account',
    inject: () => face,
  }, WasdenginePromotionCard))
}

/**
 * Register the Pro offer right above the AI usage row.
 * @param ctx - the account settings plugin's Client context.
 * @param account - the plugin's account stream, whose balance carries the offer.
 * @returns the disposer that withdraws the offer.
 */
export function wasdengineSidebarProOffer(ctx: Context, account: HostObservable<AccountSnapshot>): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: PRO_OFFER_ID, order: PRO_OFFER_ORDER, locale: 'settings.account',
    inject: (): WasdengineProOfferInjected => ({ hooks: { account } }),
  }, WasdengineProOffer))
}

/**
 * Register the auto recharge card above the Pro offer.
 * @param ctx - the account settings plugin's Client context.
 * @param face - the plugin's account stream, which the card reads, and the account operations its switch uses.
 * @returns the disposer that withdraws the card.
 */
export function wasdengineSidebarRechargeCard(ctx: Context, face: WasdengineRechargeCardInjected): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: RECHARGE_CARD_ID, order: RECHARGE_CARD_ORDER, locale: 'settings.account',
    inject: () => face,
  }, WasdengineRechargeCard))
}

/**
 * Register the game servers row above the entries about the AI usage.
 * @param ctx - the account settings plugin's Client context.
 * @param account - the plugin's account stream, whose balance carries the servers.
 * @returns the disposer that withdraws the row.
 */
export function wasdengineSidebarGameServers(ctx: Context, account: HostObservable<AccountSnapshot>): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: GAME_SERVERS_ROW_ID, order: GAME_SERVERS_ROW_ORDER, locale: 'settings.account',
    inject: (): WasdengineGameServersRowInjected => ({ hooks: { account } }),
  }, WasdengineGameServersRow))
}

/**
 * Read the balance after agents stop running and when the window regains focus, until the returned disposers run.
 * @param ctx - the account settings plugin's Client context.
 * @param refresh - the plugin's coalesced profile and balance read, which reads nothing while no account is signed in.
 * @returns the disposers of the run follower, the pending read, and the focus follower, in the order they install.
 */
export function* wasdengineUsageReads(ctx: Context, refresh: () => Promise<void>): Generator<() => void, void, void> {
  // The plugin reads the balance as the account signs in, which access to the account state starts alongside.
  let lastRead = Date.now()
  const read = (): void => {
    lastRead = Date.now()
    void refresh()
  }
  let pending: number | undefined
  yield ctx.remote.$on('api-session/status', (_sessionId, running) => {
    if (running) return
    window.clearTimeout(pending)
    pending = window.setTimeout(() => { pending = undefined; read() }, AFTER_RUN_READ_MS)
  })
  yield () => { window.clearTimeout(pending) }
  const focused = (): void => { if (Date.now() - lastRead >= FOCUS_READ_INTERVAL_MS) read() }
  window.addEventListener('focus', focused)
  yield () => { window.removeEventListener('focus', focused) }
}
