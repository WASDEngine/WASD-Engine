/**
 * Remote contribution and registrations of the choice of game engines: the Desktop introduction's step, the row in
 * Settings › General, and the choice of a new game's engine in the dialogs for a new game, while the Peer may follow the
 * `gameEngines` Remote. An installation that finished the introduction before it asked for an engine, or skipped it,
 * made its games with Godot, so Godot becomes its choice.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-game-mcp/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { OnboardingSettings } from '@deepseek-ai/dsh-client-ui-settings-account/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-game-engines/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { GameEnginesView } from '../types.ts'
import { NewGameEngine, StartEngine, type StartEngineInjected } from './EngineCards.tsx'
import { EnginesRow, type EnginesRowInjected } from './EnginesRow.tsx'
import { EnginesStep, type EnginesInjected } from './EnginesStep.tsx'
import { de, en, es, fr, ja, NS, pt, ru, SHOWN_EXPORT_NOTICE, zh } from './locales.ts'
import { createEnginesModel, suggestedEngine } from './model.ts'

/** Services required before the Remote contribution mounts. */
export const inject = ['remote', 'slots', 'locale', 'remoteAccess', 'configForms']

/** Loader entry of the account plugin, whose settings hold the introduction's progress. */
const ONBOARDING_ENTRY = 'ui-settings-account'

/** Loader entry of the game engines plugin, whose settings hold the choice. */
const ENGINES_ENTRY = 'game-engines'

/** The choice as the Host serves it, which leaves out or sends null for one that was never made. */
interface EnginesSettings {
  engines?: string | null
}

/** What the Host answers to a call: that it did it, or why it did not. */
type RemoteAnswer = { readonly ok: true } | { readonly ok: false; readonly error: { readonly message: string } }

/** Order of the row in Settings › General: after the language and theme rows, before the usage reports (91). */
const SETTINGS_ORDER = 80

/** Times a window tries to save Godot as the choice of an installation that made none, before it leaves that to the next start. */
const ADOPT_ATTEMPTS = 3

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'game-engines: dictionaries')
  const remote = ctx.remote.gameEngines
  /** Call the Host, and log a call that it refused or that was lost. @returns why it failed, or undefined. */
  const attempt = async (what: string, call: () => Promise<RemoteAnswer>): Promise<string | undefined> => {
    try {
      const answer = await call()
      if (answer.ok) return undefined
      ctx.logger.warn(`game-engines: ${what} failed`, answer.error.message)
      return answer.error.message
    } catch (error) {
      ctx.logger.warn(`game-engines: ${what} failed`, error)
      return (error as Error).message
    }
  }
  ctx.remoteAccess.whenAccess('gameEngines/follow', function* () {
    const model = createEnginesModel({
      open: () => ctx.remote.$stream<GameEnginesView>({
        name: 'game engines',
        open: signal => remote.follow(signal),
        ended: () => new Error('the game engines stream ended'),
      }),
      choose: async engines => await attempt('saving the choice', () => remote.choose([...engines])) === undefined,
      pickForProject: async (projectDir, engine) =>
        await attempt('saving the engine of a project', () => remote.pickForProject(projectDir, engine)) === undefined,
      accept: async (engine, version) =>
        await attempt('accepting the license of an engine', () => remote.acceptTerms(engine, version, SHOWN_EXPORT_NOTICE)),
    })
    yield () => { model.close() }
    // Read the engines once ahead, so that a dialog for a new game opens with its choice instead of growing by it later.
    const release = model.observable.subscribe(() => { if (model.observable.getSnapshot().view !== null) release() })
    const injected = (): EnginesInjected & StartEngineInjected => ({
      hooks: { engines: model.observable },
      toggle: model.toggle,
      // The follow stream reports how the installation goes, its failure included.
      install: (engine, ownBuild) => {
        void attempt('installing an engine', () => ownBuild === true ? remote.installOwnBuild(engine) : remote.installEngine(engine))
      },
      accept: model.accept,
      pickForProject: model.pickForProject,
    })
    yield ctx.slots.inject('settings.account.onboarding.engines', () => ctx.slots.register({
      name: 'settings.account.onboarding.engines', locale: NS, inject: injected,
    }, EnginesStep))
    yield ctx.slots.inject('settings.general.item', () => ctx.slots.register({
      name: 'settings.general.item', id: 'game-engines', order: SETTINGS_ORDER, locale: NS,
      inject: (): EnginesRowInjected => ({
        ...injected(),
        setMetaHumanCloud: async enabled => await attempt('changing MetaHuman cloud access', () => remote.setMetaHumanCloud(enabled)) === undefined,
      }),
    }, EnginesRow))
    yield ctx.slots.inject('workspace.game-project.engine', () => ctx.slots.register({
      name: 'workspace.game-project.engine', locale: NS, inject: injected,
    }, NewGameEngine))
    yield ctx.slots.inject('game-mcp.start.engine', () => ctx.slots.register({
      name: 'game-mcp.start.engine', locale: NS, inject: injected,
    }, StartEngine))
    yield ctx.on('workspace/game-project-engine', () => suggestedEngine(model.observable.getSnapshot()))
  })
  ctx.effect(() => {
    const onboarding = ctx.configForms.get<OnboardingSettings>(ONBOARDING_ENTRY)
    const engines = ctx.configForms.get<EnginesSettings>(ENGINES_ENTRY)
    let adoption: 'waiting' | 'saving' | 'saved' | 'stopped' = 'waiting'
    let attempts = 0
    const adopt = (): void => {
      const { status, value } = engines.getSnapshot()
      if (adoption !== 'waiting' || attempts === ADOPT_ATTEMPTS || status !== 'ready' || (value?.engines ?? null) !== null) return
      if ((onboarding.getSnapshot().value?.completion ?? null) === null) return
      adoption = 'saving'
      attempts += 1
      // The form's write names the revision of the settings it read, so the Host refuses it once a pick was saved.
      engines.set('engines', 'godot').then((saved) => {
        if (adoption === 'stopped') return
        adoption = saved ? 'saved' : 'waiting'
        if (saved) return
        ctx.logger.warn(`game-engines: the Host refused saving Godot as the choice, attempt ${attempts} of ${ADOPT_ATTEMPTS}`)
        // The form read the settings again after the refusal: a pick that was saved meanwhile ends the adoption.
        adopt()
      }, (error: unknown) => {
        if (adoption === 'stopped') return
        adoption = 'waiting'
        // The next change of the settings, such as their reload once the connection is back, tries again.
        ctx.logger.warn('game-engines: saving Godot as the choice failed', error)
      })
    }
    const disposers = [onboarding.subscribe(adopt), engines.subscribe(adopt)]
    adopt()
    return () => {
      adoption = 'stopped'
      for (const dispose of disposers) dispose()
    }
  }, 'game-engines: Godot for an introduction that asked for no engine')
}

/**
 * Mount the `gameEngines` Remote, then the UI that calls it; the UI is withdrawn before the Remote.
 * @param ctx - client plugin lifetime.
 * @param contribution - generated `gameEngines` Remote definitions.
 * @returns the disposer that removes both contributions.
 */
export async function mountGameEngines(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.gameEngines', ...inject.slice(1)], registerUi)
  try {
    await ui
  } catch (error) {
    await ui.dispose()
    await unmountRemote()
    throw error
  }
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
