/**
 * WASD Engine game projects (fork-owned; `wasdengine/FORK.md` lists the fork changes): the
 * Create game project dialog. While the Host serves the `gameProject` Remote, the dialog
 * replaces Add workspace: the sidebar button, the add shortcut, the hero picker's add entry,
 * and the `workspace/game-project-request` event open it; it never opens by itself. While the
 * Host's first use waits for a game project and none is registered, its title asks for one to
 * get started. It creates the project folder on the Host, adopts it as a Workspace, and opens
 * a new Session in it; Open existing folder hands over to the sidebar's directory flow. While
 * the forge bundle is installed and off, it offers to turn the bundle on, so that a new
 * Session in a project that already has Sessions starts in its own worktree. While the user
 * builds games with another agent, it offers neither: that agent's Sessions never start a
 * turn and so never get a worktree, and the sidebar lists the game projects in place of the
 * Workspace browser, the only surface that shows the directory flow. Then no request falls
 * back to that flow, a request made before the Host answers waits for the answer, and New
 * Session's shortcut starts no Session, since the window shows the game projects in place of
 * the conversation.
 */
import { useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { IWorkspaces, WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { GameProjectDefaults, GameProjectNameProblem } from '@deepseek-ai/dsh-api-workspace-controller/types'
// Type-only: pulls the generated `gameProject` and `pluginManager` Remote namespaces.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { Button, Checkbox, IconCloseOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable, PropsHooks, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { StartSessionOptions, UiWorkspace } from '../navigation.ts'
import type { WorkspaceShortcutState } from '../shortcuts.ts'
import { de, en, es, fr, ja, pt, ru, zh, type GameProjectKey } from './locales.ts'
import css from './game-project.module.css'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The Create game project dialog. */
    gameProject: GameProjectKey
  }
}

/** Dictionary namespace of the dialog. */
const NS = 'gameProject'

/** The bundle whose New Session option starts a Session in its own worktree. */
export const WORKTREE_BUNDLE = '@deepseek-ai/dsh-experimental-forge-bundle'

/**
 * Loader entry of the account plugin, whose settings hold the Desktop introduction's progress with the choice of how the
 * user builds games.
 */
export const INTRODUCTION_ENTRY = 'ui-settings-account'

/**
 * A character that the Host counts as visible in a game project name, as `GameProjectController` of
 * `@deepseek-ai/dsh-api-workspace-controller` does: a letter, digit, punctuation mark, symbol, or spacing mark other
 * than a default-ignorable code point and the blank Braille pattern. Create game project waits for one.
 */
const VISIBLE_CHARACTER = /(?![\p{Default_Ignorable_Code_Point}\u2800])[\p{L}\p{N}\p{P}\p{S}\p{Mc}]/u

/** The message of each reason the Host gives for a refused name. */
const NAME_PROBLEM_MESSAGES: Readonly<Record<GameProjectNameProblem, GameProjectKey>> = {
  invisible: 'error.invisibleName',
  unportable: 'error.invalidName',
  device: 'error.deviceName',
  git: 'error.gitName',
}

/** What the Host answered about game projects: `off` when it does not serve them. */
export type GameProjectHost =
  | { readonly status: 'pending' }
  | { readonly status: 'off' }
  | ({ readonly status: 'on' } & GameProjectDefaults)

/**
 * The forge bundle's state: `offer` while it is installed and off, which the dialog offers to turn on unless the user
 * builds games with another agent.
 */
export type WorktreeOffer = 'offer' | 'on' | 'unavailable'

/** State the openers and the dialog share. */
export interface GameProjectState {
  readonly host: GameProjectHost
  /** Whether a user action asked for the dialog. */
  readonly requested: boolean
  readonly worktrees: WorktreeOffer
  /**
   * Whether the user builds games with another agent: the introduction's workflow choice `agent`, which Settings › Other
   * agents changes on every platform. A connected agent's Session never starts a turn, so the dialog offers no worktrees,
   * and the sidebar's game list of `@deepseek-ai/dsh-client-ui-game-mcp` replaces the Workspace browser, which alone
   * shows the directory flow, so the dialog offers no Open existing folder.
   */
  readonly otherAgent: boolean
}

/**
 * Outcome of one creation attempt; a failure carries the Host's error code and message, and a refused name the Host's
 * reason.
 */
export type GameProjectOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly problem?: GameProjectNameProblem }

/** Business face of the dialog. */
export interface GameProjectDialogInjected {
  hooks: {
    /** Host answer, open request, worktree offer, and whether the user builds games with another agent. */
    gameProjects: HostObservable<GameProjectState>
    /** The sidebar's directory flow requests, which hide the dialog while a folder is picked. */
    workspaceShortcuts: HostObservable<WorkspaceShortcutState>
    /** Whether a directory flow occupies the sidebar, which Open existing folder needs. */
    directoryFlow: HostObservable<boolean>
  }
  /**
   * Create, adopt, and open a game project, then turn worktrees on when asked.
   * @param name - folder name.
   * @param directory - parent folder.
   * @param worktrees - whether to turn the forge bundle on afterwards.
   * @returns the outcome; never rejects.
   */
  createGameProject: (name: string, directory: string, worktrees: boolean) => Promise<GameProjectOutcome>
  /** Close the dialog and open the sidebar's directory flow. */
  openExistingFolder: () => void
  /** Close a dialog a user action opened. */
  settleGameProject: () => void
}

/** Props of the dialog entry in `shell.overlay`. */
export type GameProjectDialogProps =
  PropsRuntime<'shell.overlay'>
  & PropsLocale<typeof NS>
  & Omit<GameProjectDialogInjected, 'hooks'>
  & PropsHooks<GameProjectDialogInjected['hooks']>

/** Services and requests the dialog builds on. */
export interface GameProjectDependencies {
  readonly workspaces: Pick<IWorkspaces, 'create'>
  readonly startSession: (workspaceId: WorkspaceId, options: StartSessionOptions) => void
  readonly shortcuts: { readonly state: HostObservable<WorkspaceShortcutState>; readonly add: () => void }
  readonly directoryFlow: HostObservable<boolean>
}

/** The navigation that the keyboard commands of `installWorkspaceShortcuts` call. */
export type ShortcutNavigation = Pick<UiWorkspace, 'startSession' | 'forkSession'>

/** Openers of the dialog, and the keyboard commands' navigation. */
export interface GameProjectControls {
  /**
   * Ask for the dialog, which opens while the Host serves game projects. While the user builds games with another agent,
   * a request made before the Host answers waits for the answer, and the dialog opens if the Host serves game projects.
   * @returns false when the caller falls back to Add workspace: the Host has not answered or does not serve game
   * projects, and the sidebar shows the Workspace browser, the only surface that shows Add workspace's directory flow.
   */
  readonly request: () => boolean
  /**
   * Wrap the navigation of the keyboard commands: New Session starts no Session while the user builds games with another
   * agent, whose window shows the game projects in place of the conversation.
   * @param navigation - the Workspace UI's navigation.
   * @returns the navigation for `installWorkspaceShortcuts`.
   */
  readonly shortcutNavigation: (navigation: ShortcutNavigation) => ShortcutNavigation
}

/**
 * Register the dictionaries, the `workspace/game-project-request` listener, and, while the
 * composition serves the `gameProject` Remote, the dialog; ask the Host whether it serves game
 * projects then and after every reconnection. The worktree option needs the `pluginManager`
 * Remote as well, and stays hidden while the settings service reports that the user builds
 * games with another agent.
 * @param ctx - ui-workspace plugin context.
 * @param dependencies - Workspace adoption, navigation, and the sidebar's directory flow.
 * @returns the dialog's opener and the keyboard commands' navigation.
 */
export function applyGameProjects(ctx: Context, dependencies: GameProjectDependencies): GameProjectControls {
  const state = createSnapshotStore<GameProjectState>({
    host: { status: 'pending' }, requested: false, worktrees: 'unavailable', otherAgent: false,
  })
  const update = (change: Partial<GameProjectState>): void => { state.set({ ...state.getSnapshot(), ...change }) }
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-workspace: game project dictionaries')

  // The settings service holds the introduction's progress, which keeps how the user builds games on every platform;
  // the choice decides the worktree option.
  ctx.inject(['configForms'], (inner) => {
    // The workflow `agent` marks games built with another agent.
    const form = inner.configForms.get<{ readonly workflow?: string | null }>(INTRODUCTION_ENTRY)
    const sync = (): void => {
      // The saved value alone decides, as for the projects view of `@deepseek-ai/dsh-client-ui-game-mcp`, so both agree.
      const otherAgent = form.getSnapshot().value?.workflow === 'agent'
      if (state.getSnapshot().otherAgent !== otherAgent) update({ otherAgent })
    }
    inner.effect(() => {
      const unsubscribe = form.subscribe(sync)
      sync()
      return unsubscribe
    }, 'ui-workspace: game project reads how the user builds games')
  })

  /** The plugin manager while the composition serves it. */
  let plugins: Context['remote']['pluginManager'] | undefined
  ctx.inject(['remote.pluginManager'], (inner) => {
    plugins = inner.remote.pluginManager
    inner.effect(() => () => { plugins = undefined }, 'ui-workspace: game project plugin manager')
  })
  const readWorktreeOffer = (): void => {
    if (plugins === undefined) {
      update({ worktrees: 'unavailable' })
      return
    }
    plugins.listBundles().then((result) => {
      const bundle = result.ok ? result.value.find(entry => entry.name === WORKTREE_BUNDLE) : undefined
      update({ worktrees: bundle === undefined ? 'unavailable' : bundle.enabled ? 'on' : 'offer' })
    }, (reason: unknown) => {
      // Without a plugin list the dialog has no worktree option to offer.
      console.warn('game project: plugin list unavailable:', reason)
      update({ worktrees: 'unavailable' })
    })
  }
  const enableWorktrees = (): void => {
    plugins?.setBundleEnabled(WORKTREE_BUNDLE, true).then((result) => {
      if (result.ok && result.value.application !== 'failed') update({ worktrees: 'on' })
      else console.warn('game project: worktrees were not turned on:', result.ok ? result.value.error : result.error)
    }, (reason: unknown) => { console.warn('game project: worktrees were not turned on:', reason) })
  }
  const settle = (): void => { update({ requested: false }) }

  ctx.inject(['remote.gameProject', 'slots'], (inner) => {
    const remote = inner.remote.gameProject
    let generation = 0
    const readHost = (): void => {
      const current = ++generation
      remote.defaults().then((result) => {
        if (current !== generation) return
        // A request that waited for the answer opens the dialog now; a Host without game projects lets every request lapse.
        const waiting = state.getSnapshot().requested
        update(result.ok ? { host: { status: 'on', ...result.value } } : { host: { status: 'off' }, requested: false })
        if (result.ok && (result.value.required || waiting)) readWorktreeOffer()
      }, (_reason: unknown) => {
        // A Host without game projects keeps Add workspace as upstream ships it.
        if (current === generation) update({ host: { status: 'off' }, requested: false })
      })
    }
    readHost()
    inner.on('connection/reset', readHost)
    inner.effect(() => () => {
      generation += 1
      update({ host: { status: 'pending' }, requested: false })
    }, 'ui-workspace: game project Host answer')

    const createGameProject = async (name: string, directory: string, worktrees: boolean): Promise<GameProjectOutcome> => {
      try {
        const created = await remote.create({ name, directory })
        if (!created.ok) {
          const { error } = created
          return error.code === 'gameProject/invalid-name'
            ? { ok: false, code: error.code, message: error.message, problem: error.details.problem }
            : { ok: false, code: error.code, message: error.message }
        }
        // Adoption is idempotent and merges the row into the Client list that navigation reads.
        const workspace = await dependencies.workspaces.create({ path: created.value.workspace.path })
        settle()
        dependencies.startSession(workspace.workspaceId, { clearPreviousDraft: false })
      } catch (error: unknown) {
        return { ok: false, code: 'gameProject/create-failed', message: error instanceof Error ? error.message : String(error) }
      }
      if (worktrees) enableWorktrees()
      return { ok: true }
    }
    const injected = (): GameProjectDialogInjected => ({
      hooks: { gameProjects: state, workspaceShortcuts: dependencies.shortcuts.state, directoryFlow: dependencies.directoryFlow },
      createGameProject,
      openExistingFolder: () => {
        settle()
        dependencies.shortcuts.add()
      },
      settleGameProject: settle,
    })
    inner.slots.inject('shell.overlay', () => inner.slots.register({
      name: 'shell.overlay', id: 'workspace.game-project', locale: NS, inject: injected,
    }, GameProjectDialog))
  })
  const request = (): boolean => {
    const { host, otherAgent } = state.getSnapshot()
    if (host.status === 'on') {
      update({ requested: true })
      readWorktreeOffer()
      return true
    }
    // The game list that replaces the Workspace browser shows no directory flow, and only that browser settles the flow's
    // request, which would otherwise hide the dialog from every later one; a request waits for the Host's answer instead.
    if (otherAgent && host.status === 'pending') update({ requested: true })
    return otherAgent
  }
  ctx.on('workspace/game-project-request', () => { request() })
  const shortcutNavigation = (navigation: ShortcutNavigation): ShortcutNavigation => ({
    startSession: (workspaceId, options) => {
      if (!state.getSnapshot().otherAgent) navigation.startSession(workspaceId, options)
    },
    forkSession: (sessionId, onCreated, options) => navigation.forkSession(sessionId, onCreated, options),
  })
  return { request, shortcutNavigation }
}

/**
 * The `shell.overlay` entry: the dialog while a user action asked for it, titled for the
 * first game project while first use waits for one and none is registered; nothing while
 * the sidebar's directory flow picks a folder, for a Peer that may not create one, or while
 * the Host does not serve game projects.
 * @param props - shared state, the creation and hand-over callbacks, and the locale seat.
 * @returns the dialog, or null.
 */
export function GameProjectDialog({
  useGameProjects, useWorkspaceShortcuts, useDirectoryFlow, useWorkspaces, useRemoteAccess,
  createGameProject, openExistingFolder, settleGameProject, t,
}: GameProjectDialogProps) {
  const host = useGameProjects(state => state.host)
  const requested = useGameProjects(state => state.requested)
  const offerWorktrees = useGameProjects(state => state.worktrees === 'offer' && !state.otherAgent)
  // Open existing folder needs the Workspace browser, which shows the directory flow and settles its request; while the
  // user builds games with another agent the sidebar shows the game list instead, and an unsettled request would hide
  // the dialog from every later one, so the flow's state hides the dialog only while the browser is in the sidebar.
  const browserShown = useGameProjects(state => !state.otherAgent)
  const picking = useWorkspaceShortcuts(state => state.addRequested || state.directoryBusy) && browserShown
  const flowAvailable = useDirectoryFlow(occupied => occupied) && browserShown
  const empty = useWorkspaces(state => state.phase === 'ready' && state.items.length === 0)
  const mayCreate = useRemoteAccess('gameProject/create')
  const mayAdopt = useRemoteAccess('workspace/create')
  if (host.status !== 'on' || !mayCreate || !mayAdopt || picking || !requested) return null
  return (
    <GameProjectForm
      first={host.required && empty}
      suggested={host.directory}
      offerWorktrees={offerWorktrees}
      flowAvailable={flowAvailable}
      createGameProject={createGameProject}
      openExistingFolder={openExistingFolder}
      close={settleGameProject}
      t={t}
    />
  )
}

/** One opening of the dialog: the draft and the in-flight attempt live and die with it. */
function GameProjectForm({ first, suggested, offerWorktrees, flowAvailable, createGameProject, openExistingFolder, close, t }: {
  /** Whether this is the first game project, which the title asks for to get started. */
  first: boolean
  suggested: string | null
  /** Whether the dialog offers to turn the forge bundle on. */
  offerWorktrees: boolean
  /** Whether the dialog offers Open existing folder: the sidebar shows the Workspace browser and its directory flow. */
  flowAvailable: boolean
  createGameProject: GameProjectDialogInjected['createGameProject']
  openExistingFolder: () => void
  close: () => void
  t: GameProjectDialogProps['t']
}) {
  const [name, setName] = useState('')
  const [directory, setDirectory] = useState(suggested ?? '')
  const [isolate, setIsolate] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // IME composition: Enter that commits a composition must not submit.
  const composing = useRef(false)
  const trimmedName = name.trim()
  const trimmedDirectory = directory.trim()
  const blocked = creating || !VISIBLE_CHARACTER.test(trimmedName) || trimmedDirectory === ''
  const title = first ? t('title.required') : t('title')
  const dismiss = (): void => {
    if (!creating) close()
  }
  const submit = (): void => {
    if (blocked) return
    setCreating(true)
    setError(null)
    void createGameProject(trimmedName, trimmedDirectory, offerWorktrees && isolate).then((outcome) => {
      // A created project closes the dialog through the project list or the settled request.
      if (outcome.ok) return
      setCreating(false)
      switch (outcome.code) {
        case 'gameProject/exists':
          setError(t('error.exists', { name: trimmedName }))
          break
        case 'gameProject/invalid-name':
          setError(t(NAME_PROBLEM_MESSAGES[outcome.problem ?? 'unportable'], { name: trimmedName }))
          break
        case 'gameProject/invalid-directory':
          setError(t('error.invalidDirectory'))
          break
        default:
          setError(t('error.failed', { message: outcome.message }))
      }
    })
  }
  const enter = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' && !composing.current) {
      event.preventDefault()
      submit()
    }
  }
  return (
    <Modal open headless title={title} onClose={dismiss} className={css.dialog as string}>
      <div className={css.header}>
        <h2 className={css.title}>{title}</h2>
        <button type="button" className={css.close} aria-label={t('action.close')} disabled={creating} onClick={dismiss}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      <div className={css.body}>
        <p className={css.description}>{t('description')}</p>
        <label className={css.field}>
          <span className={css.label}>{t('field.name')}</span>
          <input
            className={css.input}
            value={name}
            placeholder={t('placeholder.name')}
            data-modal-autofocus
            disabled={creating}
            onChange={(event) => { setName(event.target.value); setError(null) }}
            onCompositionStart={() => { composing.current = true }}
            onCompositionEnd={() => { composing.current = false }}
            onKeyDown={enter}
          />
        </label>
        <label className={css.field}>
          <span className={css.label}>{t('field.location')}</span>
          <input
            className={css.input}
            value={directory}
            spellCheck={false}
            disabled={creating}
            onChange={(event) => { setDirectory(event.target.value); setError(null) }}
            onCompositionStart={() => { composing.current = true }}
            onCompositionEnd={() => { composing.current = false }}
            onKeyDown={enter}
          />
          <span className={css.hint}>{suggested === null ? t('hint.noLocation') : t('hint.location')}</span>
        </label>
        {offerWorktrees && (
          <div className={css.option}>
            <Checkbox checked={isolate} disabled={creating} onChange={setIsolate} label={t('worktrees.label')} />
            <span className={css.hint}>{t('worktrees.hint')}</span>
          </div>
        )}
        {error !== null && <div className={css.error} role="alert">{error}</div>}
      </div>
      <div className={css.footer}>
        {flowAvailable && (
          <Button variant="ghost" className={css.secondary} disabled={creating} onClick={openExistingFolder}>
            {t('action.openExisting')}
          </Button>
        )}
        <Button variant="outline" disabled={creating} onClick={dismiss}>{t('action.cancel')}</Button>
        <Button variant="primary" disabled={blocked} onClick={submit}>{creating ? t('action.creating') : t('action.create')}</Button>
      </div>
    </Modal>
  )
}
