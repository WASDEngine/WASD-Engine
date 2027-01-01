/**
 * The pictures of the Asset Library's preview (fork-owned; `wasdengine/FORK.md` lists the fork changes): the account
 * service picks small ones of assets that accounts share, those of animations with a loop that plays by itself, and
 * gives them without a sign-in. The app's own pictures (wasdengine-asset-library-tiles.ts) take the places that are left
 * while accounts share too few assets, and all of them when the service gives none.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountAssetLibraryPicture } from '@deepseek-ai/dsh-deepseek-account/types'
import { ASSET_LIBRARY_ROWS } from './wasdengine-asset-library-tiles.ts'

/** The library's pictures as one window has them. */
export interface AssetLibraryPictures {
  /** The service's pictures; undefined until it answered, and empty when it could not. */
  readonly pictures: HostObservable<readonly AccountAssetLibraryPicture[] | undefined>
  /** Ask the service, unless it is being asked or has answered. Call it as soon as the preview may show. */
  readonly load: () => void
}

/**
 * Keep the library's pictures for one window, which asks for them once. A request that fails leaves none, so that the
 * app's own show, and the next `load` asks again.
 * @param read - ask the account service for the pictures.
 * @returns the pictures, which nothing has asked for yet.
 */
export function createAssetLibraryPictures(read: () => Promise<readonly AccountAssetLibraryPicture[]>): AssetLibraryPictures {
  const pictures = createSnapshotStore<readonly AccountAssetLibraryPicture[] | undefined>(undefined)
  let asked = false
  return {
    pictures,
    load: () => {
      if (asked) return
      asked = true
      void read().then((given) => { pictures.set(given) }, (_ownPicturesShow: unknown) => {
        pictures.set([])
        asked = false
      })
    },
  }
}

/**
 * Deal the pictures out to the rows of the preview, whose number and length never change.
 * @param pictures - the service's pictures; undefined until it answered.
 * @returns the rows of the preview from the top, each with its pictures from the left: the service's in turn, then the
 * app's own; undefined in every place until the service answered.
 */
export function previewRows(
  pictures: readonly AccountAssetLibraryPicture[] | undefined,
): readonly (readonly (AccountAssetLibraryPicture | undefined)[])[] {
  return ASSET_LIBRARY_ROWS.map((own, row) => {
    if (pictures === undefined) return own.map(() => undefined)
    const given = pictures.filter((_picture, index) => index % ASSET_LIBRARY_ROWS.length === row)
    return [...given, ...own.map(still => ({ still }))].slice(0, own.length)
  })
}
