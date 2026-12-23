/**
 * A frame inside a page of the app's own windows, such as a game on the Launch page tab, and a check that names no frame
 * get only pointer lock and full screen from the app's session, and a frame cannot navigate to an address that another
 * application opens; the page itself keeps what the handlers behind the frame check give it. A request to the app's
 * scheme counts as the page's only by the origin that Electron names for it.
 */
import { EventEmitter } from 'node:events'
import type { Session, WebContents } from 'electron'
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showMessageBox: () => Promise.resolve({ response: 1, checkboxChecked: false }) },
  systemPreferences: { getMediaAccessStatus: () => 'granted', askForMediaAccess: () => Promise.resolve(true) },
}))

const { framePermissions, guardFrameNavigations, isAppPageRequest } = await import('../src/wasdengine-frame-permissions.ts')

/** The session's handlers as {@link framePermissions} installs them over handlers that grant everything. */
function installed() {
  const setPermissionCheckHandler = vi.fn<Session['setPermissionCheckHandler']>()
  const setPermissionRequestHandler = vi.fn<Session['setPermissionRequestHandler']>()
  const inner = { check: vi.fn(() => true), request: vi.fn((...args: unknown[]) => { (args[2] as (granted: boolean) => void)(true) }) }
  const handlers = framePermissions({ setPermissionCheckHandler, setPermissionRequestHandler })
  handlers.setPermissionCheckHandler(inner.check)
  handlers.setPermissionRequestHandler(inner.request)
  return { inner, check: setPermissionCheckHandler.mock.calls[0]![0]!, request: setPermissionRequestHandler.mock.calls[0]![0]! }
}

const page = {} as WebContents

it('refuses a frame inside a page every permission but pointer lock and full screen, before the page\'s own handler', () => {
  const { inner, check, request } = installed()
  const frame = { isMainFrame: false, requestingUrl: 'https://games.test/1/index.html' }
  for (const permission of ['openExternal', 'clipboard-sanitized-write', 'notifications', 'geolocation', 'media'] as const) {
    expect(check(page, permission, 'https://games.test', frame)).toBe(false)
    const granted = vi.fn()
    request(page, permission, granted, frame)
    expect(granted).toHaveBeenCalledExactlyOnceWith(false)
  }
  // A check that names no frame, as a notification's does.
  expect(check(null, 'notifications', 'https://games.test', { isMainFrame: false })).toBe(false)
  expect(inner.check).not.toHaveBeenCalled()
  expect(inner.request).not.toHaveBeenCalled()
  for (const permission of ['pointerLock', 'fullscreen'] as const) {
    expect(check(page, permission, 'https://games.test', frame)).toBe(true)
    const granted = vi.fn()
    request(page, permission, granted, frame)
    expect(granted).toHaveBeenCalledExactlyOnceWith(true)
  }
})

it('leaves a page\'s own requests and checks to the handler behind the frame check', () => {
  const { inner, check, request } = installed()
  const main = { isMainFrame: true, requestingUrl: 'dsh-app://app/' }
  expect(check(page, 'clipboard-sanitized-write', 'dsh-app://app', main)).toBe(true)
  const granted = vi.fn()
  request(page, 'openExternal', granted, main)
  expect(granted).toHaveBeenCalledExactlyOnceWith(true)
  expect(inner.check).toHaveBeenCalledOnce()
  expect(inner.request).toHaveBeenCalledOnce()
  inner.check.mockReturnValueOnce(false)
  expect(check(page, 'clipboard-read', 'dsh-app://app', main)).toBe(false)
})

it('passes the removal of a handler on', () => {
  const setPermissionCheckHandler = vi.fn<Session['setPermissionCheckHandler']>()
  const setPermissionRequestHandler = vi.fn<Session['setPermissionRequestHandler']>()
  const handlers = framePermissions({ setPermissionCheckHandler, setPermissionRequestHandler })
  handlers.setPermissionCheckHandler(null)
  handlers.setPermissionRequestHandler(null)
  expect(setPermissionCheckHandler).toHaveBeenCalledExactlyOnceWith(null)
  expect(setPermissionRequestHandler).toHaveBeenCalledExactlyOnceWith(null)
})

it('cancels a frame\'s navigation to another application\'s scheme, and leaves web pages, the app\'s pages, and the page itself', () => {
  const contents = new EventEmitter()
  guardFrameNavigations(contents, 'dsh-app')
  const navigate = (url: string, isMainFrame = false): boolean => {
    const event = { url, isMainFrame, preventDefault: vi.fn() }
    contents.emit('will-frame-navigate', event)
    return event.preventDefault.mock.calls.length > 0
  }
  for (const url of ['steam://run/1', 'ms-settings:privacy', 'mailto:someone@example.com', 'wasdengine://games/x', 'file:///etc/hosts', 'not a url']) {
    expect(navigate(url)).toBe(true)
  }
  for (const url of ['https://games.test/1/index.html', 'http://localhost:8000/', 'about:blank', 'data:text/html,x', 'blob:https://games.test/1', 'dsh-app://shell/mandatory-update.html']) {
    expect(navigate(url)).toBe(false)
  }
  expect(navigate('steam://run/1', true)).toBe(false)
})

it('takes a request for the page\'s own only by the origin that Electron names, not by what the request says of itself', () => {
  // Electron hands the scheme's handler a standard Request with the origin beside its fields.
  const request = () => new Request('dsh-app://app/api/file', { headers: { origin: 'dsh-app://app', referer: 'dsh-app://app/' } })
  expect(isAppPageRequest(Object.assign(request(), { initiatorOrigin: 'dsh-app://app' }))).toBe(true)
  expect(isAppPageRequest(request())).toBe(false)
  for (const initiatorOrigin of ['null', '', 'https://games.test', 'http://127.0.0.1:3080', 'https://app', 'dsh-app://shell', 'dsh-app://app.evil', 'dsh-app://ap']) {
    expect(isAppPageRequest(Object.assign(request(), { initiatorOrigin })), initiatorOrigin).toBe(false)
  }
})
