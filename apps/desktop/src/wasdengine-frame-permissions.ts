/**
 * WASD Engine: what a frame inside a page of the app's own windows may do. The Launch page tab plays a released game's
 * Web build in a frame of the main window, whose session grants a page every permission but the microphone, opening a
 * link in another application (`openExternal`) among them. Only a page itself keeps that: a frame inside it, and a check
 * that names no frame, get only the permissions that the Play page gives its games, capturing the mouse and filling the
 * screen ({@link GAME_PERMISSIONS}), and a frame's navigation to an address that is neither a web page nor one of the
 * app's own is cancelled, so a game can neither open another application through a link of that application's scheme
 * nor use a permission that its page has. A game's origin and sandbox keep it from the page's document but not from the
 * app's scheme, whose requests the shell forwards to the Host with the owner's cookie, so the shell forwards only those
 * that the page itself made ({@link isAppPageRequest}).
 */
import type { Session } from 'electron'
import { GAME_PERMISSIONS } from './wasdengine-play-microphone.ts'

/** The permission handlers of a session, which {@link framePermissions} wraps. */
export type PermissionHandlers = Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>

/** A frame's navigation as `will-frame-navigate` tells it, which the listener may cancel. */
interface FrameNavigation {
  readonly url: string
  readonly isMainFrame: boolean
  preventDefault(): void
}

/** A window's page, whose frames' navigations {@link guardFrameNavigations} follows. */
export interface FrameNavigations {
  on(event: 'will-frame-navigate', listener: (event: FrameNavigation) => void): unknown
}

/** The schemes, besides the app's own, of the addresses that a frame inside an app page may navigate to. */
const FRAME_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:', 'about:', 'data:', 'blob:'])

/**
 * A session's permission handlers that refuse every permission but {@link GAME_PERMISSIONS} to anything but a page
 * itself, such as a frame inside it, before the handler that the caller installs decides; the page's own requests and
 * checks reach that handler as before.
 * @param session - the session whose handlers to install.
 * @returns handlers that install the caller's handlers behind the frame check.
 */
export function framePermissions(session: PermissionHandlers): PermissionHandlers {
  return {
    setPermissionCheckHandler: (handler) => {
      session.setPermissionCheckHandler(handler === null ? null : (contents, permission, origin, details) =>
        (details.isMainFrame || GAME_PERMISSIONS.has(permission)) && handler(contents, permission, origin, details))
    },
    setPermissionRequestHandler: (handler) => {
      session.setPermissionRequestHandler(handler === null ? null : (contents, permission, callback, details) => {
        if (details.isMainFrame || GAME_PERMISSIONS.has(permission)) handler(contents, permission, callback, details)
        else callback(false)
      })
    },
  }
}

/**
 * Cancel each navigation of a frame inside a window's page to an address of another scheme than the web's
 * (`http:`, `https:`, `about:`, `data:`, `blob:`) and the app's own, before the browser engine hands it to another
 * application. The window's page itself keeps its own navigation checks.
 * @param contents - the window's page.
 * @param appScheme - the scheme of the app's own pages, without its colon.
 */
export function guardFrameNavigations(contents: FrameNavigations, appScheme: string): void {
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return
    const scheme = URL.canParse(event.url) ? new URL(event.url).protocol : ''
    if (!FRAME_SCHEMES.has(scheme) && scheme !== `${appScheme}:`) event.preventDefault()
  })
}

/**
 * Whether the app's own page made a request to the app's scheme. Any frame inside the page can send such a request and
 * read the answer, and most requests carry no `Origin` header, but Electron names the origin that made each one, which
 * no page can set. The page's workers and the frames that share its origin count as the page; every other origin does
 * not, an opaque one (`null`) included. Neither does a request that names no origin: Electron leaves it out where no
 * page asked, as when a window loads its page, which the shell serves without the Host.
 * @param request - the request as the scheme's handler gets it.
 * @returns true when the app's page made the request.
 */
export function isAppPageRequest(request: Request & { readonly initiatorOrigin?: string }): boolean {
  return request.initiatorOrigin === 'dsh-app://app'
}
