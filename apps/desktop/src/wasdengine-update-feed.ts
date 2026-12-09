/**
 * WASD Engine: the update provider of a feed on github.com, as the GitHub releases feed of
 * `WASDENGINE_DESKTOP_BRAND.releaseRepository` is. `DesktopUpdateProvider` sends a feed the app's version, update
 * channel, platform, and architecture and electron-updater's persistent `.updaterId` in headers of each feed request,
 * and electron-updater itself sends that id as `x-user-staging-id`. GitHub uses none of them, so
 * `installDesktopUpdateProvider` (`updates/electron-updater/provider.ts`) gives such a feed {@link GitHubFeedProvider},
 * whose feed requests carry neither.
 */
import type { OutgoingHttpHeaders } from 'node:http'
import { GenericProvider } from 'electron-updater/out/providers/GenericProvider.js'

/** The header in which electron-updater sends its persistent `.updaterId` with each feed request. */
const STAGING_ID_HEADER = 'x-user-staging-id'

/**
 * Whether a generic feed is on github.com.
 * @param configuration - the feed's configuration from `app-update.yml`.
 * @returns true for an HTTPS feed URL whose host is github.com.
 */
export function isGitHubUpdateFeed(configuration: { readonly url: string }): boolean {
  if (!URL.canParse(configuration.url)) return false
  const url = new URL(configuration.url)
  return url.protocol === 'https:' && url.hostname === 'github.com'
}

/** electron-updater's generic provider, without the `.updaterId` that electron-updater adds to each feed request. */
export class GitHubFeedProvider extends GenericProvider {
  override setRequestHeaders(value: OutgoingHttpHeaders | null): void {
    super.setRequestHeaders(value === null
      ? null
      : Object.fromEntries(Object.entries(value).filter(([name]) => name.toLowerCase() !== STAGING_ID_HEADER)))
  }
}
