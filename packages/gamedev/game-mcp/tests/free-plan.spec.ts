/**
 * A WASD Engine account whose AI usage is used up, as agents connected through WASD Engine's MCP server meet it. For a
 * Free account, a failed call of a tool that spends the usage becomes the page that upgrades the account to Pro for a
 * client that shows pages, where declining stays on Free, or a text for every other client; every text tells the agent
 * why the tool cannot run, asks it to tell the user what Pro would add to their game, and gives the page. A user who
 * stays on Free is offered no provider that spends the usage until the account has usage again or the usage refreshes;
 * the choice outlives a restart. A Free account whose free credits, which do not refresh, are used up is told so, and
 * its choice lasts a day. When the account service offers the Free account Pro, the page is the offer's, the page's
 * message states the offer's terms, and the texts ask the agent to quote them with the link. A paid plan's failure
 * becomes such a text with the plans page, and its providers stay. An
 * agent that received the server instructions before such a change gets a note, once, that names the providers turned
 * off or on. A failure that is not about usage, or that the account service no longer reports, stays as it is.
 */
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import type { AccountProOffer } from '@deepseek-ai/dsh-deepseek-account/types'
import { defineTool } from '@deepseek-ai/dsh-tools'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FREE_PLAN_FILE, offerTerms, providersNote } from '../src/free-plan.ts'
import GameMcpServer, { type GameMcpProvider, type GameMcpView } from '../src/index.ts'

const TIMEOUT = 30_000
const SITE = 'https://site.test'
const UPGRADE = `${SITE}/upgrade?plan=pro`
const PLANS = `${SITE}/upgrade`
/** The plans page, as a Pro offer's link opens the offer's checkout. */
const OFFER_PAGE = `${SITE}/upgrade?plan=pro_offer`
const USED_UP = 'Usage limit reached: the AI usage that the WASD Engine Free plan includes this month, and your credits, are used up. '
  + 'Pass this on to the user, then try again once they have upgraded their WASD Engine plan or turned on auto recharge.'

/** What the agent reads of the account and what more usage gives its game, as the texts below start and continue. */
const MONTH = 'The user\'s WASD Engine Free plan has used up its AI usage for this month, so WASD Engine\'s tools that spend AI usage cannot run '
  + 'until the usage refreshes on December 1.'
const CREDITS = 'The user\'s WASD Engine Free plan has used up its free AI credits, which do not refresh, so WASD Engine\'s tools that spend AI '
  + 'usage cannot run.'
const GAIN = 'WASD Engine\'s Voices (voices_*) tools, which give a game full-quality voices, sound effects, music, and art; without them, its '
  + 'audio and art come from procedural tools and sound and look simpler. Name the parts of this game that would gain from them.'
const PRO_PITCH = `Tell the user, in a sentence or two, what upgrading to Pro would add to the game you are making: Pro includes AI usage every month for ${GAIN}`
const LINK = `Give them this link, which upgrades the account to Pro: ${UPGRADE}.`

/** What a retried call tells the agent after the user answered the page that upgrades the account. */
const OPENED = `${MONTH} The user opened the page that upgrades the account to Pro. Go on with work that does not need this tool, and call it `
  + 'again once they say they have upgraded.'
const DECLINED = (reason: string): string => `${reason} The user chose to stay on Free for now, so WASD Engine turned those tools off. Go on `
  + 'with the work using its other game tools. When you report your work, mention once, in a sentence, which parts of this game Pro would '
  + `improve, such as its music or art, with this link, which upgrades the account to Pro: ${UPGRADE}.`
const DISMISSED = `${MONTH} The user closed the page that upgrades the account to Pro without choosing. ${PRO_PITCH} ${LINK} Then go on with `
  + 'work that does not need this tool, and call it again once they say they have upgraded.'

/** What the agent of a client that shows no pages reads, once the user stays on Free. */
const PASS_ON = (reason: string): string => `${reason} ${PRO_PITCH} ${LINK} Until they upgrade, WASD Engine turns those tools off: go on with the `
  + 'work using its other game tools, and a tool result tells you once they are available again.'

/** The link of a Pro offer, with the request to quote its terms. */
const OFFER_LINK = (terms: string): string => `Give them this link, which upgrades the account to Pro: ${OFFER_PAGE}. Quote the terms of `
  + `their Pro offer with the link, word for word: "${terms}"`

let root: string
let ctx: Context
let started: { readonly server: GameMcpServer; readonly url: string; readonly token: string } | undefined
let usage: { plan?: 'free' | 'pro' | 'max'; usedUp: boolean; refreshesAt?: string; failure?: string; offer?: AccountProOffer }
let reads: number

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T00:00:00Z'))
  root = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-free-'))
  usage = { plan: 'free', usedUp: true, refreshesAt: '2026-12-01T00:00:00Z' }
  reads = 0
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
      return Promise.resolve({
        status: 'ready', value: [], bonusWallets: [],
        allowance: {
          remainingPercent: 0, remainingShare: 0, ...(usage.refreshesAt === undefined ? {} : { refreshesAt: usage.refreshesAt }),
          ...(usage.plan === undefined ? {} : { plan: usage.plan }), usedUp: usage.usedUp,
          ...(usage.failure === undefined ? {} : { autoRecharge: { enabled: false, failure: usage.failure } }),
          ...(usage.offer === undefined ? {} : { proOffer: usage.offer }),
        },
      })
    },
  }
  host.provide('deepseekAccount', account)
  return host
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
  execute: args => Promise.resolve({ text: args.text }),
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
const OFF = providersNote([{ id: 'voices', title: 'Voices' }], true)
const ON = providersNote([{ id: 'voices', title: 'Voices' }], false)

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
  it('is asked to upgrade on the page, and declining keeps it on Free without the providers that spend usage', async () => {
    const { client, asked } = await asking('decline')
    expect(await names(client)).toEqual(['search_game_tools', 'call_game_tool', 'create_game_project', 'voices_make', 'free_echo'])
    const result = await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    expect(asked).toEqual([expect.objectContaining({ mode: 'url', url: UPGRADE })])
    // The user's client may show only the first line of the message: it starts with why and what the page does.
    expect((asked[0] as { readonly message: string }).message).toBe('Your AI usage is used up until December 1. Upgrade to Pro for full-quality '
      + 'audio and art, or decline to stay on Free. On Free you can keep using WASD Engine, but the quality of generated audio, video, 3D models, '
      + 'animations, and graphics will decrease.')
    // The agent learns why, which tools are off, and the page to mention once; no text names a price, which the page states.
    expect(result.isError).toBe(true)
    expect(text(result)).toBe(`${DECLINED(MONTH)}\n${OFF}`)
    expect(text(result)).not.toMatch(/\$|price/iu)

    // The provider is gone from the list, the search, and calls by name; the other tools stay.
    expect(await names(client)).toEqual(['search_game_tools', 'call_game_tool', 'create_game_project', 'free_echo'])
    const search = text(await client.callTool({ name: 'search_game_tools', arguments: {} }))
    expect(search).toContain('\n- free: Echo text.\n')
    expect(search).toContain('\n- free (ready): free_echo\n')
    expect(search).not.toContain('voices')
    expect(text(await client.callTool({ name: 'search_game_tools', arguments: { plugin: 'voices' } }))).toBe('No plugin is named "voices".')
    const byName = await client.callTool({ name: 'call_game_tool', arguments: { name: 'voices_make', arguments: { what: 'a door' } } })
    expect(text(byName)).toBe('WASD Engine has no game tool named "voices_make"; search_game_tools lists the tools.')
    expect(text(await client.callTool({ name: 'free_echo', arguments: { text: 'hi' } }))).toBe('echo: hi')
    // The choice lasts until the usage refreshes.
    expect(JSON.parse(await readFile(join(root, 'data', FREE_PLAN_FILE), 'utf8'))).toEqual({ version: 1, until: '2026-12-01T00:00:00.000Z' })
  }, TIMEOUT)

  it('leaves the provider out of the instructions of an agent that connects while it stays on Free', async () => {
    const { client } = await asking('decline')
    expect(client.getInstructions()).toContain('\n- voices: Make voices and sound effects.\n')
    await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    const later = await connect({}, 'codex')
    const instructions = later.getInstructions() ?? ''
    expect(instructions).toContain('\n- free: Echo text.\n')
    expect(instructions).not.toContain('voices')
    // Its instructions never named the provider, so no note comes with its results.
    expect(text(await later.callTool({ name: 'free_echo', arguments: { text: 'hi' } }))).toBe('echo: hi')
    // A Session's own calls of the provider's tools still count by it.
    expect((await start()).server.toolOwner('voices_make')).toEqual({ provider: 'voices', title: 'Voices', tool: 'voices_make' })
  }, TIMEOUT)

  it('tells each agent that received the instructions before a change, once, which tools turned off or came back', async () => {
    const { client: asker } = await asking('decline')
    const other = await connect(MODERN, 'codex')
    expect(text(await other.callTool({ name: 'free_echo', arguments: { text: 'hi' } }))).toBe('echo: hi')
    expect(text(await asker.callTool({ name: 'voices_make', arguments: { what: 'a door' } }))).toBe(`${DECLINED(MONTH)}\n${OFF}`)
    // The other agent received its instructions before: its next result tells it, once.
    expect(text(await other.callTool({ name: 'free_echo', arguments: { text: 'hi' } }))).toBe(`echo: hi\n${OFF}`)
    expect(text(await other.callTool({ name: 'free_echo', arguments: { text: 'hi' } }))).toBe('echo: hi')
    expect(text(await other.callTool({ name: 'search_game_tools', arguments: { query: 'voices' } }))).not.toContain('Note:')
    // Back after an upgrade: each agent hears it once, and finds the tools again.
    usage = { ...usage, plan: 'pro', usedUp: false }
    vi.setSystemTime(new Date('2026-11-20T00:01:01Z'))
    for (const agent of [asker, other]) {
      expect(text(await agent.callTool({ name: 'free_echo', arguments: { text: 'hi' } }))).toBe(`echo: hi\n${ON}`)
      expect(text(await agent.callTool({ name: 'call_game_tool', arguments: { name: 'voices_make', arguments: { what: 'a door' } } })))
        .toBe('made a door')
    }
  }, TIMEOUT)

  it('gets the providers back once the account has usage again, and is asked again when it is used up again', async () => {
    const { client, asked } = await asking('decline')
    await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    expect(await names(client)).not.toContain('voices_make')
    // The user upgrades: within a minute, the next request lists the provider again, and the choice ends.
    usage = { ...usage, plan: 'pro', usedUp: false }
    expect(await names(client)).not.toContain('voices_make')
    vi.setSystemTime(new Date('2026-11-20T00:01:01Z'))
    expect(await names(client)).toContain('voices_make')
    await expect(stat(join(root, 'data', FREE_PLAN_FILE))).rejects.toMatchObject({ code: 'ENOENT' })
    // The agent's instructions still name the provider; the note says it is back.
    expect(text(await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } }))).toBe(`made a door\n${ON}`)
    // Used up again on Free: the user is asked again.
    usage = { ...usage, plan: 'free', usedUp: true }
    await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    expect(asked).toHaveLength(2)
  }, TIMEOUT)

  it('keeps the providers when the user opens the page or dismisses it, and asks the agent to make the case once dismissed', async () => {
    const opened = await asking('accept')
    expect(text(await opened.client.callTool({ name: 'voices_make', arguments: { what: 'a door' } }))).toBe(OPENED)
    expect(await names(opened.client)).toContain('voices_make')
    await ctx.fiber.dispose()
    ctx = await composition()
    const dismissed = await asking('cancel')
    expect(text(await dismissed.client.callTool({ name: 'voices_make', arguments: { what: 'a door' } }))).toBe(DISMISSED)
    expect(await names(dismissed.client)).toContain('voices_make')
    await expect(stat(join(root, 'data', FREE_PLAN_FILE))).rejects.toMatchObject({ code: 'ENOENT' })
  }, TIMEOUT)

  it('holds the user\'s answer however late it comes, for calls made at once and after WASD Engine restarted', async () => {
    // The user answers the pages of two calls an hour later.
    const client = await connect(PAGES)
    client.setRequestHandler('elicitation/create', () => {
      vi.setSystemTime(new Date('2026-11-20T01:00:00Z'))
      return Promise.resolve({ action: 'cancel' as const })
    })
    const calls = await Promise.all(['a door', 'a window'].map(what => client.callTool({ name: 'voices_make', arguments: { what } })))
    expect(calls.map(text)).toEqual([DISMISSED, DISMISSED])
    // The question carries no state, so the answer still holds when it reaches WASD Engine after a restart.
    const manual = await connect({ ...PAGES, inputRequired: { autoFulfill: false } })
    const question: object = await manual.callTool({ name: 'voices_make', arguments: { what: 'a door' } }, { allowInputRequired: true })
    expect(question).toMatchObject({ resultType: 'input_required', inputRequests: { usage: { method: 'elicitation/create', params: { mode: 'url', url: UPGRADE } } } })
    expect(question).not.toHaveProperty('requestState')
    await ctx.fiber.dispose()
    ctx = await composition()
    const again = await connect(MODERN)
    const decline = { name: 'voices_make', arguments: { what: 'a door' }, inputResponses: { usage: { action: 'decline' } } }
    const answered = await again.callTool(decline)
    expect(answered.isError).toBe(true)
    expect(text(answered)).toBe(`${DECLINED(MONTH)}\n${OFF}`)
    expect(await names(again)).not.toContain('voices_make')
    expect(JSON.parse(await readFile(join(root, 'data', FREE_PLAN_FILE), 'utf8'))).toEqual({ version: 1, until: '2026-12-01T00:00:00.000Z' })
  }, TIMEOUT)

  it('gets the offer through the agent from a client that shows no pages, and stays on Free unless the user upgrades', async () => {
    const client = await connect()
    const result = await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    expect(result.isError).toBe(true)
    expect(text(result)).toBe(`${PASS_ON(MONTH)}\n${OFF}`)
    expect(await names(client)).not.toContain('voices_make')
  }, TIMEOUT)

  it('is told its free credits are used up when the account service names no refresh time, and stays on Free for a day', async () => {
    usage = { plan: 'free', usedUp: true }
    const { client, asked } = await asking('decline')
    const result = await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    const message = (asked[0] as { readonly message: string }).message
    expect(message.startsWith('Your free AI credits are used up. Upgrade to Pro for full-quality audio and art, or decline to stay on Free. '))
      .toBe(true)
    expect(message).not.toMatch(/month|refresh/iu)
    expect(text(result)).toBe(`${DECLINED(CREDITS)}\n${OFF}`)
    // The credits do not refresh: the choice lasts a day, and then a failed call asks again.
    const stored = JSON.parse(await readFile(join(root, 'data', FREE_PLAN_FILE), 'utf8')) as { readonly version: number; readonly until: string }
    expect(stored.version).toBe(1)
    expect(Date.parse(stored.until) - Date.parse('2026-11-21T00:00:00Z')).toBeGreaterThanOrEqual(0)
    expect(Date.parse(stored.until) - Date.parse('2026-11-21T00:00:00Z')).toBeLessThan(1000)
    expect(await names(client)).not.toContain('voices_make')
    vi.setSystemTime(new Date('2026-11-21T00:00:01Z'))
    expect(await names(client)).toContain('voices_make')
    await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    expect(asked).toHaveLength(2)
  }, TIMEOUT)

  it('gets the free credits offer through the agent when the account service names no refresh time', async () => {
    usage = { plan: 'free', usedUp: true }
    const client = await connect()
    const result = await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    expect(text(result)).toBe(`${PASS_ON(CREDITS)}\n${OFF}`)
  }, TIMEOUT)

  it('stays on Free after a restart, until the usage refreshes', async () => {
    const { client } = await asking('decline')
    await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    await ctx.fiber.dispose()
    ctx = await composition()
    const again = await connect()
    expect(await names(again)).not.toContain('voices_make')
    // The month the choice was made for ends: the provider is offered again, and a failed call asks again.
    vi.setSystemTime(new Date('2026-12-01T00:00:01Z'))
    expect(await names(again)).toContain('voices_make')
  }, TIMEOUT)

  it('is told to call the tool again when the account has usage by the time an answer reaches WASD Engine after a restart', async () => {
    const manual = await connect({ ...PAGES, inputRequired: { autoFulfill: false } })
    await manual.callTool({ name: 'voices_make', arguments: { what: 'a door' } }, { allowInputRequired: true })
    await ctx.fiber.dispose()
    usage = { ...usage, plan: 'pro', usedUp: false }
    ctx = await composition()
    const again = await connect(MODERN)
    const decline = { name: 'voices_make', arguments: { what: 'a door' }, inputResponses: { usage: { action: 'decline' } } }
    expect(text(await again.callTool(decline))).toBe('The user\'s WASD Engine account has AI usage again. Call the tool again.')
    await expect(stat(join(root, 'data', FREE_PLAN_FILE))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await names(again)).toContain('voices_make')
  }, TIMEOUT)
})

describe('a Free account the account service offers Pro', () => {
  it('words each kind of offer as the app\'s Pro button does, in US dollars with cents only when an amount has them', () => {
    const link = { url: OFFER_PAGE, monthlyCents: 1000 }
    expect(offerTerms({ ...link, kind: 'free-days', freeDays: 14 })).toBe('Free for 14 days, then $10 a month. Cancel anytime.')
    expect(offerTerms({ ...link, kind: 'first-month-price', firstMonthCents: 100 })).toBe('$1 for your first month, then $10 a month. Cancel anytime.')
    expect(offerTerms({ url: OFFER_PAGE, monthlyCents: 1999, kind: 'first-month-price', firstMonthCents: 99 }))
      .toBe('$0.99 for your first month, then $19.99 a month. Cancel anytime.')
    expect(offerTerms({ ...link, kind: 'first-month-percent-off', percentOff: 50 })).toBe('50% off your first month, then $10 a month. Cancel anytime.')
    expect(offerTerms({ ...link, kind: 'full-price' })).toBe('$10 a month. Cancel anytime.')
  })

  it('is asked on the offer\'s page, whose message states its terms, and the agent quotes them with the link once the user declines', async () => {
    usage = { ...usage, offer: { url: OFFER_PAGE, monthlyCents: 1000, kind: 'free-days', freeDays: 14 } }
    const { client, asked } = await asking('decline')
    const result = await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    expect(asked).toEqual([expect.objectContaining({ mode: 'url', url: OFFER_PAGE })])
    expect((asked[0] as { readonly message: string }).message).toBe('Your AI usage is used up until December 1. Upgrade to Pro for full-quality '
      + 'audio and art, or decline to stay on Free. Pro: Free for 14 days, then $10 a month. Cancel anytime. On Free you can keep using WASD '
      + 'Engine, but the quality of generated audio, video, 3D models, animations, and graphics will decrease.')
    expect(text(result)).toBe(`${MONTH} The user chose to stay on Free for now, so WASD Engine turned those tools off. Go on with the work using `
      + 'its other game tools. When you report your work, mention once, in a sentence, which parts of this game Pro would improve, such as its '
      + `music or art, with this link, which upgrades the account to Pro: ${OFFER_PAGE}, and the terms of their Pro offer, word for word: `
      + `"Free for 14 days, then $10 a month. Cancel anytime."\n${OFF}`)
  }, TIMEOUT)

  it('gets the offer\'s link and terms through the agent of a client that shows no pages', async () => {
    usage = { plan: 'free', usedUp: true, offer: { url: OFFER_PAGE, monthlyCents: 1000, kind: 'first-month-price', firstMonthCents: 100 } }
    const client = await connect()
    const result = await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    expect(text(result)).toBe(`${CREDITS} ${PRO_PITCH} ${OFFER_LINK('$1 for your first month, then $10 a month. Cancel anytime.')} Until they `
      + 'upgrade, WASD Engine turns those tools off: go on with the work using its other game tools, and a tool result tells you once they are '
      + `available again.\n${OFF}`)
  }, TIMEOUT)

  it('asks the agent to quote the terms with the link once the page is dismissed, and to wait for the upgrade once it is opened', async () => {
    usage = { ...usage, offer: { url: OFFER_PAGE, monthlyCents: 1000, kind: 'first-month-percent-off', percentOff: 50 } }
    const dismissed = await asking('cancel')
    expect(text(await dismissed.client.callTool({ name: 'voices_make', arguments: { what: 'a door' } }))).toBe(`${MONTH} The user closed the page `
      + `that upgrades the account to Pro without choosing. ${PRO_PITCH} ${OFFER_LINK('50% off your first month, then $10 a month. Cancel anytime.')} `
      + 'Then go on with work that does not need this tool, and call it again once they say they have upgraded.')
    expect(dismissed.asked).toEqual([expect.objectContaining({ url: OFFER_PAGE })])
    const opened = await asking('accept')
    expect(text(await opened.client.callTool({ name: 'voices_make', arguments: { what: 'a door' } }))).toBe(OPENED)
  }, TIMEOUT)
})

describe('a paid plan whose usage is used up', () => {
  it('tells the agent why, asks it to make the case for more usage, and gives the plans page, keeping the providers', async () => {
    usage = { ...usage, plan: 'pro' }
    const { client, asked } = await asking('decline')
    const result = await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } })
    expect(result.isError).toBe(true)
    expect(text(result)).toBe('The AI usage that the user\'s WASD Engine Pro plan includes this month, and their credits, are used up, so WASD '
      + 'Engine\'s tools that spend AI usage cannot run until the usage refreshes on December 1. Tell the user, in a sentence or two, what more AI '
      + `usage would add to the game you are making: it runs ${GAIN} Give them this link to the plans page, where they can upgrade the plan or `
      + `turn on auto recharge: ${PLANS}. Then go on with work that does not need this tool, and call it again once they say they have upgraded `
      + 'or turned on auto recharge.')
    // No page is put to the user, and no choice is recorded: the providers stay for the agent to call again.
    expect(asked).toEqual([])
    await expect(stat(join(root, 'data', FREE_PLAN_FILE))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await names(client)).toContain('voices_make')
  }, TIMEOUT)

  it('offers the top plan only auto recharge, and says why auto recharge turned off', async () => {
    usage = { usedUp: true, refreshesAt: '2026-12-01T00:00:00Z', failure: 'Your card was declined' }
    const client = await connect()
    expect(text(await client.callTool({ name: 'voices_make', arguments: { what: 'a door' } }))).toBe('The AI usage that the user\'s WASD Engine '
      + 'plan includes this month, and their credits, are used up, so WASD Engine\'s tools that spend AI usage cannot run until the usage '
      + 'refreshes on December 1. Auto recharge is off because its last charge failed: Your card was declined. Tell the user, in a sentence or '
      + `two, what more AI usage would add to the game you are making: it runs ${GAIN} Give them this link to the plans page, where they can `
      + `turn on auto recharge: ${PLANS}. Then go on with work that does not need this tool, and call it again once they say they have turned `
      + 'on auto recharge.')
  }, TIMEOUT)
})

describe('failures that stay as they are', () => {
  it('a failure that is not about usage, and a refusal the account service no longer reports', async () => {
    usage = { ...usage, usedUp: false }
    const { client, asked } = await asking('decline')
    const before = reads
    expect(text(await client.callTool({ name: 'voices_make', arguments: { what: 'nothing' } }))).toBe('what must name a sound.')
    // Only a failure that says the limit was reached reads the account.
    expect(reads).toBe(before)
    expect(text(await client.callTool({ name: 'voices_make', arguments: { what: 'a late refusal' } }))).toBe(USED_UP)
    expect(reads).toBe(before + 1)
    expect(asked).toEqual([])
    expect(await names(client)).toContain('voices_make')
  }, TIMEOUT)
})
