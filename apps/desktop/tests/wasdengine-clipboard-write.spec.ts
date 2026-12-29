/**
 * Web pages in the app put text on the clipboard after a click or key press, for a site's Copy buttons: a Browser
 * tab's page on any secure origin, and the embedded plans page on the account's origin alone. No frame inside a page
 * does, and every other permission, reading the clipboard above all, stays refused.
 * `wasdengine-play-microphone.spec.ts` covers the Play page, whose session has handlers of its own.
 */
import { EventEmitter } from 'node:events'
import type { Session, WebContents } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => {
  const createSession = () => ({
    setPermissionCheckHandler: vi.fn<Session['setPermissionCheckHandler']>(),
    setPermissionRequestHandler: vi.fn<Session['setPermissionRequestHandler']>(),
    setDevicePermissionHandler: vi.fn(), setDisplayMediaRequestHandler: vi.fn(), on: vi.fn(),
    webRequest: {
      onBeforeRequest: vi.fn(), onBeforeSendHeaders: vi.fn(), onCompleted: vi.fn(), onErrorOccurred: vi.fn(),
    },
    clearStorageData: vi.fn(async () => {}), clearCache: vi.fn(async () => {}), clearAuthCache: vi.fn(async () => {}),
    closeAllConnections: vi.fn(async () => {}), flushStorageData: vi.fn(), isPersistent: () => false,
  })
  return { createSession, sessions: [] as ReturnType<typeof createSession>[] }
})
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return {
    app: { isPackaged: true },
    shell: { openExternal: vi.fn() },
    session: { fromPartition: () => {
      const created = electron.createSession()
      electron.sessions.push(created)
      return created
    } },
    WebContentsView: class {
      readonly webContents: EventEmitter
      readonly setVisible = vi.fn()
      readonly setBounds = vi.fn()

      constructor(options: { webPreferences: { session: object } }) {
        this.webContents = Object.assign(new Emitter(), {
          session: options.webPreferences.session, setWindowOpenHandler: vi.fn(), loadURL: vi.fn(async () => {}),
          isDestroyed: () => true,
        })
      }
    },
  }
})
const { DesktopBrowserGuests } = await import('../src/browser-guests.ts')
const { DesktopPlatformView } = await import('../src/platform-view.ts')

const WRITE = 'clipboard-sanitized-write'

/** Permissions that no page gets, whichever page asks. */
const OTHERS = [
  'clipboard-read', 'deprecated-sync-clipboard-read', 'media', 'geolocation', 'notifications', 'openExternal',
  'pointerLock', 'keyboardLock', 'fullscreen', 'display-capture', 'fileSystem', 'storage-access',
  'local-network-access', 'unknown',
]

/**
 * What the newest session's two handlers answer for a page: a request, and a check, which must agree.
 * @param permission - Electron's permission name.
 * @param requestingUrl - the asking page.
 * @param isMainFrame - whether the view's page itself asks, not a frame inside it.
 * @returns whether the permission is granted.
 */
function granted(permission: string, requestingUrl: string, isMainFrame = true): boolean {
  const created = electron.sessions.at(-1)!
  const request = created.setPermissionRequestHandler.mock.lastCall![0]!
  const check = created.setPermissionCheckHandler.mock.lastCall![0]!
  const contents = {} as WebContents
  const answer = vi.fn<(allowed: boolean) => void>()
  request(contents, permission as 'media', answer, { isMainFrame, requestingUrl })
  expect(answer).toHaveBeenCalledOnce()
  const allowed = answer.mock.calls[0]![0]
  const { origin } = new URL(requestingUrl)
  expect(check(contents, permission as 'media', origin, { isMainFrame, requestingUrl })).toBe(allowed)
  return allowed
}

beforeEach(() => { vi.stubEnv('DSH_CLIENT_VERSION', '1.2.3') })
afterEach(() => {
  electron.sessions.length = 0
  vi.unstubAllEnvs()
})

it('lets a Browser tab\'s page write to the clipboard on any secure origin, and grants nothing else', () => {
  new DesktopBrowserGuests(() => undefined).acquire({} as WebContents, 'session:1')
  expect(granted(WRITE, 'https://site.example/games/1234')).toBe(true)
  expect(granted(WRITE, 'https://docs.example/')).toBe(true)
  for (const local of ['http://localhost:5173/', 'http://127.0.0.1:8000/games/1234', 'http://[::1]:8000/']) {
    expect(granted(WRITE, local), local).toBe(true)
  }
  for (const other of ['http://site.example/', 'http://localhost.example/', 'about:blank', 'data:text/html,copy']) {
    expect(granted(WRITE, other), other).toBe(false)
  }
  expect(granted(WRITE, 'https://site.example/games/1234', false)).toBe(false)
  for (const permission of OTHERS) {
    expect(granted(permission, 'https://site.example/games/1234'), permission).toBe(false)
  }
})

it('lets the plans page write to the clipboard on the account\'s origin alone, and grants nothing else', async () => {
  const owner = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    isDestroyed: () => false,
  })
  const plans = new DesktopPlatformView('/bundled/preload.cjs', () => 'en_US', 'darwin', () => false)
  plans.setSession({ origin: 'https://site.example', userId: null, token: 'fixture-secret' })
  await plans.open(owner, 'top-up', { x: 0, y: 0, width: 800, height: 600 })
  expect(granted(WRITE, 'https://site.example/top_up')).toBe(true)
  for (const other of [
    'https://pay.example/', 'https://site.example:8443/top_up', 'http://site.example/top_up', 'http://localhost:8000/',
  ]) {
    expect(granted(WRITE, other), other).toBe(false)
  }
  expect(granted(WRITE, 'https://site.example/top_up', false)).toBe(false)
  for (const permission of OTHERS) {
    expect(granted(permission, 'https://site.example/top_up'), permission).toBe(false)
  }
  await plans.dispose()
})
