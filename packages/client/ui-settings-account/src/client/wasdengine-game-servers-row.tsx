/**
 * WASD Engine's game servers row at the sidebar foot (fork-owned; `wasdengine/FORK.md` lists the fork changes): while
 * the account service reports dedicated servers of the account, a row over the AI usage row shows how many of them no
 * game uses, and which, such as the one the account's plan includes. Hovering it opens a card that says what a game
 * server is for, a perpetually online game, lists the servers with their states, and says how to use an unused one;
 * the link's name and description carry the same words, since the card opens for a pointer only. The row links the
 * website's servers page, which manages them; the Desktop app's window-open handler opens it in the default browser,
 * and the Web UI in a new tab. In the collapsed rail the row is its picture alone, with the same card.
 */
import { HoverCard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the sidebar's slot declarations, `sidebar.footer.action` among them.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { AccountGameServers } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import {
  serverCount, serverCovered, serverDetail, serverState, serversPageUrl, serverTitle,
} from './wasdengine-game-servers.tsx'
import css from './wasdengine-game-servers-row.module.css'

/** The account stream the row reads, from the account settings plugin's own snapshot. */
export interface WasdengineGameServersRowInjected {
  hooks: { account: HostObservable<AccountSnapshot> }
}

/** Props of {@link WasdengineGameServersRow}: the sidebar foot's column state, the account stream, and the account copy. */
export type WasdengineGameServersRowProps =
  PropsRuntime<'sidebar.footer.action'> & PropsLocale<'settings.account'> & InjectFace<WasdengineGameServersRowInjected>

type Translate = WasdengineGameServersRowProps['t']

/** How many of the servers the card lists; the servers page has all of them. */
const LISTED = 5

/**
 * The servers the row shows: the last balance read's, while an account is signed in; absent while signed out, while the
 * balance loads, after a failed read, and for an account without a server. The reference stays the same until another
 * read lands.
 * @param snapshot - the account stream's snapshot.
 * @returns the servers, or undefined.
 */
function signedInServers(snapshot: AccountSnapshot): AccountGameServers | undefined {
  const balance = snapshot.details?.balance
  return snapshot.view?.status === 'credential-stored' && balance?.status === 'ready' ? balance.gameServers : undefined
}

/**
 * The row's second line: the unused servers, or, while a game uses each of them, the servers; one alone with what covers
 * it, or its state once a game uses it.
 * @param gameServers - the reported servers.
 * @param t - the account copy.
 * @returns the line.
 */
function rowSummary({ plan, servers }: AccountGameServers, t: Translate): string {
  const spare = servers.filter(server => server.name === undefined)
  const shown = spare.length > 0 ? spare : servers
  const [first, ...others] = shown
  if (first === undefined || others.length > 0) return shown.map(server => serverTitle(server, t)).join(' · ')
  const about = first.name === undefined ? serverCovered(first, plan, t) : serverState(first, t)
  return [first.name === undefined && first.count === 1 ? first.size : serverTitle(first, t), about]
    .filter(part => part !== undefined).join(' · ')
}

/** @returns how many of the servers no game uses, or how many there are once games use them all. */
function rowCount({ total, unused }: AccountGameServers, t: Translate): string {
  if (unused === 1) return t('gameServersOneUnused')
  return unused > 1 ? t('gameServersUnused', { count: serverCount(unused) }) : serverCount(total)
}

/** @returns the row's picture: two rack units in the 24px disc of the row below it, so the rows share an axis. */
function ServerVisual() {
  return (
    <span className={css.visual} aria-hidden="true">
      <svg width={14} height={14} viewBox="0 0 14 14">
        <rect x="1.25" y="1.75" width="11.5" height="4.5" rx="1.25" />
        <rect x="1.25" y="7.75" width="11.5" height="4.5" rx="1.25" />
        <path d="M3.75 4h.01M3.75 10h.01M7.5 4h2.75M7.5 10h2.75" />
      </svg>
    </span>
  )
}

/** The hover card's content: what a game server is for, the servers, and how to use an unused one. */
function ServersCard({ gameServers, t }: { readonly gameServers: AccountGameServers; readonly t: Translate }) {
  const { plan, servers, total, unused } = gameServers
  const listed = servers.slice(0, LISTED)
  const more = total - listed.reduce((sum, server) => sum + server.count, 0)
  return (
    <div className={css.card}>
      <span className={css.title}>{t('gameServersTitle')}</span>
      <span className={css.about}>{t('gameServersAbout')}</span>
      <ul className={css.servers}>
        {listed.map((server, index) => (
          <li key={index} className={css.server}>
            <span className={css.name}>{serverTitle(server, t)}</span>
            <span className={css.about}>
              {[serverState(server, t), serverDetail(server, plan, t)].filter(part => part !== '').join(' · ')}
            </span>
          </li>
        ))}
      </ul>
      {more > 0 && <span className={css.about}>{t('gameServersMore', { count: serverCount(more) })}</span>}
      {unused > 0 && <span className={css.about}>{t('gameServersUse')}</span>}
    </div>
  )
}

/**
 * Render the game servers row: in the wide sidebar its picture, "Game servers" with how many are unused, or how many
 * there are, and which under them; in the rail the picture alone. Nothing renders for an account without a server.
 * @param props - composed slot props.
 * @returns the link to the servers page with its hover card, or null.
 */
export function WasdengineGameServersRow({ wide, useAccount, t }: WasdengineGameServersRowProps) {
  const gameServers = useAccount(signedInServers)
  const usageUrl = useAccount(snapshot => snapshot.view?.links.usageUrl)
  if (gameServers === undefined || usageUrl === undefined) return null
  const count = rowCount(gameServers, t)
  const summary = rowSummary(gameServers, t)
  return (
    <HoverCard content={<ServersCard gameServers={gameServers} t={t} />} anchor={(
      <a className={css.link} data-collapsed={!wide} href={serversPageUrl(usageUrl)} target="_blank"
        rel="noopener noreferrer" aria-label={t('gameServersSummary', { count, servers: summary })}
        aria-description={gameServers.unused > 0 ? `${t('gameServersAbout')} ${t('gameServersUse')}` : t('gameServersAbout')}>
        <ServerVisual />
        {wide && (
          <span className={css.text}>
            <span className={css.header}>
              <span className={css.label}>{t('gameServersTitle')}</span>
              <span className={css.value}>{count}</span>
            </span>
            <span className={css.summary}>{summary}</span>
          </span>
        )}
      </a>
    )} />
  )
}
