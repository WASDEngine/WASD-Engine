/**
 * WASD Engine's AI usage row, Pro offer, card that takes a cancelled plan up again, card that sells more AI usage, low
 * usage card of Free accounts, game servers row, promotion card, and questions what stopped the account at a checkout
 * and why it cancelled its plan at the sidebar foot, and the balance reads that keep the account's usage, offers,
 * cancelled plan, questions, servers, and usage resets current (fork-owned; `wasdengine/FORK.md` lists the fork
 * changes). The account settings plugin reads the balance at sign-in and on each Settings entry; while it has access to
 * the account state, it also reads it shortly after an agent stops running, since agents spend the usage and put games
 * on servers, and when the window regains focus, at most once a minute, for usage spent and servers confirmed while the
 * user was elsewhere, such as by another agent through WASD Engine's game tools, on another device, or on the website.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: the forwarded Host events of `ctx.remote.$on`, `api-session/status` among them.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { AccountSnapshot } from './AccountSection.tsx'
import { WasdengineBuyMoreCard, type WasdengineBuyMoreCardInjected } from './wasdengine-buy-more-card.tsx'
import { WasdengineCancelQuestion, type WasdengineCancelQuestionInjected } from './wasdengine-cancel-question.tsx'
import { WasdengineCheckoutQuestion, type WasdengineCheckoutQuestionInjected } from './wasdengine-checkout-question.tsx'
import { WasdengineGameServersRow, type WasdengineGameServersRowInjected } from './wasdengine-game-servers-row.tsx'
import { WasdengineLowCreditsCard, type WasdengineLowCreditsCardInjected } from './wasdengine-low-credits-card.tsx'
import { WasdengineProOffer, type WasdengineProOfferInjected } from './wasdengine-pro-offer.tsx'
import { WasdenginePromotionCard, type WasdenginePromotionCardInjected } from './wasdengine-promotion-card.tsx'
import { WasdengineResubscribeCard, type WasdengineResubscribeCardInjected } from './wasdengine-resubscribe.tsx'
import { WasdengineUsageRow, type WasdengineUsageRowInjected } from './wasdengine-usage-row.tsx'

/** Id of the row in `sidebar.footer.action`. */
export const USAGE_ROW_ID = 'wasdengine-usage'

/** Order of the row: last among the sidebar foot's rows, after the Pro offer, so it rests on the account row. */
export const USAGE_ROW_ORDER = 20

/** Id of the Pro offer in `sidebar.footer.action`. */
export const PRO_OFFER_ID = 'wasdengine-pro-offer'

/** Order of the Pro offer: after the low usage card, and right above the AI usage row. */
export const PRO_OFFER_ORDER = 10

/** Id of the card that takes a cancelled plan up again in `sidebar.footer.action`. */
export const RESUBSCRIBE_CARD_ID = 'wasdengine-resubscribe'

/** Order of that card: at the Pro offer's place, which an account that ever had a plan does not get. */
export const RESUBSCRIBE_CARD_ORDER = 9

/** Id of the card that sells more AI usage in `sidebar.footer.action`. */
export const BUY_MORE_CARD_ID = 'wasdengine-buy-more'

/** Order of that card: after the low usage card, which only Free accounts get, and above the card for a cancelled plan. */
export const BUY_MORE_CARD_ORDER = 5

/** Id of the low usage card in `sidebar.footer.action`. */
export const LOW_CREDITS_CARD_ID = 'wasdengine-low-credits'

/** Order of the low usage card: after the game servers row, among the entries about the AI usage. */
export const LOW_CREDITS_CARD_ORDER = 4

/** Id of the game servers row in `sidebar.footer.action`. */
export const GAME_SERVERS_ROW_ID = 'wasdengine-game-servers'

/**
 * Order of the game servers row: after the promotion card, and above the cards for accounts that run low or out, so the
 * AI usage row and the cards and offers about that usage stay together.
 */
export const GAME_SERVERS_ROW_ORDER = 3

/** Id of the promotion card in `sidebar.footer.action`. */
export const PROMOTION_CARD_ID = 'wasdengine-promotion'

/**
 * Order of the promotion card: after the rows that keep the default order, and above the game servers row, so it does not
 * part the rows under it, whose pictures and words line up.
 */
export const PROMOTION_CARD_ORDER = 2

/** Id of the question what stopped the account at a checkout in `sidebar.footer.action`. */
export const CHECKOUT_QUESTION_ID = 'wasdengine-checkout-question'

/** Order of the question: at the promotion card's place, which waits while the question's card shows. */
export const CHECKOUT_QUESTION_ORDER = 1

/** Id of the question why the account cancelled its plan in `sidebar.footer.action`. */
export const CANCEL_QUESTION_ID = 'wasdengine-cancel-question'

/** Order of the question: the other question's, which is only asked of accounts that never had a plan. */
export const CANCEL_QUESTION_ORDER = CHECKOUT_QUESTION_ORDER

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
 * @param face - the plugin's account stream, the questions' card, and the closed cards, which the row reads, and the usage
 * reset's dialog.
 * @returns the disposer that withdraws the row.
 */
export function wasdengineSidebarUsage(ctx: Context, face: WasdengineUsageRowInjected): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: USAGE_ROW_ID, order: USAGE_ROW_ORDER, locale: 'settings.account',
    inject: () => face,
  }, WasdengineUsageRow))
}

/**
 * Register the question what stopped the account at a checkout above the foot's other WASD Engine entries.
 * @param ctx - the account settings plugin's Client context.
 * @param face - the question's card, and what the user does with it.
 * @returns the disposer that withdraws the card.
 */
export function wasdengineSidebarCheckoutQuestion(ctx: Context, face: WasdengineCheckoutQuestionInjected): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: CHECKOUT_QUESTION_ID, order: CHECKOUT_QUESTION_ORDER, locale: 'settings.account',
    inject: () => face,
  }, WasdengineCheckoutQuestion))
}

/**
 * Register the question why the account cancelled its plan at the other question's place.
 * @param ctx - the account settings plugin's Client context.
 * @param face - the question's card, and what the user does with it.
 * @returns the disposer that withdraws the card.
 */
export function wasdengineSidebarCancelQuestion(ctx: Context, face: WasdengineCancelQuestionInjected): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: CANCEL_QUESTION_ID, order: CANCEL_QUESTION_ORDER, locale: 'settings.account',
    inject: () => face,
  }, WasdengineCancelQuestion))
}

/**
 * Register the card that takes a cancelled plan up again right above the AI usage row.
 * @param ctx - the account settings plugin's Client context.
 * @param face - the plugin's account stream, the questions' card, and the button's state, which the card reads, and what
 * its buttons do.
 * @returns the disposer that withdraws the card.
 */
export function wasdengineSidebarResubscribe(ctx: Context, face: WasdengineResubscribeCardInjected): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: RESUBSCRIBE_CARD_ID, order: RESUBSCRIBE_CARD_ORDER, locale: 'settings.account',
    inject: () => face,
  }, WasdengineResubscribeCard))
}

/**
 * Register the promotion card at the questions' place, above the rows and the cards about the AI usage.
 * @param ctx - the account settings plugin's Client context.
 * @param face - the plugin's account stream, the questions' card, and the closed cards, which the card reads, and what its
 * buttons do.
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
 * @param face - the plugin's account stream, whose balance carries the offer, the question's card, and the closed cards.
 * @returns the disposer that withdraws the offer.
 */
export function wasdengineSidebarProOffer(ctx: Context, face: WasdengineProOfferInjected): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: PRO_OFFER_ID, order: PRO_OFFER_ORDER, locale: 'settings.account',
    inject: () => face,
  }, WasdengineProOffer))
}

/**
 * Register the card that offers Pro once a Free account's AI usage runs low above the Pro offer.
 * @param ctx - the account settings plugin's Client context.
 * @param face - the plugin's account stream, the question's card, and the closed cards, which the card reads, and what its
 * cross does.
 * @returns the disposer that withdraws the card.
 */
export function wasdengineSidebarLowCreditsCard(ctx: Context, face: WasdengineLowCreditsCardInjected): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: LOW_CREDITS_CARD_ID, order: LOW_CREDITS_CARD_ORDER, locale: 'settings.account',
    inject: () => face,
  }, WasdengineLowCreditsCard))
}

/**
 * Register the card that sells more AI usage to an account on a paid plan above the card for a cancelled plan.
 * @param ctx - the account settings plugin's Client context.
 * @param face - the plugin's account stream, the questions' card, the closed cards, and the purchase's state, which the card
 * reads, and what its buttons do.
 * @returns the disposer that withdraws the card.
 */
export function wasdengineSidebarBuyMore(ctx: Context, face: WasdengineBuyMoreCardInjected): () => void {
  return ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: BUY_MORE_CARD_ID, order: BUY_MORE_CARD_ORDER, locale: 'settings.account',
    inject: () => face,
  }, WasdengineBuyMoreCard))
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
