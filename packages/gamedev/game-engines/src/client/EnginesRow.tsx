/** The game engines in Settings › General: a switch and the installation of each engine. */
import { useCallback, useId, useState } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { GameEngineView } from '../types.ts'
import type { EnginesInjected } from './EnginesStep.tsx'
import { EngineStatus } from './EngineStatus.tsx'
import type { NS } from './locales.ts'
import { chosenEngines, refusalOf } from './model.ts'
import css from './EnginesRow.module.css'

/** Only Settings can start Epic sign-in. The engine stream reports its progress and outcome. */
export interface EnginesRowInjected extends EnginesInjected {
  /** @param enabled - start sign-in, or cancel and disable. @returns whether the Host accepted the request. */
  readonly setMetaHumanCloud: (enabled: boolean) => Promise<boolean>
}

/** Props of {@link EnginesRow}. */
export type EnginesRowProps = PropsRuntime<'settings.general.item'> & PropsLocale<typeof NS> & InjectFace<EnginesRowInjected>

/**
 * Show the engines the user builds games with. The last one that is on stays on, and an engine that does not run on
 * this computer cannot be turned on.
 * @param props - the engines, their switches and retry, and localized copy.
 * @returns the row, or nothing before the Host's first view and while no plugin provides an engine.
 */
export function EnginesRow({ useEngines, toggle, install, accept, setMetaHumanCloud, t }: EnginesRowProps) {
  const snapshot = useEngines(value => value)
  if (snapshot.view === null || snapshot.view.engines.length === 0) return null
  const chosen = chosenEngines(snapshot)
  const unreal = snapshot.view.engines.find(engine => engine.id === 'unreal')
  return <div className={css.row}>
    <div className={css.title}>{t('settings.title')}</div>
    <div className={css.description}>{t('settings.description')}</div>
    {snapshot.view.engines.map(engine => <EngineSwitch key={engine.id} engine={engine} on={chosen.includes(engine.id)}
      last={chosen.length === 1} refusal={refusalOf(snapshot, engine.id)} toggle={toggle} install={install} accept={accept} t={t} />)}
    {snapshot.saveFailed && <p className={css.failed} role="alert">{t('save.failed')}</p>}
    {chosen.includes('unreal') && unreal?.state === 'ready' && unreal.metaHumanCloud !== undefined &&
      <MetaHumanCloud state={unreal.metaHumanCloud} setMetaHumanCloud={setMetaHumanCloud} t={t} />}
  </div>
}

type CloudState = NonNullable<GameEngineView['metaHumanCloud']>

const CLOUD_ACTION = { off: 'cloud.enable', connecting: 'cloud.cancel', on: 'cloud.disable', failed: 'cloud.enable' } as const

function MetaHumanCloud({ state, setMetaHumanCloud, t }: { readonly state: CloudState } & Pick<EnginesRowProps, 'setMetaHumanCloud' | 't'>) {
  const title = useId()
  const description = useId()
  const [saving, setSaving] = useState(false)
  const [refused, setRefused] = useState<CloudState>()
  const change = useCallback(() => {
    if (saving) return
    setSaving(true)
    setRefused(undefined)
    void setMetaHumanCloud(state === 'off' || state === 'failed').then((accepted) => {
      if (!accepted) setRefused(state)
      setSaving(false)
    })
  }, [saving, setMetaHumanCloud, state])
  const failed = state === 'failed' || refused === state
  return <div className={css.cloud} role="group" aria-labelledby={title}>
    <div className={css.cloudHeader}>
      <span id={title} className={css.title}>{t('cloud.title')}</span>
      <Button variant="outline" size="sm" aria-describedby={description} aria-busy={saving} disabled={saving} onClick={change}>
        {t(CLOUD_ACTION[state])}
      </Button>
    </div>
    <div id={description} className={css.description}>
      <div>{t('cloud.description')}</div>
      <div role={failed ? 'alert' : 'status'} className={failed ? css.error : undefined}>
        {refused === state ? t('save.failed') : t(`cloud.${state}`)}
      </div>
    </div>
  </div>
}

function EngineSwitch({ engine, on, last, refusal, toggle, install, accept, t }: {
  readonly engine: GameEngineView
  /** Whether the user builds games with it. */
  readonly on: boolean
  /** Whether the user builds games with one engine only, which then stays on. */
  readonly last: boolean
  /** Why the Host refused the user's acceptance of its license. */
  readonly refusal: string | undefined
} & Pick<EnginesRowProps, 'toggle' | 'install' | 'accept' | 't'>) {
  const kept = on && last
  // Its games may have run in an Unreal Engine from Epic Games, which an update of WASD Engine stopped using.
  const waits = on && engine.id === 'unreal' && engine.state === 'missing' && engine.needs === 'agreement'
  const title = t(`${engine.id}.title`)
  const flip = useCallback((): void => { toggle(engine.id) }, [engine.id, toggle])
  return <div className={css.engine} data-engine={engine.id}>
    <div className={css.name}>
      <span>{title}</span>
      {waits && <p className={css.ownBuild}>{t('settings.ownBuild')}</p>}
      <EngineStatus engine={engine} chosen={on} refusal={refusal} install={install} accept={accept} t={t} />
    </div>
    <Switch checked={on} label={t('settings.use', { engine: title })} title={kept ? t('settings.last') : undefined}
      disabled={kept || (!on && engine.state === 'unsupported')} onChange={flip} />
  </div>
}
