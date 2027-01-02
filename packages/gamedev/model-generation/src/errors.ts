/**
 * The failures of the 3D model tool: each one a `HarnessError` with a stable code, so that a tool result keeps what
 * failed beside the model-facing message.
 * @module @deepseek-ai/dsh-model-generation/src/errors
 */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** The codes of the 3D model tool's failures. */
export const MODEL3D_ERROR = {
  /** The call was refused before anything was sent: an argument, or a file it names. */
  refused: 'MODEL3D_REFUSED',
  /** WASD Engine is signed out, or the API refused the signed-in account. */
  account: 'MODEL3D_ACCOUNT',
  /** The account's AI usage and credits are used up. */
  usageLimit: 'MODEL3D_USAGE_LIMIT',
  /** The account has as many models in the making as it may, or the API is busy. */
  busy: 'MODEL3D_BUSY',
  /**
   * No answer that the API made: the connection failed, no answer came in time, or a server failed (HTTP 5xx), among
   * them the API's own refusal while no server makes 3D models.
   */
  unavailable: 'MODEL3D_UNAVAILABLE',
  /** The API refused the request, as for an image that no model can be made of, or answered in an unexpected way. */
  request: 'MODEL3D_REQUEST',
  /** The model could not be made, which costs nothing. */
  failed: 'MODEL3D_FAILED',
  /** The call's longest wait ended before the model was finished. */
  unfinished: 'MODEL3D_UNFINISHED',
  /** The model was made, and charged, but could not be saved. */
  notSaved: 'MODEL3D_NOT_SAVED',
} as const

/** One of {@link MODEL3D_ERROR}'s codes. */
export type Model3dErrorCode = (typeof MODEL3D_ERROR)[keyof typeof MODEL3D_ERROR]

/** A failure of the 3D model tool, whose message says what happened and what to do. */
export class ModelGenerationError extends HarnessError {}

/**
 * The refusal of a call before anything is sent.
 * @param message - what is wrong with the call and what to pass instead.
 * @returns the error, with code `MODEL3D_REFUSED`.
 */
export function refusal(message: string): ModelGenerationError {
  return new ModelGenerationError(message, MODEL3D_ERROR.refused)
}

/**
 * A failure as the tool reports it: a `HarnessError` as it is, anything else as a {@link ModelGenerationError} with its
 * message, the code given, and the failure as its cause.
 * @param error - the failure.
 * @param code - the code of a failure without one.
 * @returns the error to throw.
 */
export function modelError(error: unknown, code: Model3dErrorCode): HarnessError {
  if (error instanceof HarnessError) return error
  return new ModelGenerationError(error instanceof Error ? error.message : String(error), code, { cause: error })
}
