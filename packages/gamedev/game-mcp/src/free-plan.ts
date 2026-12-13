/**
 * WASD Engine accounts whose AI usage is used up, as agents connected through WASD Engine's MCP server meet them. A
 * call of a tool that spends the account's AI usage (`GameMcpProvider.spendsUsage`) that fails because the usage limit
 * was reached reads the account ({@link FreePlan.reply}), and the agent reads why the tool cannot run, a Free account's
 * free AI credits or its usage for the month, or a paid plan's usage for the month and its credits, with the day the
 * usage refreshes and why auto recharge turned off, if it did; it is asked to tell the user in a sentence or two what
 * more usage would add to the game it is making, naming those providers, and to give the user the account service's
 * page that gets it. For a Free account the failure becomes a choice for the user: upgrade to Pro on the page that buys
 * it, or stay on Free, where WASD Engine keeps working but the quality of generated audio, video, 3D models,
 * animations, and graphics decreases. When the account service offers the Free account Pro, as its A/B test does, the
 * page is the offer's, the choice states the offer's terms, and the agent is asked to quote them word for word with the
 * link. A user who stays on Free is offered none of those providers until the usage
 * refreshes, or for a day when the account service names no refresh time, as for a Free account's credits, which do
 * not refresh, or until the account service reports usage left again, as after an upgrade. The choice is kept in a file
 * of the server's data folder, so it outlives a restart. A paid plan's failure becomes the text alone, with the plans
 * page, which upgrades the plan or turns on auto recharge, and the providers stay. MCP sends the server instructions
 * once per connection, so an agent that received them before such a change gets a note with its next tool result that
 * names the providers turned off, or on again ({@link ProviderNotes}).
 * @module @deepseek-ai/dsh-game-mcp/src/free-plan
 */
import { readFile, rm } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type { AccountAllowance, AccountClientMetadata, AccountProOffer } from '@deepseek-ai/dsh-deepseek-account/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'

/** Name of the file in the server's data folder that keeps the choice to stay on Free. */
export const FREE_PLAN_FILE = 'free-plan.json'

/** Path of the account service's page that buys Pro as soon as it loads, for a Free account the service offers no Pro offer. */
export const UPGRADE_PATH = '/upgrade?plan=pro'

/** Path of the account service's plans page, where a paid plan upgrades or turns on auto recharge. */
export const PLANS_PATH = '/upgrade'

/** What the failure of a tool that spends the account's usage says when the account service refused it for that usage. */
const USED_UP = /usage limit reached/iu

/** How old the reading of the account may be before a request, while the user stays on Free, reads it again. */
const READ_EVERY_MS = 60_000

/** Longest wait for one reading of the account, so a slow account service holds no request up for long. */
const READ_TIMEOUT_MS = 5_000

/**
 * How long a choice to stay on Free lasts when the account service names no time the usage refreshes, as for a Free
 * account's credits, which do not refresh.
 */
const CHOICE_FALLBACK_MS = 24 * 60 * 60 * 1000

/** The server's identity in its reads of the account service, which follow no window's language or time zone. */
const SERVER_CLIENT: AccountClientMetadata = { version: 'game-mcp', locale: 'en', timezoneOffsetSeconds: 0 }

/** The stored choice: the user stays on Free until `until`. */
const storedChoice = z.object({ version: z.literal(1), until: z.iso.datetime({ offset: true }) })

/** What the user reads beside the page that upgrades a Free account, after why its usage is used up. */
const FREE_CHOICE = 'Upgrade to Pro for full-quality audio and art, or decline to stay on Free.'

/** What a retried call tells the agent when the account has AI usage again by the time the user answered. */
const USAGE_BACK = 'The user\'s WASD Engine account has AI usage again. Call the tool again.'

/** What the tools that spend the account's usage give a game, and what it gets without them. */
const USAGE_GAIN = 'which give a game full-quality voices, sound effects, music, and art; without them, its audio and art come from procedural '
  + 'tools and sound and look simpler. Name the parts of this game that would gain from them.'

/** What staying on Free means, as the user reads it beside the page. */
const FREE_WARNING = 'On Free you can keep using WASD Engine, but the quality of generated audio, video, 3D models, animations, and graphics '
  + 'will decrease.'

/** The choice put to the user in place of a failed call of a Free account. */
export interface UsageOffer {
  /** The page that upgrades the account to Pro. */
  readonly url: string
  /** What the user reads beside the page, as their agent's client shows it: decline to stay on Free. */
  readonly message: string
  /** What the agent reads, and passes on to the user with the page, when its client cannot show the page. */
  readonly passOn: string
}

/** What a failed call of a tool that spends the account's AI usage becomes once the account reads as used up. */
export type UsageReply =
  /** A Free account: the choice between upgrading to Pro and staying on Free. */
  | { readonly kind: 'offer'; readonly offer: UsageOffer }
  /** A paid plan: the text the agent reads in place of the failure. */
  | { readonly kind: 'paid'; readonly text: string }

/** How the user answered the page that upgrades the account: opened it, declined it, or dismissed it (undefined). */
export type UsageAnswer = 'accept' | 'decline' | undefined

/** One reading of the account. */
interface Reading {
  /** When it was taken, in milliseconds since the epoch. */
  readonly at: number
  /** The account's plan, as the account service names it; absent when it names none. */
  readonly plan?: AccountAllowance['plan']
  /** Whether the account's AI usage is used up. */
  readonly usedUp: boolean
  /** Whether the account is on Free and its AI usage is used up. */
  readonly exhausted: boolean
  /**
   * When the usage refreshes, in milliseconds since the epoch; absent when the account service named no time, as for a
   * Free account's credits, which do not refresh.
   */
  readonly refreshesAt?: number
  /** Why the last auto recharge charge failed, which turned auto recharge off; absent otherwise. */
  readonly rechargeFailure?: string
  /**
   * The account service's offer of Pro to the account, which it makes only to a Free account that never had a plan;
   * absent otherwise. Its link is the service's plans page on the service's origin, which opens the offer's checkout.
   */
  readonly offer?: AccountProOffer
}

/**
 * The day the usage refreshes, as the offer names it: `December 1`, in UTC, as the account service counts its months.
 * @param time - milliseconds since the epoch.
 * @returns the day.
 */
function dayOf(time: number): string {
  return new Date(time).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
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
 * The terms of a Pro offer, in the words of the app's own Pro button: what the first days or month cost, Pro's monthly
 * price after them, and that it can be cancelled.
 * @param offer - the account's Pro offer.
 * @returns the terms, such as `Free for 14 days, then $10 a month. Cancel anytime.`
 */
export function offerTerms(offer: AccountProOffer): string {
  const then = `then ${dollars(offer.monthlyCents)} a month. Cancel anytime.`
  switch (offer.kind) {
    case 'free-days': return `Free for ${new Intl.NumberFormat('en-US').format(offer.freeDays)} days, ${then}`
    case 'first-month-price': return `${dollars(offer.firstMonthCents)} for your first month, ${then}`
    case 'first-month-percent-off': return `${String(offer.percentOff)}% off your first month, ${then}`
    case 'full-price': return `${dollars(offer.monthlyCents)} a month. Cancel anytime.`
    default: return assertNever(offer)
  }
}

/**
 * The request to quote the terms of the account's Pro offer with the link that opens it.
 * @param offer - the account's Pro offer, if it has one.
 * @returns the sentence, after a space, or nothing without an offer.
 */
function offerQuote(offer: AccountProOffer | undefined): string {
  return offer === undefined ? '' : ` Quote the terms of their Pro offer with the link, word for word: "${offerTerms(offer)}"`
}

/**
 * The name of a plan, as the texts write it.
 * @param plan - the plan, as the account service names it.
 * @returns the name, or undefined for a plan this server does not name, which the texts take for the top plan.
 */
function planName(plan: AccountAllowance['plan']): string | undefined {
  switch (plan) {
    case 'free': return 'Free'
    case 'pro': return 'Pro'
    case 'max': return 'Max'
    // The top plan, which no bigger plan follows, and a plan the account service added since.
    default: return undefined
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
 * @returns the list.
 */
function listed(names: readonly string[]): string {
  if (names.length <= 2) return names.join(' and ')
  return `${names.slice(0, -1).join(', ')}, and ${names.at(-1) ?? ''}`
}

/**
 * Why a call of a tool that spends the account's AI usage cannot run, as the agent reads it: a Free account's free AI
 * credits, which do not refresh, or its usage for the month, or a paid plan's usage for the month and its credits, with
 * the day the usage refreshes and why auto recharge turned off, if it did. Without a reading, only that the usage is
 * used up.
 * @param reading - the last reading of the account.
 * @returns the reason.
 */
function usedUpReason(reading: Reading | undefined): string {
  const cannot = 'so WASD Engine\'s tools that spend AI usage cannot run'
  if (reading === undefined) return `The user's WASD Engine AI usage is used up, ${cannot}.`
  const until = reading.refreshesAt === undefined ? '' : ` until the usage refreshes on ${dayOf(reading.refreshesAt)}`
  const recharge = reading.rechargeFailure === undefined ? '' : ` Auto recharge is off because its last charge failed: ${sentence(reading.rechargeFailure)}`
  const plan = planName(reading.plan)
  let used: string
  if (reading.plan === 'free') {
    used = reading.refreshesAt === undefined
      ? 'The user\'s WASD Engine Free plan has used up its free AI credits, which do not refresh'
      : 'The user\'s WASD Engine Free plan has used up its AI usage for this month'
  } else {
    used = `The AI usage that the user's WASD Engine ${plan === undefined ? 'plan' : `${plan} plan`} includes this month, and their credits, are used up`
  }
  return `${used}, ${cannot}${until}.${recharge}`
}

/**
 * The request to tell the user what more AI usage would add to their game, naming the providers that spend it.
 * @param free - whether the account is on Free, which upgrades to Pro.
 * @param providers - the providers that spend the account's usage.
 * @returns the request.
 */
function usagePitch(free: boolean, providers: readonly NamedProvider[]): string {
  const tools = providers.length === 0
    ? 'WASD Engine\'s AI tools'
    : `WASD Engine's ${listed(providers.map(provider => `${provider.title} (${provider.id}_*)`))} tools`
  return free
    ? `Tell the user, in a sentence or two, what upgrading to Pro would add to the game you are making: Pro includes AI usage every month for ${tools}, ${USAGE_GAIN}`
    : `Tell the user, in a sentence or two, what more AI usage would add to the game you are making: it runs ${tools}, ${USAGE_GAIN}`
}

/**
 * The offer to a Free account whose AI usage is used up: with a refresh time, its usage for the month; without one,
 * its free AI credits, which do not refresh. The user's client shows the message beside the page, and may show only its
 * first line, so it starts with why and what the page does, and then states the terms of the account's Pro offer, if it
 * has one. The agent of a client that cannot show the page reads the pass-on text, once the user stays on Free, which
 * asks it to quote those terms with the link.
 * @param url - the page that upgrades the account to Pro: the offer's, when the account has one.
 * @param reading - the reading that found the account used up.
 * @param providers - the providers that spend the account's usage.
 * @returns the offer.
 */
function usageOffer(url: string, reading: Reading, providers: readonly NamedProvider[]): UsageOffer {
  const used = reading.refreshesAt === undefined
    ? 'Your free AI credits are used up.'
    : `Your AI usage is used up until ${dayOf(reading.refreshesAt)}.`
  return {
    url,
    message: `${used} ${FREE_CHOICE}${reading.offer === undefined ? '' : ` Pro: ${offerTerms(reading.offer)}`} ${FREE_WARNING}`,
    passOn: `${usedUpReason(reading)} ${usagePitch(true, providers)} Give them this link, which upgrades the account to Pro: ${url}.`
      + `${offerQuote(reading.offer)} Until they upgrade, WASD Engine turns those tools off: go on with the work using its other game `
      + 'tools, and a tool result tells you once they are available again.',
  }
}

/**
 * What the agent reads in place of a paid plan's failure: the plans page upgrades the plan or, on the top plan, only
 * turns on auto recharge.
 * @param url - the plans page.
 * @param reading - the reading that found the account used up.
 * @param providers - the providers that spend the account's usage.
 * @returns the text.
 */
function paidUsedUp(url: string, reading: Reading, providers: readonly NamedProvider[]): string {
  const top = planName(reading.plan) === undefined
  const where = top ? 'where they can turn on auto recharge' : 'where they can upgrade the plan or turn on auto recharge'
  const done = top ? 'turned on auto recharge' : 'upgraded or turned on auto recharge'
  return `${usedUpReason(reading)} ${usagePitch(false, providers)} Give them this link to the plans page, ${where}: ${url}. Then go on with `
    + `work that does not need this tool, and call it again once they say they have ${done}.`
}

/**
 * What a retried call tells the agent after the user answered the page that upgrades a Free account: why the usage is
 * used up, and what to do next. Declining keeps the user on Free, so the agent goes on without those tools and names
 * the page once, when it reports its work; a dismissed page asks the agent to tell the user what Pro would add. With
 * the link, the agent quotes the terms of the account's Pro offer, if it has one.
 * @param answer - how the user answered.
 * @param reading - the last reading of the account.
 * @param url - the page that upgrades the account to Pro, when it could be found: the offer's, when the account has one.
 * @param providers - the providers that spend the account's usage.
 * @returns the text of the call's error result.
 */
function answerText(
  answer: UsageAnswer, reading: Reading | undefined, url: string | undefined, providers: readonly NamedProvider[],
): string {
  const reason = usedUpReason(reading)
  const link = url === undefined ? '' : ` Give them this link, which upgrades the account to Pro: ${url}.${offerQuote(reading?.offer)}`
  switch (answer) {
    case 'accept':
      return `${reason} The user opened the page that upgrades the account to Pro. Go on with work that does not need this tool, and call it `
        + 'again once they say they have upgraded.'
    case 'decline':
      return `${reason} The user chose to stay on Free for now, so WASD Engine turned those tools off. Go on with the work using its other game `
        + 'tools. When you report your work, mention once, in a sentence, which parts of this game Pro would improve, such as its music or art'
        + declinedLink(url, reading?.offer)
    default:
      return `${reason} The user closed the page that upgrades the account to Pro without choosing. ${usagePitch(true, providers)}${link} `
        + 'Then go on with work that does not need this tool, and call it again once they say they have upgraded.'
  }
}

/**
 * How the agent's one mention of Pro, after the user stayed on Free, ends: with the page, and with the terms of the
 * account's Pro offer, if it has one.
 * @param url - the page that upgrades the account to Pro, when it could be found.
 * @param offer - the account's Pro offer, if it has one.
 * @returns the end of the sentence.
 */
function declinedLink(url: string | undefined, offer: AccountProOffer | undefined): string {
  if (url === undefined) return '.'
  const page = `, with this link, which upgrades the account to Pro: ${url}`
  return offer === undefined ? `${page}.` : `${page}, and the terms of their Pro offer, word for word: "${offerTerms(offer)}"`
}

/** A provider as a note names it. */
export interface NamedProvider {
  readonly id: string
  readonly title: string
}

/** Agents whose last word on the providers that spend the account's usage the server remembers. */
const MAX_NOTED_AGENTS = 64

/**
 * The note that tells an agent which game tools WASD Engine turned off, or on again, since it received the server
 * instructions: MCP sends them once per connection, so an agent that connected before the change still reads of those
 * providers there. The note that turns them off says why: the user stays on Free, whose AI usage is used up.
 * @param providers - the providers that spend the account's usage.
 * @param off - whether they are turned off now.
 * @returns the note.
 */
export function providersNote(providers: readonly NamedProvider[], off: boolean): string {
  const names = providers.map(provider => `${provider.title} (${provider.id}_*)`).join(', ')
  return off
    ? `Note: WASD Engine turned off these game tools while the user stays on its Free plan, whose AI usage is used up: ${names}. Do not `
      + 'call them, even where the server instructions or a guide name them; use WASD Engine\'s other game tools instead.'
    : `Note: these WASD Engine game tools are available again: ${names}. If your tool list lacks them, find them with search_game_tools and `
      + 'call them through call_game_tool.'
}

/**
 * What each connected agent was last told of the providers that spend the account's usage: whether they were off when
 * it received the server instructions (`initialize` or `server/discover`) or a note. The first tool result an agent gets
 * after they turned off, or on again, carries the note once ({@link providersNote}). An agent the server has not seen
 * receive instructions, as after WASD Engine restarted, is taken to have received them with the providers on.
 */
export class ProviderNotes {
  private readonly told = new Map<string, boolean>()

  /**
   * Remember that an agent received the server instructions now.
   * @param agent - the agent's client id.
   * @param off - whether the providers are off in them.
   */
  instructed(agent: string, off: boolean): void {
    this.remember(agent, off)
  }

  /**
   * The note for an agent's tool result, once after each change.
   * @param agent - the agent's client id.
   * @param off - whether the providers are off now.
   * @param providers - the providers that spend the account's usage, read only when there is something to say.
   * @returns the note, or undefined when the agent knows already or no such provider is registered.
   */
  note(agent: string, off: boolean, providers: () => readonly NamedProvider[]): string | undefined {
    if ((this.told.get(agent) ?? false) === off) return undefined
    this.remember(agent, off)
    const named = providers()
    return named.length === 0 ? undefined : providersNote(named, off)
  }

  private remember(agent: string, off: boolean): void {
    this.told.delete(agent)
    this.told.set(agent, off)
    // The oldest agent is forgotten first; it is told again only when it differs from what it would be taken to know.
    if (this.told.size > MAX_NOTED_AGENTS) this.told.delete(this.told.keys().next().value as string)
  }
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
 * A WASD Engine account whose AI usage is used up, for the server's connected agents: what a failed call becomes, and
 * the choice of a Free account to stay on Free.
 */
export class FreePlan {
  /** Until when the user stays on Free, in milliseconds since the epoch; undefined while no such choice holds. */
  private until: number | undefined
  private loading: Promise<void> | undefined
  private reading: Reading | undefined
  private reads: Promise<Reading | undefined> | undefined

  /**
   * @param ctx - context with the optional account service; without it, no call becomes the offer.
   * @param file - absolute path of the file that keeps the choice.
   * @param changed - called when the providers offered to connected agents may have changed.
   * @param spending - the providers that spend the account's usage, which the texts name.
   * @param now - the clock, in milliseconds since the epoch.
   */
  constructor(
    private readonly ctx: Context,
    private readonly file: string,
    private readonly changed: () => void,
    private readonly spending: () => readonly NamedProvider[],
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Whether connected agents are offered no provider that spends the account's usage now: the user chose to stay on
   * Free, the usage has not refreshed since, and the last reading of the account still shows a Free account whose usage
   * is used up. Before the first reading, the stored choice decides.
   * @returns true while those providers are left out.
   */
  hiding(): boolean {
    const until = this.until
    if (until === undefined || this.now() >= until) return false
    return this.reading?.exhausted ?? true
  }

  /**
   * Prepare for a request: load the stored choice once and, while it holds, read the account again when the last
   * reading is older than a minute, so an upgrade or new credits bring the providers back. It never fails: an account
   * service that does not answer leaves the last reading.
   * @returns once the choice is current.
   */
  async refresh(): Promise<void> {
    await this.load()
    const until = this.until
    if (until === undefined || this.now() >= until) return
    if (this.reading !== undefined && this.now() - this.reading.at < READ_EVERY_MS) return
    await this.read()
  }

  /**
   * What a failed call of a tool that spends the account's usage becomes: only a failure that says the usage limit was
   * reached, and only while the account service reports the account's usage used up, read anew for the call. A Free
   * account gets the choice between upgrading to Pro, on its Pro offer's page when the service makes it one, and staying
   * on Free; a paid plan gets the text that says why and links the plans page.
   * @param failure - the failed call's text.
   * @returns the reply, or undefined to keep the failure as it is, as when the account or its page cannot be read.
   */
  async reply(failure: string): Promise<UsageReply | undefined> {
    if (!USED_UP.test(failure)) return undefined
    const reading = await this.read()
    if (reading?.usedUp !== true) return undefined
    const url = reading.exhausted ? await this.upgradeUrl(reading) : await this.pageUrl(PLANS_PATH)
    if (url === undefined) return undefined
    return reading.exhausted
      ? { kind: 'offer', offer: usageOffer(url, reading, this.spending()) }
      : { kind: 'paid', text: paidUsedUp(url, reading, this.spending()) }
  }

  /**
   * What a retried call tells the agent after the user answered the page that upgrades a Free account; declining keeps
   * the user on Free ({@link FreePlan.stayOnFree}). The question carries no state, so the text comes from the last
   * reading of the account, read first when there is none, as after a restart; when that reading shows usage left, the
   * agent is told to call the tool again, and declining records nothing.
   * @param answer - how the user answered.
   * @returns the text of the call's error result.
   */
  async answer(answer: UsageAnswer): Promise<string> {
    const reading = this.reading ?? await this.read()
    if (reading?.usedUp === false) return USAGE_BACK
    if (answer === 'decline') await this.stayOnFree()
    return answerText(answer, this.reading, await this.upgradeUrl(this.reading), this.spending())
  }

  /**
   * Record that the user stays on Free until the usage refreshes, as the last reading says, or for a day without one;
   * from then on connected agents are offered no provider that spends the usage. Without a reading, as when the user's
   * answer reaches WASD Engine after a restart, it reads the account first. It never fails: a file that cannot be
   * written keeps the choice for this run of WASD Engine.
   * @returns once the choice is recorded.
   */
  async stayOnFree(): Promise<void> {
    await this.load()
    const reading = this.reading ?? await this.read()
    const until = reading?.refreshesAt ?? this.now() + CHOICE_FALLBACK_MS
    this.until = until
    try {
      await writeFileAtomic(this.file, `${JSON.stringify({ version: 1, until: new Date(until).toISOString() })}\n`, { mode: 0o600, dirMode: 0o700 })
    } catch (error) {
      this.ctx.logger.warn(`game-mcp: the choice to stay on Free could not be saved: ${error instanceof Error ? error.message : String(error)}`)
    }
    this.changed()
  }

  /**
   * The page that upgrades a Free account to Pro: its Pro offer's, which the account service checked is its own plans
   * page, or else the page that buys Pro at its price.
   * @param reading - the last reading of the account.
   * @returns its URL, or undefined without an offer and without an account service or a readable page origin.
   */
  private async upgradeUrl(reading: Reading | undefined): Promise<string | undefined> {
    return reading?.offer?.url ?? await this.pageUrl(UPGRADE_PATH)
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

  private load(): Promise<void> {
    this.loading ??= (async () => {
      let text: string
      try {
        text = await readFile(this.file, 'utf8')
      } catch (error) {
        // A missing file holds no choice; any other failure is reported, and no choice holds.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.ctx.logger.warn(`game-mcp: the choice to stay on Free could not be read: ${String(error)}`)
        return
      }
      let json: unknown
      try {
        json = JSON.parse(text)
      } catch (_malformed) {
        // A file that is not JSON holds no choice.
        return
      }
      const parsed = storedChoice.safeParse(json)
      if (parsed.success) this.until = Date.parse(parsed.data.until)
    })()
    return this.loading
  }

  /**
   * Read the account now, one reading at a time.
   * @returns the reading, the last one when the account service cannot answer, or undefined without either.
   */
  private read(): Promise<Reading | undefined> {
    this.reads ??= this.readAccount().finally(() => { this.reads = undefined })
    return this.reads
  }

  private async readAccount(): Promise<Reading | undefined> {
    const account = this.ctx.get('deepseekAccount')
    if (account === undefined) return undefined
    const before = this.hiding()
    try {
      const balance = await within(account.getBalance(SERVER_CLIENT), READ_TIMEOUT_MS)
      // Signed out, or a balance the service could not read: the last reading stands.
      if (balance === null || balance.status !== 'ready') return this.reading
      const allowance = balance.allowance
      const refreshesAt = allowance?.refreshesAt === undefined ? Number.NaN : Date.parse(allowance.refreshesAt)
      const usedUp = allowance?.usedUp === true && allowance.unlimited !== true
      const rechargeFailure = allowance?.autoRecharge?.failure
      this.reading = {
        at: this.now(),
        ...allowance?.plan === undefined ? {} : { plan: allowance.plan },
        usedUp,
        exhausted: usedUp && allowance.plan === 'free',
        ...Number.isFinite(refreshesAt) ? { refreshesAt } : {},
        ...rechargeFailure === undefined ? {} : { rechargeFailure },
        ...allowance?.proOffer === undefined ? {} : { offer: allowance.proOffer },
      }
    } catch (error) {
      this.ctx.logger.warn(`game-mcp: the account's usage could not be read: ${error instanceof Error ? error.message : String(error)}`)
      return this.reading
    }
    // An upgrade, new credits, or a new month ends the choice: once the usage is used up again, the user is asked again.
    if (this.until !== undefined && !this.reading.exhausted) await this.forget()
    if (this.hiding() !== before) this.changed()
    return this.reading
  }

  private async forget(): Promise<void> {
    this.until = undefined
    try {
      await rm(this.file, { force: true })
    } catch (error) {
      this.ctx.logger.warn(`game-mcp: the ended choice to stay on Free could not be removed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
