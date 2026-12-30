/**
 * WASD Engine: the clipboard permission of web pages in the app. A browser lets a page put text on the clipboard
 * shortly after the user's click or key press without asking, as a site's Copy button does; Electron asks the session's
 * handlers, and a button whose write they refuse copies nothing. The Browser tabs' guests, the embedded plans page, and
 * the Play page's guest therefore grant that one permission, to a view's page itself and to no frame inside it, on an
 * HTTPS page or a plain-HTTP page on a loopback host. It gives a page nothing that the older copy command, which asks
 * no handler, does not. Reading the clipboard and every other permission are no part of it.
 */
import type { Session } from 'electron'

/** Loopback hosts, whose plain-HTTP pages may ask too, as a local site in development does. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The permission that the Clipboard API's `writeText` asks for shortly after the user's click or key press. A write
 * without one asks for `clipboard-read` instead, as reading the clipboard does, which stays refused.
 */
const CLIPBOARD_WRITE = 'clipboard-sanitized-write'

/**
 * The origin of a page that may ask for a permission: an HTTPS page, or a plain-HTTP page on a loopback host.
 * @param url - the page's address.
 * @returns the page's origin, or undefined for any other page.
 */
export function secureOrigin(url: string | undefined): string | undefined {
  if (url === undefined || !URL.canParse(url)) return undefined
  const page = new URL(url)
  const secure = page.protocol === 'https:' || (page.protocol === 'http:' && LOOPBACK.has(page.hostname))
  return secure ? page.origin : undefined
}

/**
 * Whether a permission is the clipboard write of a view's page itself, on a page that {@link secureOrigin} takes.
 * @param permission - Electron's permission name.
 * @param details - the asking page, and whether it is the view's page rather than a frame inside it.
 * @param only - the one origin whose page may write; when omitted, the page of any origin may.
 * @returns true when the page may write to the clipboard.
 */
export function clipboardWriteAllowed(
  permission: string, details: { readonly requestingUrl?: string; readonly isMainFrame: boolean }, only?: string,
): boolean {
  if (permission !== CLIPBOARD_WRITE || !details.isMainFrame) return false
  const origin = secureOrigin(details.requestingUrl)
  return origin !== undefined && (only === undefined || origin === only)
}

/**
 * Install a session's permission handlers that grant what {@link clipboardWriteAllowed} allows and refuse everything
 * else, without a dialog.
 * @param browserSession - the session of the pages.
 * @param only - the one origin whose page may write; when omitted, the page of any origin may.
 */
export function allowClipboardWrites(
  browserSession: Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>, only?: string,
): void {
  browserSession.setPermissionCheckHandler((_contents, permission, origin, details) => {
    const requestingUrl = details.requestingUrl ?? origin
    return clipboardWriteAllowed(permission, { requestingUrl, isMainFrame: details.isMainFrame }, only)
  })
  browserSession.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(clipboardWriteAllowed(permission, details, only))
  })
}
