/**
 * The choice of a new game's engine in the dialogs for a new game: Create a game project (`workspace.game-project.engine`
 * of `ui-workspace`) and Start developing (`game-mcp.start.engine` of `ui-game-mcp`). A card for each engine that this
 * computer runs shows its logo and says how far it is installed, and picking one that is missing installs it at once.
 * Under the cards stands what only the user can do for the picked engine, such as installing it from its maker or
 * accepting its license, then the trademark notice that the logo of Unreal Engine calls for. Nothing shows while there is
 * no choice, before the Host's first view and where fewer than two engines run.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { IconCheckOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-game-mcp/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { GameEngineId, GameEngineView } from '../types.ts'
import { EngineIcon, TrademarkNotice } from './EngineIcon.tsx'
import { EngineStatus, engineStatusText, type EngineStatusProps } from './EngineStatus.tsx'
import type { EnginesInjected } from './EnginesStep.tsx'
import type { GameEnginesUiKey, NS } from './locales.ts'
import { offeredEngines, refusalOf, suggestedEngine, type EnginesSnapshot } from './model.ts'
import css from './EngineCards.module.css'

/** Registration-side dependencies of the choice in the Create a game project dialog. */
export type NewGameEngineInjected = Pick<EnginesInjected, 'hooks' | 'install' | 'accept'>

/** Registration-side dependencies of the choice in Start developing's dialog. */
export interface StartEngineInjected extends NewGameEngineInjected {
  /**
   * Save the engine of a project's game, which also installs it.
   * @param projectDir - absolute folder of the project.
   * @param engine - the engine.
   * @returns whether the Host saved it.
   */
  readonly pickForProject: (projectDir: string, engine: GameEngineId) => Promise<boolean>
}

/** Props of {@link NewGameEngine}. */
export type NewGameEngineProps = PropsRuntime<'workspace.game-project.engine'> & PropsLocale<typeof NS> & InjectFace<NewGameEngineInjected>

/** Props of {@link StartEngine}. */
export type StartEngineProps = PropsRuntime<'game-mcp.start.engine'> & PropsLocale<typeof NS> & InjectFace<StartEngineInjected>

/**
 * The engine of a project that the user creates. Until they pick one it is the suggested one, which the dialog then
 * creates the project with.
 * @param props - the pick and whether the creation runs, the engines, their installation, and localized copy.
 * @returns the choice, or nothing without one.
 */
export function NewGameEngine({ engine: picked, pick, busy, useEngines, install, accept, t }: NewGameEngineProps) {
  const snapshot = useEngines(value => value)
  const choose = useCallback((engine: GameEngineView): void => {
    pick(engine.id)
    if (engine.state === 'missing' || engine.state === 'failed') install(engine.id)
  }, [install, pick])
  return <EngineCards snapshot={snapshot} selected={picked ?? suggestedEngine(snapshot)} disabled={busy} choose={choose}
    missing={picked === undefined ? 'project.installsOnCreate' : 'status.installing'} install={install} accept={accept} t={t} />
}

/**
 * The engine of a project whose game the user starts, as Start developing's dialog shows it, which also names it in its
 * prompt: the user's pick, which the dialog shows at once and the choice saves with the project, else the project's
 * engine, if any. A pick that could not be saved shows the project's engine again.
 * @param props - the project and the engine that the dialog shows, the engines, their installation, the save, and
 *   localized copy.
 * @returns the choice, or nothing without one.
 */
export function StartEngine({ projectDir, engine: shown, show, reread, useEngines, pickForProject, install, accept, t }: StartEngineProps) {
  const snapshot = useEngines(value => value)
  const [failed, setFailed] = useState(false)
  const picks = useRef(0)
  // The dialog forgets a pick as it closes, which a save that fails later must not undo in a dialog opened again.
  useEffect(() => () => { picks.current += 1 }, [])
  const choose = useCallback((engine: GameEngineView): void => {
    const turn = ++picks.current
    show(engine.id)
    setFailed(false)
    void pickForProject(projectDir, engine.id).then((kept) => {
      if (kept) reread()
      else if (turn === picks.current) {
        show(undefined)
        setFailed(true)
      }
    })
  }, [pickForProject, projectDir, reread, show])
  return <EngineCards snapshot={snapshot} selected={shown} failed={failed} choose={choose} missing="status.installing"
    install={install} accept={accept} t={t} />
}

/**
 * How far an engine is installed, in the few words that its card has room for.
 * @param engine - the engine.
 * @param missing - what to say of a missing engine that WASD Engine installs by itself.
 * @param t - localized copy.
 * @returns the text.
 */
function cardText(engine: GameEngineView, missing: GameEnginesUiKey, t: EngineCardsProps['t']): string {
  switch (engine.state) {
    case 'ready': return engine.version === undefined ? t('status.ready') : t('status.readyVersion', { version: engine.version })
    case 'missing': return t(engine.needs === undefined ? missing : 'project.notInstalled')
    case 'failed': return t('project.failed')
    case 'installing':
    case 'unsupported': return engineStatusText(engine, t)
    /* v8 ignore next -- closed GameEngineState union exhaustiveness guard */
    default: return assertNever(engine.state, 'GameEngineView.state')
  }
}

interface EngineCardsProps extends Pick<EngineStatusProps, 'install' | 'accept' | 't'> {
  readonly snapshot: EnginesSnapshot
  /** Id of the engine whose card shows as picked. */
  readonly selected: string | undefined
  /** Whether the choice is locked. */
  readonly disabled?: boolean
  /** Whether the last pick could not be saved. */
  readonly failed?: boolean
  /** What the picked card says of a missing engine that WASD Engine installs by itself. */
  readonly missing: GameEnginesUiKey
  readonly choose: (engine: GameEngineView) => void
}

function EngineCards({ snapshot, selected, disabled, failed, missing, choose, install, accept, t }: EngineCardsProps) {
  const id = useId()
  const engines = offeredEngines(snapshot)
  if (engines.length === 0) return null
  const current = engines.find(engine => engine.id === selected)
  const refusal = current === undefined ? undefined : refusalOf(snapshot, current.id)
  const asks = current !== undefined && (current.state === 'failed' || current.needs !== undefined || refusal !== undefined)
  return <fieldset className={css.choice} disabled={disabled}>
    <legend className={css.legend}>{t('project.title')}</legend>
    <div className={css.cards}>
      {engines.map((engine) => {
        const picked = engine === current
        const card = `${id}-${engine.id}`
        return <label key={engine.id} className={css.card} data-engine={engine.id} data-selected={picked || undefined}>
          <input type="radio" className={css.radio} name={id} checked={picked} onChange={() => { choose(engine) }}
            aria-labelledby={`${card}-name`} aria-describedby={`${card}-state`} />
          <EngineIcon engine={engine.id} />
          <span className={css.text}>
            <span id={`${card}-name`} className={css.name}>{t(`${engine.id}.title`)}</span>
            <span id={`${card}-state`} className={css.state}>{cardText(engine, picked ? missing : 'status.notInstalled', t)}</span>
          </span>
          <span className={css.check} aria-hidden="true"><IconCheckOutlineRegular size={12} /></span>
        </label>
      })}
    </div>
    {asks && <div className={css.next}>
      <EngineStatus engine={current} chosen refusal={refusal} install={install} accept={accept} t={t} />
    </div>}
    {failed === true && <p className={css.failed} role="alert">{t('save.failed')}</p>}
    <TrademarkNotice engines={engines} className={css.notice} t={t} />
  </fieldset>
}
