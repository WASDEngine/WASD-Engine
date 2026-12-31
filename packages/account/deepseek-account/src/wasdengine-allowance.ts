/**
 * WASD Engine's allowance, auto recharge, one-time purchases of AI usage, usage resets, checkout question, cancelled plan,
 * and referral link (fork-owned; `wasdengine/FORK.md` lists the fork changes).
 * The WASD Engine account service reports beside the wallets how much of the plan's monthly AI usage is left and when
 * it refreshes, or when the plan ends instead, the credits left as a share of that allowance, the auto recharge switch,
 * whether the account is on the Unlimited tier, the account's plan and whether its AI usage is used up, and the account's
 * referral link, never an amount of usage or credits in dollars; and at `set_auto_recharge` it switches auto recharge and
 * saves when that charges the card, how much, and the most in a month. An account on a paid plan it also tells what more
 * AI usage costs once and what that makes, which `buy_credits` sells, with the terms on which auto recharge can turn on
 * with it. On Free, which includes
 * no monthly AI usage, it reports the credits left as a share of the free credits, which each computer gives once, to
 * the first account that signs in on it, and that they do not refresh (`refreshes: false`), beside the end of the month
 * as a refresh time, which apps released before Free changed need to read the report and which the projection leaves
 * out; and it says when the account has no AI usage because another account got the free credits of its computer
 * (`free_credit_refused`), which `wasdengine-computer.ts` names. For an app whose summary request names the
 * Pro offer, the allowance of a Free account that never had a plan carries the offer the service makes it, with a link
 * to the plans page that opens its checkout, and says while the offer should keep quiet. For an app whose request also
 * names the checkout question, it asks an account with that offer once what stopped it, after the account opened a
 * checkout and left it; `answer_checkout_question` takes the answer and says what to show next: a page to go on to, and,
 * for a card that did not work, why it was declined and the other ways to pay. While the account has a plan that it
 * cancelled, also after the plan ended, it reports what taking that plan up again does and costs, which `resubscribe`
 * does; and for an app whose request names the cancel question, it asks once why the account cancelled, unless the
 * website did, which `answer_cancel_question` takes the answer to. While a payment for the plan's month is open, it says
 * how that stands to an app whose request names it, and offers nothing else. While the account can subscribe, it also
 * names the next bigger plan, with its price and about how many images or minutes of music its monthly AI usage makes,
 * and the auto recharge switch says what each recharge charges the card, with the plan whose month costs as much, when it
 * does, what the account may choose instead, and, once auto recharge reached its limit, when it charges the card again.
 * An account that has no such switch, as on Free, is told why auto recharge turned off by itself, if it did.
 * While the account holds usage resets, it says how many, which one is used next, whether one would change anything now,
 * until which day the next one works, if it expires, and what they were sent for, and uses the one that a request names
 * at `use_usage_reset`. A malformed report is dropped, so it never fails the wallet read.
 */
import { z } from 'zod'
import type {
  AccountAllowance, AccountAutoRecharge, AccountAutoRechargeChange, AccountCancelFollowUp, AccountCancellationId,
  AccountCancelledPlan, AccountCheckoutFollowUp, AccountCheckoutVisitId, AccountCreditsBought, AccountCreditsOffer,
  AccountPlanPayment, AccountPromotion, AccountPromotionId, AccountProOffer, AccountRechargeChoice, AccountRechargePrice,
  AccountRechargeTerms, AccountReferral, AccountResubscribed, AccountUsageResetId, AccountUsageResetOutcome,
  AccountUsageResets,
} from './types.ts'
import { browserUrl, PlatformAuthError } from './protocol.ts'

/** Path of the account service's page that sends the browser on to the page that saves a card or takes a payment. */
export const CARD_PAGE_PATH = '/billing/checkout'
/** Path of a referral link: the account service's front page, which keeps the link's code for its sign-up form. */
export const REFERRAL_PAGE_PATH = '/'
/** Path of the Pro offer's link and of the page that starts a cancelled plan anew: the account service's plans page. */
export const OFFER_PAGE_PATH = '/upgrade'

const cents = z.number().int().positive()
const count = z.number().int().min(0)
const paidPlan = z.enum(['pro', 'max', 'ultra'])
const timestamp = z.iso.datetime({ offset: true })
/** How much of something a dollar's recharge makes; a malformed one parses as absent. */
const perUsd = z.number().min(0).optional().catch(undefined)
/**
 * The `auto_recharge` of an allowance; a malformed one parses as absent, and so does a malformed optional member of it
 * or of its `terms`.
 */
const autoRecharge = z.object({
  enabled: z.boolean(), failure: z.string().nullable(), capped: z.boolean().optional().catch(undefined),
  charge_cents: cents.optional().catch(undefined), same_price_plan: paidPlan.optional().catch(undefined),
  terms: z.object({
    below_cents: count, below_min_cents: count, below_max_cents: cents, charge_min_cents: cents, charge_max_cents: cents,
    limit_cents: cents, limit_step_cents: cents, max_charges: count.positive(), charged_cents: count,
    charges_from_cents: count.optional().catch(undefined), charges_again_at: timestamp.optional().catch(undefined),
    no_more_charges: z.boolean().optional().catch(undefined),
    images_per_usd: perUsd, music_minutes_per_usd: perUsd,
  }).optional().catch(undefined),
}).optional().catch(undefined)
type ReportedAutoRecharge = Exclude<z.infer<typeof autoRecharge>, undefined>

/** When auto recharge charges the card, how much, and the most in a month, as the service names them together. */
const rechargeTerms = z.object({ below_cents: count, charge_cents: cents, limit_cents: cents })
/**
 * The `buy_credits` of an allowance; a malformed one parses as absent, since its button charges the card, and a malformed
 * `each_time` as absent alone, since its box would turn auto recharge on.
 */
const buyCredits = z.object({
  cents, images: count, music_minutes: count, each_time: rechargeTerms.optional().catch(undefined),
  low: z.boolean().optional().catch(undefined),
}).optional().catch(undefined)

const offerLink = { url: z.string(), monthly_cents: cents }
/** A checkout's terms: the first month's, or the plan's price. {@link projectOffer} checks its link. */
const offer = z.discriminatedUnion('kind', [
  z.object({ ...offerLink, kind: z.literal('first_month_price'), first_month_cents: z.number().int().min(0) }),
  z.object({ ...offerLink, kind: z.literal('first_month_percent_off'), percent_off: z.number().int().min(1).max(100) }),
  z.object({ ...offerLink, kind: z.literal('full_price') }),
])
/** The `pro_offer` of an allowance; a malformed one parses as absent. */
const proOffer = offer.and(z.object({ quiet: z.boolean().optional().catch(undefined) })).optional().catch(undefined)

/** The `checkout_question` of an allowance; a malformed one parses as absent. */
const checkoutQuestion = z.object({ visit: z.string().min(1), plan: paidPlan }).optional().catch(undefined)

/**
 * The `resubscribe` of an allowance; a malformed one parses as absent, since its button may charge the account, but one
 * without a readable `ends_at` stays, without the day.
 */
const cancelledPlan = z.object({
  plan: paidPlan, ended: z.boolean(), monthly_cents: cents, ends_at: timestamp.optional().catch(undefined),
}).optional().catch(undefined)

/** The `cancel_question` of an allowance; a malformed one parses as absent. */
const cancelQuestion = z.object({ cancellation: z.string().min(1), plan: paidPlan }).optional().catch(undefined)

/**
 * The `plan_payment` of an allowance; a malformed one parses as absent, and so does one that stands in a way that this
 * version does not know.
 */
const planPayment = z.object({
  state: z.enum(['failed', 'confirm', 'on_its_way', 'ending']), plan: paidPlan, last_day: z.iso.date(),
  holds_usage: z.boolean().optional().catch(undefined),
}).optional().catch(undefined)

/** The `next_plan` of an allowance; a malformed one parses as absent. */
const nextPlan = z.object({
  plan: paidPlan, monthly_cents: cents, images: count, music_minutes: count,
}).optional().catch(undefined)

/**
 * One of the `promotions` of `usage_resets`. A malformed one parses as null, also when only its `expires_on` is, whose
 * absence means that the reset does not expire; an icon that this version does not know parses as a gift.
 */
const promotion = z.object({
  id: z.string().min(1), icon: z.enum(['christmas', 'gift', 'party', 'heart']).catch('gift'), title: z.string().min(1),
  message: z.string().optional().catch(undefined), expires_on: z.iso.date().optional(),
}).nullable().catch(null)

/**
 * The `usage_resets` of an allowance, which the service leaves out while none are held; a malformed one parses as
 * absent, also when only its `next` is, without which no request can name a reset, or its `expires_on`, whose absence
 * means that no reset expires.
 */
const usageResets = z.object({
  held: z.number().int().positive(), next: z.string().min(1), usable: z.boolean(), expires_on: z.iso.date().optional(),
  promotions: z.array(promotion).optional().catch(undefined),
}).optional().catch(undefined)

/**
 * The `allowance` of a user summary; a malformed one parses as absent, and so does a malformed optional member except
 * `refreshes_at`, whose absence means the usage does not refresh, so a malformed one drops the whole allowance.
 * `refreshes: false` also means the usage does not refresh, whatever `refreshes_at` says.
 */
export const allowance = z.object({
  remaining_percent: z.number().int().min(0).max(100),
  remaining_share: z.number().min(0).max(1),
  refreshes_at: timestamp.optional(),
  refreshes: z.boolean().optional().catch(undefined),
  plan_ends_at: timestamp.optional().catch(undefined),
  credits_allowance_percent: count.optional().catch(undefined),
  auto_recharge: autoRecharge,
  recharge_failure: z.string().min(1).optional().catch(undefined),
  buy_credits: buyCredits,
  unlimited: z.boolean().optional().catch(undefined),
  plan: z.enum(['free', 'pro', 'max', 'ultra']).optional().catch(undefined),
  used_up: z.boolean().optional().catch(undefined),
  free_credit_refused: z.boolean().optional().catch(undefined),
  pro_offer: proOffer,
  checkout_question: checkoutQuestion,
  resubscribe: cancelledPlan,
  cancel_question: cancelQuestion,
  plan_payment: planPayment,
  next_plan: nextPlan,
  usage_resets: usageResets,
}).optional().catch(undefined)

/**
 * Project a parsed auto recharge switch: whether it is on, why it turned off by itself, whether it reached its limit, what
 * each recharge charges, and when, with what the account may choose, which means nothing without that price.
 * @param recharge - the parsed `auto_recharge`.
 * @returns the switch with only the members the service sent.
 */
function projectAutoRecharge(recharge: ReportedAutoRecharge): AccountAutoRecharge {
  const price = projectRechargePrice(recharge)
  const { terms } = recharge
  return {
    enabled: recharge.enabled,
    ...(recharge.failure === null ? {} : { failure: recharge.failure }),
    ...(recharge.capped === true ? { capped: true as const } : {}),
    ...(price === undefined ? {} : { price }),
    ...(price === undefined || terms === undefined ? {} : { choice: projectRechargeChoice(terms) }),
  }
}

/**
 * @param terms - the parsed `auto_recharge.terms`.
 * @returns what the account may choose, with only the members the service sent.
 */
function projectRechargeChoice(terms: Exclude<ReportedAutoRecharge['terms'], undefined>): AccountRechargeChoice {
  return {
    belowCents: terms.below_cents, belowMinCents: terms.below_min_cents, belowMaxCents: terms.below_max_cents,
    chargeMinCents: terms.charge_min_cents, chargeMaxCents: terms.charge_max_cents,
    limitCents: terms.limit_cents, limitStepCents: terms.limit_step_cents, maxCharges: terms.max_charges,
    chargedCents: terms.charged_cents,
    ...(terms.charges_from_cents === undefined ? {} : { chargesFromCents: terms.charges_from_cents }),
    ...(terms.charges_again_at === undefined ? {} : { chargesAgainAt: terms.charges_again_at }),
    ...(terms.no_more_charges === true ? { noMoreCharges: true as const } : {}),
    ...(terms.images_per_usd === undefined ? {} : { imagesPerUsd: terms.images_per_usd }),
    ...(terms.music_minutes_per_usd === undefined ? {} : { musicMinutesPerUsd: terms.music_minutes_per_usd }),
  }
}

/**
 * @param terms - parsed terms of auto recharge.
 * @returns the terms.
 */
function projectRechargeTerms(terms: z.infer<typeof rechargeTerms>): AccountRechargeTerms {
  return { belowCents: terms.below_cents, chargeCents: terms.charge_cents, limitCents: terms.limit_cents }
}

/**
 * @param once - the parsed `buy_credits`.
 * @returns what the account can buy once, with the terms of auto recharge only when the service sent them, and with
 * `low` only while the account runs low.
 */
function projectCreditsOffer(once: Exclude<z.infer<typeof buyCredits>, undefined>): AccountCreditsOffer {
  return {
    cents: once.cents, images: once.images, musicMinutes: once.music_minutes,
    ...(once.each_time === undefined ? {} : { eachTime: projectRechargeTerms(once.each_time) }),
    ...(once.low === true ? { low: true as const } : {}),
  }
}

/**
 * @param recharge - the parsed `auto_recharge`.
 * @returns what each recharge charges, or undefined when the service sent no price, also when it named a plan.
 */
function projectRechargePrice(recharge: ReportedAutoRecharge): AccountRechargePrice | undefined {
  if (recharge.charge_cents === undefined) return undefined
  return {
    cents: recharge.charge_cents,
    ...(recharge.same_price_plan === undefined ? {} : { samePricePlan: recharge.same_price_plan }),
  }
}

/**
 * The `referral` of a user summary; a malformed one parses as absent, and so does a malformed count of friends on the way
 * alone. {@link projectReferral} checks its link.
 */
export const referral = z.object({
  url: z.string(), joined: count, on_the_way: count.optional().catch(undefined),
}).optional().catch(undefined)

/**
 * Project a parsed `allowance` for account UI consumers. The Pro offer stays only when its link is the account
 * service's own plans page on `origin`, so the offer cannot send the browser anywhere else.
 * @param left - the parsed allowance.
 * @param origin - configured account service origin.
 * @returns the allowance with only the members the service sent.
 */
export function projectAllowance(left: Exclude<z.infer<typeof allowance>, undefined>, origin: string): AccountAllowance {
  const recharge = left.auto_recharge
  const pro = left.pro_offer === undefined ? undefined : projectProOffer(left.pro_offer, origin)
  const question = left.checkout_question
  const why = left.cancel_question
  return {
    remainingPercent: left.remaining_percent, remainingShare: left.remaining_share,
    ...(left.refreshes_at === undefined || left.refreshes === false ? {} : { refreshesAt: left.refreshes_at }),
    ...(left.plan_ends_at === undefined ? {} : { planEndsAt: left.plan_ends_at }),
    ...(left.credits_allowance_percent === undefined ? {} : { creditsPercent: left.credits_allowance_percent }),
    ...(recharge === undefined ? {} : { autoRecharge: projectAutoRecharge(recharge) }),
    ...(left.recharge_failure === undefined ? {} : { rechargeFailure: left.recharge_failure }),
    ...(left.buy_credits === undefined ? {} : { buyCredits: projectCreditsOffer(left.buy_credits) }),
    ...(left.unlimited === true ? { unlimited: true as const } : {}),
    ...(left.plan === undefined ? {} : { plan: left.plan }),
    ...(left.used_up === undefined ? {} : { usedUp: left.used_up }),
    ...(left.free_credit_refused === true ? { freeCreditRefused: true as const } : {}),
    ...(pro === undefined ? {} : { proOffer: pro }),
    ...(question === undefined ? {} : { checkoutQuestion: { visit: question.visit as AccountCheckoutVisitId, plan: question.plan } }),
    ...(left.resubscribe === undefined ? {} : { cancelledPlan: projectCancelledPlan(left.resubscribe) }),
    ...(why === undefined ? {} : { cancelQuestion: { cancellation: why.cancellation as AccountCancellationId, plan: why.plan } }),
    ...(left.plan_payment === undefined ? {} : { planPayment: projectPlanPayment(left.plan_payment) }),
    ...(left.next_plan === undefined ? {} : { nextPlan: {
      plan: left.next_plan.plan, monthlyCents: left.next_plan.monthly_cents,
      images: left.next_plan.images, musicMinutes: left.next_plan.music_minutes,
    } }),
    ...(left.usage_resets === undefined ? {} : { usageResets: projectUsageResets(left.usage_resets) }),
  }
}

/**
 * @param cancelled - the parsed `resubscribe`.
 * @returns the plan that the account can take up again, with only the members the service sent.
 */
function projectCancelledPlan(cancelled: Exclude<z.infer<typeof cancelledPlan>, undefined>): AccountCancelledPlan {
  return {
    plan: cancelled.plan, ended: cancelled.ended, monthlyCents: cancelled.monthly_cents,
    ...(cancelled.ends_at === undefined ? {} : { endsAt: cancelled.ends_at }),
  }
}

/**
 * @param open - the parsed `plan_payment`.
 * @returns the open payment, with `holdsUsage` only while usage waits for it.
 */
function projectPlanPayment(open: Exclude<z.infer<typeof planPayment>, undefined>): AccountPlanPayment {
  return {
    state: open.state === 'on_its_way' ? 'on-its-way' : open.state, plan: open.plan, lastDay: open.last_day,
    ...(open.holds_usage === true ? { holdsUsage: true as const } : {}),
  }
}

/**
 * @param resets - the parsed `usage_resets`.
 * @returns the resets with only the members the service sent, and with the promotions that parsed, if any.
 */
function projectUsageResets(resets: Exclude<z.infer<typeof usageResets>, undefined>): AccountUsageResets {
  const promotions = (resets.promotions ?? []).flatMap(sent => sent === null ? [] : [projectPromotion(sent)])
  return {
    held: resets.held, next: resets.next as AccountUsageResetId, usable: resets.usable,
    ...(resets.expires_on === undefined ? {} : { expiresOn: resets.expires_on }),
    ...(promotions.length === 0 ? {} : { promotions }),
  }
}

/**
 * @param sent - a parsed promotion.
 * @returns the promotion, without an empty message.
 */
function projectPromotion(sent: Exclude<z.infer<typeof promotion>, null>): AccountPromotion {
  return {
    id: sent.id as AccountPromotionId, icon: sent.icon, title: sent.title,
    ...(sent.message === undefined || sent.message === '' ? {} : { message: sent.message }),
    ...(sent.expires_on === undefined ? {} : { expiresOn: sent.expires_on }),
  }
}

/**
 * @param sent - the parsed `pro_offer`.
 * @param origin - configured account service origin.
 * @returns the offer with `quiet` only while it should keep quiet, or undefined as {@link projectOffer} says.
 */
function projectProOffer(sent: Exclude<z.infer<typeof proOffer>, undefined>, origin: string): AccountProOffer | undefined {
  const terms = projectOffer(sent, origin)
  return terms !== undefined && sent.quiet === true ? { ...terms, quiet: true } : terms
}

/**
 * Project the parsed terms of a checkout, keeping them only when their link is the account service's plans page on `origin`.
 * @param terms - the parsed terms.
 * @param origin - configured account service origin.
 * @returns the terms, or undefined when their link is another page or another site's.
 */
function projectOffer(terms: z.infer<typeof offer>, origin: string): AccountProOffer | undefined {
  let url: string
  try { url = browserUrl(terms.url, origin, OFFER_PAGE_PATH) } catch { return undefined }
  const link = { url, monthlyCents: terms.monthly_cents }
  switch (terms.kind) {
    case 'first_month_price': return { ...link, kind: 'first-month-price', firstMonthCents: terms.first_month_cents }
    case 'first_month_percent_off': return { ...link, kind: 'first-month-percent-off', percentOff: terms.percent_off }
    case 'full_price': return { ...link, kind: 'full-price' }
  }
}

/**
 * Project a parsed `referral` for account UI consumers, keeping it only when its link is the account service's own
 * front page on `origin` with a `ref` code, so the shared link cannot point anywhere else.
 * @param shared - the parsed referral.
 * @param origin - configured account service origin.
 * @returns the referral, or undefined when its link is another page or another site's.
 */
export function projectReferral(shared: Exclude<z.infer<typeof referral>, undefined>, origin: string): AccountReferral | undefined {
  let url: string
  try { url = browserUrl(shared.url, origin, REFERRAL_PAGE_PATH) } catch { return undefined }
  const search = new URL(url).searchParams
  if ([...search.keys()].join() !== 'ref' || !/^[a-z0-9]{1,32}$/u.test(search.get('ref') ?? '')) return undefined
  return { url, joined: shared.joined, ...(shared.on_the_way === undefined ? {} : { onTheWay: shared.on_the_way }) }
}

const change = z.object({ enabled: z.boolean(), card_url: z.string().nullable() })

/**
 * Validate the reply of `set_auto_recharge`, to a switch and to a save. The card page must be the account service's own
 * {@link CARD_PAGE_PATH}, so the reply cannot send the browser anywhere else.
 * @param value - the reply's business payload.
 * @param origin - configured account service origin.
 * @param rewriteOrigin - map the card page to `origin`, as `rewriteBrowserOrigin` does for the sign-in pages.
 * @returns the outcome.
 * @throws PlatformAuthError with code `protocol` for a malformed reply or a card page elsewhere.
 */
export function autoRechargeChange(value: unknown, origin: string, rewriteOrigin: boolean): AccountAutoRechargeChange {
  const parsed = change.safeParse(value)
  if (!parsed.success) throw new PlatformAuthError('protocol')
  const { enabled, card_url: cardUrl } = parsed.data
  return cardUrl === null ? { enabled } : { enabled, cardUrl: browserUrl(cardUrl, origin, CARD_PAGE_PATH, rewriteOrigin) }
}

/** The reply of `buy_credits`. {@link creditsBought} checks the link of `page`. */
const creditsReply = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.enum(['bought', 'pending', 'changed', 'unknown']), auto_recharge: z.boolean() }),
  z.object({ outcome: z.literal('page'), url: z.string() }),
])

/**
 * Validate the reply of `buy_credits`. The page that takes the payment must be the account service's own
 * {@link CARD_PAGE_PATH}, so the reply cannot send the browser anywhere else.
 * @param value - the reply's business payload.
 * @param origin - configured account service origin.
 * @param rewriteOrigin - map the page to `origin`, as {@link autoRechargeChange} does.
 * @returns what became of the purchase.
 * @throws PlatformAuthError with code `protocol` for a malformed reply or a page elsewhere.
 */
export function creditsBought(value: unknown, origin: string, rewriteOrigin: boolean): AccountCreditsBought {
  const parsed = creditsReply.safeParse(value)
  if (!parsed.success) throw new PlatformAuthError('protocol')
  const reply = parsed.data
  return reply.outcome === 'page'
    ? { outcome: 'page', url: browserUrl(reply.url, origin, CARD_PAGE_PATH, rewriteOrigin) }
    : { outcome: reply.outcome, autoRecharge: reply.auto_recharge }
}

const usageReset = z.object({ outcome: z.enum(['used', 'full', 'already', 'none']) })

/**
 * Validate the reply of `use_usage_reset`.
 * @param value - the reply's business payload.
 * @returns what became of the request.
 * @throws PlatformAuthError with code `protocol` for a malformed reply.
 */
export function usageResetOutcome(value: unknown): AccountUsageResetOutcome {
  const parsed = usageReset.safeParse(value)
  if (!parsed.success) throw new PlatformAuthError('protocol')
  return parsed.data.outcome
}

/**
 * The reply of `answer_checkout_question`. A malformed offer or list of ways to pay parses as absent, and a reason for a
 * decline that this version does not know as `declined`, since the card was declined.
 */
const followUp = z.object({
  outcome: z.enum(['kept', 'gone']),
  offer: offer.and(z.object({ plan: paidPlan })).optional().catch(undefined),
  decline: z.enum(['funds', 'details', 'confirmation', 'declined']).optional().catch('declined'),
  ways: z.array(z.string().min(1)).optional().catch(undefined),
})

/**
 * Validate the reply of `answer_checkout_question`. The offer stays only when its link is the account service's own plans
 * page, so the reply cannot send the browser anywhere else.
 * @param value - the reply's business payload.
 * @param origin - configured account service origin.
 * @returns what to show the user next, with only the members the service sent.
 * @throws PlatformAuthError with code `protocol` for a malformed reply.
 */
export function checkoutFollowUp(value: unknown, origin: string): AccountCheckoutFollowUp {
  const parsed = followUp.safeParse(value)
  if (!parsed.success) throw new PlatformAuthError('protocol')
  const { outcome, offer: next, decline, ways = [] } = parsed.data
  const terms = next === undefined ? undefined : projectOffer(next, origin)
  return {
    outcome,
    ...(next === undefined || terms === undefined ? {} : { offer: { ...terms, plan: next.plan } }),
    ...(decline === undefined ? {} : { decline }),
    ...(ways.length === 0 ? {} : { ways }),
  }
}

const cancelFollowUpReply = z.object({ outcome: z.enum(['kept', 'gone']) })

/**
 * Validate the reply of `answer_cancel_question`.
 * @param value - the reply's business payload.
 * @returns what became of the answer.
 * @throws PlatformAuthError with code `protocol` for a malformed reply.
 */
export function cancelFollowUp(value: unknown): AccountCancelFollowUp {
  const parsed = cancelFollowUpReply.safeParse(value)
  if (!parsed.success) throw new PlatformAuthError('protocol')
  return parsed.data
}

/** The reply of `resubscribe`. {@link resubscribed} checks the link of `page`. */
const resubscribeReply = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.enum(['renews', 'started', 'already']), plan: paidPlan, renews_at: timestamp.optional().catch(undefined),
  }),
  z.object({ outcome: z.literal('changed') }),
  z.object({ outcome: z.literal('page'), url: z.string() }),
])

/**
 * Validate the reply of `resubscribe`. The page that starts the plan must be the account service's own plans page, so the
 * reply cannot send the browser anywhere else.
 * @param value - the reply's business payload.
 * @param origin - configured account service origin.
 * @returns what became of the plan, with only the members the service sent.
 * @throws PlatformAuthError with code `protocol` for a malformed reply or a page elsewhere.
 */
export function resubscribed(value: unknown, origin: string): AccountResubscribed {
  const parsed = resubscribeReply.safeParse(value)
  if (!parsed.success) throw new PlatformAuthError('protocol')
  const reply = parsed.data
  switch (reply.outcome) {
    case 'changed': return { outcome: 'changed' }
    case 'page': return { outcome: 'page', url: browserUrl(reply.url, origin, OFFER_PAGE_PATH) }
    default: return {
      outcome: reply.outcome, plan: reply.plan, ...(reply.renews_at === undefined ? {} : { renewsAt: reply.renews_at }),
    }
  }
}
