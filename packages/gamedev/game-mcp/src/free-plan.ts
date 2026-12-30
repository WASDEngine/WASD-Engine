/**
 * WASD Engine accounts whose AI usage is used up, as agents connected through WASD Engine's MCP server meet them. While
 * the signed-in account is on Free with its AI usage used up, its free AI credits or its usage for the month, or never
 * had any, because another account got the free AI credits of this computer, which gives them once, and auto
 * recharge off or at its limit for the month, the server refuses every tool call ({@link FreePlan.refusal}) with the
 * page that upgrades the account to Pro: the page of the account's Pro offer, whose terms the refusal states, when the
 * account service makes it one, as its A/B test does. With auto recharge on and below its limit, the account's next
 * request that spends usage charges a recharge, so its calls run. The agent reads why WASD Engine's game tools cannot
 * run, is asked to tell the user in a sentence or two what Pro would give the game it is making, and gives the user the
 * page; it calls a tool again once the user says they upgraded. While the account holds a usage reset, which gives it
 * its usage back at no cost, every text names it before what costs money, with its last day, if it expires, and the
 * page of a Free account is the plans page, where the user uses it or upgrades; the texts say that only the user can use
 * one. A call is decided on a reading of the account taken anew when the last one is a minute old, when it found the
 * account refused, and after a call of a tool that spends the usage (`GameMcpProvider.spendsUsage`), which may use it
 * up; a reading that started before such a call ended answers no later call. An account service that cannot answer
 * leaves the last reading, and without one the call runs. A paid plan keeps every tool: a call of a tool that spends the
 * usage that fails because the usage limit was reached becomes a text that says why, with the day the usage refreshes,
 * why auto recharge turned off, if it did, and that it reached its limit, if it did, asks the agent to tell the user
 * what more usage would add to the game it is making, naming those providers, and gives the account page, where the user
 * buys more AI usage once or upgrades the plan, with what each costs and what the first makes, or raises the limit
 * ({@link FreePlan.reply}). It never asks for auto recharge, whose terms the user reads beside its switch. An account
 * that the service sells nothing and that holds no usage reset has nothing to get there: its text asks the agent to go
 * on with other work until the usage refreshes.
 * @module @deepseek-ai/dsh-game-mcp/src/free-plan
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type {
  AccountAllowance, AccountAutoRecharge, AccountClientMetadata, AccountCreditsOffer, AccountNextPlan, AccountProOffer,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/** Path of the account service's page that buys Pro as soon as it loads, for a Free account the service offers no Pro offer. */
export const UPGRADE_PATH = '/upgrade?plan=pro'

/** Path of the account service's plans page, where a Free account uses a usage reset or upgrades. */
export const PLANS_PATH = '/upgrade'

/** Path of the account service's account page, where a paid plan uses a usage reset, buys more AI usage, or upgrades. */
export const ACCOUNT_PATH = '/account'

/** What the failure of a tool that spends the account's usage says when the account service refused it for that usage. */
const USED_UP = /usage limit reached/iu

/** How old a reading of an account that the server does not refuse may be before a tool call reads the account again. */
const READ_EVERY_MS = 60_000

/** Longest wait for one reading of the account, so a slow account service holds no request up for long. */
const READ_TIMEOUT_MS = 5_000

/** The server's identity in its reads of the account service, which follow no window's language or time zone. */
const SERVER_CLIENT: AccountClientMetadata = { version: 'game-mcp', locale: 'en', timezoneOffsetSeconds: 0 }

/** What a retried call tells the agent when the account is no longer refused by the time the user answered. */
const TOOLS_BACK = 'WASD Engine\'s game tools are available again. Call the tool again.'

/** What the tools that spend the account's usage give a game, and what it gets without them. */
const USAGE_GAIN = 'which give a game full-quality voices, sound effects, music, and art; without them, its audio and art come from procedural '
  + 'tools and sound and look simpler. Name the parts of this game that would gain from them.'

/** The refusal of a tool call while the account is on Free with its AI usage used up. */
export interface UsageOffer {
  /** The page that upgrades the account to Pro, or, while it holds a usage reset, the plans page, which has both. */
  readonly url: string
  /** What the user reads beside the page, as their agent's client shows it. */
  readonly message: string
  /** What the agent reads, and passes on to the user with the page, when its client cannot show the page. */
  readonly passOn: string
}

/** What a failed call of a tool that spends the account's AI usage becomes once the account reads as used up. */
export type UsageReply =
  /** A Free account: the refusal, which every later call gets too until the account has usage again. */
  | { readonly kind: 'offer'; readonly offer: UsageOffer }
  /** A paid plan: the text the agent reads in place of the failure. */
  | { readonly kind: 'paid'; readonly text: string }

/** How the user answered the page of a {@link UsageOffer}: opened it, declined it, or dismissed it (undefined). */
export type UsageAnswer = 'accept' | 'decline' | undefined

/** One reading of the account. */
interface Reading {
  /** The account's plan, as the account service names it; absent when it names none. */
  readonly plan?: AccountAllowance['plan']
  /** Whether the account's AI usage is used up. */
  readonly usedUp: boolean
  /**
   * Whether the account is on Free with its AI usage used up and auto recharge off or at its limit, which refuses every
   * tool call.
   */
  readonly exhausted: boolean
  /**
   * When the usage refreshes, in milliseconds since the epoch; absent when the account service named no time, as for a
   * Free account's credits, which do not refresh.
   */
  readonly refreshesAt?: number
  /** True while the account has no AI usage because another account got the free AI credits of this computer; absent otherwise. */
  readonly creditsTaken?: true
  /** Why the last auto recharge charge failed, which turned auto recharge off; absent otherwise. */
  readonly rechargeFailure?: string
  /** Present once auto recharge, which is on, has charged the card as much this month as it may, so that it buys no credits. */
  readonly rechargeStop?: RechargeStop
  /** More AI usage that the account can buy once; absent when the account service sells it none. */
  readonly buyCredits?: AccountCreditsOffer
  /**
   * True while the app's side panel has a button that buys {@link Reading.buyCredits} once the usage is used up: unless a
   * usage reset or auto recharge gives the account more first. Absent otherwise.
   */
  readonly buysInApp?: true
  /** The next bigger plan; absent on the top plan. */
  readonly nextPlan?: AccountNextPlan
  /**
   * How many usage resets the account holds, while using one would give it more usage: each sets a plan's usage for the
   * month, or a Free account's credits, back to all of it, at no cost, and only the user uses one. Absent otherwise.
   */
  readonly resets?: number
  /**
   * The first day on which one of the resets expires, as the texts name it ({@link expiryDay}); absent when none does,
   * or without {@link Reading.resets}.
   */
  readonly resetExpires?: string
  /**
   * The account service's offer of Pro to the account, which it makes only to a Free account that never had a plan;
   * absent otherwise. Its link is the service's plans page on the service's origin, which opens the offer's checkout.
   */
  readonly offer?: AccountProOffer
}

/** What auto recharge, which is on, reached this month, so that it charges the card no more. */
interface RechargeStop {
  /**
   * The most that the user lets it charge in a month, as the texts name it, which the user can raise; absent once it
   * charged the card as many times as the account service ever does, whatever that limit.
   */
  readonly limit?: string
  /** When it charges the card again, in milliseconds since the epoch; absent when the account service named no time. */
  readonly again?: number
}

/** A reading of an account that the server refuses: on Free, with its AI usage used up. */
type ExhaustedReading = Reading & { readonly exhausted: true }

/**
 * The day the usage refreshes, as the texts name it: `December 1`, in UTC, as the account service counts its months.
 * @param time - milliseconds since the epoch.
 * @returns the day.
 */
function dayOf(time: number): string {
  return new Date(time).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
}

/**
 * @param timestamp - an ISO 8601 timestamp, if the account service sent one.
 * @returns the time in milliseconds since the epoch, or undefined without one that can be read.
 */
function timeOf(timestamp: string | undefined): number | undefined {
  const time = timestamp === undefined ? Number.NaN : Date.parse(timestamp)
  return Number.isFinite(time) ? time : undefined
}

const DAY_MS = 86_400_000

/** A last day more than this many days ahead is named with its year; a nearer month and day name only one day. */
const FAR_OFF_DAYS = 300

/**
 * The last day of a usage reset, as the texts name it: `January 31`, with its year when the day is far off.
 * @param day - the day, `YYYY-MM-DD`.
 * @param now - the time now, in milliseconds since the epoch.
 * @returns the day.
 */
function expiryDay(day: string, now: number): string {
  const time = Date.parse(`${day}T00:00:00Z`)
  return time - now > FAR_OFF_DAYS * DAY_MS ? `${dayOf(time)}, ${day.slice(0, 4)}` : dayOf(time)
}

/**
 * @param cents - an amount in US cents.
 * @returns the amount in US dollars, with cents only when it has them: `$10`, `$9.99`.
 */
function dollars(cents: number): string {
  const whole = cents % 100 === 0
  return new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2,
  }).format(cents / 100)
}

/**
 * The terms of a Pro offer, in the words of the app's own Pro button: what the first month costs, Pro's monthly price
 * after it, and that it can be cancelled.
 * @param offer - the account's Pro offer.
 * @returns the terms, such as `$1 for your first month, then $10 a month. Cancel anytime.`
 */
export function offerTerms(offer: AccountProOffer): string {
  const then = `then ${dollars(offer.monthlyCents)} a month. Cancel anytime.`
  switch (offer.kind) {
    case 'first-month-price': return `${dollars(offer.firstMonthCents)} for your first month, ${then}`
    case 'first-month-percent-off': return `${String(offer.percentOff)}% off your first month, ${then}`
    case 'full-price': return `${dollars(offer.monthlyCents)} a month. Cancel anytime.`
    default: return assertNever(offer)
  }
}

/**
 * The page that upgrades a Free account, with the request to quote the terms of its Pro offer, if it has one.
 * @param url - the page.
 * @param offer - the account's Pro offer, if it has one.
 * @returns the sentences.
 */
function upgradeLink(url: string, offer: AccountProOffer | undefined): string {
  const quote = offer === undefined ? '' : ` Quote the terms of their Pro offer with the link, word for word: "${offerTerms(offer)}"`
  return `Give them this link, which upgrades the account to Pro: ${url}.${quote}`
}

/** The names of the plans, as the texts write them. */
const PLAN_NAMES = {
  free: 'Free', pro: 'Pro', max: 'Max', ultra: 'Ultra',
} as const satisfies Readonly<Record<NonNullable<AccountAllowance['plan']>, string>>

/**
 * @param text - a sentence the account service wrote.
 * @returns the sentence, ending with a period.
 */
function sentence(text: string): string {
  return /[.!?]$/u.test(text) ? text : `${text}.`
}

/**
 * Names in prose: `A`, `A and B`, or `A, B, and C`.
 * @param names - the names.
 * @param word - the word before the last one.
 * @returns the list.
 */
function listed(names: readonly string[], word: 'and' | 'or' = 'and'): string {
  if (names.length <= 2) return names.join(` ${word} `)
  return `${names.slice(0, -1).join(', ')}, ${word} ${names.at(-1) ?? ''}`
}

/**
 * The usage resets the account holds, as the agent reads them: what one does, that it costs nothing, the day the first
 * of them expires, if one does, and that only the user can use one, with where.
 * @param resets - how many the account holds.
 * @param reading - the reading that found the account's usage used up.
 * @param page - the page that uses one, as the texts name it.
 * @returns the sentences.
 */
function resetsHeld(resets: number, reading: Reading, page: string): string {
  const does = reading.refreshesAt === undefined ? 'fills their AI credits back up to 100%' : 'sets this month\'s AI usage back to 100%'
  const [held, first, one] = resets === 1
    ? ['1 usage reset, which', 'It', 'it']
    : [`${String(resets)} usage resets, each of which`, 'The first of them', 'one']
  const expires = reading.resetExpires === undefined ? '' : ` ${first} expires on ${reading.resetExpires}.`
  return `They have ${held} ${does} and costs nothing.${expires} Only they can use ${one}, at the bottom of the WASD Engine app's side panel or `
    + `on ${page}.`
}

/**
 * What the texts say of auto recharge: why it turned off, if it did, or that it reached its limit, if it did, with the
 * day it charges the card again, which is the day the usage refreshes unless the account service names another.
 * @param reading - the reading.
 * @returns the sentences, each after a space, or nothing.
 */
function rechargeReason({ rechargeFailure, rechargeStop, refreshesAt }: Reading): string {
  const failed = rechargeFailure === undefined ? '' : ` Auto recharge is off: ${sentence(rechargeFailure)}`
  if (rechargeStop === undefined) return failed
  const reached = rechargeStop.limit === undefined
    ? 'has charged their card as many times as it may this month'
    : `has reached their limit of ${rechargeStop.limit} a month`
  const again = rechargeStop.again ?? refreshesAt
  return `${failed} Auto recharge ${reached}.${again === undefined ? '' : ` It charges their card again from ${dayOf(again)}.`}`
}

/**
 * @param recharge - the account's auto recharge, as the account service reported it, if it did.
 * @returns what it reached, or undefined while it is off, charges nothing more, or still buys credits by itself.
 */
function rechargeStop(recharge: AccountAutoRecharge | undefined): RechargeStop | undefined {
  if (recharge?.enabled !== true || recharge.capped !== true) return undefined
  const { price, choice } = recharge
  const byLimit = price !== undefined && choice !== undefined && choice.noMoreCharges !== true
    && choice.chargedCents + price.cents > choice.limitCents
  const again = timeOf(choice?.chargesAgainAt)
  return { ...byLimit ? { limit: dollars(choice.limitCents) } : {}, ...again === undefined ? {} : { again } }
}

/**
 * The tools of the providers that spend the account's usage, as the texts name them.
 * @param providers - the providers.
 * @returns the name, such as `WASD Engine's Voices (voices_*) tools`.
 */
function spendingTools(providers: readonly NamedProvider[]): string {
  return providers.length === 0
    ? 'WASD Engine\'s AI tools'
    : `WASD Engine's ${listed(providers.map(provider => `${provider.title} (${provider.id}_*)`))} tools`
}

/**
 * Why every tool call of a Free account is refused, as the agent reads it: its free AI credits, which do not refresh,
 * or its usage for the month, until the day it refreshes, or that another account got the free AI credits of this
 * computer, with how the user gets at what is left of them; with what ends it, a usage reset the account holds among it,
 * why auto recharge turned off, and that it reached its limit, if it did.
 * @param reading - the reading that found the account on Free with its usage used up.
 * @returns the reason.
 */
function refusedReason(reading: ExhaustedReading): string {
  let why = 'The user\'s WASD Engine Free plan has used up its free AI credits, which do not refresh'
  let until = reading.resets === undefined ? 'they upgrade to Pro' : 'they use a usage reset or upgrade to Pro'
  let elsewhere = ''
  if (reading.refreshesAt !== undefined) {
    why = 'The user\'s WASD Engine Free plan has used up its AI usage for this month'
    until += `${reading.resets === undefined ? '' : ','} or the usage refreshes on ${dayOf(reading.refreshesAt)}`
  } else if (reading.creditsTaken === true) {
    why = 'The user\'s WASD Engine account has no AI usage, because another account got this computer\'s free AI credits, which WASD Engine '
      + 'gives once per computer'
    elsewhere = ' If that account is theirs too, they can use what is left of those credits by signing in to the WASD Engine app with it.'
  }
  return `${why}, so WASD Engine refuses every call of its game tools until ${until}.${elsewhere}${rechargeReason(reading)}`
}

/**
 * The request to tell the user what upgrading a Free account to Pro would give their game, naming the providers that
 * spend the account's usage, after why its calls are refused when they cannot know: another account got the free AI
 * credits of this computer.
 * @param reading - the reading that found the account on Free with its usage used up.
 * @param providers - the providers that spend the account's usage.
 * @returns the request.
 */
function proPitch(reading: ExhaustedReading, providers: readonly NamedProvider[]): string {
  const [tell, tools] = reading.creditsTaken === true
    ? ['Tell the user so first, and then,', 'game tools']
    : ['Tell the user,', 'game tools again']
  return `${tell} in a sentence or two, what upgrading to Pro would give the game you are making: WASD Engine's ${tools}, `
    + `and AI usage every month for ${spendingTools(providers)}, ${USAGE_GAIN}`
}

/** The pages that a refused Free account's texts link. */
interface RefusalPages {
  /** The page that upgrades the account to Pro: the offer's, when the account has one. */
  readonly upgrade: string
  /** The plans page, where the user uses a usage reset or upgrades. */
  readonly plans: string
}

/**
 * What the agent of a refused Free account does next: it tells the user of a usage reset the account holds before the
 * upgrade, with the plans page, which has both, and the page of the account's Pro offer, if it has one, which that page
 * does not show; without a reset, it makes the case for Pro and gives the page that upgrades the account. Then it waits.
 * @param pages - the pages to link.
 * @param reading - the reading that found the account on Free with its usage used up.
 * @param providers - the providers that spend the account's usage.
 * @returns the request.
 */
function refusedRequest(pages: RefusalPages, reading: ExhaustedReading, providers: readonly NamedProvider[]): string {
  if (reading.resets === undefined) return `${proPitch(reading, providers)} ${upgradeLink(pages.upgrade, reading.offer)} ${waitFor(reading)}`
  const links = reading.offer === undefined
    ? `where they can do either: ${pages.plans}.`
    : `where they can use a reset: ${pages.plans}. ${upgradeLink(pages.upgrade, reading.offer)}`
  return `${resetsHeld(reading.resets, reading, 'the plans page')} Tell them so first, in a sentence or two, and then that upgrading to Pro gives `
    + `them AI usage every month. Give them this link to the plans page, ${links} ${waitFor(reading)}`
}

/**
 * What the agent waits for before it calls a tool of a refused Free account again.
 * @param reading - the reading that found the account on Free with its usage used up.
 * @returns the request.
 */
function waitFor(reading: ExhaustedReading): string {
  const done = [...reading.resets === undefined ? [] : ['used a reset'], 'upgraded', ...reading.creditsTaken === true ? ['signed in with the other account'] : []]
  return `Call a WASD Engine game tool again only once they say they have ${listed(done, 'or')}.`
}

/**
 * Why the game tools of a refused Free account are off, as the user reads it beside the page.
 * @param reading - the reading that found the account on Free with its usage used up.
 * @returns the sentence.
 */
function toolsOff(reading: ExhaustedReading): string {
  if (reading.refreshesAt !== undefined) return `Your AI usage is used up until ${dayOf(reading.refreshesAt)}, so WASD Engine's game tools are off until then.`
  return reading.creditsTaken === true
    ? 'Another account got this computer\'s free AI credits, which each computer gets once, so WASD Engine\'s game tools are off.'
    : 'Your free AI credits are used up, so WASD Engine\'s game tools are off.'
}

/**
 * The refusal of every tool call of a Free account whose AI usage is used up: with a refresh time, its usage for the
 * month; without one, its free AI credits, which do not refresh, or that another account got those of this computer. The
 * user's client shows the message beside the page,
 * and may show only its first line, so it starts with why and what the page does. While the account holds a usage
 * reset, the page is the plans page and the message names the reset first, with the day it expires, if it does;
 * otherwise the page upgrades the account to Pro, and the message states the terms of the account's Pro offer, if it
 * has one. The agent of a client that cannot show the page reads the pass-on text.
 * @param pages - the pages to link.
 * @param reading - the reading that found the account on Free with its usage used up.
 * @param providers - the providers that spend the account's usage.
 * @returns the refusal.
 */
function usageOffer(pages: RefusalPages, reading: ExhaustedReading, providers: readonly NamedProvider[]): UsageOffer {
  const used = toolsOff(reading)
  const passOn = `${refusedReason(reading)} ${refusedRequest(pages, reading, providers)}`
  if (reading.resets === undefined) {
    const terms = reading.offer === undefined ? '' : ` Pro: ${offerTerms(reading.offer)}`
    return { url: pages.upgrade, message: `${used} Upgrade to Pro to ${reading.creditsTaken === true ? 'use' : 'keep using'} them.${terms}`, passOn }
  }
  const [held, first, one] = reading.resets === 1
    ? ['1 usage reset', 'which', 'it']
    : [`${String(reading.resets)} usage resets`, 'the first of which', 'one']
  const expires = reading.resetExpires === undefined ? '' : `, ${first} expires on ${reading.resetExpires}`
  const does = reading.refreshesAt === undefined ? 'fill your AI credits back up to 100%' : 'set this month\'s AI usage back to 100%'
  return { url: pages.plans, message: `${used} You have ${held}${expires}. Use ${one} to ${does}, or upgrade to Pro.`, passOn }
}

/**
 * Why a paid plan's call of a tool that spends its usage cannot run: its usage for the month and its credits, with the
 * day the usage refreshes, why auto recharge turned off, and that it reached its limit, if it did.
 * @param reading - the reading that found the account's usage used up.
 * @returns the reason.
 */
function paidReason(reading: Reading): string {
  const plan = reading.plan === undefined ? 'plan' : `${PLAN_NAMES[reading.plan]} plan`
  const until = reading.refreshesAt === undefined ? '' : ` until the usage refreshes on ${dayOf(reading.refreshesAt)}`
  return `The AI usage that the user's WASD Engine ${plan} includes this month, and their credits, are used up, so WASD Engine's tools that `
    + `spend AI usage cannot run${until}.${rechargeReason(reading)}`
}

/** One way in which a paid plan whose usage is used up gets more on the account page, as the texts say it. */
interface PaidWay {
  /** What the user does there, with its price, if it has one, such as `upgrade to Max for $40 a month`. */
  readonly does: string
  /** What the user says once they did it, such as `upgraded`. */
  readonly done: string
  /** Whether {@link does} names a price. */
  readonly priced?: true
}

/**
 * What the account page gives a paid plan whose usage is used up: a usage reset, while the account holds one, which
 * costs nothing; a higher limit, once auto recharge, which is on, reached the user's own; more AI usage, bought once;
 * and a bigger plan, below the top one.
 * @param reading - the reading that found the account's usage used up.
 * @returns the ways, in that order; none for an account that the service sells nothing and that holds no reset.
 */
function paidWays({ resets, rechargeStop: stop, buyCredits, nextPlan }: Reading): readonly PaidWay[] {
  return [
    ...resets === undefined ? [] : [{ does: 'use a reset', done: 'used a reset' }],
    ...stop?.limit === undefined ? [] : [{ does: 'raise the limit of auto recharge', done: 'raised the limit' }],
    ...buyCredits === undefined
      ? [] : [{ does: `buy more AI usage once for ${dollars(buyCredits.cents)}`, done: 'bought more', priced: true as const }],
    ...nextPlan === undefined ? [] : [{
      does: `upgrade to ${PLAN_NAMES[nextPlan.plan]} for ${dollars(nextPlan.monthlyCents)} a month`, done: 'upgraded', priced: true as const,
    }],
  ]
}

/**
 * What the AI usage that an account can buy once makes, as the texts say it.
 * @param offer - the purchase.
 * @returns the words, such as `about 160 images or 45 minutes of music`, without what it would make none of.
 */
function makes({ images, musicMinutes }: AccountCreditsOffer): string {
  const count = (amount: number, one: string, more: string): readonly string[] => {
    if (amount === 0) return []
    return [`${amount.toLocaleString('en-US')} ${amount === 1 ? one : more}`]
  }
  return listed([...count(images, 'image', 'images'), ...count(musicMinutes, 'minute of music', 'minutes of music')], 'or')
}

/**
 * The request to name the prices of what the account page sells, with what the AI usage bought once makes, and that the
 * app sells it too.
 * @param ways - what the account page gives the plan.
 * @param reading - the reading that found the account's usage used up.
 * @returns the sentence, after a space, or nothing without a price.
 */
function namePrices(ways: readonly PaidWay[], { buyCredits, buysInApp }: Reading): string {
  const priced = ways.filter(way => way.priced === true).length
  if (priced === 0) return ''
  const name = ` Name the ${priced === 1 ? 'price' : 'prices'}`
  const made = buyCredits === undefined ? '' : makes(buyCredits)
  if (buyCredits === undefined || made === '') return `${name}.`
  const inApp = buysInApp === true ? ', and that the button at the bottom of the WASD Engine app\'s side panel buys that too' : ''
  return `${name}, and say that ${dollars(buyCredits.cents)} is enough for about ${made}${inApp}.`
}

/**
 * What the agent reads in place of a paid plan's failure: why, the usage resets the account holds, if any, which cost
 * nothing, the request to tell the user what more AI usage would add to their game, and the account page with what it
 * gives the plan and what that costs.
 * @param url - the account page.
 * @param ways - what the account page gives the plan, at least one.
 * @param reading - the reading that found the account's usage used up.
 * @param providers - the providers that spend the account's usage.
 * @returns the text.
 */
function paidUsedUp(url: string, ways: readonly PaidWay[], reading: Reading, providers: readonly NamedProvider[]): string {
  const tell = reading.resets === undefined
    ? 'Tell the user,'
    : `${resetsHeld(reading.resets, reading, 'their account page')} Tell them so first, and then,`
  const [does, done] = [listed(ways.map(way => way.does), 'or'), listed(ways.map(way => way.done), 'or')]
  return `${paidReason(reading)} ${tell} in a sentence or two, what more AI usage would add to the game you are making: it runs `
    + `${spendingTools(providers)}, ${USAGE_GAIN} Give them this link to their account page, where they can ${does}: ${url}.`
    + `${namePrices(ways, reading)} Then go on with work that does not need this tool, and call it again once they say they have ${done}.`
}

/**
 * What the agent reads in place of the failure of a paid plan that the account service sells nothing, which can get no
 * more usage until the usage refreshes: why, and to go on with other work until then.
 * @param reading - the reading that found the account's usage used up.
 * @returns the text.
 */
function paidWait(reading: Reading): string {
  return `${paidReason(reading)} Tell the user why, in a sentence or two. Then go on with work that does not need this tool, and call it again `
    + 'only once the usage refreshes.'
}

/**
 * What a retried call tells the agent after the user answered the page of a refused Free account: why its calls are
 * refused, and what to do next. Once the user opened the page, the agent waits for what they do there; otherwise it tells
 * the user how to get the tools back, as the agent of a client that cannot show the page does.
 * @param answer - how the user answered.
 * @param reading - the reading that found the account on Free with its usage used up.
 * @param pages - the pages to link.
 * @param providers - the providers that spend the account's usage.
 * @returns the text of the call's error result.
 */
function answerText(answer: UsageAnswer, reading: ExhaustedReading, pages: RefusalPages, providers: readonly NamedProvider[]): string {
  const reason = refusedReason(reading)
  switch (answer) {
    case 'accept': {
      const page = reading.resets === undefined
        ? 'the page that upgrades the account to Pro'
        : 'the plans page, where they can use a reset or upgrade to Pro'
      return `${reason} The user opened ${page}. ${waitFor(reading)}`
    }
    case 'decline':
    case undefined:
      return `${reason} The user did not ${reading.resets === undefined ? 'upgrade' : 'use a reset or upgrade'} on the page. `
        + refusedRequest(pages, reading, providers)
    default:
      return assertNever(answer)
  }
}

/** A provider as the texts name it. */
export interface NamedProvider {
  readonly id: string
  readonly title: string
}

/**
 * Settle `work`, or fail once `ms` milliseconds passed.
 * @param work - the work.
 * @param ms - the time limit.
 * @returns what the work returned.
 * @throws Error when the time limit passed first, or what the work threw.
 */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { reject(new Error(`no answer within ${String(ms)} ms`)) }, ms)
  })
  try {
    return await Promise.race([work, limit])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * @param reading - a reading of the account, if there is one.
 * @returns whether it found the account on Free with its usage used up.
 */
function isExhausted(reading: Reading | undefined): reading is ExhaustedReading {
  return reading?.exhausted === true
}

/**
 * A WASD Engine account whose AI usage is used up, for the server's connected agents: the refusal of every tool call
 * of a Free account, and what a paid plan's failed call becomes.
 */
export class FreePlan {
  private reading: Reading | undefined
  /** The running read of the account, with how many calls of a tool that spends the usage had ended when it was asked for. */
  private reads: { readonly reading: Promise<Reading | undefined>; readonly spends: number } | undefined
  /** How many calls of a tool that spends the account's usage ended. */
  private spends = 0
  /** When the account was last read while signed in, whether or not the account service answered. */
  private readAt = Number.NEGATIVE_INFINITY
  /** Whether a call of a tool that spends the account's usage ran since the account was last read. */
  private spentSinceRead = false

  /**
   * @param ctx - context with the optional account service; without it, no call is refused.
   * @param spending - the providers that spend the account's usage, which the texts name.
   * @param now - the clock, in milliseconds since the epoch.
   */
  constructor(
    private readonly ctx: Context,
    private readonly spending: () => readonly NamedProvider[],
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * The refusal of a tool call now: while the signed-in account is on Free with its AI usage used up and auto recharge
   * off or at its limit, every call is refused with the page that upgrades the account to Pro, on its Pro offer's terms
   * when the account service makes it one, or, while the account holds a usage reset, with the plans page, where the user
   * uses it or upgrades. The account is read again first when no reading was taken within a minute,
   * when the last reading found the account refused, and after a call of a tool that spends the usage. It never fails:
   * an account service that does not answer leaves the last reading, and without one the call runs.
   * @returns the refusal, or undefined to run the call.
   */
  async refusal(): Promise<UsageOffer | undefined> {
    const reading = this.current() ? this.reading : await this.read()
    return isExhausted(reading) ? await this.offer(reading) : undefined
  }

  /** Record that a call of a tool that spends the account's usage ended, which may have used the usage up. */
  spent(): void {
    this.spentSinceRead = true
    this.spends++
  }

  /**
   * What a failed call of a tool that spends the account's usage becomes: only a failure that says the usage limit was
   * reached, and only while the account service reports the account's usage used up, in a reading that started after
   * the call ended ({@link spent}). A Free account gets the refusal that every later call gets too; a paid plan gets the
   * text that says why and links the account page, or, when the account service sells it nothing and it holds no usage
   * reset, the text that asks the agent to go on with other work until the usage refreshes.
   * @param failure - the failed call's text.
   * @returns the reply, or undefined to keep the failure as it is, as when the account or its page cannot be read.
   */
  async reply(failure: string): Promise<UsageReply | undefined> {
    if (!USED_UP.test(failure)) return undefined
    const reading = await this.read()
    if (reading?.usedUp !== true) return undefined
    if (isExhausted(reading)) {
      const offer = await this.offer(reading)
      return offer === undefined ? undefined : { kind: 'offer', offer }
    }
    const ways = paidWays(reading)
    if (ways.length === 0) return { kind: 'paid', text: paidWait(reading) }
    const url = await this.pageUrl(ACCOUNT_PATH)
    return url === undefined ? undefined : { kind: 'paid', text: paidUsedUp(url, ways, reading, this.spending()) }
  }

  /**
   * What a retried call tells the agent after the user answered the page of a refused Free account. The question carries
   * no state, so the text comes from a reading of the account taken for the retry; when the account is no longer
   * refused, as after a usage reset or an upgrade, the agent is told to call the tool again.
   * @param answer - how the user answered.
   * @returns the text of the call's error result.
   */
  async answer(answer: UsageAnswer): Promise<string> {
    const reading = await this.read()
    if (!isExhausted(reading)) return TOOLS_BACK
    const pages = await this.pages(reading)
    return pages === undefined ? TOOLS_BACK : answerText(answer, reading, pages, this.spending())
  }

  /**
   * Whether the last reading still decides a call: one was attempted within a minute, no call of a tool that spends the
   * usage ran since, and it did not find the account refused, which is read again at every call.
   * @returns true while no new reading is needed.
   */
  private current(): boolean {
    return !this.spentSinceRead && this.now() - this.readAt < READ_EVERY_MS && !isExhausted(this.reading)
  }

  /**
   * The refusal of a Free account whose usage is used up.
   * @param reading - the reading that found it so.
   * @returns the refusal, or undefined when its page cannot be found.
   */
  private async offer(reading: ExhaustedReading): Promise<UsageOffer | undefined> {
    const pages = await this.pages(reading)
    return pages === undefined ? undefined : usageOffer(pages, reading, this.spending())
  }

  /**
   * The pages of a refused Free account: the page that upgrades the account to Pro, its Pro offer's, which the account
   * service checked is on its own origin, or else the page that buys Pro at its price; and the plans page, on that origin.
   * @param reading - the reading of the account.
   * @returns their URLs, or undefined without an offer and without an account service or a readable page origin.
   */
  private async pages(reading: Reading): Promise<RefusalPages | undefined> {
    const upgrade = reading.offer?.url ?? await this.pageUrl(UPGRADE_PATH)
    return upgrade === undefined ? undefined : { upgrade, plans: new URL(PLANS_PATH, upgrade).href }
  }

  /**
   * A page of the account service, on the origin of its pages.
   * @param path - the page's path and query.
   * @returns its URL, or undefined without an account service or a readable page origin.
   */
  private async pageUrl(path: string): Promise<string | undefined> {
    const account = this.ctx.get('deepseekAccount')
    if (account === undefined) return undefined
    try {
      return new URL(path, (await account.getState()).links.topUpUrl).href
    } catch (error) {
      this.ctx.logger.warn(`game-mcp: the account service's page ${path} could not be found: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /**
   * Read the account now, one reading at a time. The reading that runs answers too, unless a call of a tool that spends
   * the usage ended since it was asked for, whose spending its answer may miss: then the account is read again once it
   * ends.
   * @returns the reading, the last one when the account service cannot answer, or undefined without either.
   */
  private read(): Promise<Reading | undefined> {
    const running = this.reads
    if (running !== undefined && running.spends === this.spends) return running.reading
    const next = (): Promise<Reading | undefined> => this.readAccount()
    const reading: Promise<Reading | undefined> = (running === undefined ? next() : running.reading.then(next, next)).finally(() => {
      if (this.reads?.reading === reading) this.reads = undefined
    })
    this.reads = { reading, spends: this.spends }
    return reading
  }

  private async readAccount(): Promise<Reading | undefined> {
    const account = this.ctx.get('deepseekAccount')
    if (account === undefined) return undefined
    // A call that spends the usage and ends during the read may have used it up after the service answered.
    this.spentSinceRead = false
    try {
      const balance = await within(account.getBalance(SERVER_CLIENT), READ_TIMEOUT_MS)
      // Signed out, or the sign-in changed during the read: no reading holds, and the next call reads the account.
      if (balance === null) {
        this.reading = undefined
        this.readAt = Number.NEGATIVE_INFINITY
        return undefined
      }
      this.readAt = this.now()
      // A balance the service could not read: the last reading stands.
      if (balance.status !== 'ready') return this.reading
      const allowance = balance.allowance
      const refreshesAt = timeOf(allowance?.refreshesAt)
      const usedUp = allowance?.usedUp === true && allowance.unlimited !== true
      const recharge = allowance?.autoRecharge
      const recharges = recharge?.enabled === true && recharge.capped !== true
      // A Free account has no switch, so the service names why auto recharge turned off beside it.
      const rechargeFailure = recharge?.failure ?? allowance?.rechargeFailure
      const stop = rechargeStop(recharge)
      const resets = allowance?.usageResets
      this.reading = {
        ...allowance?.plan === undefined ? {} : { plan: allowance.plan },
        usedUp,
        // With auto recharge on and below its limit, the account's next request that spends usage charges a recharge,
        // which a refused call would never make.
        exhausted: usedUp && allowance.plan === 'free' && !recharges,
        ...refreshesAt === undefined ? {} : { refreshesAt },
        ...allowance?.freeCreditRefused === true ? { creditsTaken: true as const } : {},
        ...rechargeFailure === undefined ? {} : { rechargeFailure },
        ...stop === undefined ? {} : { rechargeStop: stop },
        ...allowance?.buyCredits === undefined ? {} : { buyCredits: allowance.buyCredits },
        ...allowance?.buyCredits === undefined || resets?.usable === true || recharges ? {} : { buysInApp: true as const },
        ...allowance?.nextPlan === undefined ? {} : { nextPlan: allowance.nextPlan },
        ...resets?.usable === true ? { resets: resets.held } : {},
        ...resets?.usable === true && resets.expiresOn !== undefined ? { resetExpires: expiryDay(resets.expiresOn, this.readAt) } : {},
        ...allowance?.proOffer === undefined ? {} : { offer: allowance.proOffer },
      }
      return this.reading
    } catch (error) {
      this.readAt = this.now()
      this.ctx.logger.warn(`game-mcp: the account's usage could not be read: ${error instanceof Error ? error.message : String(error)}`)
      return this.reading
    }
  }
}
