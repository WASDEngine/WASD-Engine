/**
 * The expected failures of the Asset Library's tools and its Remote. `AssetLibraryError` is the plugin's class, so a tool
 * result records it with a code that names what comes next:
 * - `LIBRARY_ACCOUNT`: no account is signed in, its sign-in has expired, or its address is not confirmed yet; the user
 *   signs in to WASD Engine again.
 * - `LIBRARY_CLOSED`: the library is not open to the account.
 * - `LIBRARY_LIMIT`: the account reached the day's searches, downloads, or reports; make the asset, or try after midnight
 *   UTC.
 * - `LIBRARY_ASSET_NOT_FOUND`: no asset of the library has the id, or the asset was taken out; find another one with
 *   `library_search`.
 * - `LIBRARY_TOO_LARGE`: the asset's file is larger than `maxDownloadBytes`.
 * - `LIBRARY_ALREADY_EXISTS`: something other than a file stands where the asset goes; download into another folder.
 * - `LIBRARY_DOWNLOAD_CORRUPT`: the file arrived damaged, shorter, or longer than the library says; nothing was saved.
 * - `LIBRARY_DISK_FAILED`: the download failed on the disk, as when permission is missing or the disk is full. The
 *   message names the file and the error code, and `cause` holds the file system's error.
 * - `LIBRARY_REQUEST_FAILED`: the site or its file storage could not be reached, broke off, or answered in a form that
 *   the plugin cannot read; nothing was saved, so try again later.
 *
 * An argument that breaks a rule the parameter schema cannot state throws `ToolArgsError` (`INVALID_ARGS`) instead.
 * @module @deepseek-ai/dsh-asset-library/src/errors
 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { AssetLibraryRequestError } from '@deepseek-ai/dsh-game-mcp/kit'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {} from './types.ts'

/** Every code of an Asset Library failure; the module documentation gives each one's meaning. */
export const LIBRARY_ERROR_CODES = [
  'LIBRARY_ACCOUNT',
  'LIBRARY_CLOSED',
  'LIBRARY_LIMIT',
  'LIBRARY_ASSET_NOT_FOUND',
  'LIBRARY_TOO_LARGE',
  'LIBRARY_ALREADY_EXISTS',
  'LIBRARY_DOWNLOAD_CORRUPT',
  'LIBRARY_DISK_FAILED',
  'LIBRARY_REQUEST_FAILED',
] as const

/** One code of {@link LIBRARY_ERROR_CODES}. */
export type LibraryErrorCode = typeof LIBRARY_ERROR_CODES[number]

/** A failure of the Asset Library, with a message for the model. */
export class AssetLibraryError extends HarnessError {
  override readonly code: LibraryErrorCode

  /**
   * @param message - what failed and what to do next.
   * @param code - the failure's code.
   * @param options - the failure's cause.
   */
  constructor(message: string, code: LibraryErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'AssetLibraryError'
    this.code = code
  }
}

/**
 * The plugin's errors for the failures of the game tools kit's shared code: its requests, the files it writes, and the
 * folders it resolves.
 */
export const LIBRARY_ERRORS = {
  /**
   * @param failure - a failed request, with its HTTP status.
   * @returns `LIBRARY_REQUEST_FAILED` with the request as its cause.
   */
  request: (failure: AssetLibraryRequestError): Error => new AssetLibraryError(failure.message, 'LIBRARY_REQUEST_FAILED', { cause: failure }),
  /**
   * @param message - what stands where the file goes.
   * @returns `LIBRARY_ALREADY_EXISTS`.
   */
  exists: (message: string): Error => new AssetLibraryError(message, 'LIBRARY_ALREADY_EXISTS'),
  /**
   * @param message - the file that would leave the folder.
   * @returns `LIBRARY_DOWNLOAD_CORRUPT`.
   */
  corrupt: (message: string): Error => new AssetLibraryError(message, 'LIBRARY_DOWNLOAD_CORRUPT'),
  /**
   * @param message - the step, the file, and the error code.
   * @param cause - the file system's error.
   * @returns `LIBRARY_DISK_FAILED` with the file system's error as its cause.
   */
  disk: (message: string, cause: unknown): Error => new AssetLibraryError(message, 'LIBRARY_DISK_FAILED', { cause }),
  /**
   * @param limitMs - the time limit that a call of the window passed.
   * @returns `LIBRARY_REQUEST_FAILED`.
   */
  late: (limitMs: number): Error => new AssetLibraryError(`WASD Engine did not answer within ${String(Math.round(limitMs / 1000))} seconds. Try again later.`, 'LIBRARY_REQUEST_FAILED'),
  /**
   * @param message - the refused argument.
   * @returns `ToolArgsError` (`INVALID_ARGS`).
   */
  argument: (message: string): Error => new ToolArgsError([message]),
} as const

/** The Remote's code of each failure, by which a window words it. */
const REMOTE_CODES = {
  LIBRARY_ACCOUNT: 'asset-library/signed-out',
  LIBRARY_CLOSED: 'asset-library/closed',
  LIBRARY_LIMIT: 'asset-library/limit',
  LIBRARY_ASSET_NOT_FOUND: 'asset-library/gone',
  LIBRARY_TOO_LARGE: 'asset-library/not-saved',
  LIBRARY_ALREADY_EXISTS: 'asset-library/not-saved',
  LIBRARY_DOWNLOAD_CORRUPT: 'asset-library/unreachable',
  LIBRARY_DISK_FAILED: 'asset-library/not-saved',
  LIBRARY_REQUEST_FAILED: 'asset-library/unreachable',
} as const satisfies Readonly<Record<LibraryErrorCode, string>>

/**
 * A failure as the Remote reports it.
 * @param error - what a call of the library threw.
 * @returns the Remote's error for a failure of the library, and any other error as it is.
 */
export function remoteFailure(error: unknown): unknown {
  return error instanceof AssetLibraryError ? new RemoteError(REMOTE_CODES[error.code], error.message, {}, { cause: error }) : error
}
