/** One engine's installation, as the introduction's cards and the Settings row show it: a line of text and what the user can do. */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { GameEngineId, GameEngineInstallProgress, GameEngineView } from '../types.ts'
import type { NS } from './locales.ts'
import css from './EngineStatus.module.css'

/** Where Epic Games offers Unreal Engine, whose installation asks for an Epic account and its license. */
export const UNREAL_DOWNLOAD_URL = 'https://www.unrealengine.com/download'

/** Xcode's page in the App Store. */
export const XCODE_URL = 'https://apps.apple.com/app/xcode/id497799835'

type Translate = TranslateNS<typeof NS>

/**
 * How much of a download has arrived.
 * @param progress - the installation's progress.
 * @returns the percentage, or undefined outside a download and before its size is known.
 */
function downloadPercent(progress: GameEngineInstallProgress | undefined): number | undefined {
  if (progress?.phase !== 'downloading' || progress.totalBytes === undefined || progress.totalBytes === 0) return undefined
  return Math.min(100, Math.floor((progress.receivedBytes ?? 0) / progress.totalBytes * 100))
}

function installingText(progress: GameEngineInstallProgress | undefined, t: Translate): string {
  if (progress === undefined) return t('status.installing')
  switch (progress.phase) {
    case 'downloading': {
      const percent = downloadPercent(progress)
      return percent === undefined ? t('status.installing') : t('status.downloading', { percent })
    }
    case 'verifying': return t('status.verifying')
    case 'extracting': return t('status.extracting')
    case 'external': return t('status.external')
    case 'preparing': return t('status.preparing')
    /* v8 ignore next -- closed GameEngineInstallPhase union exhaustiveness guard */
    default: return assertNever(progress.phase, 'GameEngineInstallProgress.phase')
  }
}

/**
 * The text of an engine's state.
 * @param engine - the engine.
 * @param t - localized copy.
 * @returns the text.
 */
export function engineStatusText(engine: GameEngineView, t: Translate): string {
  switch (engine.state) {
    case 'unsupported': return t('status.unsupported')
    case 'installing': return installingText(engine.progress, t)
    case 'ready': return engine.version === undefined ? t('status.ready') : t('status.readyVersion', { version: engine.version })
    case 'failed': return t('status.failed', { message: engine.message ?? '' })
    case 'missing':
      if (engine.needs === 'xcode') return t('status.needsXcode')
      return engine.needs === 'engine' ? t('status.needsEngine', { version: engine.version ?? '' }) : t('status.notInstalled')
    /* v8 ignore next -- closed GameEngineState union exhaustiveness guard */
    default: return assertNever(engine.state, 'GameEngineView.state')
  }
}

/** Props of {@link EngineStatus}. */
export interface EngineStatusProps {
  /** The engine. */
  readonly engine: GameEngineView
  /** Whether the user builds games with it; the actions show only then. */
  readonly chosen: boolean
  /** Try its installation again. @param engine - the engine. */
  readonly install: (engine: GameEngineId) => void
  readonly t: Translate
}

/**
 * Show how far an engine is installed and, while the user wants it, the next step that only the user can take. A long
 * failure shows its first lines, and all of it as hover text.
 * @param props - the engine, whether it is chosen, the retry, and localized copy.
 * @returns the status line.
 */
export function EngineStatus({ engine, chosen, install, t }: EngineStatusProps) {
  const failed = engine.state === 'failed'
  const needs = engine.state === 'missing' ? engine.needs : undefined
  const percent = engine.state === 'installing' ? downloadPercent(engine.progress) : undefined
  return <div className={css.status} data-state={engine.state}>
    <span className={css.text} role={failed ? 'alert' : 'status'} title={failed ? engine.message : undefined}>{engineStatusText(engine, t)}</span>
    {chosen && failed && (
      <button type="button" className={css.action} onClick={() => { install(engine.id) }}>{t('action.retry')}</button>
    )}
    {chosen && needs === 'engine' && (
      <a className={css.action} href={UNREAL_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener">{t('action.getEngine')}</a>
    )}
    {chosen && needs === 'xcode' && (
      <a className={css.action} href={XCODE_URL} target="_blank" rel="noreferrer noopener">{t('action.getXcode')}</a>
    )}
    {percent !== undefined && <span className={css.bar} aria-hidden="true"><span style={{ width: `${percent}%` }} /></span>}
  </div>
}
