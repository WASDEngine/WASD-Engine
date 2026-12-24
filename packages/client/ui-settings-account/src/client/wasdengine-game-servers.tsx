/**
 * WASD Engine's game servers in Settings › Account (fork-owned; `wasdengine/FORK.md` lists the fork changes): while the
 * account service reports dedicated servers of the account, rows after the auto recharge switch say what they are for,
 * list each server, the unused ones first, with what covers it and its state, and link the website's servers page,
 * which manages them. The server the account's plan includes shows there as unused until a game uses it, beside those
 * the account pays for. The sidebar's row, `wasdengine-game-servers-row.tsx`, words the servers with these functions.
 */
import { Tag, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AccountGameServer, AccountGameServers } from '@deepseek-ai/dsh-deepseek-account/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { WasdengineGameServersKey } from './locales/wasdengine-game-servers.ts'
import { pageLanguage } from './wasdengine-allowance.tsx'
import css from './wasdengine-game-servers.module.css'

type Translate = PropsLocale<'settings.account'>['t']

/** The state that the account service gives a server that is ready for a game and that none uses. */
const UNUSED = 'unused'

/** The state that the account service gives a server whose invoice is not paid; no game runs on it until it is. */
const SUSPENDED = 'suspended'

/** The plans' names, the same in every language. */
const PLAN_NAMES = {
  free: 'Free', pro: 'Pro', max: 'Max', ultra: 'Ultra',
} as const satisfies Readonly<Record<AccountGameServers['plan'], string>>

/** Each state's message and tone; a state the service adds later reads "In use". */
const STATES: Readonly<Record<string, readonly [WasdengineGameServersKey, TagTone] | undefined>> = {
  [UNUSED]: ['gameServerStateUnused', 'info'],
  awaiting_confirmation: ['gameServerStateConfirm', 'warning'],
  waiting_for_build: ['gameServerStateBuild', 'neutral'],
  waiting_for_capacity: ['gameServerStateHost', 'neutral'],
  starting: ['gameServerStateStarting', 'neutral'],
  running: ['gameServerStateRunning', 'success'],
  sleeping: ['gameServerStateSleeping', 'neutral'],
  stopped: ['gameServerStateStopped', 'neutral'],
  stopped_bandwidth: ['gameServerStateBandwidth', 'warning'],
  [SUSPENDED]: ['gameServerStateSuspended', 'warning'],
  crashed: ['gameServerStateCrashed', 'danger'],
}

/**
 * @param count - how many servers.
 * @returns the number in the page language.
 */
export function serverCount(count: number): string {
  return new Intl.NumberFormat(pageLanguage()).format(count)
}

/**
 * The website's servers page, which lists and manages the account's servers: `/account/servers` on the account
 * service's origin, which the Host derives its usage link from.
 * @param usageUrl - the Host's usage link.
 * @returns the servers page's address.
 */
export function serversPageUrl(usageUrl: string): string {
  return new URL('/account/servers', usageUrl).href
}

/**
 * Whether a server is unused: ready for a game that asks for one of its size. A server that no game uses is not while
 * the service gives it another state, such as `suspended` when it is not paid for.
 * @param server - the server, or those alike.
 * @returns whether it is.
 */
export function serverUnused(server: AccountGameServer): boolean {
  return server.state === UNUSED
}

/**
 * Whether a server is suspended: its invoice is not paid.
 * @param server - the server, or those alike.
 * @returns whether it is.
 */
export function serverSuspended(server: AccountGameServer): boolean {
  return server.state === SUSPENDED
}

/**
 * What a server is called: its own name, or its size while no game uses it.
 * @param server - the server, or the unused ones alike.
 * @param t - the account copy.
 * @returns the name.
 */
export function serverTitle(server: AccountGameServer, t: Translate): string {
  if (server.name !== undefined) return server.name
  return server.count === 1
    ? t('gameServerOfSize', { size: server.size })
    : t('gameServersOfSize', { size: server.size, count: serverCount(server.count) })
}

/**
 * Name each entry of a report for React, so that an entry keeps its name when others come, go, or move: by the server's
 * name, size, and cover, and by its place among those that share all three.
 * @param servers - the reported servers, or the first of them.
 * @returns the entries with their keys, in the same order.
 */
export function keyedServers(
  servers: readonly AccountGameServer[],
): readonly { readonly key: string; readonly server: AccountGameServer }[] {
  const counts = new Map<string, number>()
  return servers.map((server) => {
    const alike = JSON.stringify([server.name, server.size, server.covered])
    const place = counts.get(alike) ?? 0
    counts.set(alike, place + 1)
    return { key: `${alike}${place}`, server }
  })
}

/**
 * What covers a server.
 * @param server - the server.
 * @param plan - the account's plan, which covers an included one.
 * @param t - the account copy.
 * @returns that the plan includes it, that it is free, or that it is billed monthly; undefined while nothing covers it.
 */
export function serverCovered(server: AccountGameServer, plan: AccountGameServers['plan'], t: Translate): string | undefined {
  switch (server.covered) {
    case 'included': return t('gameServerIncluded', { plan: PLAN_NAMES[plan] })
    case 'granted': return t('gameServerFree')
    case 'paid': return t('gameServerPaid')
    case undefined: return undefined
    default: return assertNever(server.covered, 'AccountGameServer.covered')
  }
}

/**
 * @param server - the server.
 * @param t - the account copy.
 * @returns its state in words.
 */
export function serverState(server: AccountGameServer, t: Translate): string {
  return t(STATES[server.state]?.[0] ?? 'gameServerStateOther')
}

/**
 * The line under a server's name: a used server's size and its game, unless the name has the game's title already, and
 * what covers it.
 * @param server - the server.
 * @param plan - the account's plan.
 * @param t - the account copy.
 * @returns the line, empty for an unused server that nothing covers.
 */
export function serverDetail(server: AccountGameServer, plan: AccountGameServers['plan'], t: Translate): string {
  const game = server.game !== undefined && server.name?.includes(server.game) !== true ? server.game : undefined
  const about = server.name === undefined ? [] : [server.size, game]
  return [...about, serverCovered(server, plan, t)].filter(part => part !== undefined).join(' · ')
}

/**
 * The game servers' rows of the balance card.
 * @param props - the reported servers, the Host's usage link, and the account copy.
 * @returns the divider and the rows.
 */
export function WasdengineGameServers({ gameServers, usageUrl, t }: {
  gameServers: AccountGameServers
  usageUrl: string
  t: Translate
}) {
  const { plan, servers, total, unused } = gameServers
  const listed = servers.reduce((sum, server) => sum + server.count, 0)
  return <>
    <div className={css.divider} />
    <div className={css.section}>
      <div className={css.header}>
        <span>{t('gameServersTitle')}</span>
        <a className={css.manage} href={serversPageUrl(usageUrl)} target="_blank" rel="noopener noreferrer"
          aria-label={`${t('gameServersManage')}: ${t('gameServersTitle')}`}>{t('gameServersManage')}</a>
      </div>
      <span className={css.note}>{t('gameServersAbout')}</span>
      <ul className={css.servers}>
        {keyedServers(servers).map(({ key, server }) => <li key={key} className={css.server}>
          <span className={css.copy}>
            <span className={css.name}>{serverTitle(server, t)}</span>
            <span className={css.note}>{serverDetail(server, plan, t)}</span>
          </span>
          <Tag tone={STATES[server.state]?.[1] ?? 'neutral'} className={css.state}>{serverState(server, t)}</Tag>
        </li>)}
      </ul>
      {total > listed && <span className={css.note}>{t('gameServersMore', { count: serverCount(total - listed) })}</span>}
      {unused > 0 && <span className={css.note}>{t('gameServersUse')}</span>}
    </div>
  </>
}
