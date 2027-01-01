/**
 * Following whether the signed-in account may use the Asset Library, from the Host's `assetLibrary.follow` stream. A
 * stream that ends after it delivered reopens at once; one that stops before its first view reopens after
 * {@link FOLLOW_RETRY_INITIAL_MS}, doubling up to {@link FOLLOW_RETRY_MAX_MS}. The last view stays in force meanwhile.
 */
import type { LibraryCatalog, LibraryView } from '@deepseek-ai/dsh-asset-library/types'

/** Delay before a stream reopens after an attempt that delivered nothing. */
export const FOLLOW_RETRY_INITIAL_MS = 1000

/** Ceiling of the reopen delay. */
export const FOLLOW_RETRY_MAX_MS = 30_000

/** One item of a {@link ViewStream}. */
export interface ViewDelivery {
  /** The view. */
  readonly value: LibraryView
  /** Mark the item as applied. */
  accept(): void
}

/** One logical follow stream that reopens itself across carrier losses (the Gateway's `RemoteStream`). */
export interface ViewStream extends AsyncIterable<ViewDelivery> {
  /** Stop the stream for good. @returns once nothing can still deliver. */
  dispose(): Promise<void>
}

/**
 * Follow the library.
 * @param open - opens the follow stream.
 * @param receive - takes each view's catalog; null while the account may not use the library.
 * @returns a function that stops following.
 */
export function followLibrary(open: () => ViewStream, receive: (catalog: LibraryCatalog | null) => void): () => void {
  let stream: ViewStream | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  const follow = (): void => {
    const opened = open()
    stream = opened
    void (async () => {
      let delivered = false
      try {
        for await (const delivery of opened) {
          if (stream !== opened) return
          delivery.accept()
          delivered = true
          receive(delivery.value.catalog)
        }
      } catch (_streamFailed) {
        // A terminal stream failure stops the stream as an end does; both reopen it below.
      }
      if (stream !== opened) return
      failures = delivered ? 0 : failures + 1
      if (delivered) follow()
      else retry = setTimeout(follow, Math.min(FOLLOW_RETRY_MAX_MS, FOLLOW_RETRY_INITIAL_MS * 2 ** (failures - 1)))
    })()
  }
  follow()
  return () => {
    clearTimeout(retry)
    const stopped = stream
    stream = undefined
    void stopped?.dispose()
  }
}
