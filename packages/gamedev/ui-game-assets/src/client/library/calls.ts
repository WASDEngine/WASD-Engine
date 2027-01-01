/**
 * The Asset Library's calls as the tab's state makes them: the `assetLibrary` Remote's answers with the problems that
 * the tab tells apart, and an asset's file, which the 3D and image views read through the Host's
 * `GET /api/asset-library.file` route.
 */
import type {} from '@deepseek-ai/dsh-asset-library/remote'
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { AssetFile } from '../read.ts'
import type { LibraryAnswer, LibraryCalls, LibraryProblem } from './source.ts'

/** The route that the Host serves an asset's file on, relative to the page's base URI. */
const ROUTE = 'api/asset-library.file'

/** The problems by the Remote's error codes; every other failure means that the library could not be reached. */
const PROBLEMS: Readonly<Partial<Record<RemoteFailure['code'], LibraryProblem>>> = {
  'asset-library/signed-out': 'signedOut',
  'asset-library/closed': 'closed',
  'asset-library/limit': 'limit',
  'asset-library/gone': 'gone',
  'asset-library/not-saved': 'notSaved',
}

/** The problems by the status of the file route's refusals. */
const REFUSALS: Readonly<Partial<Record<number, LibraryProblem>>> = {
  401: 'signedOut', 403: 'closed', 404: 'gone', 413: 'tooLarge', 429: 'limit',
}

function answerOf<Value>(result: RemoteResult<Value>): LibraryAnswer<Value> {
  return result.ok ? result : { ok: false, problem: PROBLEMS[result.error.code] ?? 'unreachable' }
}

/**
 * Bind the library's calls to a Session.
 * @param remote - the `assetLibrary` Remote.
 * @param folderOf - the Session's project folder now; undefined until the Host names one.
 * @returns the calls.
 */
export function libraryCalls(remote: ClientRemote['assetLibrary'], folderOf: () => string | undefined): LibraryCalls {
  return {
    search: async (query, signal) => answerOf(await remote.search(query, signal)),
    open: async (id, signal) => answerOf(await remote.open(id, signal)),
    async add(id, searchId, signal) {
      const folder = folderOf()
      return folder === undefined ? { ok: false, problem: 'noProject' } : answerOf(await remote.add(id, folder, searchId, signal))
    },
    report: async (id, reason, note, signal) => answerOf(await remote.report(id, reason, note, signal)),
  }
}

/**
 * Read an asset's file for a view.
 * @param baseUri - the page's base URI, which carries the deployment prefix or the Desktop scheme.
 * @param id - the asset, whose page was opened.
 * @param signal - cancellation.
 * @returns the file, or why it cannot be shown; it does not reject, and a read that was cancelled counts as unreachable.
 */
export async function readLibraryFile(baseUri: string, id: string, signal: AbortSignal): Promise<LibraryAnswer<AssetFile>> {
  try {
    const url = new URL(`${ROUTE}?${new URLSearchParams({ asset: id }).toString()}`, baseUri)
    const response = await fetch(url, { signal, credentials: 'same-origin', cache: 'no-store' })
    if (!response.ok) return { ok: false, problem: REFUSALS[response.status] ?? 'unreachable' }
    return { ok: true, value: { data: new Uint8Array(await response.arrayBuffer()), version: id } }
  } catch {
    // TypeError: the request failed, as when the Host is gone or the file's own server ended the transfer. AbortError:
    // the view is gone, which drops the answer.
    return { ok: false, problem: 'unreachable' }
  }
}
