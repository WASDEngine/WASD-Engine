/**
 * What the parts of the right Sidebar's Launch page tab share: the face its registration gives it, the folder whose
 * launch page a Session's tab shows, the read of that page ({@link useLaunchPage}), and the site's way of writing dates
 * and sizes. The tab reads the page when it shows, and while it shows again after each launch page change on this
 * computer, such as a release that began or ended, after a sign-in, a sign-out, or another account, after Reload, and
 * every half minute while the site scans a build of the latest version for malware.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { selectSessionDirectory } from '@deepseek-ai/dsh-api-session-controller/client/directories'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WasdLaunchPageView, WasdVisibility, WasdVisibilityChange } from '../types.ts'
import type { ReleaseTarget } from './ExportShareButton.tsx'
import type { NS } from './locales.ts'

/** Kind of the Launch page tab, which shows the game's page as the site shows it, with its controls under it. */
export const LAUNCH_TAB_KIND = 'launch-page'

/** A read of a launch page: the page, or why it could not be read. */
export type LaunchPageRead = { readonly view: WasdLaunchPageView } | { readonly error: string }

/** Registration-side face of the Launch page tab of one Session. */
export interface LaunchTabInjected {
  /** The Session whose project the tab shows. */
  readonly sessionId: SessionId
  readonly hooks: {
    /**
     * Grows with each launch page change on this computer, each sign-in, sign-out, or other account, and each Reload; the
     * Launch page tabs read their page again then.
     */
    readonly revision: ObservableSnapshot<number>
    /** The Sessions whose agent is not done with a release that the tab asked for. */
    readonly requests: ObservableSnapshot<ReadonlySet<SessionId>>
  }
  /**
   * Read the launch page of the game project in a folder.
   * @param folder - the Session's folder.
   * @returns the page, or why it could not be read.
   */
  readonly readPage: (folder: string) => Promise<LaunchPageRead>
  /**
   * Change who can find the game of the project in a folder, unless the project's game is another than the one named.
   * @param folder - the Session's folder.
   * @param gameId - the game's ID on the site, as the page that the user chose on showed it.
   * @param visibility - `public` lists the game on Explore; `private` keeps it to its link.
   * @returns the page as it is then, or why the game did not change or is not known to have changed.
   */
  readonly setVisibility: (folder: string, gameId: string, visibility: WasdVisibility) => Promise<WasdVisibilityChange>
  /**
   * Ask the Session's agent to release the game, unless it is not done with an earlier request.
   * @param sessionId - the Session.
   * @param visibility - who can find the game from that release on; undefined keeps what is set when the release goes out,
   * which the user may change after the request.
   * @param target - the project's game, or a new game.
   * @returns undefined once the prompt is queued, else why it was not.
   */
  readonly publish: (sessionId: SessionId, visibility: WasdVisibility | undefined, target: ReleaseTarget) => Promise<string | undefined>
  /**
   * Open the game's page beside the Session, or in the system browser where the window has no Browser tab.
   * @param sessionId - the Session.
   * @param url - the page.
   */
  readonly openPage: (sessionId: SessionId, url: string) => void
  /**
   * Put text on the clipboard.
   * @param text - the text.
   * @returns whether the host accepted the write.
   */
  readonly copyText: (text: string) => Promise<boolean>
  /** Read every launch page that this window's Launch page tabs show again. */
  readonly refresh: () => void
}

/** Props of the Launch page tab's body and its parts. */
export type LaunchTabProps =
  & Pick<PropsRuntime<'sidebar.right.pane.tab'>, 'useTabInfo' | 'useSessions' | 'useWorkspaces'>
  & InjectFace<LaunchTabInjected>
  & PropsLocale<typeof NS>

/** Copy of the Launch page tab. */
export type Translate = LaunchTabProps['t']

/**
 * A launch page as the tab holds it: loading, read at a revision, or failed; a read page stays while the tab reads it
 * again.
 */
export type LoadedPage =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly view: WasdLaunchPageView; readonly revision: number }
  | { readonly state: 'failed'; readonly message: string }

/** Time between two reads of a page that shows while the site scans a build of its latest version, in milliseconds. */
const SCAN_REREAD_MS = 30_000

/**
 * The folder whose launch page a Session shows: the folder it works in, or else its Workspace's folder.
 * @param directory - the folder the Session works in, if known.
 * @param workspacePath - its Workspace's folder, if any.
 * @returns the folder, or undefined when the Session names none.
 */
export function launchFolder(directory: string | undefined, workspacePath: string | undefined): string | undefined {
  return directory ?? workspacePath
}

/**
 * The folder whose launch page a Session's Launch page tab shows: the one its agent releases from, which is a Git
 * worktree of the Session's own for a Session that has one.
 * @param props - the tab's seats and the Session.
 * @returns the folder, or undefined when the Session names none.
 */
export function useLaunchFolder(props: Pick<LaunchTabProps, 'sessionId' | 'useSessions' | 'useWorkspaces'>): string | undefined {
  const { sessionId, useSessions, useWorkspaces } = props
  const directory = useSessions(state => selectSessionDirectory(state, sessionId))
  const workspacePath = useWorkspaces(state => state.items.find(workspace => workspace.sessionIds.includes(sessionId))?.path)
  return launchFolder(directory, workspacePath)
}

/** A launch page as the tab reads it, with the read's controls. */
export interface LaunchPageState {
  /** The page as last read. */
  readonly loaded: LoadedPage
  /** Whether a read is under way. */
  readonly reading: boolean
  /** Whether a game plays in the page, which the page keeps up to date. */
  readonly playing: RefObject<boolean>
  /** Read the page again. */
  readonly read: () => void
  /**
   * Show a page that an operation returned, in place of a read under way that began at the revision of the render whose
   * `show` the operation called, or before, since such a read may tell of the page as it was before the operation. A
   * read that began at a later revision, as after the change that the operation made, goes on, since it tells of the
   * page as it is after the operation. The page counts as read at the latest revision.
   * @param view - the page.
   * @param reread - read the page again after showing it, for a page that lacks what the operation could not read,
   * unless a later read is under way.
   */
  readonly show: (view: WasdLaunchPageView, reread?: boolean) => void
}

/**
 * Whether a read was cut off from the Host or the site, so it tells nothing newer about a page read before.
 * @param page - what the read came to.
 * @returns whether it was.
 */
function isCutOff(page: LoadedPage): boolean {
  return page.state !== 'ready' || (page.view.state === 'published' && page.view.source.kind === 'unreachable')
}

/**
 * The page after a read that was cut off: the page read before, with whether a release runs, which the Host knows also
 * when it cannot read the site.
 * @param shown - the page read before.
 * @param page - what the read came to.
 * @returns the page, a new object whose view is new only when a release began or ended.
 */
function keptPage(shown: Extract<LoadedPage, { readonly state: 'ready' }>, page: LoadedPage): LoadedPage {
  if (page.state !== 'ready' || page.view.state !== 'published' || shown.view.state !== 'published') return { ...shown }
  const { releasing } = page.view
  return { ...shown, view: releasing === shown.view.releasing ? shown.view : { ...shown.view, releasing } }
}

/**
 * Whether the site still scans a build of the page's latest version.
 * @param page - the page.
 * @returns whether a build's scan is pending.
 */
function isScanning(page: LoadedPage): boolean {
  if (page.state !== 'ready' || page.view.state !== 'published') return false
  return page.view.game.downloads?.some(download => download.status === 'pending') === true
}

/**
 * Read one folder's launch page while the tab shows: when it shows, whenever the revision grows, and while the site scans
 * a build, {@link SCAN_REREAD_MS} after the last answer. A later read wins. A read that is cut off leaves a page read at
 * the same revision in place, and any page while a game plays in it.
 * @param props - the folder, whether the tab shows, the read, and the revision.
 * @returns the page and the read's controls.
 */
export function useLaunchPage(props: Pick<LaunchTabProps, 'readPage' | 'useRevision'> & {
  readonly folder: string
  readonly visible: boolean
}): LaunchPageState {
  const { folder, visible, readPage, useRevision } = props
  const revision = useRevision(value => value)
  const [loaded, setLoaded] = useState<LoadedPage>({ state: 'loading' })
  const [reading, setReading] = useState(false)
  // The read whose answer applies; a later read or a page that an operation returned replaces it.
  const latest = useRef(0)
  // The revision at which the read under way began.
  const readAt = useRef<number>(undefined)
  // The latest revision, for reads and pages of operations that began at an earlier one.
  const current = useRef(revision)
  const playing = useRef(false)
  const read = useCallback(() => {
    const seq = ++latest.current
    const at = current.current
    readAt.current = at
    setReading(true)
    void readPage(folder).then((answer) => {
      if (seq !== latest.current) return
      readAt.current = undefined
      setReading(false)
      const page: LoadedPage = 'view' in answer ? { state: 'ready', view: answer.view, revision: at } : { state: 'failed', message: answer.error }
      const plays = playing.current
      setLoaded(shown => isCutOff(page) && shown.state === 'ready' && (plays || shown.revision === at) ? keptPage(shown, page) : page)
    })
  }, [folder, readPage])
  useEffect(() => {
    current.current = revision
    if (visible) read()
  }, [read, revision, visible])
  // Every answer sets `loaded` anew, also one that leaves the page in place, so the next read follows it.
  useEffect(() => {
    if (!visible || !isScanning(loaded)) return
    const timer = setTimeout(read, SCAN_REREAD_MS)
    return () => { clearTimeout(timer) }
  }, [loaded, read, visible])
  useEffect(() => () => { latest.current += 1 }, [])
  const show = useCallback((view: WasdLaunchPageView, reread = false) => {
    const later = readAt.current !== undefined && readAt.current > revision
    if (!later) {
      latest.current += 1
      readAt.current = undefined
      setReading(false)
    }
    setLoaded({ state: 'ready', view, revision: current.current })
    if (reread && !later) read()
  }, [read, revision])
  return { loaded, reading, playing, read, show }
}

/**
 * The date of an instant the site wrote, as the user's language writes it and the site counts days, in UTC.
 * @param at - an ISO 8601 instant.
 * @param t - copy, whose `launch.locale` is the language.
 * @returns the date, or undefined for text that names no instant.
 */
export function dateText(at: string, t: Translate): string | undefined {
  const time = Date.parse(at)
  if (Number.isNaN(time)) return undefined
  // The site writes the day of an instant in UTC, so a release made in an evening west of Greenwich shows the same day.
  return new Intl.DateTimeFormat(t('launch.locale'), { dateStyle: 'medium', timeZone: 'UTC' }).format(time)
}

/**
 * A build's size as the site writes it: `740 KB`, `42.3 MB`, `310 MB`, `1.1 GB`; the figure as it is rounded picks the
 * unit and the decimals, so none reads `1024 KB`, `100.0 MB`, or `1000 MB`.
 * @param bytes - the size.
 * @param t - copy, whose `launch.locale` writes the figure.
 * @returns the size.
 */
export function sizeText(bytes: number, t: Translate): string {
  const number = (value: number, digits: number): string => new Intl.NumberFormat(t('launch.locale'), {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  }).format(value)
  const kilobytes = bytes / 1024
  const megabytes = kilobytes / 1024
  if (Math.round(kilobytes) < 1024) return t('launch.sizeKb', { size: number(Math.max(1, Math.round(kilobytes)), 0) })
  if (Math.round(megabytes) >= 1000) return t('launch.sizeGb', { size: number(megabytes / 1024, 1) })
  return t('launch.sizeMb', { size: number(megabytes, Math.round(megabytes * 10) / 10 < 100 ? 1 : 0) })
}
