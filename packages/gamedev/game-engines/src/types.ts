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
 * installation, `installing` while WASD Engine or the engine's own installer works on it, `ready`, and `failed` when
 * the last installation stopped with {@link GameEngineView.message}.
 */
export type GameEngineState = 'unsupported' | 'missing' | 'installing' | 'ready' | 'failed'

/** What an installation is doing. */
export type GameEngineInstallPhase = 'downloading' | 'verifying' | 'extracting' | 'external' | 'preparing'

/** Progress of an installation; `external` is the engine's own installer, whose size WASD Engine does not know. */
export interface GameEngineInstallProgress {
  /** What the installation is doing. */
  readonly phase: GameEngineInstallPhase
  /** Bytes received, in the `downloading` phase. */
  readonly receivedBytes?: number
  /** Size of the download, in the `downloading` phase once the server told it. */
  readonly totalBytes?: number
}

/**
 * What the user must do before WASD Engine can go on: install the engine from its maker, or the compilers that it
 * needs, Apple's Xcode on a Mac and Microsoft's Visual Studio on Windows; or accept the license of what WASD Engine
 * installs itself, {@link GameEngineView.terms}.
 */
export type GameEngineNeed = 'engine' | 'xcode' | 'visualStudio' | 'agreement'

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

/**
 * WASD Engine's own build of an engine, which the window offers beside the engine that the user installed from its maker. It
 * takes that one's place once it is installed.
 */
export type GameEngineOwnBuild =
  /** It downloads once the user accepted its license; `downloadBytes` is absent when unknown and for a build that is there. */
  | { readonly state: 'missing'; readonly terms: GameEngineTerms; readonly downloadBytes?: number }
  /** WASD Engine installs it. */
  | { readonly state: 'installing'; readonly terms: GameEngineTerms; readonly progress: GameEngineInstallProgress }
  /** The last installation stopped with `message`; `wrongFile` is that of {@link GameEngineView.wrongFile}. */
  | { readonly state: 'failed'; readonly terms: GameEngineTerms; readonly message: string; readonly wrongFile?: true }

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
  /** What the user must install, while `missing` because WASD Engine cannot install it. */
  readonly needs?: GameEngineNeed
  /** Why the last installation stopped, while `failed`. */
  readonly message?: string
  /**
   * Set while `failed` because the engine's server has another file than the one that this version of WASD Engine expects:
   * only an installation that the user asks for and the next start of the app download it again.
   */
  readonly wrongFile?: true
  /**
   * The license of the engine that WASD Engine installs itself, in every state; absent for an engine that the user
   * installs from its maker. While the user has not accepted it, the engine is `missing` and needs `agreement`.
   */
  readonly terms?: GameEngineTerms
  /** WASD Engine's own build, while the engine that the user installed from its maker is there and the build is not. */
  readonly ownBuild?: GameEngineOwnBuild
  /** Bytes that the installation downloads, while `missing` before it starts; absent when unknown. */
  readonly downloadBytes?: number
  /**
   * Whether the offered Unreal build includes MetaHuman Creator Core Data or a ready engine has it installed.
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
