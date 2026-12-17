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
 * What the user must install before WASD Engine can go on: the engine, from its maker, or the compilers that it needs,
 * Apple's Xcode on a Mac and Microsoft's Visual Studio on Windows.
 */
export type GameEngineNeed = 'engine' | 'xcode' | 'visualStudio'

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
}

/** The user's choice and every engine this computer's WASD Engine knows. */
export interface GameEnginesView {
  /** The engines the user builds games with, in {@link GameEngineId} order; null before the user chose. */
  readonly chosen: readonly GameEngineId[] | null
  /** Every engine that a plugin provides, Godot first. */
  readonly engines: readonly GameEngineView[]
}
