/**
 * What an agent connected through WASD Engine's MCP server reads when a tool could not run because the AI usage of the
 * signed-in WASD Engine account is used up. The server runs every call of the account, whatever its plan and however
 * little usage it has left: the account service refuses the calls that spend the usage, which only the tools of some
 * providers and a few single tools make (`GameMcpProvider.spendsUsage`, `GameMcpTool.spendsUsage`), and every other tool
 * works without any. Such a refusal becomes {@link usageLimitText}, which says why the usage is used up and when it
 * refreshes, that the other tools keep working, and how the user gets more: first a usage reset that the account holds,
 * which costs nothing, then what costs money, with its price and a link to the page that sells it, which for a Free
 * account opens the checkout of Pro. The text states facts and asks the agent for nothing, since a careful agent
 * distrusts a tool result that tells it what to say.
 * @module @deepseek-ai/dsh-game-mcp/src/usage-limit
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type {
  AccountAllowance, AccountAutoRecharge, AccountClientMetadata, AccountCreditsOffer, AccountProOffer, AccountUsageResets,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { deadline } from '@deepseek-ai/dsh-timeout'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { GameMcpProvider } from './provider.ts'

/** Path of the account service's page that opens the checkout of Pro, for a Free account without a Pro offer. */
export const UPGRADE_PATH = '/upgrade?plan=pro'

/** Path of the account service's plans page, where a Free account uses a usage reset. */
export const PLANS_PATH = '/upgrade'

/** Path of the account service's account page, where a paid plan uses a usage reset, buys more AI usage, or upgrades. */
export const ACCOUNT_PATH = '/account'

/** Longest wait for the account service, so a slow one holds a failed call up for no longer. */
const READ_TIMEOUT_MS = 5_000

/** Code of a wait that took longer. */
const READ_TIMEOUT_CODE = 'ACCOUNT_READ_TIMEOUT'

/**
 * The server's identity in its reads of the account service, which follow no window's language or time zone. The number
 * tells the account service that this server refuses no tool by what it reads; `game-mcp` named the versions that did.
 */
const SERVER_CLIENT: AccountClientMetadata = { version: 'game-mcp-2', locale: 'en', timezoneOffsetSeconds: 0 }

/** The names of the plans, as the texts write them. */
const PLAN_NAMES = {
  free: 'Free', pro: 'Pro', max: 'Max', ultra: 'Ultra',
} as const satisfies Readonly<Record<NonNullable<AccountAllowance['plan']>, string>>

/** Tools that spend the usage, as the text names them. */
export interface SpendingTools {
  /** Title of their provider. */
  readonly title: string
  /** Their names: `image_*` for all tools of a provider, or the name of one. */
  readonly names: string
}

/**
 * The tools of a provider that spend the usage.
 * @param provider - the provider.
 * @returns all of them together, or each one that is marked, for a provider whose other tools cost nothing.
 */
export function spendingTools(provider: GameMcpProvider): SpendingTools[] {
  const { id, title, spendsUsage } = provider
  if (spendsUsage === true) return [{ title, names: `${id}_*` }]
  return provider.tools().filter(tool => tool.spendsUsage === true).map(tool => ({ title, names: tool.name }))
}

/**
 * The day of a time, as the text names it: `December 1`, in UTC, as the account service counts its months.
 * @param time - milliseconds since the epoch.
 * @returns the day.
 */
function dayOf(time: number): string {
  return new Date(time).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
}

/**
 * The day of a timestamp, as {@link dayOf} names it.
 * @param timestamp - an ISO 8601 timestamp, if the account service sent one.
 * @returns the day, or undefined without a timestamp that can be read.
 */
function dayOfTimestamp(timestamp: string | undefined): string | undefined {
  const time = timestamp === undefined ? Number.NaN : Date.parse(timestamp)
  return Number.isFinite(time) ? dayOf(time) : undefined
}

const DAY_MS = 86_400_000

/** A last day more than this many days ahead is named with its year; a nearer month and day name only one day. */
const FAR_OFF_DAYS = 300

/**
 * The last day of a usage reset, as the text names it: `January 31`, with its year when the day is far off.
 * @param day - the day, `YYYY-MM-DD`.
 * @returns the day.
 */
function expiryDay(day: string): string {
  const time = Date.parse(`${day}T00:00:00Z`)
  return time - Date.now() > FAR_OFF_DAYS * DAY_MS ? `${dayOf(time)}, ${day.slice(0, 4)}` : dayOf(time)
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
 * Whether the account's plan includes AI usage every month, besides its credits: every plan but Free does, and Free does
 * while the account service names the day that usage refreshes.
 * @param allowance - the account's usage.
 * @returns true when it does.
 */
function isMonthly({ plan, refreshesAt }: AccountAllowance): boolean {
  return plan !== 'free' || dayOfTimestamp(refreshesAt) !== undefined
}

/**
 * Whether auto recharge, which is on, charges the card no more this month because of the limit the user chose, which the
 * user can raise, and not because it charged the card as often as the account service ever does.
 * @param recharge - the account's auto recharge.
 * @returns the limit, as the text names it, or undefined when another reason or none stopped it.
 */
function limitReached({ enabled, capped, price, choice }: AccountAutoRecharge): string | undefined {
  if (!enabled || capped !== true || price === undefined || choice === undefined || choice.noMoreCharges === true) return undefined
  return choice.chargedCents + price.cents > choice.limitCents ? dollars(choice.limitCents) : undefined
}

/**
 * Why auto recharge added no usage: that it turned off by itself, with the reason, or that it charges the card no more
 * this month, with the day it does again, which is the day the usage refreshes unless the account service names another.
 * @param allowance - the account's usage.
 * @returns the sentences, each after a space, or nothing.
 */
function rechargeReason({ autoRecharge: recharge, rechargeFailure, refreshesAt }: AccountAllowance): string {
  // A Free account has no switch, so the service names why auto recharge turned off beside it.
  const failure = recharge?.failure ?? rechargeFailure
  const failed = failure === undefined ? '' : ` Auto recharge is off: ${sentence(failure)}`
  if (recharge?.enabled !== true || recharge.capped !== true) return failed
  const limit = limitReached(recharge)
  const reached = limit === undefined ? 'has charged the card as many times as it may this month' : `has reached the user's limit of ${limit} a month`
  const again = dayOfTimestamp(recharge.choice?.chargesAgainAt) ?? dayOfTimestamp(refreshesAt)
  return `${failed} Auto recharge ${reached}.${again === undefined ? '' : ` It charges the card again from ${again}.`}`
}

/**
 * When the usage that the plan includes comes back: the day it refreshes, unless the plan ends that day.
 * @param allowance - the account's usage.
 * @returns the sentence, after a space, or nothing when the account service names no day.
 */
function renewal({ planEndsAt, refreshesAt }: AccountAllowance): string {
  const ends = dayOfTimestamp(planEndsAt)
  if (ends !== undefined) return ` The plan ends on ${ends} and does not renew.`
  const refreshes = dayOfTimestamp(refreshesAt)
  return refreshes === undefined ? '' : ` The usage refreshes on ${refreshes}.`
}

/**
 * Why the tool could not run: the account is out of the AI credits of the Free plan, never got the free ones, which
 * another account got on this computer, or used up its plan's usage for the month and its credits, with the day that
 * usage refreshes or the plan ends.
 * @param allowance - the account's usage.
 * @returns the sentences.
 */
function reason(allowance: AccountAllowance): string {
  if (allowance.freeCreditRefused === true) {
    return 'This WASD Engine account has no AI credits, which this tool needs. WASD Engine gives free AI credits once per computer, and another '
      + 'account already got this computer\'s. If that account is also the user\'s, signing in to the WASD Engine app with it gives access to '
      + 'what is left of them.'
  }
  if (!isMonthly(allowance)) {
    return 'This WASD Engine account is out of AI credits, which this tool needs. The credits do not refresh, because the Free plan includes no '
      + 'monthly AI usage.'
  }
  const plan = allowance.plan === undefined ? 'plan' : `${PLAN_NAMES[allowance.plan]} plan`
  return `This WASD Engine account is out of AI usage, which this tool needs. The AI usage that its ${plan} includes this month and its credits are `
    + `used up.${renewal(allowance)}`
}

/**
 * Which tools the used-up usage stops, and that every other one works.
 * @param spending - the tools that spend the usage.
 * @returns the sentences.
 */
function affected(spending: readonly SpendingTools[]): string {
  const plugins = listed(spending.map(({ title, names }) => `${title} (${names})`))
  return `This affects only WASD Engine's AI tools${plugins === '' ? '' : `, which come from ${plugins}`}. All other WASD Engine tools keep working.`
}

/**
 * The usage resets the account holds: what one does, that it costs nothing, the day the first of them expires, if one
 * does, and that only the user can use one, with where.
 * @param resets - the resets.
 * @param monthly - whether the plan includes AI usage every month ({@link isMonthly}).
 * @param page - the page that uses one.
 * @returns the sentences.
 */
function resetsHeld({ held, expiresOn }: AccountUsageResets, monthly: boolean, page: string): string {
  const does = monthly ? 'sets this month\'s AI usage back to 100%' : 'fills its AI credits back up to 100%'
  const [resets, first, one] = held === 1
    ? ['1 usage reset, which', 'It', 'it']
    : [`${String(held)} usage resets, each of which`, 'The first of them', 'one']
  const expires = expiresOn === undefined ? '' : ` ${first} expires on ${expiryDay(expiresOn)}.`
  return `The account has ${resets} ${does} and costs nothing.${expires} Only the user can use ${one}, at the bottom of the WASD Engine app's side `
    + `panel or on this page: ${page}`
}

/**
 * How a Free account gets its AI tools back: Pro, with its price, on the terms of the account's Pro offer when it has
 * one, and the link that opens its checkout.
 * @param allowance - the account's usage.
 * @param origin - the account service's origin.
 * @returns the sentences.
 */
function upgrade({ proOffer, nextPlan }: AccountAllowance, origin: string): string {
  const monthly = nextPlan?.plan === 'pro' ? `${dollars(nextPlan.monthlyCents)} a month.` : undefined
  const price = proOffer === undefined ? monthly : offerTerms(proOffer)
  return `Upgrading to Pro turns the AI tools back on and includes AI usage every month.${price === undefined ? '' : ` Price: ${price}`}\n`
    + `Upgrade to Pro: ${proOffer?.url ?? new URL(UPGRADE_PATH, origin).href}`
}

/**
 * What the AI usage that an account can buy once makes, as the text says it.
 * @param offer - the purchase.
 * @returns the words, such as ` (about 160 images or 45 minutes of music)`, without what it would make none of.
 */
function makes({ images, musicMinutes }: AccountCreditsOffer): string {
  const count = (amount: number, one: string, more: string): readonly string[] => {
    if (amount === 0) return []
    return [`${amount.toLocaleString('en-US')} ${amount === 1 ? one : more}`]
  }
  const made = listed([...count(images, 'image', 'images'), ...count(musicMinutes, 'minute of music', 'minutes of music')], 'or')
  return made === '' ? '' : ` (about ${made})`
}

/**
 * How a paid plan gets more AI usage before its own refreshes: a higher limit, once auto recharge, which is on, reached
 * the user's own; more usage, bought once; and a bigger plan, below the top one; each with its price, and the page that
 * has them all.
 * @param allowance - the account's usage.
 * @param page - the account page.
 * @returns the sentences, or undefined for an account that the service sells nothing.
 */
function moreUsage({ autoRecharge: recharge, buyCredits, nextPlan }: AccountAllowance, page: string): string | undefined {
  const ways = [
    ...recharge === undefined || limitReached(recharge) === undefined ? [] : ['raise the limit of auto recharge'],
    ...buyCredits === undefined ? [] : [`buy more AI usage once for ${dollars(buyCredits.cents)}${makes(buyCredits)}`],
    ...nextPlan === undefined ? [] : [`upgrade to ${PLAN_NAMES[nextPlan.plan]} for ${dollars(nextPlan.monthlyCents)} a month`],
  ]
  return ways.length === 0 ? undefined : `On the account page, the user can ${listed(ways, 'or')}.\nAccount page: ${page}`
}

/**
 * What an account whose AI usage is used up can do about it, after why its tools could not run.
 * @param allowance - the account's usage.
 * @param origin - the account service's origin.
 * @param spending - the tools that spend the usage.
 * @returns the text.
 */
function usedUpText(allowance: AccountAllowance, origin: string, spending: readonly SpendingTools[]): string {
  const free = allowance.plan === 'free'
  const resetPage = new URL(free ? PLANS_PATH : ACCOUNT_PATH, origin).href
  const resets = allowance.usageResets
  return [
    `${reason(allowance)}${rechargeReason(allowance)}`,
    affected(spending),
    resets?.usable === true ? resetsHeld(resets, isMonthly(allowance), resetPage) : undefined,
    free ? upgrade(allowance, origin) : moreUsage(allowance, new URL(ACCOUNT_PATH, origin).href),
  ].filter(paragraph => paragraph !== undefined).join('\n\n')
}

/**
 * Whether the failure of a tool that spends the account's AI usage, or a line of it, says that the account service refused
 * the call because that usage is used up.
 * @param failure - the text.
 * @returns true when it does.
 */
export function saysUsageLimit(failure: string): boolean {
  return /usage limit reached/iu.test(failure)
}

/**
 * What an agent reads in place of a line that {@link saysUsageLimit}, from the account as it is now. It never fails.
 * @param ctx - context with the optional account service.
 * @param spending - the tools that spend the account's AI usage, which the text names.
 * @returns the text, or undefined to keep the tool's own failure: without an account service that answers in time, once no
 *   one is signed in, once the account has AI usage again, as after an upgrade, and while a payment for its plan is
 *   overdue, when the service reports the usage as not used up, since its own refusal names that payment.
 */
export async function usageLimitText(ctx: Context, spending: readonly SpendingTools[]): Promise<string | undefined> {
  const account = ctx.get('deepseekAccount')
  if (account === undefined) return undefined
  const unread = (why: string): void => { ctx.logger.warn(`game-mcp: the account's usage could not be read: ${why}`) }
  using limit = deadline(undefined, READ_TIMEOUT_MS, READ_TIMEOUT_CODE)
  const late = new Promise<undefined>((resolve) => {
    limit.signal.addEventListener('abort', () => { resolve(undefined) }, { once: true })
  })
  try {
    const read = await Promise.race([Promise.all([account.getBalance(SERVER_CLIENT), account.getState()]), late])
    if (read === undefined) {
      unread(`no answer within ${String(READ_TIMEOUT_MS)} ms`)
      return undefined
    }
    const [balance, state] = read
    const allowance = balance?.status === 'ready' ? balance.allowance : undefined
    if (allowance?.usedUp !== true || allowance.unlimited === true) return undefined
    return usedUpText(allowance, new URL(state.links.topUpUrl).origin, spending)
  } catch (error) {
    unread(error instanceof Error ? error.message : String(error))
    return undefined
  }
}
