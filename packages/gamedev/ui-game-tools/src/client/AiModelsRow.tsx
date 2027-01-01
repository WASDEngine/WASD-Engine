/** The AI models that agents can use, in Settings › General: one switch for each. */
import { useCallback, useId } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { AI_MODELS, type AiModel, type AiModelEntry, type AiModelPicks, type AiModelSettings } from './ai-models.ts'
import type { GameToolsLocaleKey } from './locales.ts'
import css from './AiModelsRow.module.css'

/** The settings that the Host accepted, the picks on their way to it, and the writer. */
export interface AiModelsInjected {
  hooks: {
    imageGeneration: ObservableSnapshot<ConfigFormSnapshot<AiModelSettings>>
    modelGeneration: ObservableSnapshot<ConfigFormSnapshot<AiModelSettings>>
    elevenLabs: ObservableSnapshot<ConfigFormSnapshot<AiModelSettings>>
    picks: ObservableSnapshot<AiModelPicks>
  }
  /** @param model - the switch. @param on - whether agents may use the model. */
  setOn: (model: AiModel, on: boolean) => void
}

/** Props of {@link AiModelsRow}. */
export type AiModelsRowProps = PropsRuntime<'settings.general.item'> & PropsLocale<'gameTools'> & InjectFace<AiModelsInjected>

/** The name of each switch. */
const NAMES = {
  image: 'aiModelImage',
  model3d: 'aiModel3d',
  music: 'aiModelMusic',
  soundEffects: 'aiModelSoundEffects',
  voice: 'aiModelVoice',
} as const satisfies Record<AiModel['id'], GameToolsLocaleKey>

/**
 * Show which AI models agents can use, with a switch for each.
 * @param props - the accepted settings, the picks, the writer, and localized copy.
 * @returns the row.
 */
export function AiModelsRow({ useImageGeneration, useModelGeneration, useElevenLabs, usePicks, setOn, t }: AiModelsRowProps) {
  const title = useId()
  const description = useId()
  const { picked, failed } = usePicks(value => value)
  const settings: Record<AiModelEntry, ConfigFormSnapshot<AiModelSettings>> = {
    'image-generation': useImageGeneration(value => value),
    'model-generation': useModelGeneration(value => value),
    elevenlabs: useElevenLabs(value => value),
  }
  return <div className={css.row} role="group" aria-labelledby={title} aria-describedby={description}>
    <div id={title} className={css.title}>{t('aiModelsTitle')}</div>
    <div id={description} className={css.description}>{t('aiModelsDescription')}</div>
    {AI_MODELS.map(model => <AiModelSwitch key={model.id} model={model} settings={settings[model.entry]}
      picked={picked[model.id]} setOn={setOn} t={t} />)}
    {failed && <p className={css.failed} role="alert">{t('aiModelsFailed')}</p>}
  </div>
}

function AiModelSwitch({ model, settings, picked, setOn, t }: {
  readonly model: AiModel
  /** The configuration of the plugin that has the model's tools. */
  readonly settings: ConfigFormSnapshot<AiModelSettings>
  /** The user's pick while it is being saved. */
  readonly picked: boolean | undefined
} & Pick<AiModelsRowProps, 'setOn' | 't'>) {
  const note = useId()
  const ready = settings.status === 'ready'
  // No agent has the tools of a plugin that is off or failed to start, whatever its settings say.
  const missing = settings.status === 'unavailable'
  const change = useCallback((on: boolean): void => { setOn(model, on) }, [model, setOn])
  return <div className={css.model} data-ai-model={model.id}>
    <div className={css.name}>
      <span>{t(NAMES[model.id])}</span>
      {missing && <p id={note} className={css.note}>{t('aiModelMissing')}</p>}
    </div>
    <Switch checked={ready && (picked ?? settings.value?.[model.field] === true)} label={t(NAMES[model.id])}
      describedBy={missing ? note : undefined} disabled={!ready || !settings.writable} onChange={change} />
  </div>
}
