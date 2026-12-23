/**
 * WASD Engine's game servers of an account (fork-owned; `wasdengine/FORK.md` lists the fork changes). The WASD Engine
 * account service reports beside the wallets the dedicated servers the account has for its multiplayer games: the one
 * its plan includes, those granted to it, and those it pays for, each unused or with its state. An account without any
 * has no report. A malformed report is dropped, and so is a malformed server in it, so neither fails the wallet read.
 */
import { z } from 'zod'
import type { AccountGameServer, AccountGameServers } from './types.ts'

const count = z.number().int().min(0)

/** One entry of `servers`; a malformed one parses as null, and a malformed optional member as absent. */
const gameServer = z.object({
  size_name: z.string().min(1),
  covered: z.enum(['included', 'granted', 'paid']).nullish().catch(undefined),
  state: z.string().min(1),
  count: z.number().int().positive(),
  name: z.string().nullish().catch(undefined),
  game: z.string().nullish().catch(undefined),
}).nullable().catch(null)

/** The `game_servers` of a user summary; a malformed one parses as absent. */
export const gameServers = z.object({
  plan: z.enum(['free', 'pro', 'max', 'ultra']), total: count, unused: count, servers: z.array(gameServer),
}).optional().catch(undefined)

/**
 * Project a parsed `game_servers` for account UI consumers.
 * @param reported - the parsed report.
 * @returns the servers with only the members the service sent, or undefined when it reports none.
 */
export function projectGameServers(reported: Exclude<z.infer<typeof gameServers>, undefined>): AccountGameServers | undefined {
  const servers = reported.servers.filter(server => server !== null).map((server): AccountGameServer => ({
    size: server.size_name, state: server.state, count: server.count,
    ...(server.covered == null ? {} : { covered: server.covered }),
    ...(server.name ? { name: server.name } : {}),
    ...(server.game ? { game: server.game } : {}),
  }))
  return servers.length === 0 ? undefined : { plan: reported.plan, total: reported.total, unused: reported.unused, servers }
}
