/**
 * A WASD Engine account whose AI usage is used up, as agents connected through WASD Engine's MCP server meet it. Every
 * tool that spends no AI usage runs, on Free and on a paid plan alike, without a read of the account. A tool that spends
 * it fails, and the agent reads why in place of the failure: that the account is out of AI credits, never got the free
 * ones, because another account got those of this computer, or used up its plan's usage for the month, with the day it
 * refreshes; that the other tools keep working; and what the user can do about it, a usage reset that costs nothing
 * first, then what costs money, with its price and the page that sells it. For a Free account that is Pro, on the terms
 * of its offer when the account service makes it one, and a link that opens the checkout. The text states facts, asks the
 * agent for nothing, and is the same for a client that shows pages, which is asked to show none. The rest of the failure
 * and what a tool adds to it stay, and so does a failure that is not about usage, or whose account cannot be read or has
 * usage again.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import type {
  AccountAllowance, AccountAutoRecharge, AccountProOffer, AccountRechargeChoice, AccountUsageResetId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import GameMcpServer, { type GameMcpProvider, type GameMcpView } from '../src/index.ts'
import { offerTerms, spendingTools, usageLimitText } from '../src/usage-limit.ts'

const TIMEOUT = 30_000
const SITE = 'https://site.test'
const UPGRADE = `${SITE}/upgrade?plan=pro`
const PLANS = `${SITE}/upgrade`
const ACCOUNT = `${SITE}/account`
/** The plans page, as a Pro offer's link opens the offer's checkout. */
const OFFER_PAGE = `${SITE}/upgrade?plan=pro_offer`
const DECEMBER = '2026-12-01T00:00:00Z'
/** The failure of a tool whose call the account service refused. */
const USED_UP = 'Usage limit reached: your AI credits are used up, and the WASD Engine Free plan includes no monthly AI usage. '
  + 'Pass this on to the user, then try again once they have more AI usage.'

/** Why a tool could not run: on Free, on Free with usage every month, and on a paid plan. */
const CREDITS = 'This WASD Engine account is out of AI credits, which this tool needs. The credits do not refresh, because the Free plan includes no '
  + 'monthly AI usage.'
const month = (plan: string, next = 'The usage refreshes on December 1.'): string => 'This WASD Engine account is out of AI usage, which this tool '
  + `needs. The AI usage that its ${plan} includes this month and its credits are used up. ${next}`
const AFFECTED = 'This affects only WASD Engine\'s AI tools, which come from Voices (voices_*). All other WASD Engine tools keep working.'
/** How a Free account gets its AI tools back, for the price, if the account service names one, at the link. */
const upgradeTo = (price = ' Price: $10 a month.', link = UPGRADE): string => 'Upgrading to Pro turns the AI tools back on and includes AI usage '
  + `every month.${price}\nUpgrade to Pro: ${link}`
/** What the user of a paid plan can do on the account page. */
const onAccountPage = (ways: string): string => `On the account page, the user can ${ways}.\nAccount page: ${ACCOUNT}`
const BUY = 'buy more AI usage once for $10 (about 160 images or 45 minutes of music)'
const text = (...paragraphs: string[]): string => paragraphs.join('\n\n')

let root: string
let ctx: Context
let started: { readonly server: GameMcpServer; readonly url: string; readonly token: string } | undefined
let usage: {
  plan?: 'free' | 'pro' | 'max' | 'ultra'
  usedUp: boolean
  refreshesAt?: string
  planEndsAt?: string
  unlimited?: true
  /** Whether another account got the free credits of this computer, so this one has none. */
  creditsTaken?: boolean
  recharging?: boolean
  failure?: string
  /** Why auto recharge turned off, as the service tells an account that has no switch for it. */
  switchless?: string
  capped?: boolean
  /** What auto recharge charged this month and may charge, unless the service names no limit (null). */
  charged?: Partial<AccountRechargeChoice> | null
  /** What the more AI usage that a paid plan can buy once makes, unless the service sells it none (null). */
  makes?: { readonly images: number; readonly musicMinutes: number } | null
  /** Whether the service sells the account no bigger plan, as while it cannot subscribe. */
  noPlans?: boolean
  /** How many usage resets the account holds, each of which would give it more usage unless `resetsIdle`. */
  resets?: number
  resetsIdle?: boolean
  /** The first day on which one of them expires. */
  resetsExpire?: string
  offer?: AccountProOffer
}
let reads: number
/** The account service's answer in place of {@link usage}'s: no sign-in, a balance it could not read, a failure, or none. */
let answer: 'signed-out' | 'unread' | 'failure' | 'none' | undefined

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T00:00:00Z'))
  root = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-usage-'))
  usage = { plan: 'free', usedUp: true }
  reads = 0
  answer = undefined
  started = undefined
  ctx = new Context()
  await ctx.plugin(TypertRegistry)
})

afterEach(async () => {
  await ctx.fiber.dispose()
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

/** The account service, which reports {@link usage}. */
const account: Pick<DeepSeekAccount, 'getState' | 'getBalance'> = {
  getState: () => Promise.resolve({ status: 'credential-stored', links: { usageUrl: `${SITE}/usage`, topUpUrl: `${SITE}/top_up` }, attempt: null }),
  getBalance: () => {
    reads++
    switch (answer) {
      case 'signed-out': return Promise.resolve(null)
      case 'unread': return Promise.resolve({ status: 'failed' })
      case 'failure': return Promise.reject(new Error('no route to the service'))
      case 'none': return new Promise(() => {})
      case undefined: return Promise.resolve({
        status: 'ready', value: [], bonusWallets: [],
        allowance: {
          remainingPercent: 0, remainingShare: 0, usedUp: usage.usedUp,
          ...(usage.plan === undefined ? {} : { plan: usage.plan }),
          ...(usage.refreshesAt === undefined ? {} : { refreshesAt: usage.refreshesAt }),
          ...(usage.planEndsAt === undefined ? {} : { planEndsAt: usage.planEndsAt }),
          ...(usage.unlimited === undefined ? {} : { unlimited: usage.unlimited }),
          ...(usage.switchless === undefined ? {} : { rechargeFailure: usage.switchless }),
          ...(usage.creditsTaken === true ? { freeCreditRefused: true } : {}),
          ...(usage.offer === undefined ? {} : { proOffer: usage.offer }),
          ...autoRecharge(), ...usageResets(), ...sold(),
        },
      })
    }
  },
}

/** The usage resets of {@link usage}, if the account holds any. */
function usageResets(): Pick<AccountAllowance, 'usageResets'> {
  if (usage.resets === undefined) return {}
  const expires = usage.resetsExpire === undefined ? {} : { expiresOn: usage.resetsExpire }
  return { usageResets: { held: usage.resets, next: 'a-reset' as AccountUsageResetId, usable: usage.resetsIdle !== true, ...expires } }
}

/** What the account service sells the plan of {@link usage}: a paid one more AI usage once, and any but the top one the next. */
function sold(): Pick<AccountAllowance, 'buyCredits' | 'nextPlan'> {
  const { plan, makes = { images: 160, musicMinutes: 45 }, noPlans } = usage
  const next = { free: { plan: 'pro', monthlyCents: 1000 }, pro: { plan: 'max', monthlyCents: 4000 }, max: { plan: 'ultra', monthlyCents: 7500 } } as const
  return {
    ...plan === undefined || plan === 'free' || makes === null ? {} : { buyCredits: { cents: 1000, ...makes } },
    ...plan === undefined || plan === 'ultra' || noPlans === true ? {} : { nextPlan: { ...next[plan], images: 640, musicMinutes: 180 } },
  }
}

/** What the account may choose of auto recharge, which charged as much this month as its limit lets it. */
const CHOICE: AccountRechargeChoice = {
  belowCents: 100, belowMinCents: 100, belowMaxCents: 5000, chargeMinCents: 500, chargeMaxCents: 10_000,
  limitCents: 2000, limitStepCents: 500, maxCharges: 10, chargedCents: 2000,
}

/**
 * The auto recharge switch of {@link usage}, which names one when it says whether it is on, why it turned off, or that it
 * reached its limit.
 */
function autoRecharge(): Pick<AccountAllowance, 'autoRecharge'> {
  if (usage.recharging === undefined && usage.failure === undefined && usage.capped === undefined) return {}
  const recharge: AccountAutoRecharge = {
    enabled: usage.recharging ?? false, price: { cents: 1000, samePricePlan: 'pro' },
    ...usage.failure === undefined ? {} : { failure: usage.failure },
    ...usage.capped === true ? { capped: true } : {},
    ...usage.charged === null ? {} : { choice: { ...CHOICE, ...usage.charged } },
  }
  return { autoRecharge: recharge }
}

const make = defineTool({
  name: 'make',
  description: 'Make a sound.',
  parameters: { what: { type: 'string', required: true } },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: { made: { type: 'string', required: true } } },
    render: (_args, value) => [{ type: 'text', text: `made ${value.made}` }],
  },
  execute: (args) => {
    if (args.what === 'nothing') throw new Error('what must name a sound.')
    if (args.what === 'two doors') throw new Error(`No sound was made.\n1 door: ${USED_UP}\n2 door: ${USED_UP}\nPass a file to cut a sound from instead.`)
    if (usage.usedUp || args.what === 'a late refusal') throw new Error(USED_UP)
    return Promise.resolve({ made: args.what })
  },
})

/** Makes a sound as {@link make} does, and says after a failure what it saved before. */
const song: ToolDefinition = {
  ...make,
  finalizeContent: (_exec, result) => [...result.content, { type: 'text', text: 'Saved the first part to door.wav.' }],
}

const echo = defineTool({
  name: 'echo',
  description: 'Echo text.',
  parameters: { text: { type: 'string', required: true } },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
    render: (_args, value) => [{ type: 'text', text: `echo: ${value.text}` }],
  },
  execute: (args) => {
    // Only a tool that spends AI usage can be refused for it, whatever another one's failure says.
    if (args.text === USED_UP) throw new Error(USED_UP)
    return Promise.resolve({ text: args.text })
  },
})

const paid: GameMcpProvider = {
  id: 'voices',
  title: 'Voices',
  description: 'Make voices and sound effects.',
  instructions: 'Name the sound you want.',
  spendsUsage: true,
  tools: () => [{ name: 'voices_make', definition: make }, { name: 'voices_song', definition: song }, { name: 'voices_list', definition: echo }],
  status: () => Promise.resolve({ state: 'ready' }),
}

const free: GameMcpProvider = {
  id: 'free',
  title: 'Free tools',
  description: 'Echo text.',
  tools: () => [{ name: 'free_echo', definition: echo }],
  status: () => Promise.resolve({ state: 'ready' }),
}

/** Start the server with both providers, once per test, and return it, its URL, and its token. */
async function start(): Promise<{ readonly server: GameMcpServer; readonly url: string; readonly token: string }> {
  if (started !== undefined) return started
  ctx.provide('deepseekAccount', account)
  await ctx.plugin(GameMcpServer, GameMcpServer.Config({ dataRoot: join(root, 'data'), port: 0 }))
  const server = ctx.get('gameMcp') as GameMcpServer
  ctx.effect(() => server.provide(paid))
  ctx.effect(() => server.provide(free))
  const stop = new AbortController()
  ctx.effect(() => () => { stop.abort() })
  const views: GameMcpView[] = []
  void (async () => {
    for await (const view of server.watch(stop.signal)) views.push(view)
  })()
  await vi.waitFor(() => { expect(views.at(-1)?.state).toBe('listening') }, { timeout: TIMEOUT })
  started = { server, url: views.at(-1)?.url as string, token: (await readFile(join(root, 'data', 'token'), 'utf8')).trim() }
  return started
}

type ClientOptions = NonNullable<ConstructorParameters<typeof Client>[1]>

async function connect(options: ClientOptions = {}, name = 'claude-code'): Promise<Client> {
  const { url, token } = await start()
  const client = new Client({ name, version: '2.1.0' }, options)
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  ctx.effect(() => () => client.close())
  return client
}

type CallResult = Awaited<ReturnType<Client['callTool']>>

function textOf(result: CallResult): string {
  return (result.content as Array<{ type: string; text?: string }>).flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

const ECHO = { name: 'free_echo', arguments: { text: 'hi' } }
const DOOR = { name: 'voices_make', arguments: { what: 'a door' } }

/** The text of a call of a tool that spends AI usage, which the account service refuses. */
async function refusal(client: Client): Promise<string> {
  const result = await client.callTool(DOOR)
  expect(result.isError).toBe(true)
  return textOf(result)
}

/** A client that shows the pages that a server asks it to, with the pages it was asked to show. */
async function showingPages(): Promise<{ readonly client: Client; readonly asked: unknown[] }> {
  const client = await connect({ versionNegotiation: { mode: { pin: '2026-07-28' } }, capabilities: { elicitation: { url: {} } } })
  const asked: unknown[] = []
  client.setRequestHandler('elicitation/create', (request) => {
    asked.push(request.params)
    return Promise.resolve({ action: 'accept' })
  })
  return { client, asked }
}

describe('the tools that spend no AI usage', () => {
  it.each(['free', 'pro'] as const)('all run on the %s plan with its AI usage used up, without a read of the account', async (plan) => {
    usage = { plan, usedUp: true }
    const { client, asked } = await showingPages()
    for (const agent of [client, await connect({}, 'codex')]) {
      expect(textOf(await agent.callTool(ECHO))).toBe('echo: hi')
      expect(textOf(await agent.callTool({ name: 'call_game_tool', arguments: ECHO }))).toBe('echo: hi')
      expect(textOf(await agent.callTool({ name: 'search_game_tools', arguments: { query: 'echo' } }))).toContain('free_echo')
      // The create tool answers for itself, here that this Host keeps no game projects.
      expect(textOf(await agent.callTool({ name: 'create_game_project', arguments: { name: 'Game' } }))).toContain('keeps no game projects')
      // So does a tool without a price among those of a plugin whose other tools have one.
      expect(textOf(await agent.callTool({ name: 'voices_list', arguments: { text: 'all' } }))).toBe('echo: all')
    }
    expect(reads).toBe(0)
    expect(asked).toEqual([])
  }, TIMEOUT)

  it('run after a tool that spends it failed, too', async () => {
    const client = await connect()
    expect(await refusal(client)).toContain('out of AI credits')
    expect(textOf(await client.callTool(ECHO))).toBe('echo: hi')
  }, TIMEOUT)
})

describe('a tool that spends AI usage, on Free with the credits used up', () => {
  it('says that the account is out of AI credits, that the other tools work, and what Pro costs, with the link that opens its checkout', async () => {
    const client = await connect()
    expect(await refusal(client)).toBe(text(CREDITS, AFFECTED, upgradeTo()))
    // Called by its name through the server's own tool, it says the same.
    expect(textOf(await client.callTool({ name: 'call_game_tool', arguments: DOOR }))).toBe(text(CREDITS, AFFECTED, upgradeTo()))
    // The terms are the offer's when the account service makes the account one, and so is the link.
    usage = { ...usage, offer: { url: OFFER_PAGE, monthlyCents: 1000, kind: 'first-month-price', firstMonthCents: 100 } }
    expect(await refusal(client))
      .toBe(text(CREDITS, AFFECTED, upgradeTo(' Price: $1 for your first month, then $10 a month. Cancel anytime.', OFFER_PAGE)))
    // Without a price from the service, the page says it.
    usage = { plan: 'free', usedUp: true, noPlans: true }
    expect(await refusal(client)).toBe(text(CREDITS, AFFECTED, upgradeTo('')))
  }, TIMEOUT)

  it('says the same to a client that shows pages, and asks it to show none', async () => {
    const { client, asked } = await showingPages()
    expect(await refusal(client)).toBe(text(CREDITS, AFFECTED, upgradeTo()))
    expect(asked).toEqual([])
  }, TIMEOUT)

  it('runs once the user upgraded', async () => {
    const client = await connect()
    await refusal(client)
    usage = { plan: 'pro', usedUp: false }
    expect(textOf(await client.callTool(DOOR))).toBe('made a door')
  }, TIMEOUT)

  it('says that another account got this computer\'s free credits, and how to use what is left of them', async () => {
    usage = { ...usage, creditsTaken: true }
    expect(await refusal(await connect())).toBe(text(
      'This WASD Engine account has no AI credits, which this tool needs. WASD Engine gives free AI credits once per computer, and another account '
      + 'already got this computer\'s. If that account is also the user\'s, signing in to the WASD Engine app with it gives access to what is left of them.',
      AFFECTED, upgradeTo(),
    ))
  }, TIMEOUT)

  it('names the day of a Free plan whose usage refreshes, and why auto recharge adds none', async () => {
    const client = await connect()
    usage = { ...usage, switchless: 'Your card was declined' }
    expect(await refusal(client)).toBe(text(`${CREDITS} Auto recharge is off: Your card was declined.`, AFFECTED, upgradeTo()))
    usage = { plan: 'free', usedUp: true, recharging: true, capped: true }
    expect(await refusal(client)).toBe(text(`${CREDITS} Auto recharge has reached the user's limit of $20 a month.`, AFFECTED, upgradeTo()))
    usage = { plan: 'free', usedUp: true, refreshesAt: DECEMBER }
    expect(await refusal(client)).toBe(text(month('Free plan'), AFFECTED, upgradeTo()))
  }, TIMEOUT)

  it('words each kind of offer as the app\'s Pro button does, in US dollars with cents only when an amount has them', () => {
    const link = { url: OFFER_PAGE, monthlyCents: 1000 }
    expect(offerTerms({ ...link, kind: 'first-month-price', firstMonthCents: 100 })).toBe('$1 for your first month, then $10 a month. Cancel anytime.')
    expect(offerTerms({ url: OFFER_PAGE, monthlyCents: 1999, kind: 'first-month-price', firstMonthCents: 99 }))
      .toBe('$0.99 for your first month, then $19.99 a month. Cancel anytime.')
    expect(offerTerms({ ...link, kind: 'first-month-percent-off', percentOff: 50 })).toBe('50% off your first month, then $10 a month. Cancel anytime.')
    expect(offerTerms({ ...link, kind: 'full-price' })).toBe('$10 a month. Cancel anytime.')
  })
})

describe('a tool that spends AI usage, on a paid plan with its usage used up', () => {
  it('says when the usage refreshes, and what the account page sells, each with its price', async () => {
    const client = await connect()
    usage = { plan: 'pro', usedUp: true, refreshesAt: DECEMBER }
    expect(await refusal(client)).toBe(text(month('Pro plan'), AFFECTED, onAccountPage(`${BUY} or upgrade to Max for $40 a month`)))
    usage = { ...usage, plan: 'max' }
    expect(await refusal(client)).toBe(text(month('Max plan'), AFFECTED, onAccountPage(`${BUY} or upgrade to Ultra for $75 a month`)))
    usage = { ...usage, plan: 'ultra' }
    expect(await refusal(client)).toBe(text(month('Ultra plan'), AFFECTED, onAccountPage(BUY)))
    // A plan that ends that day refreshes nothing.
    usage = { ...usage, planEndsAt: DECEMBER }
    expect(await refusal(client)).toBe(text(month('Ultra plan', 'The plan ends on December 1 and does not renew.'), AFFECTED, onAccountPage(BUY)))
    // A service that names no day leaves it out.
    usage = { plan: 'ultra', usedUp: true }
    expect(await refusal(client)).toBe(text(month('Ultra plan', '').trimEnd(), AFFECTED, onAccountPage(BUY)))
  }, TIMEOUT)

  it('says what the purchase makes without what it makes none of', async () => {
    const client = await connect()
    const buying = async (makes: { readonly images: number; readonly musicMinutes: number }): Promise<string> => {
      usage = { plan: 'ultra', usedUp: true, refreshesAt: DECEMBER, makes }
      return refusal(client)
    }
    expect(await buying({ images: 1200, musicMinutes: 1 })).toContain('once for $10 (about 1,200 images or 1 minute of music).\n')
    expect(await buying({ images: 1, musicMinutes: 0 })).toContain('once for $10 (about 1 image).\n')
    expect(await buying({ images: 0, musicMinutes: 0 })).toContain('once for $10.\n')
  }, TIMEOUT)

  it('says why auto recharge adds no usage, and that the page raises the user\'s own limit, once that stopped it', async () => {
    const client = await connect()
    const ways = `${BUY} or upgrade to Max for $40 a month`
    const pro = { plan: 'pro', usedUp: true, refreshesAt: DECEMBER } as const
    usage = { ...pro, failure: 'Your card was declined.' }
    expect(await refusal(client)).toBe(text(`${month('Pro plan')} Auto recharge is off: Your card was declined.`, AFFECTED, onAccountPage(ways)))
    // Off, auto recharge has reached nothing.
    usage = { ...pro, capped: true }
    expect(await refusal(client)).toBe(text(month('Pro plan'), AFFECTED, onAccountPage(ways)))
    // The day that it charges again is the one that the service names, or else the one on which the usage refreshes.
    usage = { ...pro, recharging: true, capped: true, charged: { chargesAgainAt: '2026-12-12T09:30:00Z' } }
    const raise = onAccountPage(`raise the limit of auto recharge, ${BUY}, or upgrade to Max for $40 a month`)
    const reached = `${month('Pro plan')} Auto recharge has reached the user's limit of $20 a month. It charges the card again from`
    expect(await refusal(client)).toBe(text(`${reached} December 12.`, AFFECTED, raise))
    usage = { ...usage, charged: {} }
    expect(await refusal(client)).toBe(text(`${reached} December 1.`, AFFECTED, raise))
    // The service says that it charged the card as often as it ever does, or names no limit, or one that has room.
    const asOften = `${month('Pro plan')} Auto recharge has charged the card as many times as it may this month. It charges the card again from December 1.`
    for (const charged of [{ noMoreCharges: true as const }, null, { chargedCents: 1000 }]) {
      usage = { ...usage, charged }
      expect(await refusal(client), JSON.stringify(charged)).toBe(text(asOften, AFFECTED, onAccountPage(ways)))
    }
  }, TIMEOUT)

  it('says only why, and that the other tools work, when the service sells the account nothing', async () => {
    usage = { usedUp: true, refreshesAt: DECEMBER }
    expect(await refusal(await connect())).toBe(text(month('plan'), AFFECTED))
  }, TIMEOUT)
})

describe('an account that holds a usage reset', () => {
  const FILLS = 'The account has 1 usage reset, which fills its AI credits back up to 100% and costs nothing.'
  const WHERE = 'at the bottom of the WASD Engine app\'s side panel or on this page:'

  it('reads of it before what costs money, with the page where the user uses it, beside the link that upgrades', async () => {
    const client = await connect()
    usage = { plan: 'free', usedUp: true, resets: 1 }
    expect(await refusal(client)).toBe(text(CREDITS, AFFECTED, `${FILLS} Only the user can use it, ${WHERE} ${PLANS}`, upgradeTo()))
    usage = { plan: 'pro', usedUp: true, refreshesAt: DECEMBER, resets: 2 }
    expect(await refusal(client)).toBe(text(
      month('Pro plan'), AFFECTED,
      `The account has 2 usage resets, each of which sets this month's AI usage back to 100% and costs nothing. Only the user can use one, ${WHERE} ${ACCOUNT}`,
      onAccountPage(`${BUY} or upgrade to Max for $40 a month`),
    ))
    // It is all that an account gets that the service sells nothing.
    usage = { usedUp: true, refreshesAt: DECEMBER, resets: 1 }
    expect(await refusal(client)).toBe(text(
      month('plan'), AFFECTED,
      `The account has 1 usage reset, which sets this month's AI usage back to 100% and costs nothing. Only the user can use it, ${WHERE} ${ACCOUNT}`,
    ))
  }, TIMEOUT)

  it('reads of the day it expires, with the year of a day that is far off', async () => {
    const client = await connect()
    const expiring = async (resets: number, resetsExpire: string): Promise<string> => {
      usage = { plan: 'free', usedUp: true, resets, resetsExpire }
      return refusal(client)
    }
    expect(await expiring(1, '2027-01-31')).toContain(`${FILLS} It expires on January 31. Only the user can use it,`)
    expect(await expiring(2, '2027-01-31')).toContain('and costs nothing. The first of them expires on January 31. Only the user can use one,')
    // On November 20, 2026, a day in September of the next year is 300 days off, and one in November nearly a year.
    expect(await expiring(1, '2027-09-16')).toContain('It expires on September 16. Only')
    expect(await expiring(1, '2027-11-19')).toContain('It expires on November 19, 2027. Only')
  }, TIMEOUT)

  it('reads nothing of one that would give it nothing now', async () => {
    usage = { ...usage, resets: 1, resetsIdle: true, resetsExpire: '2027-01-31' }
    expect(await refusal(await connect())).toBe(text(CREDITS, AFFECTED, upgradeTo()))
  }, TIMEOUT)
})

describe('the text of a refused call', () => {
  it('asks the agent for nothing, whatever the account', async () => {
    const client = await connect()
    const accounts: Array<typeof usage> = [
      { plan: 'free', usedUp: true },
      { plan: 'free', usedUp: true, creditsTaken: true, resets: 1 },
      { plan: 'free', usedUp: true, offer: { url: OFFER_PAGE, monthlyCents: 1000, kind: 'first-month-percent-off', percentOff: 50 } },
      { plan: 'pro', usedUp: true, refreshesAt: DECEMBER, recharging: true, capped: true, resets: 2 },
      { usedUp: true, refreshesAt: DECEMBER },
    ]
    const order = /\b(?:tell|give|quote|name|ask|pass|say|call|show) (?:them|the user|this|the|it|a)\b|word for word|must|only once/iu
    for (usage of accounts) {
      const told = await refusal(client)
      expect(told).not.toMatch(order)
      expect(told.length).toBeLessThan(1_200)
    }
  }, TIMEOUT)

  it('keeps the other lines of the failure, such as what the tool still does without usage', async () => {
    const result = await (await connect()).callTool({ name: 'voices_make', arguments: { what: 'two doors' } })
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: text('No sound was made.', CREDITS, AFFECTED, upgradeTo(), 'Pass a file to cut a sound from instead.') }],
    })
  }, TIMEOUT)

  it('keeps what the tool adds to its failure, such as the work it saved', async () => {
    const result = await (await connect()).callTool({ name: 'voices_song', arguments: { what: 'a door' } })
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: text(CREDITS, AFFECTED, upgradeTo()) }, { type: 'text', text: 'Saved the first part to door.wav.' }],
    })
  }, TIMEOUT)

  it('names every plugin whose tools spend the usage, and none once they are gone', async () => {
    ctx.provide('deepseekAccount', account)
    const named = (...titles: string[]) => usageLimitText(ctx, titles.map(title => ({ title, names: `${title.toLowerCase()}_*` })))
    expect(await named('Voices', 'Images')).toContain('which come from Voices (voices_*) and Images (images_*). All other')
    expect(await named('Voices', 'Images', 'Reviews')).toContain('which come from Voices (voices_*), Images (images_*), and Reviews (reviews_*). All other')
    expect(await named()).toContain('This affects only WASD Engine\'s AI tools. All other WASD Engine tools keep working.')
  })

  it('names the one tool that spends the usage among a plugin\'s free ones, which run on', async () => {
    const client = await connect()
    const { server } = await start()
    ctx.effect(() => server.provide({
      ...free, id: 'mixed', title: 'Mixed tools',
      tools: () => [{ name: 'mixed_make', definition: make, spendsUsage: true }, { name: 'mixed_echo', definition: echo }],
    }))
    const affectedToo = AFFECTED.replace('(voices_*)', '(voices_*) and Mixed tools (mixed_make)')
    expect(textOf(await client.callTool({ name: 'call_game_tool', arguments: { name: 'mixed_make', arguments: { what: 'a door' } } })))
      .toBe(text(CREDITS, affectedToo, upgradeTo()))
    expect(await refusal(client)).toBe(text(CREDITS, affectedToo, upgradeTo()))
    expect(textOf(await client.callTool({ name: 'call_game_tool', arguments: { name: 'mixed_echo', arguments: { text: USED_UP } } }))).toBe(USED_UP)
  }, TIMEOUT)
})

describe('a failure that stays as it is', () => {
  it('is one that is not about usage, for which the account is not read, or of a tool that spends none', async () => {
    const client = await connect()
    expect(textOf(await client.callTool({ name: 'voices_make', arguments: { what: 'nothing' } }))).toBe('what must name a sound.')
    expect(textOf(await client.callTool({ name: 'free_echo', arguments: { text: USED_UP } }))).toBe(USED_UP)
    expect(reads).toBe(0)
  }, TIMEOUT)

  it('is one of an account that has AI usage again, that cannot be read, or that signed out', async () => {
    const client = await connect()
    const late = async (): Promise<string> => textOf(await client.callTool({ name: 'voices_make', arguments: { what: 'a late refusal' } }))
    usage = { plan: 'pro', usedUp: false }
    expect(await late()).toBe(USED_UP)
    usage = { plan: 'free', usedUp: true, unlimited: true }
    expect(await late()).toBe(USED_UP)
    usage = { plan: 'free', usedUp: true }
    for (answer of ['signed-out', 'unread', 'failure'] as const) expect(await late(), answer).toBe(USED_UP)
    expect(reads).toBe(5)
  }, TIMEOUT)

  it('is one that the account service does not explain within 5 seconds, or that a Host without one gets', async () => {
    expect(await usageLimitText(ctx, spendingTools(paid))).toBeUndefined()
    ctx.provide('deepseekAccount', account)
    answer = 'none'
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const settled = vi.fn()
    const reading = usageLimitText(ctx, spendingTools(paid)).then(settled)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await reading
    expect(settled).toHaveBeenCalledWith(undefined)
  })
})
