/**
 * Wire types of the `gameEngines` Remote: the engines the user builds games with and how far each one is installed.
 * @module @deepseek-ai/dsh-game-engines/types
 */
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The choice cannot be saved: the Host runs no Settings service, or the plugin has no profile entry. */
    'game-engines/settings-unavailable': Record<string, never>
  }
}

/** A game engine that WASD Engine can build games with. */
export type GameEngineId = 'godot' | 'unreal'

/**
 * How far an engine is usable on this computer: `unsupported` where WASD Engine cannot run it, `missing` before its
 * installation, `installing` while WASD Engine works on it, `ready`, and `failed` when the last installation stopped with
 * {@link GameEngineView.message}.
 */
export type GameEngineState = 'unsupported' | 'missing' | 'installing' | 'ready' | 'failed'

/** What an installation is doing. */
export type GameEngineInstallPhase = 'downloading' | 'verifying' | 'extracting'

/** Progress of an installation. */
export interface GameEngineInstallProgress {
  /** What the installation is doing. */
  readonly phase: GameEngineInstallPhase
  /** Bytes received, in the `downloading` phase. */
  readonly receivedBytes?: number
  /** Size of the download, in the `downloading` phase once the server told it. */
  readonly totalBytes?: number
}

/** What the user must do before WASD Engine can go on: accept the engine's license, {@link GameEngineView.terms}. */
export type GameEngineNeed = 'agreement'

/** A license that the user accepts before WASD Engine installs an engine for them. */
export interface GameEngineTerms {
  /** The license's version, which an acceptance names. */
  readonly version: string
  /** Web page of the license. */
  readonly url: string
}

/**
 * The notice about exported Unreal games that the window shows with the license of {@link GameEngineView.terms}, in the
 * texts of `UNREAL_AGREEMENT`. Its name changes with the obligations that they tell, and an acceptance gives the name of
 * the notice that the user read.
 */
export type UnrealExportNotice = 'unreal-exports-v1'

/** One engine as the window shows it. */
export interface GameEngineView {
  /** The engine. */
  readonly id: GameEngineId
  /** How far it is usable. */
  readonly state: GameEngineState
  /** Version that WASD Engine uses, such as `4.8`. */
  readonly version?: string
  /** Progress, while `installing`. */
  readonly progress?: GameEngineInstallProgress
  /** What the user must do first, while `missing` because WASD Engine cannot install or run it before. */
  readonly needs?: GameEngineNeed
  /** Why the last installation stopped, while `failed`. */
  readonly message?: string
  /**
   * Set while `failed` because the engine's server has another file than the one that this version of WASD Engine expects:
   * only an installation that the user asks for and the next start of the app download it again.
   */
  readonly wrongFile?: true
  /**
   * The license that the user accepts for the engine, while it is `ready` and while it is `missing` and needs `agreement`;
   * absent for an engine without one.
   */
  readonly terms?: GameEngineTerms
  /** Bytes that the installation downloads, while `missing` before it starts; absent when unknown. */
  readonly downloadBytes?: number
  /**
   * Whether the Unreal build that would be downloaded includes MetaHuman Creator Core Data, or a ready one has it.
   * A missing optional component leaves Unreal usable. Omitted when unknown or inapplicable.
   */
  readonly metaHumanCoreData?: 'included' | 'missing'
  /** Optional Epic services for stock presets. `on` means the user enabled them, not that a session cannot expire. */
  readonly metaHumanCloud?: 'off' | 'connecting' | 'on' | 'failed'
}

/** The user's choice and every engine this computer's WASD Engine knows. */
export interface GameEnginesView {
  /** The engines the user builds games with, in {@link GameEngineId} order; null before the user chose. */
  readonly chosen: readonly GameEngineId[] | null
  /** Every engine that a plugin provides, Godot first. */
  readonly engines: readonly GameEngineView[]
}
