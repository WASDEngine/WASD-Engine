/**
 * The AI models that agents can use to make things for a game, which the user turns on and off in Settings › General.
 * Each switch sets one field in the configuration of the plugin that has the tools, which withdraws them while it is
 * off. A pick shows at once; once the Host answered, the switch shows what it accepted.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'

/** Profile entry ids of the plugins that have the tools. */
export type AiModelEntry = 'image-generation' | 'model-generation' | 'elevenlabs'

/** The switches, in the order the row lists them, each with the entry and the field that it sets. */
export const AI_MODELS = [
  { id: 'image', entry: 'image-generation', field: 'enabled' },
  { id: 'model3d', entry: 'model-generation', field: 'enabled' },
  { id: 'music', entry: 'elevenlabs', field: 'music' },
  { id: 'soundEffects', entry: 'elevenlabs', field: 'soundEffects' },
  { id: 'voice', entry: 'elevenlabs', field: 'voice' },
] as const satisfies ReadonlyArray<{ readonly id: string; readonly entry: AiModelEntry; readonly field: string }>

/** One switch. */
export type AiModel = (typeof AI_MODELS)[number]

/** The fields that the switches set, as an entry's configuration holds them; each entry has its own of them. */
export type AiModelSettings = Partial<Record<AiModel['field'], boolean>>

/** The configuration form of each entry. */
export type AiModelForms = Readonly<Record<AiModelEntry, ConfigForm<AiModelSettings>>>

/** What the user picked beyond what the Host accepted. */
export interface AiModelPicks {
  /** Picks that the Host has not answered yet, by switch; undefined for a switch without one. */
  picked: { [id in AiModel['id']]?: boolean | undefined }
  /** Whether a pick could not be saved, until the next one. */
  failed: boolean
}

/** Saves the user's picks. */
export class AiModelSwitches {
  /** Observable picks. */
  readonly picks = createSnapshotStore<AiModelPicks>({ picked: {}, failed: false })
  /** How many writes of each entry the Host has not answered yet. */
  private readonly writes: Record<AiModelEntry, number> = { 'image-generation': 0, 'model-generation': 0, elevenlabs: 0 }

  /** @param forms - the configuration forms, each of which saves its writes in order. */
  constructor(private readonly forms: AiModelForms) {}

  /**
   * Turn a model on or off. A refused or failed write shows what the Host accepted last, and {@link AiModelPicks.failed}.
   * @param model - the switch.
   * @param on - whether agents may use the model.
   * @returns once the write settles.
   */
  async set(model: AiModel, on: boolean): Promise<void> {
    const { id, entry, field } = model
    this.picks.update((state) => { state.picked[id] = on; state.failed = false })
    this.writes[entry]++
    let saved = false
    try {
      saved = await this.forms[entry].set(field, on)
    } catch (_error) {
      // The row says that the pick was not saved; the form keeps the accepted value.
    }
    this.writes[entry]--
    this.picks.update((state) => {
      if (!saved) state.failed = true
      // A form publishes what the Host accepted with the last of its writes on the way, so an entry's picks stay until then.
      if (this.writes[entry] > 0) return
      for (const other of AI_MODELS) if (other.entry === entry) state.picked[other.id] = undefined
    })
  }
}
