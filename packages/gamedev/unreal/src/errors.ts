/**
 * The failures of the Unreal tools: one error class whose message tells the agent or the user what to do, and whose
 * code tells programs which kind of failure it is.
 * @module @deepseek-ai/dsh-unreal/src/errors
 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { EXPORT_UNAVAILABLE } from '@deepseek-ai/dsh-godot'

/** The codes of {@link UnrealError}. */
export const UNREAL_ERROR = {
  /** A call's arguments cannot be used. */
  argument: 'UNREAL_ARGUMENT',
  /** Unreal Engine is not installed, not ready yet, or cannot run on this computer, or the plugin stopped. */
  unavailable: 'UNREAL_UNAVAILABLE',
  /** No usable Unreal project, or one that cannot be created. */
  project: 'UNREAL_PROJECT',
  /** The project's code did not compile, or the game was not packaged. */
  build: 'UNREAL_BUILD',
  /**
   * This computer cannot export a game for the platform. Every engine's exports use this code, so that a release can
   * leave the platform out.
   */
  export: 'GAME_EXPORT_UNAVAILABLE' satisfies typeof EXPORT_UNAVAILABLE,
  /** The windowless editor did not start, ended, or refused a request. */
  editor: 'UNREAL_EDITOR',
  /** No Unreal game of the Session runs, or it ended while it started. */
  notRunning: 'UNREAL_NOT_RUNNING',
} as const

/** One of the {@link UNREAL_ERROR} codes. */
export type UnrealErrorCode = typeof UNREAL_ERROR[keyof typeof UNREAL_ERROR]

/** A failure of an Unreal tool; its message says what went wrong and what to do about it. */
export class UnrealError extends HarnessError {
  declare readonly code: UnrealErrorCode
}

/**
 * A call that a project's editor did not take, such as one that is busy with other work or has no place to start. Nothing
 * of the project changed, and the same call works once what the message names is out of the way.
 */
export class EditorRefusal extends UnrealError {
  /** @param message - why, and what to do about it. */
  constructor(message: string) {
    super(message, UNREAL_ERROR.editor)
  }
}

/** A call for which a project's editor would have to start again, while it holds changes that nobody saved. */
export class UnsavedChangesError extends UnrealError {
  /**
   * @param message - why the editor has to start again, and to save the project first; by default for a call that this
   *   editor cannot take as it runs.
   */
  constructor(message: string = 'The Unreal editor has to start again for this, which would lose its unsaved changes. Save the project with unreal_python first.') {
    super(message, UNREAL_ERROR.editor)
  }
}

/**
 * The failure of a call whose arguments cannot be used.
 * @param message - which argument is wrong, and how.
 * @returns the error.
 */
export function argumentError(message: string): UnrealError {
  return new UnrealError(message, UNREAL_ERROR.argument)
}
