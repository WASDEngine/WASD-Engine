/**
 * What the multiplayer tool groups share: the player limits, the schemas of their values, the account and game a call
 * acts for, and the text and JSON of servers, sizes, plans, and estimates.
 */
import { stat } from 'node:fs/promises'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { linkedGame } from './game-link.ts'
import {
  formatPrice, MultiplayerApi, MultiplayerError, type PendingServer, type ServerGrant, type ServerPlans, type ServerRecord,
  type ServerSize,
} from './multiplayer-api.ts'
import type { SizeEstimate } from './multiplayer-test.ts'
import type { ApprovalAnswer, MultiplayerToolHost } from './multiplayer-tools.ts'
import type { SiteAccess } from './site-client.ts'

/** Most players a player-hosted session takes: the host's game connects to every other player. */
export const MAX_LOBBY_PLAYERS = 16

/** Most players one dedicated server may name in the add-on's configuration. */
export const MAX_SERVER_PLAYERS = 500

/** The longest time that the instances of one `wasd_multiplayer_test` call take to start, run, and stop, in seconds. */
export const TEST_SECONDS = 5 * 60

/** A required string field. */
export const STRING = { type: 'string', required: true } as const

/** A required integer field. */
export const INTEGER = { type: 'integer', required: true } as const

/** A required boolean field. */
export const BOOLEAN = { type: 'boolean', required: true } as const

/** A required JSON field. */
export const JSON_VALUE = { type: 'json', required: true } as const

/** The text a result asks the agent to pass on to the user. */
export const FOR_USER = { type: 'string', required: true, description: 'Plain text to pass on to the user.' } as const

/** The server argument of the tools that act on one server. */
export const SERVER = { type: 'string', description: 'Server id from wasd_server_status. Default: the game\'s only server.' } as const

/**
 * The text a result shows the model: what to pass on to the user, then any further lines.
 * @param value - the result value.
 * @param extra - further lines.
 * @returns the text block.
 */
export function text(value: { readonly for_user: string }, extra: readonly string[] = []): [{ type: 'text'; text: string }] {
  return [{ type: 'text', text: [value.for_user, ...extra].join('\n') }]
}

/**
 * The site's host, for prompts that name where the user confirms.
 * @param url - a page of the site.
 * @returns its host, or the URL itself when it does not parse.
 */
export function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host : url
}

/**
 * The signed-in API.
 * @param host - what the tools run on.
 * @param signal - cancellation.
 * @returns the API client and the sign-in.
 * @throws {MultiplayerError} that asks the user to sign in.
 */
export async function signedIn(
  host: MultiplayerToolHost, signal: AbortSignal,
): Promise<{ readonly api: MultiplayerApi; readonly access: SiteAccess }> {
  const access = await host.access()
  if (access === undefined) throw new MultiplayerError('WASD Engine is signed out, and servers belong to a WASD Engine account. Ask the user to sign in to WASD Engine, then try again.')
  return { api: new MultiplayerApi(access, host.fetch, signal), access }
}

/**
 * The public sizes, read with the sign-in when there is one.
 * @param host - what the tools run on.
 * @param signal - cancellation.
 * @returns the plans.
 */
export async function readPlans(host: MultiplayerToolHost, signal: AbortSignal): Promise<ServerPlans> {
  const access = await host.access() ?? { origin: await host.siteOrigin(), token: '' }
  return await new MultiplayerApi(access, host.fetch, signal).plans()
}

/**
 * The signed-in account's game of the project on its site.
 * @param projectDir - the project folder.
 * @param access - the sign-in.
 * @returns the game's id and title.
 * @throws {MultiplayerError} that asks for a first release.
 */
export async function releasedGame(projectDir: string, access: SiteAccess): Promise<{ readonly id: string; readonly title: string }> {
  const game = await linkedGame(projectDir, access.origin, access.account)
  if (game === undefined) {
    throw new MultiplayerError('This project has no game on WASD Engine yet. Release it once with wasd_release_game: servers and lobby statistics belong to a released game, and each release uploads the server build.')
  }
  return { id: game.id, title: game.title }
}

/**
 * The calling project's released game, with an API client of the signed-in account.
 * @param host - the tools' host.
 * @param project - the `project` argument.
 * @param exec - the tool call.
 * @returns the client, the game, the project folder, and the sign-in.
 * @throws {MultiplayerError} when WASD Engine is signed out or the project has no released game.
 */
export async function releasedGameOf(host: MultiplayerToolHost, project: string | undefined, exec: ToolRunContext): Promise<{
  readonly api: MultiplayerApi
  readonly access: SiteAccess
  readonly projectDir: string
  readonly game: { readonly id: string; readonly title: string }
}> {
  const projectDir = await host.project(project, exec)
  const { api, access } = await signedIn(host, exec.signal)
  return { api, access, projectDir, game: await releasedGame(projectDir, access) }
}

/**
 * The server a call names, or the game's only one.
 * @param api - the signed-in API.
 * @param gameId - the game.
 * @param requested - the server the call names, if any.
 * @returns the server.
 * @throws {MultiplayerError} when the named server belongs to another game, or the call names none and the game has
 * none or several.
 */
export async function chooseServer(api: MultiplayerApi, gameId: string, requested: string | undefined): Promise<ServerRecord> {
  if (requested !== undefined) {
    const server = await api.server(requested)
    if (server.game_id !== gameId) throw new MultiplayerError(`The server ${requested} belongs to another game; call wasd_server_status for this game's servers.`)
    return server
  }
  const servers = (await api.servers(gameId)).filter(server => server.state !== 'deleted')
  if (servers.length === 1) return servers[0] as ServerRecord
  if (servers.length === 0) throw new MultiplayerError('This game has no servers. wasd_server_plans lists the sizes; create one with wasd_server_create once the user picks a size.')
  throw new MultiplayerError(`This game has ${String(servers.length)} servers; pass server, one of: ${servers.map(server => `${server.id} (${server.name})`).join(', ')}.`)
}

/** How servers sleep, for a site that does not say: older sites ran every server all the time. */
export const SLEEP_FALLBACK = 'A server may sleep while nobody plays and wake when a player joins.'

/**
 * A server state as people read it.
 * @param state - the state the site reports, such as `stopped_bandwidth`.
 * @returns the words for it; a state this package does not know as the site wrote it.
 */
export function describeState(state: string): string {
  switch (state) {
    case 'awaiting_confirmation': return 'waiting for the user to confirm on the site'
    case 'waiting_for_build': return 'waiting for a release with a server build'
    case 'waiting_for_capacity': return 'waiting for one of WASD Engine\'s machines; starting a new one takes a few minutes'
    case 'starting': return 'starting'
    case 'running': return 'running'
    case 'sleeping': return 'asleep with no players; a joining player wakes it'
    case 'stopped': return 'stopped'
    case 'stopped_bandwidth': return 'stopped until its bandwidth allowance resets'
    case 'suspended': return 'suspended: no paid size or free server covers it'
    case 'crashed': return 'crashed, restarting'
    case 'deleted': return 'deleted'
    default: return state
  }
}

function gigabytes(bytes: number): string {
  const value = bytes / 1e9
  return value >= 100 ? `${String(Math.round(value))} GB` : `${value.toFixed(1)} GB`
}

/**
 * One server as a line of a result.
 * @param server - the server.
 * @returns the line.
 */
export function serverLine(server: ServerRecord): string {
  const parts = [`${server.name} (${server.size}, ${server.id}): ${describeState(server.state)}`]
  if (server.included === true) parts.push('free: the server that the account\'s plan includes')
  else if (server.granted === true) parts.push('free: one of the free servers WASD Engine gave the account')
  if (server.players_online !== null && server.players_online !== undefined) parts.push(`${String(server.players_online)} playing`)
  if (server.version !== null && server.version !== undefined) parts.push(`version ${String(server.version)}`)
  if (server.bandwidth !== null && server.bandwidth !== undefined) {
    parts.push(`bandwidth ${String(Math.round(server.bandwidth.percent))}% of ${gigabytes(server.bandwidth.allowance_bytes)} this month`)
  }
  if (server.storage !== null && server.storage !== undefined) parts.push(`storage ${gigabytes(server.storage.used_bytes)} of ${gigabytes(server.storage.limit_bytes)}`)
  if (server.address !== null && server.address !== undefined) parts.push(`address ${server.address}`)
  if (server.always_on === true) parts.push('Always on: stays up without players')
  else if (typeof server.sleeps_after_minutes === 'number') {
    const minutes = server.sleeps_after_minutes
    parts.push(`sleeps after ${String(minutes)} ${minutes === 1 ? 'minute' : 'minutes'} without players`)
  }
  if (server.pending !== null && server.pending !== undefined) parts.push(`waiting for confirmation at ${server.pending.confirm_url}`)
  return parts.join('; ')
}

/**
 * One server as a result value holds it.
 * @param server - the server.
 * @returns its fields.
 */
export function serverJson(server: ServerRecord): JsonValue {
  return JSON.parse(JSON.stringify(server)) as JsonValue
}

/** A number of processor cores as people read it. */
function cores(count: number): string {
  return `${String(count)} core${count === 1 ? '' : 's'}`
}

/**
 * One size as a line of a result.
 * @param size - the size.
 * @param currency - the plans' currency.
 * @returns the line.
 */
export function sizeLine(size: ServerSize, currency: string): string {
  return `${size.name} (${size.id}): ${formatPrice(size.price_cents, currency)} a month; about ${String(size.players_at_once)} players at once and ${size.player_hours_per_month.toLocaleString('en-US')} player-hours a month; `
    + `${cores(size.cpu.guaranteed_cores)} guaranteed, bursts to ${cores(size.cpu.burst_cores)}; ${String(size.ram_mb)} MB RAM; ${String(size.bandwidth_gb)} GB bandwidth a month; ${String(size.storage_gb)} GB storage`
}

/**
 * A size of the plans by its id.
 * @param plans - the plans.
 * @param id - the size's id.
 * @returns the size.
 * @throws {MultiplayerError} that lists the sizes when there is none of that id.
 */
export function findSize(plans: ServerPlans, id: string): ServerSize {
  const size = plans.sizes.find(candidate => candidate.id === id)
  if (size === undefined) throw new MultiplayerError(`There is no server size ${JSON.stringify(id)}; the sizes are ${plans.sizes.map(candidate => candidate.id).join(', ')}.`)
  return size
}

/**
 * Mark the branch of a closed union that no member reaches.
 * @param value - the impossible value, which the type checker rules out.
 * @returns never; it always throws.
 */
export function assertNever(value: never): never {
  throw /* plain-error: no member of the closed union reaches this. */ new Error(`unexpected value ${JSON.stringify(value)}`)
}

/**
 * A server of the account's that covers a game's server with nothing more to pay: one the account pays for already and
 * no game uses (`paid`), one that WASD Engine gave the account (`given`), or the one that its plan, of this name,
 * includes (`plan`). The last two are free.
 */
export type ServerCover =
  | { readonly kind: 'paid' }
  | { readonly kind: 'given' }
  | { readonly kind: 'plan'; readonly plan: string }

/**
 * The server of the account's that a request awaiting confirmation holds.
 * @param plans - the plans, read with the sign-in.
 * @param pending - the request, as the site reports it.
 * @returns undefined when confirming it is a purchase.
 */
export function pendingCover(plans: ServerPlans, pending: NonNullable<ServerRecord['pending']>): ServerCover | undefined {
  if (pending.paid === true) return { kind: 'paid' }
  if (pending.granted !== true) return undefined
  return pending.included === true && plans.included != null ? { kind: 'plan', plan: plans.included.plan_name } : { kind: 'given' }
}

/**
 * The result fields that say what covers a server: `free`, or `already_paid`; neither for a purchase.
 * @param cover - what covers it, if anything.
 * @returns the fields.
 */
export function coverFields(cover: ServerCover | undefined): { free?: true; already_paid?: true } {
  if (cover === undefined) return {}
  return cover.kind === 'paid' ? { already_paid: true } : { free: true }
}

/** Whether the server that the account's plan includes covers a server of a size: one of its own size, or a smaller one. */
function planCovers(plans: ServerPlans, size: string): boolean {
  const slots = (id: string | undefined): number | undefined => plans.sizes.find(candidate => candidate.id === id)?.slots
  const asked = slots(size)
  const included = slots(plans.included?.size)
  return asked !== undefined && included !== undefined && asked <= included
}

/**
 * The server of the account's that covers a new server of a size, or a server's change to that size, in the order the
 * site takes them: one of that size that the account pays for and no game uses, one of that size that WASD Engine gave
 * the account, else the one its plan includes, which a server that it covers now keeps at every size it covers. One that
 * the server's own pending request holds is no longer counted as left, but a new request replaces that one and takes it
 * over: the one held for the same size, and the plan's for every size it covers. The site, which knows the account's
 * other servers and requests, has the last word ({@link answeredCover}).
 * @param plans - the sizes, read with the sign-in.
 * @param size - the size id.
 * @param server - the server that changes to the size, as the site reports it; absent for a new one.
 * @returns undefined when none is left for it, or the site sent none.
 */
export function coverFor(plans: ServerPlans, size: string, server?: ServerRecord): ServerCover | undefined {
  const own = server?.pending ?? undefined
  const held = own === undefined ? undefined : pendingCover(plans, own)
  if (held !== undefined && own?.kind === 'resize' && own.size === size) return held
  if ((plans.unused_paid?.find(unused => unused.size === size)?.available ?? 0) > 0) return { kind: 'paid' }
  const plan = plans.included ?? undefined
  // The count of the plan's own size has the plan's server in it.
  const left = plans.grants?.find(grant => grant.size === size)?.available ?? 0
  if (left > (plan?.size === size ? plan.available : 0)) return { kind: 'given' }
  if (plan === undefined || !planCovers(plans, size)) return undefined
  const free = plan.available > 0 || server?.included === true || held?.kind === 'plan'
  return free ? { kind: 'plan', plan: plan.plan_name } : undefined
}

/**
 * The server of the account's that covers a purchase or a change of size, as the site's answer to the request says.
 * @param plans - the plans, read with the sign-in.
 * @param answer - the site's answer.
 * @param expected - what {@link coverFor} expected, for a site that does not say.
 * @returns undefined when confirming the request is a purchase.
 */
export function answeredCover(plans: ServerPlans, answer: PendingServer, expected: ServerCover | undefined): ServerCover | undefined {
  const { pending } = answer.server
  return pending?.granted == null ? expected : pendingCover(plans, pending)
}

/**
 * How many of the account's servers that would cover a size with nothing more to pay its requests awaiting confirmation
 * hold.
 * @param plans - the plans.
 * @param size - the size id.
 * @returns 0 also for a site that does not say.
 */
export function heldCovers(plans: ServerPlans, size: string): number {
  const paid = plans.unused_paid?.find(unused => unused.size === size)?.reserved ?? 0
  const free = plans.grants?.find(grant => grant.size === size)?.reserved ?? 0
  const plan = plans.included != null && plans.included.size !== size && planCovers(plans, size) ? plans.included.reserved : 0
  return paid + free + plan
}

/**
 * The free servers that WASD Engine gave the account, by size, without the one its plan includes, which the site counts
 * with its size.
 * @param plans - the plans.
 * @returns the sizes with at least one.
 */
export function givenServers(plans: ServerPlans): ServerGrant[] {
  const plan = plans.included
  return (plans.grants ?? []).map((grant) => {
    if (grant.size !== plan?.size) return grant
    return {
      ...grant,
      granted: grant.granted - 1,
      in_use: grant.in_use - plan.in_use,
      ...grant.reserved === undefined ? {} : { reserved: grant.reserved - plan.reserved },
      available: grant.available - plan.available,
    }
  }).filter(grant => grant.granted > 0)
}

/** What the server that the account's plan includes covers, and whether it is left; undefined on a plan without one. */
function includedServerLine(plans: ServerPlans): string | undefined {
  const plan = plans.included
  if (plan == null) return undefined
  const includes = `The account's ${plan.plan_name} plan includes a ${plan.size_name} game server`
  if (plan.in_use > 0) return `${includes}, which one of its servers uses.`
  if (plan.reserved > 0) return `${includes}, which a request awaiting confirmation holds until it is confirmed, cancelled, or expires.`
  const names = plans.sizes.filter(size => planCovers(plans, size.id)).map(size => size.name)
  return `${includes}, which no server uses yet: a ${names.join(' or ')} server is free if the plan's is still unused when the user confirms on the site.`
}

/**
 * The line of a result that says which sizes the account's own servers cover with nothing more to pay, and how many of
 * them requests awaiting confirmation hold: those it pays for that no game uses, the one its plan includes, and those
 * WASD Engine gave it.
 * @param plans - the plans.
 * @returns the line, or undefined when the account has none.
 */
export function coveringServersLine(plans: ServerPlans): string | undefined {
  const lines = [unusedPaidLine(plans), includedServerLine(plans), givenServersLine(plans)].filter(line => line !== undefined)
  return lines.length === 0 ? undefined : lines.join(' ')
}

/** How many servers of a size there are, how many are left, and how many requests awaiting confirmation hold. */
function sizeCount(plans: ServerPlans, size: string, count: number, available: number, held: number): string {
  const name = plans.sizes.find(candidate => candidate.id === size)?.name ?? size
  let holds = ''
  if (held === 1) holds = '; 1 held by a request awaiting confirmation'
  else if (held > 1) holds = `; ${String(held)} held by requests awaiting confirmation`
  return `${String(count)} ${name} (${String(available)} left${holds})`
}

/** The servers that the account pays for and no game uses, as {@link coveringServersLine} says them; undefined without any. */
function unusedPaidLine(plans: ServerPlans): string | undefined {
  const unused = plans.unused_paid ?? []
  if (unused.length === 0) return undefined
  const parts = unused.map(({ size, reserved, available }) => sizeCount(plans, size, reserved + available, available, reserved))
  return `Unused servers this account already pays for: ${parts.join(', ')}. A server of a size with one left adds nothing to the bill while one is still left when the user confirms it on the site.`
}

/** The free servers that WASD Engine gave the account, as {@link coveringServersLine} says them; undefined without any. */
function givenServersLine(plans: ServerPlans): string | undefined {
  const grants = givenServers(plans)
  if (grants.length === 0) return undefined
  const parts = grants.map(grant => sizeCount(plans, grant.size, grant.granted, grant.available, grant.reserved ?? 0))
  const holding = grants.some(grant => (grant.reserved ?? 0) > 0)
    ? ' A request awaiting confirmation holds a free server of its size until it is confirmed, cancelled, or expires.'
    : ''
  return `Free servers WASD Engine gave this account: ${parts.join(', ')}. A server of a size with one left is free while one is still left when the user confirms it on the site.${holding}`
}

/**
 * What a size costs while a server of the account's is left that covers it.
 * @param size - the size.
 * @param price - the size's monthly price.
 * @param cover - the server that covers it.
 * @returns the sentence.
 */
export function coveredWhileLeft(size: string, price: string, cover: ServerCover): string {
  switch (cover.kind) {
    case 'paid': return `covered by an unused ${size} server your account already pays for, so nothing more is charged while one is still unused when you confirm; if none is by then, the page shows its price, ${price} a month, instead.`
    case 'given': return `free while one of the free ${size} servers WASD Engine gave this account is left when you confirm; if none is left by then, the page shows its price, ${price} a month, instead.`
    case 'plan': return `included with your ${cover.plan} plan while no other server uses the one it includes when you confirm; if one does by then, the page shows its price, ${price} a month, instead.`
    default: return assertNever(cover)
  }
}

/**
 * What the confirmation page says of a size that a server of the account's would cover.
 * @param size - the size.
 * @param cover - the server that covers it.
 * @returns the sentence.
 */
export function coveredOnConfirm(size: string, cover: ServerCover): string {
  switch (cover.kind) {
    case 'paid': return `your account already pays for an unused ${size} server, so nothing more is charged while one is still unused when you confirm.`
    case 'given': return `it is free while one of your free ${size} servers is left when you confirm.`
    case 'plan': return `it is included with your ${cover.plan} plan while no other server uses the one it includes when you confirm.`
    default: return assertNever(cover)
  }
}

/**
 * What a result says when the user did not approve a step.
 * @param answer - the user's answer.
 * @param what - the step.
 * @returns the sentence.
 */
export function notApproved(answer: Exclude<ApprovalAnswer, 'approved'>, what: string): string {
  switch (answer) {
    case 'declined': return `The user declined, so nothing was ${what}.`
    case 'cancelled': return `The question was cancelled, so nothing was ${what}.`
    case 'unavailable': return `WASD Engine could not ask the user, so nothing was ${what}. Ask the user in the conversation, then call the tool again.`
    default: return assertNever(answer)
  }
}

/**
 * The ways a game can run its multiplayer, with what each costs under the plans.
 * @param plans - the plans.
 * @returns the modes as a result value holds them.
 */
export function modes(plans: ServerPlans | undefined): JsonValue[] {
  const cheapest = plans === undefined || plans.sizes.length === 0
    ? undefined
    : plans.sizes.reduce((left, right) => left.price_cents <= right.price_cents ? left : right)
  const smallest = plans?.sizes[0]
  const largest = plans?.sizes.at(-1)
  const region = plans?.region.name ?? 'one region'
  const policy = plans === undefined
    ? 'Each size has a monthly bandwidth allowance; the owner gets emails as it runs low, and at 100% the server stops for the rest of its billing month.'
    : `Each size has a monthly bandwidth allowance; the owner gets emails at ${plans.bandwidth_policy.emails_at_percent.map(percent => `${String(percent)}%`).join(', ')}. ${plans.bandwidth_policy.at_limit}`
  return [
    {
      id: 'player_hosted',
      name: 'Player-hosted',
      cost: 'Free for the developer and the players; WASD Engine brokers the connection as a free service.',
      best_for: 'Co-op and party games with friends, such as Left 4 Dead or Age of Empires style lobbies.',
      players: `2 to 8 is comfortable, ${String(MAX_LOBBY_PLAYERS)} at most.`,
      tradeoffs: [
        'One player\'s game hosts the session, in a browser or a desktop build; WASD Engine still brokers the connection: it runs the lobbies and their codes, connects each player to the host, and relays connections that cannot go direct.',
        'The free relay has a monthly fair-use amount per game; past it, players whose networks block a direct connection cannot join until the next month.',
        'A host playing in a browser has to keep the game\'s tab open and in front: browsers pause hidden tabs, which pauses the game for everyone.',
        'The session ends when the host leaves.',
        'The host\'s upload speed limits how many can join.',
        'The host\'s game decides what happens, so the host can cheat; fine for co-op, not for ranked play.',
        'Players can see each other\'s IP addresses unless their connection is relayed.',
      ],
    },
    {
      id: 'dedicated',
      name: 'Dedicated server',
      cost: cheapest === undefined ? 'A monthly price per server, by size.' : `From ${formatPrice(cheapest.price_cents, plans?.currency ?? 'usd')} a month per server, by size.`,
      best_for: 'Persistent worlds and larger games, such as a Minecraft-style server or a small MMO.',
      players: smallest === undefined || largest === undefined ? 'From about 10 players at once, by size.' : `About ${String(smallest.players_at_once)} to ${String(largest.players_at_once)} players at once, by size.`,
      tradeoffs: [
        `WASD Engine runs the game's server build, and anyone can join at any time. ${plans?.sleep?.summary ?? SLEEP_FALLBACK}`,
        'The server decides what happens, which makes cheating harder; players cannot see each other\'s IP addresses.',
        `Servers run in ${region}; players far from it notice more delay.`,
        policy,
        'Buying needs a valid payment method on the WASD Engine account, and the user confirms every purchase on the site.',
      ],
    },
  ]
}

/**
 * A value as the JSON a tool result stores.
 * @param value - the value.
 * @returns the same fields as JSON.
 */
export function json(value: object): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

/**
 * The bandwidth estimates as a result value holds them.
 * @param estimates - the estimates.
 * @returns their fields.
 */
export function estimatesJson(estimates: readonly SizeEstimate[]): JsonValue {
  return estimates.map(estimate => ({
    size: estimate.size, player_hours_per_month: estimate.playerHoursPerMonth, holds_test: estimate.holdsTest,
  }))
}

/**
 * Whether a path holds a file.
 * @param path - absolute path.
 * @returns false also when nothing readable is there.
 */
export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    // A missing or unreadable path is no file.
    return false
  }
}
