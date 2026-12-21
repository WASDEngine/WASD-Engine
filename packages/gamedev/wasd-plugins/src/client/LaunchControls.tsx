/**
 * The launch page's controls, which the Launch page tab keeps in a bar under the page, at most two inches tall. Before
 * the project's first release, and after WASD Engine took its game down, the bar offers the two ways to publish the game,
 * on the Explore page or with a private link, each a button that asks the Session's agent for a release. Once the game is
 * live, it moves the game between Explore and a private link after the user confirms in the bar what that does to the
 * link, lists where the latest version's builds stand, and asks the agent for a new version; while the page is the
 * project's record rather than the site's, it does none of these. From the press of such a button until the agent is
 * done with the request, the buttons that ask for a release are closed and the bar says that it was asked; while a
 * release runs, it says that instead.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  Button, IconGlobeOutlineRegular, IconLinkOutlineRegular, IconLoadingOutlineRegular, IconSendOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {
  WasdDesktopPlatform, WasdDownloadStatus, WasdLaunchGame, WasdLaunchPageView, WasdPublishedPage, WasdVisibility, WasdVisibilityChange,
  WasdVisibilityRefusal,
} from '../types.ts'
import type { ReleaseTarget } from './ExportShareButton.tsx'
import type { LaunchPageState, LaunchTabProps, Translate } from './launch-view.ts'
import type { WasdPluginsUiKey } from './locales.ts'
import { PlatformLogo } from './PlatformLogo.tsx'
import css from './LaunchControls.module.css'

/** A launch page the controls act on: one that can be published, or a live game. */
export type ControlledPage = Extract<WasdLaunchPageView, { readonly state: 'unpublished' | 'taken-down' | 'published' }>

/** Props of the controls and their parts. */
type ControlsProps = LaunchTabProps & {
  /** The folder whose game the controls change. */
  readonly folder: string
  /** The page. */
  readonly view: ControlledPage
  /** Show a page that a change returned, in place of the page as last read. */
  readonly show: LaunchPageState['show']
}

/** The desktop platforms whose builds the latest version lists, in the order a release builds them. */
const PLATFORMS: readonly WasdDesktopPlatform[] = ['windows', 'macos']

const PLATFORM_NAMES: Readonly<Record<WasdDesktopPlatform, WasdPluginsUiKey>> = { windows: 'desktop.windows', macos: 'desktop.macos' }

const DOWNLOAD_STATES: Readonly<Record<WasdDownloadStatus, WasdPluginsUiKey>> = {
  clean: 'launch.downloadClean',
  pending: 'launch.downloadPending',
  flagged: 'launch.downloadFlagged',
  failed: 'launch.downloadFailed',
}

const REFUSALS: Readonly<Record<WasdVisibilityRefusal['reason'], WasdPluginsUiKey>> = {
  'signed-out': 'launch.refusedSignedOut',
  expired: 'launch.refusedExpired',
  releasing: 'launch.refusedReleasing',
  gone: 'launch.refusedGone',
  'other-game': 'launch.refusedOtherGame',
  failed: 'launch.refusedFailed',
  unknown: 'launch.refusedUnknown',
}

/**
 * Render the bar of controls under a launch page.
 * @param props - the page, its folder, the tab's face, and copy.
 * @returns the bar.
 */
export function LaunchControls(props: ControlsProps): ReactNode {
  const { view, t } = props
  let content: ReactNode
  switch (view.state) {
    case 'unpublished': {
      const heading = view.title === undefined ? t('launch.publishTitle') : t('launch.publishTitleNamed', { title: view.title })
      content = <PublishControls {...props} heading={heading} releasing={view.releasing} target="linked" />
      break
    }
    case 'taken-down':
      content = <PublishControls {...props} heading={t('launch.takenDownNew')} releasing={view.releasing} target="new" />
      break
    case 'published':
      content = <LiveControls {...props} page={view} />
      break
    /* v8 ignore next -- a controlled page is unpublished, taken down, or published */
    default: return assertNever(view, 'ControlledPage')
  }
  return <section className={css.controls} aria-label={t('launch.controls')}>{content}</section>
}

/**
 * Ask the Session's agent for a release.
 * @param props - the Session, the Sessions whose agent is not done with a request, and the function that sends one.
 * @param releasing - whether a release runs.
 * @param version - the live version; undefined without a live game.
 * @returns whether the agent is not done with a request, why the last one was not sent, until the next one or until a
 * release starts or ends, and the function that sends one.
 */
function useAsk(
  { publish, sessionId, useRequests }: Pick<LaunchTabProps, 'publish' | 'sessionId' | 'useRequests'>, releasing: boolean, version?: number,
) {
  const asked = useRequests(sessions => sessions.has(sessionId))
  const [failure, setFailure] = useState<string>()
  const [seen, setSeen] = useState({ releasing, version })
  if (seen.releasing !== releasing || seen.version !== version) {
    setSeen({ releasing, version })
    setFailure(undefined)
  }
  const ask = useCallback((visibility: WasdVisibility | undefined, target: ReleaseTarget) => {
    setFailure(undefined)
    void publish(sessionId, visibility, target).then(setFailure)
  }, [publish, sessionId])
  return { asked, failure, ask }
}

/** One way to publish: who finds the game, and its copy. */
interface PublishChoice {
  readonly visibility: WasdVisibility
  readonly icon: typeof IconGlobeOutlineRegular
  readonly button: WasdPluginsUiKey
  readonly hint: WasdPluginsUiKey
}

/** The two ways to publish. */
const PUBLISH_CHOICES: readonly PublishChoice[] = [
  { visibility: 'public', icon: IconGlobeOutlineRegular, button: 'share.confirmExplore', hint: 'launch.exploreHint' },
  { visibility: 'private', icon: IconLinkOutlineRegular, button: 'share.confirmPrivate', hint: 'launch.privateHint' },
]

/**
 * A project without a live game: a heading, then the two ways to publish, each a button over what it means; while a
 * release runs, that it does.
 * @param props - the heading, whether a release runs, the game a release goes to, and the tab's face.
 * @returns the bar's content.
 */
function PublishControls(props: ControlsProps & {
  readonly heading: string
  readonly releasing: boolean
  readonly target: ReleaseTarget
}): ReactNode {
  const { heading, releasing, target, t } = props
  const { asked, failure, ask } = useAsk(props, releasing)
  return (
    <>
      <p className={css.heading}>{heading}</p>
      {releasing
        ? <Status label={t('launch.releasing')} />
        : (
          <div className={css.options}>
            {PUBLISH_CHOICES.map(choice => (
              <PublishOption key={choice.visibility} choice={choice} target={target} asked={asked} ask={ask} t={t} />
            ))}
          </div>
        )}
      {!releasing && asked && <p className={css.notice} role="status">{t('launch.asked')}</p>}
      {failure !== undefined && <p className={css.warning} role="alert">{t('launch.askFailed', { message: failure })}</p>}
    </>
  )
}

/**
 * One way to publish: its button, which asks the Session's agent for a release, over what it means.
 * @param props - the way, the game a release goes to, whether the agent is not done with an earlier request, the request,
 * and copy.
 * @returns the option.
 */
function PublishOption({ choice, target, asked, ask, t }: {
  readonly choice: PublishChoice
  readonly target: ReleaseTarget
  readonly asked: boolean
  readonly ask: (visibility: WasdVisibility, target: ReleaseTarget) => void
  readonly t: Translate
}): ReactNode {
  const { visibility, icon: Icon, button, hint } = choice
  const id = useId()
  const choose = useCallback(() => { ask(visibility, target) }, [ask, visibility, target])
  return (
    <div className={css.option}>
      <Button
        variant={visibility === 'public' ? 'primary' : 'outline'}
        size="sm"
        icon={<Icon size={14} />}
        disabled={asked}
        onClick={choose}
        aria-describedby={id}
      >
        {t(button)}
      </Button>
      <span id={id} className={css.hint}>{t(hint)}</span>
    </div>
  )
}

/**
 * A spinner with what is under way.
 * @param props.label - what is under way.
 * @returns the status line.
 */
function Status({ label }: { readonly label: string }): ReactNode {
  return <p className={css.status} role="status"><IconLoadingOutlineRegular size={14} className={css.spinner} />{label}</p>
}

/** The two visibilities, as the bar offers them. */
const VISIBILITY_CHOICES: ReadonlyArray<{
  readonly visibility: WasdVisibility
  readonly icon: typeof IconGlobeOutlineRegular
  readonly label: WasdPluginsUiKey
}> = [
  { visibility: 'public', icon: IconGlobeOutlineRegular, label: 'share.onExplore' },
  { visibility: 'private', icon: IconLinkOutlineRegular, label: 'share.isPrivate' },
]

/** What a visibility change came to, and whether the page was read again since. */
interface Outcome {
  readonly change: WasdVisibilityChange
  readonly reread: boolean
}

/**
 * Whether a page tells of something newer than what a visibility change came to: a release that runs, or, as the site
 * has it, another version, link, or visibility, or that the reason the change was refused is over. The page is read again
 * after every try, so Nothing changed stays for one page that shows the game as it was, and the refusal of a change for a
 * game that is no longer the project's stays for one page, which shows the project's game.
 * @param outcome - what the change came to.
 * @param before - the page until now.
 * @param now - the page.
 * @returns whether the outcome is over.
 */
function isOver({ change, reread }: Outcome, before: WasdPublishedPage, now: WasdPublishedPage): boolean {
  if (now.releasing) return true
  if (now.source.kind !== 'site') return false
  if (!change.ok && change.reason === 'other-game') return reread
  const { version, url, visibility } = change.ok ? change.view.game : before.game
  if (now.game.version !== version || now.game.url !== url || now.game.visibility !== visibility) return true
  return !change.ok && (reread || change.reason !== 'failed')
}

/**
 * A live game's controls: who can find it, as a choice between Explore and a private link that the user confirms in
 * the bar since a game made private gets a new link, with Release a new version beside it; under them what the chosen
 * visibility means, or what a change or request came to, until the page tells of something newer; then, while no change
 * waits for the user to confirm it, where the latest version's builds stand. The choice and Release a new version are
 * closed while a release runs and while the page is the project's record rather than the site's answer for the
 * signed-in account, since the record may show another account's game.
 * @param props - the page and the tab's face.
 * @returns the bar's content.
 */
function LiveControls(props: ControlsProps & { readonly page: WasdPublishedPage }): ReactNode {
  const { page, folder, setVisibility, show, t } = props
  const { game, source, releasing } = page
  const id = useId()
  const { asked, failure, ask } = useAsk(props, releasing, game.version)
  const [chosen, setChosen] = useState<WasdVisibility>()
  const [changing, setChanging] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>()
  const [shown, setShown] = useState(page)
  if (shown !== page) {
    setShown(page)
    if (outcome !== undefined) setOutcome(isOver(outcome, shown, page) ? undefined : { ...outcome, reread: true })
    // The choice was made for the game that showed, not for another account's.
    if (shown.game.url !== game.url) setChosen(undefined)
  }
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  const blocked = source.kind !== 'site' || releasing
  const pending = chosen !== undefined && chosen !== game.visibility && !blocked ? chosen : undefined
  const selected = pending ?? game.visibility
  const cancel = useCallback(() => { setChosen(undefined) }, [])
  const confirm = useCallback(() => {
    /* v8 ignore next -- the confirmation shows only while a change waits for it */
    if (pending === undefined) return
    setChanging(true)
    setOutcome(undefined)
    // For the game that shows: the Host changes no other, such as the game of an account signed in since.
    void setVisibility(folder, game.id, pending).then((change) => {
      if (!mounted.current) return
      setChanging(false)
      setChosen(undefined)
      // A page the Host could not read again after the change lacks the Web builds' new addresses, so it is read again.
      if (change.ok) show(change.view, change.partial === true)
      setOutcome({ change, reread: false })
    })
  }, [folder, game.id, pending, setVisibility, show])
  // A release that named the visibility would undo a change the user makes before the agent releases.
  const releaseNew = useCallback(() => { ask(undefined, 'linked') }, [ask])
  const disabled = blocked || changing
  const lines: ReactNode[] = []
  if (changing) lines.push(<Status key="changing" label={t('launch.changing')} />)
  else if (outcome !== undefined) lines.push(<ChangeOutcome key="outcome" change={outcome.change} t={t} />)
  if (releasing) lines.push(<Status key="releasing" label={t('launch.releasingUpdate')} />)
  else if (asked) lines.push(<p key="asked" className={css.notice} role="status">{t('launch.askedUpdate')}</p>)
  if (failure !== undefined) {
    lines.push(<p key="failed" className={css.warning} role="alert">{t('launch.askFailed', { message: failure })}</p>)
  }
  // Under the choice: the confirmation of a change, else what a change or request came to, else what the choice means.
  let under: ReactNode = <p className={css.hint}>{t(selected === 'private' ? 'launch.privateLiveHint' : 'launch.exploreHint')}</p>
  if (pending !== undefined) {
    under = <ConfirmChange visibility={pending} title={game.title} changing={changing} cancel={cancel} confirm={confirm} t={t} />
  } else if (lines.length > 0) {
    under = lines
  }
  return (
    <>
      <div className={css.row}>
        <span id={`${id}-label`} className={css.label}>{t('launch.visibility')}</span>
        <div className={css.segments} role="radiogroup" aria-labelledby={`${id}-label`}>
          {VISIBILITY_CHOICES.map(({ visibility, icon: Icon, label }) => (
            <label
              key={visibility}
              className={css.segment}
              data-selected={selected === visibility ? '' : undefined}
              data-disabled={disabled ? '' : undefined}
            >
              <input
                type="radio"
                name={`${id}-visibility`}
                className={css.radio}
                value={visibility}
                checked={selected === visibility}
                disabled={disabled}
                onChange={() => {
                  setChosen(visibility)
                  setOutcome(undefined)
                }}
              />
              <Icon size={14} className={css.segmentIcon} />
              {t(label)}
            </label>
          ))}
        </div>
        <Button
          className={css.release}
          variant="outline"
          size="sm"
          icon={<IconSendOutlineRegular size={14} />}
          disabled={blocked || asked}
          onClick={releaseNew}
        >
          {t('launch.releaseNew')}
        </Button>
      </div>
      {under}
      {pending === undefined && <Builds game={game} t={t} />}
    </>
  )
}

/**
 * What a change of who can find the game does to it, with Cancel and the button that makes the change.
 * @param props.visibility - the visibility the user chose.
 * @param props.title - the game's title.
 * @param props.changing - whether the change is under way.
 * @param props.cancel - keeps the game as it is.
 * @param props.confirm - makes the change.
 * @param props.t - copy.
 * @returns the confirmation.
 */
function ConfirmChange({ visibility, title, changing, cancel, confirm, t }: {
  readonly visibility: WasdVisibility
  readonly title: string
  readonly changing: boolean
  readonly cancel: () => void
  readonly confirm: () => void
  readonly t: Translate
}): ReactNode {
  return (
    <div className={css.confirm} role="group" aria-label={t('launch.visibility')}>
      <p className={css.confirmText}>{t(visibility === 'private' ? 'launch.confirmPrivate' : 'launch.confirmPublic', { title })}</p>
      <span className={css.confirmButtons}>
        <Button variant="ghost" size="sm" onClick={cancel} disabled={changing}>{t('share.cancel')}</Button>
        <Button
          variant="primary"
          size="sm"
          onClick={confirm}
          disabled={changing}
          icon={changing ? <IconLoadingOutlineRegular size={14} className={css.spinner} /> : undefined}
        >
          {t(visibility === 'private' ? 'launch.makePrivate' : 'share.confirmExplore')}
        </Button>
      </span>
    </div>
  )
}

/**
 * What the last visibility change came to: who can find the game now, with what the project could not record of it, or
 * why nothing is known to have changed.
 * @param props.change - the Host's answer.
 * @param props.t - copy.
 * @returns the lines.
 */
function ChangeOutcome({ change, t }: { readonly change: WasdVisibilityChange; readonly t: Translate }): ReactNode {
  if (!change.ok) {
    return <p className={css.warning} role="alert">{t(REFUSALS[change.reason], 'message' in change ? { message: change.message } : {})}</p>
  }
  const { view: { game }, unrecorded } = change
  return (
    <>
      <p className={css.notice} role="status">{t(game.visibility === 'private' ? 'launch.nowPrivate' : 'launch.nowPublic', { title: game.title })}</p>
      {unrecorded !== undefined && <p className={css.warning} role="alert">{t('launch.unrecorded', { message: unrecorded })}</p>}
    </>
  )
}

/**
 * The latest version's number and builds as text that wraps between builds: whether it plays in browsers and where each
 * desktop build stands in the malware scan; only what the site said, so nothing for a view of the project's record.
 * @param props.game - the game.
 * @param props.t - copy.
 * @returns the line.
 */
function Builds({ game, t }: { readonly game: WasdLaunchGame; readonly t: Translate }): ReactNode {
  const { downloads, releases } = game
  if (downloads === undefined && releases === undefined) return null
  const latest = releases?.find(release => release.version === game.version)
  return (
    <div className={css.builds}>
      <span className={css.version}>{t('launch.version', { version: String(game.version) })}</span>
      <ul className={css.buildList} aria-label={t('launch.latest')}>
        {latest?.web === true && (
          <li className={css.build}>
            <PlatformLogo platform="web" size={14} className={css.buildLogo} />
            <span className={css.buildName}>{t('share.web')}</span>
            <span className={css.buildState}>{t('launch.web')}</span>
          </li>
        )}
        {PLATFORMS.map((platform) => {
          const status = downloads?.find(download => download.platform === platform)?.status
          return (
            <li key={platform} className={css.build} data-status={status ?? 'none'}>
              <PlatformLogo platform={platform} size={14} className={css.buildLogo} />
              <span className={css.buildName}>{t(PLATFORM_NAMES[platform])}</span>
              <span className={css.buildState}>{t(status === undefined ? 'launch.downloadNone' : DOWNLOAD_STATES[status])}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
