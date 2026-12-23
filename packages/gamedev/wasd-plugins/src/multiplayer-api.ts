/**
 * The WASD Engine site's multiplayer API as the multiplayer tools call it: the public server sizes
 * (`GET /api/v1/servers/plans`, which also lists the account's free servers, the one its plan includes among them, and
 * those it pays for that no game uses, when read with its sign-in), a game's dedicated servers (`/api/v1/servers`),
 * server builds
 * (`POST /api/v1/games/<id>/server-builds`), and the player-hosted lobby statistics (`GET /api/v1/play/stats`). Calls
 * carry the signed-in token in `x-dsh-auth-token`, never follow redirects, and turn the site's refusals into
 * {@link MultiplayerError}s whose messages say what the user or the agent can do. Prices and sizes always come from the
 * site, so the engine never states one of its own.
 * @module @deepseek-ai/dsh-wasd-plugins/src/multiplayer-api
 */
import { z } from 'zod'
import { SiteClient, type SiteAccess } from './site-client.ts'

/** A multiplayer call that could not finish; the message says what the user or the agent can do. */
export class MultiplayerError extends Error {
  override name = 'MultiplayerError'

  /**
   * @param message - what went wrong and what to do.
   * @param code - the site's error code, such as `servers_unavailable`, when it sent one.
   * @param options - the cause.
   */
  constructor(message: string, readonly code?: string, options?: ErrorOptions) {
    super(message, options)
  }
}

/** A player token of the signed-in account in one game. */
const PlayTokenJson = z.object({ token: z.string().startsWith('wpt1.') })

/** One server size, as the site sells it. */
export const ServerSize = z.object({
  id: z.string(),
  name: z.string(),
  price_cents: z.number().int(),
  interval: z.string(),
  slots: z.number(),
  cpu: z.object({ guaranteed_cores: z.number(), burst_cores: z.number() }),
  ram_mb: z.number(),
  bandwidth_gb: z.number(),
  storage_gb: z.number(),
  players_at_once: z.number(),
  player_hours_per_month: z.number(),
})
/** One server size, as the site sells it. */
export type ServerSize = z.infer<typeof ServerSize>

/** The signed-in account's free servers of one size: those WASD Engine gave it, and the one its plan includes. */
export const ServerGrant = z.object({
  size: z.string(),
  granted: z.number().int(),
  in_use: z.number().int(),
  // How many of them the account's requests awaiting confirmation hold, oldest first; sites before such holds send none.
  reserved: z.number().int().optional(),
  // How many more servers of the size the account creates free.
  available: z.number().int(),
})
/** The signed-in account's free servers of one size: those WASD Engine gave it, and the one its plan includes. */
export type ServerGrant = z.infer<typeof ServerGrant>

/**
 * The one server that the signed-in account's plan includes, which covers a server of its size or a smaller one. It
 * covers one of the account's servers (`in_use`), a request awaiting confirmation holds it (`reserved`), or it is left
 * (`available`): that one count is 1, and the others 0.
 */
export const IncludedServer = z.object({
  plan_name: z.string(),
  size: z.string(),
  size_name: z.string(),
  in_use: z.number().int(),
  reserved: z.number().int(),
  available: z.number().int(),
})
/** The one server that the signed-in account's plan includes. */
export type IncludedServer = z.infer<typeof IncludedServer>

/**
 * The servers of one size that the signed-in account pays for and no game uses, as after buying one on the site: the
 * next server of that size runs on one, with nothing more to pay.
 */
export const UnusedPaidServers = z.object({
  size: z.string(),
  // How many of them the account's requests awaiting confirmation hold, oldest first.
  reserved: z.number().int(),
  // How many more servers of the size add nothing to the bill.
  available: z.number().int(),
})
/** The servers of one size that the signed-in account pays for and no game uses. */
export type UnusedPaidServers = z.infer<typeof UnusedPaidServers>

/** The site's server sizes and the rules every size shares. */
export const ServerPlans = z.object({
  currency: z.string(),
  region: z.object({ id: z.string(), name: z.string() }),
  sizes: z.array(ServerSize),
  bandwidth_policy: z.object({ emails_at_percent: z.array(z.number()), at_limit: z.string() }),
  purchase: z.object({ requires: z.string() }),
  estimate_basis: z.string(),
  available: z.boolean(),
  // The signed-in account's free servers, the one its plan includes counted with its size; a site reads them only with
  // the sign-in, and sites before grants send none.
  grants: z.array(ServerGrant).optional(),
  // The server its plan includes, null on a plan without one; sites before plans included a server send none.
  included: IncludedServer.nullish(),
  // The servers it pays for that no game uses, only with the sign-in; sites that sell none ahead of a game send none.
  unused_paid: z.array(UnusedPaidServers).optional(),
  // How servers sleep without players and which sizes may stay on; sites before sleeping send none.
  sleep: z.object({
    after_minutes: z.number().int().nullish(),
    always_on_sizes: z.array(z.string()),
    summary: z.string(),
  }).optional(),
})
/** The site's server sizes and the rules every size shares. */
export type ServerPlans = z.infer<typeof ServerPlans>

const Pending = z.object({
  kind: z.string(),
  size: z.string().nullish(),
  confirm_url: z.string(),
  expires_at: z.string(),
  // Of a purchase, resize, or resumption: whether one of the account's free servers is held for what it asks for,
  // whether that is the one its plan includes, whether a server that the account pays for already is held for it
  // instead, and the monthly price it would then cost; sites before such holds send none of them.
  granted: z.boolean().nullish(),
  included: z.boolean().nullish(),
  paid: z.boolean().nullish(),
  price_cents: z.number().int().nullish(),
})

/** One dedicated server, as the site reports it. */
export const ServerRecord = z.object({
  id: z.string(),
  game_id: z.string(),
  name: z.string(),
  size: z.string(),
  size_name: z.string().nullish(),
  state: z.string(),
  address: z.string().nullish(),
  version: z.number().int().nullish(),
  players_online: z.number().int().nullish(),
  cpu_percent: z.number().nullish(),
  ram_mb: z.number().nullish(),
  bandwidth: z.object({
    used_bytes: z.number(),
    allowance_bytes: z.number(),
    percent: z.number(),
    period_start: z.string().nullish(),
    period_end: z.string().nullish(),
  }).nullish(),
  storage: z.object({ used_bytes: z.number(), limit_bytes: z.number() }).nullish(),
  last_backup_at: z.string().nullish(),
  price_cents: z.number().int().nullish(),
  // Whether one of the account's free servers covers it, its price_cents then being 0, and whether that is the one its
  // plan includes.
  granted: z.boolean().nullish(),
  included: z.boolean().nullish(),
  created_at: z.string().nullish(),
  always_on: z.boolean().nullish(),
  sleeps_after_minutes: z.number().int().nullish(),
  pending: Pending.nullish(),
})
/** One dedicated server, as the site reports it. */
export type ServerRecord = z.infer<typeof ServerRecord>

/** A request the person confirms on the site before anything is charged or deleted. */
export const PendingServer = z.object({ server: ServerRecord, confirm_url: z.string(), expires_at: z.string() })
/** A request the person confirms on the site before anything is charged or deleted. */
export type PendingServer = z.infer<typeof PendingServer>

const LogLine = z.object({ at: z.string().nullish(), stream: z.string(), text: z.string() })
/** One line of a server's log. */
export type ServerLogLine = z.infer<typeof LogLine>

const Backup = z.object({ id: z.string(), created_at: z.string().nullish(), bytes: z.number().nullish(), reason: z.string().nullish() })
/** One backup of a server's world. */
export type ServerBackup = z.infer<typeof Backup>

/**
 * The player-hosted lobbies of a released game. The relay's fair use (`soft_cap_bytes`, 0 for none) pauses the relay
 * for the game until `paused_until` once its traffic this month reaches it (`available: false`).
 */
export const LobbyStats = z.object({
  lobbies_open: z.number().int(),
  players_online: z.number().int(),
  relay: z.object({
    bytes_this_month: z.number(),
    soft_cap_bytes: z.number(),
    available: z.boolean().optional(),
    paused_until: z.string().nullish(),
  }),
  month: z.string(),
})
/** The player-hosted lobbies of a released game. */
export type LobbyStats = z.infer<typeof LobbyStats>

const ServerBuild = z.object({ version: z.number().int(), bytes: z.number(), sha256: z.string(), created_at: z.string().nullish() })
/** A stored server build. */
export type ServerBuild = z.infer<typeof ServerBuild>

/** Server actions the site performs. */
export type ServerAction = 'start' | 'stop' | 'restart' | 'backup' | 'restore'

/** The site's multiplayer API for one signed-in account, or for anyone where a route is public. */
export class MultiplayerApi {
  /**
   * @param access - the signed-in site; `token` may be empty for the public sizes.
   * @param fetchUrl - HTTP client.
   * @param signal - cancellation of every call.
   */
  private readonly site: SiteClient

  constructor(access: SiteAccess, fetchUrl: typeof fetch, signal: AbortSignal) {
    this.site = new SiteClient(access, fetchUrl, signal, {
      error: (message, code, options) => new MultiplayerError(message, code, options),
      again: 'try again',
      codes: {
        servers_unavailable: 'WASD Engine does not offer dedicated servers yet. Player-hosted multiplayer works without them.',
        multiplayer_unavailable: 'WASD Engine does not run player-hosted lobbies right now, so there are no lobby statistics. Try again later.',
      },
    })
  }

  /**
   * Mint a player token of the signed-in account for one game, which a started desktop build signs in with.
   * @param gameId - the game.
   * @returns the token.
   */
  async playToken(gameId: string): Promise<string> {
    const body = { data: JSON.stringify({ game_id: gameId }), type: 'application/json' }
    return (await this.site.json(await this.site.call('POST', '/api/v1/play/token', body), PlayTokenJson, 'sign you in to play online')).token
  }

  /**
   * Read the server sizes, which the site serves without a sign-in too.
   * @returns the server sizes and their prices, with the account's free servers when the sign-in came along.
   */
  async plans(): Promise<ServerPlans> {
    return await this.site.json(await this.site.call('GET', '/api/v1/servers/plans'), ServerPlans, 'read the server sizes')
  }

  /**
   * Ask for a new server; nothing is charged until the person confirms on the site.
   * @param gameId - the game.
   * @param size - the size id.
   * @param name - the server's name, when the call gives one.
   * @returns the pending server and its confirmation page.
   */
  async create(gameId: string, size: string, name: string | undefined): Promise<PendingServer> {
    const body = JSON.stringify({ game_id: gameId, size, ...name === undefined ? {} : { name } })
    return await this.site.json(await this.site.call('POST', '/api/v1/servers', { data: body, type: 'application/json' }), PendingServer, 'create the server')
  }

  /**
   * List the account's servers of a game.
   * @param gameId - the game.
   * @returns the account's servers of the game.
   */
  async servers(gameId: string): Promise<ServerRecord[]> {
    const response = await this.site.call('GET', `/api/v1/servers?${new URLSearchParams({ game_id: gameId }).toString()}`)
    return (await this.site.json(response, z.object({ servers: z.array(ServerRecord) }), 'list the servers')).servers
  }

  /**
   * Read one of the account's servers.
   * @param id - the server.
   * @returns the server.
   */
  async server(id: string): Promise<ServerRecord> {
    return (await this.site.json(await this.site.call('GET', `/api/v1/servers/${encodeURIComponent(id)}`), z.object({ server: ServerRecord }), 'read the server')).server
  }

  /**
   * Ask for a new size; nothing changes until the person confirms on the site.
   * @param id - the server.
   * @param size - the new size id.
   * @returns the pending change and its confirmation page.
   */
  async resize(id: string, size: string): Promise<PendingServer> {
    const response = await this.site.call('PATCH', `/api/v1/servers/${encodeURIComponent(id)}`, { data: JSON.stringify({ size }), type: 'application/json' })
    return await this.site.json(response, PendingServer, 'change the server\'s size')
  }

  /**
   * Ask to delete a server; nothing changes until the person confirms on the site.
   * @param id - the server.
   * @returns the pending deletion and its confirmation page.
   */
  async remove(id: string): Promise<PendingServer> {
    return await this.site.json(await this.site.call('DELETE', `/api/v1/servers/${encodeURIComponent(id)}`), PendingServer, 'delete the server')
  }

  /**
   * Start, stop, restart, back up, or restore a server.
   * @param id - the server.
   * @param action - the action.
   * @param backupId - the backup to restore.
   * @returns the server afterwards.
   */
  async act(id: string, action: ServerAction, backupId: string | undefined): Promise<ServerRecord> {
    const body = JSON.stringify({ action, ...backupId === undefined ? {} : { backup_id: backupId }, ...action === 'restore' ? { confirm: true } : {} })
    const response = await this.site.call('POST', `/api/v1/servers/${encodeURIComponent(id)}/actions`, { data: body, type: 'application/json' })
    return (await this.site.json(response, z.object({ server: ServerRecord }), `${action} the server`)).server
  }

  /**
   * Deploy a release's server build to a server, which restarts it with an in-game warning.
   * @param id - the server.
   * @param version - the release; undefined deploys the server build of the game's latest release, which the site refuses
   *   (404) when that release has none.
   * @returns the server afterwards.
   */
  async deploy(id: string, version: number | undefined): Promise<ServerRecord> {
    const body = JSON.stringify(version === undefined ? {} : { version })
    const response = await this.site.call('POST', `/api/v1/servers/${encodeURIComponent(id)}/deploy`, { data: body, type: 'application/json' })
    return (await this.site.json(response, z.object({ server: ServerRecord }), 'deploy the server build')).server
  }

  /**
   * Read the end of a server's log.
   * @param id - the server.
   * @param limit - most lines.
   * @returns the server's latest log lines.
   */
  async logs(id: string, limit: number): Promise<ServerLogLine[]> {
    const response = await this.site.call('GET', `/api/v1/servers/${encodeURIComponent(id)}/logs?limit=${String(limit)}`)
    return (await this.site.json(response, z.object({ lines: z.array(LogLine) }), 'read the server log')).lines
  }

  /**
   * List a server's backups.
   * @param id - the server.
   * @returns the server's backups, newest first.
   */
  async backups(id: string): Promise<ServerBackup[]> {
    const response = await this.site.call('GET', `/api/v1/servers/${encodeURIComponent(id)}/backups`)
    return (await this.site.json(response, z.object({ backups: z.array(Backup) }), 'list the server\'s backups')).backups
  }

  /**
   * Store a release's dedicated server build.
   * @param gameId - the game.
   * @param version - the release the build belongs to.
   * @param archive - absolute path of the ZIP that holds `server.x86_64`.
   * @returns the stored build.
   */
  async uploadBuild(gameId: string, version: number, archive: string): Promise<ServerBuild> {
    const response = await this.site.call('POST', `/api/v1/games/${encodeURIComponent(gameId)}/server-builds?version=${String(version)}`, {
      file: archive, type: 'application/zip',
    })
    return (await this.site.json(response, z.object({ build: ServerBuild }), 'store the server build')).build
  }

  /**
   * Read the player-hosted play of one of the account's games.
   * @param gameId - the game.
   * @returns the game's player-hosted lobbies and relay use this month.
   */
  async lobbyStats(gameId: string): Promise<LobbyStats> {
    const response = await this.site.call('GET', `/api/v1/play/stats?${new URLSearchParams({ game_id: gameId }).toString()}`)
    return await this.site.json(response, LobbyStats, 'read the lobby statistics')
  }
}

/**
 * A price in the site's currency as people read it.
 * @param cents - the price in cents.
 * @param currency - ISO currency code; only `usd` prints with `$`.
 * @returns such as `$5` or `$12.50`.
 */
export function formatPrice(cents: number, currency: string): string {
  const amount = cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2)
  return currency.toLowerCase() === 'usd' ? `$${amount}` : `${amount} ${currency.toUpperCase()}`
}
