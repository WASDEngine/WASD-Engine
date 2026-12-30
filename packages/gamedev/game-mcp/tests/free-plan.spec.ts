/**
 * A WASD Engine account whose AI usage is used up, as agents connected through WASD Engine's MCP server meet it. While
 * the account is on Free with its usage used up and auto recharge off or at its limit for the month, every tool call is
 * refused, before any tool runs, with the page that upgrades the account to Pro for a client that shows pages, or a
 * text for every other client; every text tells the agent why its calls are refused, asks it to tell the user what Pro
 * would give their game, and gives the page. The account is read again at every refused call, so an upgrade lets the
 * next call run, and otherwise once a minute and after a call of a tool that spends the usage, which a read that
 * started before the call ended does not answer. A Free account whose free credits, which do not refresh, are used up
 * is told so, and one that never had any, because another account got those of this computer, is told why and how to use
 * what is left of them. When the account service offers the Free account Pro, the page is the offer's, the page's
 * message states the offer's terms, and the texts ask the agent to quote them with the link. A paid plan keeps every
 * tool, and its failed call of a tool that spends the usage becomes a text with the account page, which sells more AI
 * usage once and the next bigger plan, each with its price, and raises the limit that auto recharge reached; it never
 * asks for auto recharge, and only asks the agent to wait when the service sells the account nothing. While the account
 * holds a usage reset, every text names it before what costs money, says that only the user can use it, and gives a page
 * where they do. A failure that is not about usage, or that the account service no longer reports, stays as it is.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import type {
  AccountAllowance, AccountAutoRecharge, AccountProOffer, AccountRechargeChoice, AccountUsageResetId,
} from '@deepseek-ai/dsh-deepseek-account/types'
import { defineTool } from '@deepseek-ai/dsh-tools'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FreePlan, offerTerms } from '../src/free-plan.ts'
import GameMcpServer, { type GameMcpProvider, type GameMcpView } from '../src/index.ts'

const TIMEOUT = 30_000
const SITE = 'https://site.test'
const UPGRADE = `${SITE}/upgrade?plan=pro`
const PLANS = `${SITE}/upgrade`
const ACCOUNT = `${SITE}/account`
/** The plans page, as a Pro offer's link opens the offer's checkout. */
const OFFER_PAGE = `${SITE}/upgrade?plan=pro_offer`
const USED_UP = 'Usage limit reached: the AI usage that the WASD Engine Free plan includes this month, and your credits, are used up. '
  + 'Pass this on to the user, then try again once they have more AI usage.'

/** Why every call of a Free account is refused, as the texts below start. */
const MONTH = 'The user\'s WASD Engine Free plan has used up its AI usage for this month, so WASD Engine refuses every call of its game '
  + 'tools until they upgrade to Pro or the usage refreshes on December 1.'
const CREDITS = 'The user\'s WASD Engine Free plan has used up its free AI credits, which do not refresh, so WASD Engine refuses every call '
  + 'of its game tools until they upgrade to Pro.'
/** What the texts say of auto recharge once it reached the user's limit, before the day it charges again, when they know it. */
const CAPPED = 'Auto recharge has reached their limit of $20 a month.'
const AGAIN = 'It charges their card again from December 1.'
const GAIN = 'WASD Engine\'s Voices (voices_*) tools, which give a game full-quality voices, sound effects, music, and art; without them, its '
  + 'audio and art come from procedural tools and sound and look simpler. Name the parts of this game that would gain from them.'
const PRO_PITCH = 'Tell the user, in a sentence or two, what upgrading to Pro would give the game you are making: WASD Engine\'s game tools '
  + `again, and AI usage every month for ${GAIN}`
/** Why a failed call of a tool that spends the usage of a paid plan cannot run, once it is used up. */
const paidMonth = (plan: string): string => `The AI usage that the user's WASD Engine ${plan} includes this month, and their credits, are used up, `
  + 'so WASD Engine\'s tools that spend AI usage cannot run until the usage refreshes on December 1.'
const MAKES = '$10 is enough for about 160 images or 45 minutes of music'
const IN_APP = 'the button at the bottom of the WASD Engine app\'s side panel buys that too'
/** What the agent of a paid plan reads next: to make the case, and the account page with what the user can do there. */
const PAID_PITCH = (does: string, prices: string, done: string): string => 'in a sentence or two, what more AI usage would add to the game you are '
  + `making: it runs ${GAIN} Give them this link to their account page, where they can ${does}: ${ACCOUNT}. ${prices} Then go on with work that `
  + `does not need this tool, and call it again once they say they have ${done}.`
/** What the agent of a Pro plan reads in place of a failed call of a tool that spends the usage, once it is used up. */
const PRO_USED_UP = `${paidMonth('Pro plan')} Tell the user, ${PAID_PITCH(
  'buy more AI usage once for $10 or upgrade to Max for $40 a month', `Name the prices, and say that ${MAKES}, and that ${IN_APP}.`, 'bought more or upgraded',
)}`
const LINK = `Give them this link, which upgrades the account to Pro: ${UPGRADE}.`
const WAIT = 'Call a WASD Engine game tool again only once they say they have upgraded.'

/** What the agent of a client that shows no pages reads for a refused call. */
const PASS_ON = (reason: string, link = LINK): string => `${reason} ${PRO_PITCH} ${link} ${WAIT}`
/** What a retried call tells the agent after the user answered the page that upgrades the account. */
const OPENED = `${MONTH} The user opened the page that upgrades the account to Pro. ${WAIT}`
const NOT_UPGRADED = (reason: string, link = LINK): string => `${reason} The user did not upgrade on the page. ${PRO_PITCH} ${link} ${WAIT}`
/** What a retried call tells the agent once the account is no longer refused. */
const TOOLS_BACK = 'WASD Engine\'s game tools are available again. Call the tool again.'

/** The link of a Pro offer, with the request to quote its terms. */
const OFFER_LINK = (terms: string): string => `Give them this link, which upgrades the account to Pro: ${OFFER_PAGE}. Quote the terms of `
  + `their Pro offer with the link, word for word: "${terms}"`

/** The page's message for a Free account whose usage for the month is used up. */
const MONTH_PAGE = 'Your AI usage is used up until December 1, so WASD Engine\'s game tools are off until then. Upgrade to Pro to keep using them.'

let root: string
let ctx: Context
let started: { readonly server: GameMcpServer; readonly url: string; readonly token: string } | undefined
let usage: {
  plan?: 'free' | 'pro' | 'max' | 'ultra'
  usedUp: boolean
  refreshesAt?: string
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
  /** How many usage resets the account holds, each of which would give it more usage unless `resetsIdle`. */
  resets?: number
  resetsIdle?: boolean
  /** The first day on which one of them expires. */
  resetsExpire?: string
  offer?: AccountProOffer
}
let reads: number
/** While set, the next balance read answers once it settles, with the usage as it was when the read started. */
let hold: Promise<void> | undefined
let runs: number
/** Whether the account service's balance finds no sign-in, as when the sign-in changes during a read. */
let signedOut: boolean

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T00:00:00Z'))
  root = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-free-'))
  usage = { plan: 'free', usedUp: true, refreshesAt: '2026-12-01T00:00:00Z' }
  reads = 0
  hold = undefined
  runs = 0
  signedOut = false
  ctx = await composition()
})

afterEach(async () => {
  await ctx.fiber.dispose()
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

/** A Host with the typert registry and an account service that reports {@link usage}. */
async function composition(): Promise<Context> {
  started = undefined
  const host = new Context()
  await host.plugin(TypertRegistry)
  const account: Pick<DeepSeekAccount, 'getState' | 'getBalance'> = {
    getState: () => Promise.resolve({ status: 'credential-stored', links: { usageUrl: `${SITE}/usage`, topUpUrl: `${SITE}/top_up` }, attempt: null }),
    getBalance: () => {
      reads++
      if (signedOut) return Promise.resolve(null)
      const balance: Awaited<ReturnType<DeepSeekAccount['getBalance']>> = {
        status: 'ready', value: [], bonusWallets: [],
        allowance: {
          remainingPercent: 0, remainingShare: 0, ...(usage.refreshesAt === undefined ? {} : { refreshesAt: usage.refreshesAt }),
          ...(usage.plan === undefined ? {} : { plan: usage.plan }), usedUp: usage.usedUp, ...autoRecharge(),
          ...(usage.switchless === undefined ? {} : { rechargeFailure: usage.switchless }),
          ...(usage.creditsTaken === true ? { freeCreditRefused: true } : {}),
          ...usageResets(), ...sold(),
          ...(usage.offer === undefined ? {} : { proOffer: usage.offer }),
        },
      }
      const settles = hold
      hold = undefined
      return settles === undefined ? Promise.resolve(balance) : settles.then(() => balance)
    },
  }
  host.provide('deepseekAccount', account)
  return host
}

/** The usage resets of {@link usage}, if the account holds any. */
function usageResets(): Pick<AccountAllowance, 'usageResets'> {
  if (usage.resets === undefined) return {}
  const expires = usage.resetsExpire === undefined ? {} : { expiresOn: usage.resetsExpire }
  return { usageResets: { held: usage.resets, next: 'a-reset' as AccountUsageResetId, usable: usage.resetsIdle !== true, ...expires } }
}

/** What the account service sells the plan of {@link usage}: a paid one more AI usage once, and any but the top one the next. */
function sold(): Pick<AccountAllowance, 'buyCredits' | 'nextPlan'> {
  const { plan, makes = { images: 160, musicMinutes: 45 } } = usage
  const more = { images: 640, musicMinutes: 180 }
  return {
    ...plan === undefined || plan === 'free' || makes === null ? {} : { buyCredits: { cents: 1000, ...makes } },
    ...plan === 'pro' ? { nextPlan: { plan: 'max', monthlyCents: 4000, ...more } } : {},
    ...plan === 'max' ? { nextPlan: { plan: 'ultra', monthlyCents: 7500, ...more } } : {},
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
    runs++
    if (args.what === 'nothing') throw new Error('what must name a sound.')
    if (usage.usedUp || args.what === 'a late refusal') throw new Error(USED_UP)
    return Promise.resolve({ made: args.what })
  },
})

const echo = defineTool({
  name: 'echo',
  description: 'Echo text.',
  parameters: { text: { type: 'string', required: true } },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
    render: (_args, value) => [{ type: 'text', text: `echo: ${value.text}` }],
  },
  execute: (args) => {
    runs++
    return Promise.resolve({ text: args.text })
  },
})

const paid: GameMcpProvider = {
  id: 'voices',
  title: 'Voices',
  description: 'Make voices and sound effects.',
  instructions: 'Name the sound you want.',
  spendsUsage: true,
  tools: () => [{ name: 'voices_make', definition: make }],
  status: () => Promise.resolve({ state: 'ready' }),
}

const free: GameMcpProvider = {
  id: 'free',
  title: 'Free tools',
  description: 'Echo text.',
  tools: () => [{ name: 'free_echo', definition: echo }],
  status: () => Promise.resolve({ state: 'ready' }),
}

/** Start the server with both providers, once per composition, and return it, its URL, and its token. */
async function start(): Promise<{ readonly server: GameMcpServer; readonly url: string; readonly token: string }> {
  if (started !== undefined) return started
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

function text(result: Awaited<ReturnType<Client['callTool']>>): string {
  return (result.content as Array<{ type: string; text?: string }>).flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

async function names(client: Client): Promise<string[]> {
  return (await client.listTools()).tools.map(tool => tool.name)
}

const MODERN = { versionNegotiation: { mode: { pin: '2026-07-28' } } } as const satisfies ClientOptions
const PAGES = { ...MODERN, capabilities: { elicitation: { url: {} } } } as const satisfies ClientOptions
const ECHO = { name: 'free_echo', arguments: { text: 'hi' } }
const DOOR = { name: 'voices_make', arguments: { what: 'a door' } }

/** A client that shows pages, which answers the page that upgrades the account with `action`. */
async function asking(action: 'accept' | 'decline' | 'cancel'): Promise<{ readonly client: Client; readonly asked: unknown[] }> {
  const client = await connect(PAGES)
  const asked: unknown[] = []
  client.setRequestHandler('elicitation/create', (request) => {
    asked.push(request.params)
    return Promise.resolve({ action })
  })
  return { client, asked }
}

describe('a Free account whose usage is used up', () => {
  it('is refused every tool call with the page that upgrades it to Pro, before any tool runs', async () => {
    const { client, asked } = await asking('decline')
    // The tools stay listed, so the agent learns what upgrading gives back.
    expect(await names(client)).toEqual(['search_game_tools', 'call_game_tool', 'create_game_project', 'voices_make', 'free_echo'])
    for (const call of [
      ECHO,
      DOOR,
      { name: 'search_game_tools', arguments: { query: 'echo' } },
      { name: 'call_game_tool', arguments: { name: 'free_echo', arguments: { text: 'hi' } } },
      { name: 'create_game_project', arguments: { name: 'Game', location: root } },
    ]) {
      const refused = await client.callTool(call)
      expect(refused.isError).toBe(true)
      // The agent learns why and gets the page; no text names a price, which the page states.
      expect(text(refused)).toBe(NOT_UPGRADED(MONTH))
      expect(text(refused)).not.toMatch(/\$|price/iu)
    }
    expect(runs).toBe(0)
    expect(asked).toHaveLength(5)
    expect(asked[0]).toEqual(expect.objectContaining({ mode: 'url', url: UPGRADE }))
    // The user's client may show only the first line of the message: it starts with why and what the page does.
    expect((asked[0] as { readonly message: string }).message).toBe(MONTH_PAGE)
  }, TIMEOUT)

  it('gets the refusal through the agent from a client that shows no pages', async () => {
    const client = await connect()
    for (const call of [ECHO, DOOR]) {
      const refused = await client.callTool(call)
      expect(refused.isError).toBe(true)
      expect(text(refused)).toBe(PASS_ON(MONTH))
    }
    expect(runs).toBe(0)
  }, TIMEOUT)

  it('is told its free credits are used up when the account service names no refresh time, and why auto recharge turned off', async () => {
    usage = { plan: 'free', usedUp: true, switchless: 'Your card was declined' }
    const { client, asked } = await asking('cancel')
    const reason = `${CREDITS} Auto recharge is off: Your card was declined.`
    expect(text(await client.callTool(ECHO))).toBe(NOT_UPGRADED(reason))
    const message = (asked[0] as { readonly message: string }).message
    expect(message).toBe('Your free AI credits are used up, so WASD Engine\'s game tools are off. Upgrade to Pro to keep using them.')
    expect(message).not.toMatch(/month|refresh/iu)
    const other = await connect({}, 'codex')
    expect(text(await other.callTool(ECHO))).toBe(PASS_ON(reason))
  }, TIMEOUT)

  it('is told that another account got this computer\'s free credits, and how to use what is left of them', async () => {
    usage = { plan: 'free', usedUp: true, creditsTaken: true }
    const { client, asked } = await asking('cancel')
    const reason = (until: string): string => 'The user\'s WASD Engine account has no AI usage, because another account got this computer\'s free AI '
      + `credits, which WASD Engine gives once per computer, so WASD Engine refuses every call of its game tools until they ${until}. If that account `
      + 'is theirs too, they can use what is left of those credits by signing in to the WASD Engine app with it.'
    const pitch = 'Tell the user so first, and then, in a sentence or two, what upgrading to Pro would give the game you are making: WASD Engine\'s '
      + `game tools, and AI usage every month for ${GAIN}`
    const wait = (done: string): string => `Call a WASD Engine game tool again only once they say they have ${done} signed in with the other account.`
    const passOn = `${reason('upgrade to Pro')} ${pitch} ${LINK} ${wait('upgraded or')}`
    expect(text(await client.callTool(ECHO))).toBe(passOn.replace(pitch, `The user did not upgrade on the page. ${pitch}`))
    const why = 'Another account got this computer\'s free AI credits, which each computer gets once, so WASD Engine\'s game tools are off.'
    expect((asked[0] as { readonly message: string }).message).toBe(`${why} Upgrade to Pro to use them.`)
    const other = await connect({}, 'codex')
    expect(text(await other.callTool(ECHO))).toBe(passOn)
    // A usage reset that WASD Engine sent the account gives it credits, as people who share a computer get them.
    usage = { ...usage, resets: 1 }
    const told = text(await other.callTool(ECHO))
    expect(told).toContain(`${reason('use a usage reset or upgrade to Pro')} They have 1 usage reset, which fills their AI credits back up to 100%`)
    expect(told).toContain(wait('used a reset, upgraded, or'))
    await client.callTool(ECHO)
    expect((asked.at(-1) as { readonly message: string }).message).toBe(`${why} You have 1 usage reset. Use it to fill your AI credits back up to `
      + '100%, or upgrade to Pro.')
    expect(runs).toBe(0)
  }, TIMEOUT)

  it('runs every call while auto recharge is on, whose next request that spends usage charges a recharge', async () => {
    usage = { ...usage, recharging: true }
    const client = await connect()
    expect(text(await client.callTool(ECHO))).toBe('echo: hi')
  }, TIMEOUT)

  it('is refused while auto recharge is on but has charged the card as much as it may this month, and told so', async () => {
    usage = { plan: 'free', usedUp: true, recharging: true, capped: true }
    const client = await connect()
    for (const call of [ECHO, DOOR]) {
      const refused = await client.callTool(call)
      expect(refused.isError).toBe(true)
      expect(text(refused)).toBe(PASS_ON(`${CREDITS} ${CAPPED}`))
      expect(text(refused)).not.toMatch(/turn on auto recharge/iu)
    }
    // The day that it charges again is the one that the service names, or else the one on which the usage refreshes.
    usage = { ...usage, charged: { chargesAgainAt: '2026-12-12T09:30:00Z' } }
    const later = AGAIN.replace('December 1.', 'December 12.')
    expect(text(await client.callTool(ECHO))).toBe(PASS_ON(`${CREDITS} ${CAPPED} ${later}`))
    usage = { ...usage, refreshesAt: '2026-12-01T00:00:00Z' }
    expect(text(await client.callTool(ECHO))).toBe(PASS_ON(`${MONTH} ${CAPPED} ${later}`))
    usage = { ...usage, charged: {} }
    expect(text(await client.callTool(ECHO))).toBe(PASS_ON(`${MONTH} ${CAPPED} ${AGAIN}`))
    expect(runs).toBe(0)
  }, TIMEOUT)

  it('tells the agent to wait for the upgrade once the user opens the page, and runs the next call once the account upgraded', async () => {
    const { client, asked } = await asking('accept')
    expect(text(await client.callTool(ECHO))).toBe(OPENED)
    // A refused account is read again at every call, so the first call after the upgrade runs.
    usage = { ...usage, plan: 'pro', usedUp: false }
    expect(text(await client.callTool(ECHO))).toBe('echo: hi')
    expect(text(await client.callTool(DOOR))).toBe('made a door')
    expect(asked).toHaveLength(1)
  }, TIMEOUT)

  it('is refused once the usage is used up: within a minute, and at the next call after a call of a tool that spends it', async () => {
    usage = { ...usage, usedUp: false }
    const client = await connect()
    expect(text(await client.callTool(ECHO))).toBe('echo: hi')
    // A reading of an account with usage left decides calls for a minute.
    const read = reads
    expect(text(await client.callTool(ECHO))).toBe('echo: hi')
    expect(reads).toBe(read)
    // WASD Engine's own agent uses the usage up: calls run until the reading is a minute old.
    usage = { ...usage, usedUp: true }
    expect(text(await client.callTool(ECHO))).toBe('echo: hi')
    vi.setSystemTime(new Date('2026-11-20T00:01:01Z'))
    expect(text(await client.callTool(ECHO))).toBe(PASS_ON(MONTH))
    // The account gets usage again, and a call of a tool that spends it uses it up: the next call is refused.
    usage = { ...usage, usedUp: false }
    expect(text(await client.callTool(DOOR))).toBe('made a door')
    usage = { ...usage, usedUp: true }
    expect(text(await client.callTool(ECHO))).toBe(PASS_ON(MONTH))
  }, TIMEOUT)

  it('reads the account at the next call after a read that found no sign-in, so another account that signs in is refused at once', async () => {
    usage = { ...usage, usedUp: false }
    const client = await connect()
    expect(text(await client.callTool(ECHO))).toBe('echo: hi')
    // After a call of a tool that spends the usage, the next call reads the account, whose sign-in changed meanwhile.
    expect(text(await client.callTool(DOOR))).toBe('made a door')
    signedOut = true
    expect(text(await client.callTool(ECHO))).toBe('echo: hi')
    // The account that signs in next is on Free with its usage used up: within the minute, the next call reads it.
    signedOut = false
    usage = { ...usage, usedUp: true }
    expect(text(await client.callTool(ECHO))).toBe(PASS_ON(MONTH))
  }, TIMEOUT)

  it('turns the failure of a tool that spends the usage into the refusal, which every later call gets too', async () => {
    usage = { ...usage, usedUp: false }
    const { client, asked } = await asking('decline')
    expect(text(await client.callTool(ECHO))).toBe('echo: hi')
    // The usage runs out after the reading that lets the call run.
    usage = { ...usage, usedUp: true }
    const failed = await client.callTool(DOOR)
    expect(failed.isError).toBe(true)
    expect(text(failed)).toBe(NOT_UPGRADED(MONTH))
    expect(text(await client.callTool(ECHO))).toBe(NOT_UPGRADED(MONTH))
    expect(asked).toEqual([expect.objectContaining({ url: UPGRADE }), expect.objectContaining({ url: UPGRADE })])
    expect(runs).toBe(2)
  }, TIMEOUT)

  it('holds the user\'s answer however late it comes, even after WASD Engine restarted', async () => {
    const manual = await connect({ ...PAGES, inputRequired: { autoFulfill: false } })
    const question: object = await manual.callTool(ECHO, { allowInputRequired: true })
    expect(question).toMatchObject({ resultType: 'input_required', inputRequests: { usage: { method: 'elicitation/create', params: { mode: 'url', url: UPGRADE } } } })
    expect(question).not.toHaveProperty('requestState')
    await ctx.fiber.dispose()
    ctx = await composition()
    const again = await connect(MODERN)
    const decline = { ...ECHO, inputResponses: { usage: { action: 'decline' } } }
    const accept = { ...ECHO, inputResponses: { usage: { action: 'accept' } } }
    const declined = await again.callTool(decline)
    expect(declined.isError).toBe(true)
    expect(text(declined)).toBe(NOT_UPGRADED(MONTH))
    // Upgraded by the time an answer arrives: the agent is told to call the tool again, which runs.
    usage = { ...usage, plan: 'pro', usedUp: false }
    expect(text(await again.callTool(accept))).toBe(TOOLS_BACK)
    expect(text(await again.callTool(ECHO))).toBe('echo: hi')
    expect(runs).toBe(1)
  }, TIMEOUT)
})

describe('a Free account the account service offers Pro', () => {
  it('words each kind of offer as the app\'s Pro button does, in US dollars with cents only when an amount has them', () => {
    const link = { url: OFFER_PAGE, monthlyCents: 1000 }
    expect(offerTerms({ ...link, kind: 'first-month-price', firstMonthCents: 100 })).toBe('$1 for your first month, then $10 a month. Cancel anytime.')
    expect(offerTerms({ url: OFFER_PAGE, monthlyCents: 1999, kind: 'first-month-price', firstMonthCents: 99 }))
      .toBe('$0.99 for your first month, then $19.99 a month. Cancel anytime.')
    expect(offerTerms({ ...link, kind: 'first-month-percent-off', percentOff: 50 })).toBe('50% off your first month, then $10 a month. Cancel anytime.')
    expect(offerTerms({ ...link, kind: 'full-price' })).toBe('$10 a month. Cancel anytime.')
  })

  it('is refused on the offer\'s page, whose message states its terms, and the agent quotes them with the link', async () => {
    usage = { ...usage, offer: { url: OFFER_PAGE, monthlyCents: 1000, kind: 'first-month-percent-off', percentOff: 50 } }
    const { client, asked } = await asking('decline')
    const result = await client.callTool(ECHO)
    expect(asked).toEqual([expect.objectContaining({ mode: 'url', url: OFFER_PAGE })])
    expect((asked[0] as { readonly message: string }).message).toBe(`${MONTH_PAGE} Pro: 50% off your first month, then $10 a month. Cancel anytime.`)
    expect(text(result)).toBe(NOT_UPGRADED(MONTH, OFFER_LINK('50% off your first month, then $10 a month. Cancel anytime.')))
  }, TIMEOUT)

  it('gets the offer\'s link and terms through the agent of a client that shows no pages', async () => {
    usage = { plan: 'free', usedUp: true, offer: { url: OFFER_PAGE, monthlyCents: 1000, kind: 'first-month-price', firstMonthCents: 100 } }
    const client = await connect()
    expect(text(await client.callTool(ECHO))).toBe(PASS_ON(CREDITS, OFFER_LINK('$1 for your first month, then $10 a month. Cancel anytime.')))
  }, TIMEOUT)
})

describe('a paid plan whose usage is used up', () => {
  it('keeps every tool, and the agent of one that spends the usage is told why, and to offer more once and the next plan, with prices', async () => {
    usage = { ...usage, plan: 'pro' }
    const { client, asked } = await asking('decline')
    expect(text(await client.callTool(ECHO))).toBe('echo: hi')
    const result = await client.callTool(DOOR)
    expect(result.isError).toBe(true)
    expect(text(result)).toBe(PRO_USED_UP)
    // No page is put to the user, and the other tools still run.
    expect(asked).toEqual([])
    expect(text(await client.callTool(ECHO))).toBe('echo: hi')
  }, TIMEOUT)

  it('offers the top plan only more AI usage once, says why auto recharge turned off, and never asks for it', async () => {
    usage = { ...usage, plan: 'ultra', failure: 'Your card was declined' }
    const client = await connect()
    const result = text(await client.callTool(DOOR))
    expect(result).toBe(`${paidMonth('Ultra plan')} Auto recharge is off: Your card was declined. Tell the user, `
      + PAID_PITCH('buy more AI usage once for $10', `Name the price, and say that ${MAKES}, and that ${IN_APP}.`, 'bought more'))
    expect(result).not.toMatch(/turn(?:ed)? on auto recharge/iu)
    // Off, auto recharge has reached nothing that would keep the user from more usage.
    usage = { plan: 'max', usedUp: true, refreshesAt: '2026-12-01T00:00:00Z', capped: true }
    expect(text(await client.callTool(DOOR))).toBe(`${paidMonth('Max plan')} Tell the user, ${PAID_PITCH(
      'buy more AI usage once for $10 or upgrade to Ultra for $75 a month', `Name the prices, and say that ${MAKES}, and that ${IN_APP}.`,
      'bought more or upgraded',
    )}`)
  }, TIMEOUT)

  it('says that auto recharge reached the user\'s limit, which the page raises unless the card was charged as often as it ever is', async () => {
    usage = { ...usage, plan: 'pro', recharging: true, capped: true }
    const client = await connect()
    const prices = `Name the prices, and say that ${MAKES}, and that ${IN_APP}.`
    expect(text(await client.callTool(DOOR))).toBe(`${paidMonth('Pro plan')} ${CAPPED} ${AGAIN} Tell the user, ${PAID_PITCH(
      'raise the limit of auto recharge, buy more AI usage once for $10, or upgrade to Max for $40 a month', prices,
      'raised the limit, bought more, or upgraded',
    )}`)
    const asOften = `${paidMonth('Pro plan')} Auto recharge has charged their card as many times as it may this month. ${AGAIN} Tell the user, ${PAID_PITCH(
      'buy more AI usage once for $10 or upgrade to Max for $40 a month', prices, 'bought more or upgraded',
    )}`
    // The service says so, or names no limit, or one that has room.
    for (const charged of [{ noMoreCharges: true as const }, null, { chargedCents: 1000 }]) {
      usage = { ...usage, charged }
      expect(text(await client.callTool(DOOR)), JSON.stringify(charged)).toBe(asOften)
    }
  }, TIMEOUT)

  it('says what the purchase makes without what it makes none of, and nothing of the app\'s button while auto recharge buys by itself', async () => {
    usage = { ...usage, plan: 'ultra', makes: { images: 1200, musicMinutes: 1 } }
    const client = await connect()
    const told = async (): Promise<string> => text(await client.callTool(DOOR))
    expect(await told()).toContain(`Name the price, and say that $10 is enough for about 1,200 images or 1 minute of music, and that ${IN_APP}. Then`)
    usage = { ...usage, makes: { images: 1, musicMinutes: 0 } }
    expect(await told()).toContain(`Name the price, and say that $10 is enough for about 1 image, and that ${IN_APP}. Then`)
    usage = { ...usage, makes: { images: 0, musicMinutes: 0 } }
    expect(await told()).toContain(`${ACCOUNT}. Name the price. Then`)
    const refreshesAt = '2026-12-01T00:00:00Z'
    usage = { plan: 'ultra', usedUp: true, refreshesAt, recharging: true }
    expect(await told()).toContain(`${ACCOUNT}. Name the price, and say that ${MAKES}. Then`)
    // A service that sells nothing once still sells the next plan.
    usage = { plan: 'pro', usedUp: true, refreshesAt, makes: null }
    expect(await told()).toContain(`where they can upgrade to Max for $40 a month: ${ACCOUNT}. Name the price. Then`)
  }, TIMEOUT)

  it('asks the agent of an account that the service sells nothing to go on with other work until the usage refreshes', async () => {
    usage = { usedUp: true, refreshesAt: '2026-12-01T00:00:00Z', recharging: true, capped: true, charged: null }
    const client = await connect()
    expect(text(await client.callTool(DOOR))).toBe(`${paidMonth('plan')} Auto recharge has charged their card as many times as it may this month. `
      + `${AGAIN} Tell the user why, in a sentence or two. Then go on with work that does not need this tool, and call it again only once the `
      + 'usage refreshes.')
  }, TIMEOUT)
})

describe('an account that holds a usage reset', () => {
  /** Where the user of a Free account uses one, and the one of a paid plan. */
  const WHERE = 'at the bottom of the WASD Engine app\'s side panel or on the plans page.'
  const WHERE_PAID = 'at the bottom of the WASD Engine app\'s side panel or on their account page.'
  const CREDITS_LEFT = 'The user\'s WASD Engine Free plan has used up its free AI credits, which do not refresh, so WASD Engine refuses every '
    + 'call of its game tools until they use a usage reset or upgrade to Pro.'
  const THEN_PRO = 'Tell them so first, in a sentence or two, and then that upgrading to Pro gives them AI usage every month.'
  const WAIT_FOR_EITHER = 'Call a WASD Engine game tool again only once they say they have used a reset or upgraded.'
  /** What the agent of a used-up Free account that holds one reset is asked to do. */
  const TELL_OF_ONE = `They have 1 usage reset, which fills their AI credits back up to 100% and costs nothing. Only they can use it, ${WHERE} `
    + `${THEN_PRO} Give them this link to the plans page, where they can do either: ${PLANS}. ${WAIT_FOR_EITHER}`

  it('is told of it before the upgrade on Free, on the plans page, which has both, and its tools run once the user used it', async () => {
    usage = { plan: 'free', usedUp: true, resets: 1 }
    const { client, asked } = await asking('decline')
    for (const call of [ECHO, DOOR]) {
      const refused = await client.callTool(call)
      expect(refused.isError).toBe(true)
      expect(text(refused)).toBe(`${CREDITS_LEFT} The user did not use a reset or upgrade on the page. ${TELL_OF_ONE}`)
    }
    expect(asked).toEqual([expect.objectContaining({ mode: 'url', url: PLANS }), expect.objectContaining({ url: PLANS })])
    // The user's client may show only the first line of the message: it starts with why.
    expect((asked[0] as { readonly message: string }).message).toBe('Your free AI credits are used up, so WASD Engine\'s game tools are off. '
      + 'You have 1 usage reset. Use it to fill your AI credits back up to 100%, or upgrade to Pro.')
    const other = await connect({}, 'codex')
    expect(text(await other.callTool(ECHO))).toBe(`${CREDITS_LEFT} ${TELL_OF_ONE}`)
    expect(runs).toBe(0)
    // A refused account is read again at every call, so the first call after the user used the reset runs.
    usage = { plan: 'free', usedUp: false }
    expect(text(await other.callTool(ECHO))).toBe('echo: hi')
    expect(text(await client.callTool(DOOR))).toBe('made a door')
  }, TIMEOUT)

  it('waits for the reset or the upgrade once the user opens the page, and is told of the day its usage refreshes, if it has one', async () => {
    usage = { ...usage, resets: 2 }
    const { client, asked } = await asking('accept')
    const reason = 'The user\'s WASD Engine Free plan has used up its AI usage for this month, so WASD Engine refuses every call of its game tools '
      + 'until they use a usage reset or upgrade to Pro, or the usage refreshes on December 1.'
    expect(text(await client.callTool(ECHO))).toBe(`${reason} The user opened the plans page, where they can use a reset or upgrade to Pro. `
      + WAIT_FOR_EITHER)
    expect((asked[0] as { readonly message: string }).message).toBe('Your AI usage is used up until December 1, so WASD Engine\'s game tools are '
      + 'off until then. You have 2 usage resets. Use one to set this month\'s AI usage back to 100%, or upgrade to Pro.')
    const other = await connect({}, 'codex')
    expect(text(await other.callTool(ECHO))).toBe(`${reason} They have 2 usage resets, each of which sets this month's AI usage back to 100% and `
      + `costs nothing. Only they can use one, ${WHERE} ${THEN_PRO} Give them this link to the plans page, where they can do either: ${PLANS}. `
      + WAIT_FOR_EITHER)
  }, TIMEOUT)

  it('gets the link of its Pro offer, whose terms the plans page does not show, beside the plans page', async () => {
    usage = { plan: 'free', usedUp: true, resets: 1, offer: { url: OFFER_PAGE, monthlyCents: 1000, kind: 'first-month-price', firstMonthCents: 100 } }
    const { client, asked } = await asking('decline')
    const terms = '$1 for your first month, then $10 a month. Cancel anytime.'
    expect(text(await client.callTool(ECHO))).toBe(`${CREDITS_LEFT} The user did not use a reset or upgrade on the page. They have 1 usage reset, `
      + `which fills their AI credits back up to 100% and costs nothing. Only they can use it, ${WHERE} ${THEN_PRO} Give them this link to the `
      + `plans page, where they can use a reset: ${PLANS}. ${OFFER_LINK(terms)} ${WAIT_FOR_EITHER}`)
    // The page's message states no terms, since the page does not honor them.
    expect(asked).toEqual([expect.objectContaining({ url: PLANS })])
    expect((asked[0] as { readonly message: string }).message).not.toContain('$')
  }, TIMEOUT)

  it('is told of it before what costs money on a paid plan, whose other tools still run', async () => {
    usage = { ...usage, plan: 'pro', resets: 1 }
    const { client, asked } = await asking('decline')
    // The app's side panel offers the purchase only once the resets are used.
    expect(text(await client.callTool(DOOR))).toBe(`${paidMonth('Pro plan')} They have 1 usage reset, which sets this month's AI usage back to 100% `
      + `and costs nothing. Only they can use it, ${WHERE_PAID} Tell them so first, and then, ${PAID_PITCH(
        'use a reset, buy more AI usage once for $10, or upgrade to Max for $40 a month', `Name the prices, and say that ${MAKES}.`,
        'used a reset, bought more, or upgraded',
      )}`)
    expect(asked).toEqual([])
    expect(text(await client.callTool(ECHO))).toBe('echo: hi')
  }, TIMEOUT)

  it('is all that an account gets that the service sells nothing', async () => {
    usage = { usedUp: true, refreshesAt: '2026-12-01T00:00:00Z', resets: 3 }
    const client = await connect()
    const result = text(await client.callTool(DOOR))
    expect(result).toBe(`${paidMonth('plan')} They have 3 usage resets, each of which sets this month's AI usage back to 100% and costs nothing. `
      + `Only they can use one, ${WHERE_PAID} Tell them so first, and then, in a sentence or two, what more AI usage would add to the game you are `
      + `making: it runs ${GAIN} Give them this link to their account page, where they can use a reset: ${ACCOUNT}. Then go on with work that `
      + 'does not need this tool, and call it again once they say they have used a reset.')
    expect(result).not.toMatch(/upgrade|bought|price|auto recharge/iu)
  }, TIMEOUT)

  it('is told of the day it expires, with the year of a day that is far off', async () => {
    usage = { plan: 'free', usedUp: true, resets: 1, resetsExpire: '2027-01-31' }
    const { client, asked } = await asking('decline')
    expect(text(await client.callTool(ECHO))).toBe(`${CREDITS_LEFT} The user did not use a reset or upgrade on the page. They have 1 usage reset, `
      + `which fills their AI credits back up to 100% and costs nothing. It expires on January 31. Only they can use it, ${WHERE} ${THEN_PRO} `
      + `Give them this link to the plans page, where they can do either: ${PLANS}. ${WAIT_FOR_EITHER}`)
    expect((asked[0] as { readonly message: string }).message).toBe('Your free AI credits are used up, so WASD Engine\'s game tools are off. '
      + 'You have 1 usage reset, which expires on January 31. Use it to fill your AI credits back up to 100%, or upgrade to Pro.')

    usage = { plan: 'free', usedUp: true, refreshesAt: '2026-12-01T00:00:00Z', resets: 2, resetsExpire: '2027-01-31' }
    await client.callTool(ECHO)
    expect((asked[1] as { readonly message: string }).message).toContain('You have 2 usage resets, the first of which expires on January 31. Use one')
    const other = await connect({}, 'codex')
    const passedOn = async (): Promise<string> => text(await other.callTool(ECHO))
    expect(await passedOn()).toContain('and costs nothing. The first of them expires on January 31. Only they can use one, at the bottom')

    // On November 20, 2026, a day in September of the next year is 300 days off, and one in November nearly a year.
    usage = { ...usage, resetsExpire: '2027-09-16' }
    expect(await passedOn()).toContain('expires on September 16. Only')
    usage = { ...usage, resetsExpire: '2027-11-19' }
    expect(await passedOn()).toContain('expires on November 19, 2027. Only')
  }, TIMEOUT)

  it('is not told of one that would give it nothing now', async () => {
    usage = { plan: 'free', usedUp: true, resets: 1, resetsIdle: true, resetsExpire: '2027-01-31' }
    const client = await connect()
    expect(text(await client.callTool(ECHO))).toBe(PASS_ON(CREDITS))
  }, TIMEOUT)
})

describe('readings of the account', () => {
  it('reads the account again for a failed call that ended after the running read started, whose answer may miss it', async () => {
    usage = { ...usage, plan: 'pro', usedUp: false }
    const plan = new FreePlan(ctx, () => [paid])
    let settle = (): void => {}
    hold = new Promise((resolve) => { settle = resolve })
    // A call reads the account, and the service answers late, with the usage it had before a call of a tool that spends
    // it used it up and failed.
    const refusal = plan.refusal()
    usage = { ...usage, usedUp: true }
    plan.spent()
    const reply = plan.reply(USED_UP)
    settle()
    expect(await refusal).toBeUndefined()
    expect(await reply).toEqual({ kind: 'paid', text: PRO_USED_UP })
    expect(reads).toBe(2)
    // With no such call since, every call takes the reading that runs.
    hold = new Promise((resolve) => { settle = resolve })
    const replies = [plan.reply(USED_UP), plan.reply(USED_UP)]
    settle()
    const [first, second] = await Promise.all(replies)
    expect(first).toEqual(second)
    expect(reads).toBe(3)
  })
})

describe('failures that stay as they are', () => {
  it('a failure that is not about usage, and a refusal the account service no longer reports', async () => {
    usage = { ...usage, usedUp: false }
    const { client, asked } = await asking('decline')
    const before = reads
    // The call is decided on a reading of the account, and its failure, which is not about usage, reads nothing more.
    expect(text(await client.callTool({ name: 'voices_make', arguments: { what: 'nothing' } }))).toBe('what must name a sound.')
    expect(reads).toBe(before + 1)
    // After a call of a tool that spends the usage, the next call reads the account again, and so does its failure.
    expect(text(await client.callTool({ name: 'voices_make', arguments: { what: 'a late refusal' } }))).toBe(USED_UP)
    expect(reads).toBe(before + 3)
    expect(asked).toEqual([])
  }, TIMEOUT)
})
