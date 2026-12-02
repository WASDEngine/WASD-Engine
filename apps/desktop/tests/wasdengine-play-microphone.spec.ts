/** The Play page's games get the microphone, audio alone, only from secure pages the user allowed. */
import type { Session, WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  shown: [] as { message: string; detail: string; buttons: string[] }[],
  response: 0,
  status: 'not-determined',
  asked: 0,
}))
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  dialog: {
    showMessageBox: (options: { message: string; detail: string; buttons: string[] }) => {
      electron.shown.push(options)
      return Promise.resolve({ response: electron.response, checkboxChecked: false })
    },
  },
  systemPreferences: {
    getMediaAccessStatus: () => electron.status,
    askForMediaAccess: () => {
      electron.asked++
      return Promise.resolve(true)
    },
  },
}))

const { askPlayMicrophone, microphoneOrigin, PLAY_STORAGE, PlayMicrophone } = await import('../src/wasdengine-play-microphone.ts')

/** A Play page session whose installed handlers the test calls. */
function playSession(ask: (origin: string) => Promise<boolean>) {
  const setPermissionCheckHandler = vi.fn<Session['setPermissionCheckHandler']>()
  const setPermissionRequestHandler = vi.fn<Session['setPermissionRequestHandler']>()
  new PlayMicrophone(origin => ask(origin), () => Promise.resolve(true)).install({ setPermissionCheckHandler, setPermissionRequestHandler })
  const checkHandler = setPermissionCheckHandler.mock.calls[0]![0]!
  const requestHandler = setPermissionRequestHandler.mock.calls[0]![0]!
  const guest = {} as WebContents
  const request = (permission: string, details: { requestingUrl?: string; mediaTypes?: ('audio' | 'video')[] }) =>
    new Promise<boolean>((resolve) => {
      requestHandler(guest, permission as 'media', resolve, { isMainFrame: false, requestingUrl: '', ...details })
    })
  const check = (permission: string, details: { mediaType?: 'audio' | 'video'; requestingUrl?: string }) =>
    checkHandler(guest, permission as 'media', '', { isMainFrame: false, ...details })
  return { request, check }
}

describe('the Play page microphone', () => {
  it('names the Play page storage the WASD plugins reserve', () => {
    expect(PLAY_STORAGE).toBe('wasd-engine-play')
  })

  it('takes only requests for audio alone from secure pages', () => {
    const game = 'https://1234.games.example/games/1234/versions/2/index.html'
    expect(microphoneOrigin('media', { requestingUrl: game, mediaTypes: ['audio'] })).toBe('https://1234.games.example')
    expect(microphoneOrigin('media', { requestingUrl: 'http://127.0.0.1:8000/game-files/x/index.html', mediaTypes: ['audio'] })).toBe('http://127.0.0.1:8000')
    expect(microphoneOrigin('media', { requestingUrl: 'http://games.example/x', mediaTypes: ['audio'] })).toBeUndefined()
    expect(microphoneOrigin('media', { requestingUrl: game, mediaTypes: ['audio', 'video'] })).toBeUndefined()
    expect(microphoneOrigin('media', { requestingUrl: game, mediaTypes: ['video'] })).toBeUndefined()
    expect(microphoneOrigin('media', { requestingUrl: game })).toBeUndefined()
    expect(microphoneOrigin('geolocation', { requestingUrl: game, mediaTypes: ['audio'] })).toBeUndefined()
    expect(microphoneOrigin('media', { requestingUrl: 'not a url', mediaTypes: ['audio'] })).toBeUndefined()
  })

  it('asks once per origin, remembers the answer, and refuses every other permission without asking', async () => {
    const asked: string[] = []
    let answer = true
    const { request, check } = playSession((origin) => {
      asked.push(origin)
      return Promise.resolve(answer)
    })
    const allowed = 'https://a.games.example/index.html'
    const refused = 'https://b.games.example/index.html'
    expect(check('media', { mediaType: 'audio', requestingUrl: allowed })).toBe(false)
    // Two requests while the user decides share one question.
    expect(await Promise.all([request('media', { requestingUrl: allowed, mediaTypes: ['audio'] }), request('media', { requestingUrl: allowed, mediaTypes: ['audio'] })])).toEqual([true, true])
    expect(check('media', { mediaType: 'audio', requestingUrl: allowed })).toBe(true)
    expect(check('media', { mediaType: 'video', requestingUrl: allowed })).toBe(false)
    answer = false
    expect(await request('media', { requestingUrl: refused, mediaTypes: ['audio'] })).toBe(false)
    expect(await request('media', { requestingUrl: refused, mediaTypes: ['audio'] })).toBe(false)
    expect(await request('media', { requestingUrl: allowed, mediaTypes: ['audio'] })).toBe(true)
    expect(await request('notifications', { requestingUrl: allowed })).toBe(false)
    expect(await request('media', { requestingUrl: allowed, mediaTypes: ['video'] })).toBe(false)
    expect(asked).toEqual(['https://a.games.example', 'https://b.games.example'])
  })

  it('needs the operating system\'s access too', async () => {
    const microphone = new PlayMicrophone(() => Promise.resolve(true), () => Promise.resolve(false))
    expect(await microphone.decide('https://a.games.example', {} as WebContents)).toBe(false)
  })

  it('asks in the app\'s language with the game\'s host', async () => {
    electron.shown.length = 0
    electron.response = 0
    expect(await askPlayMicrophone('https://a.games.example', {} as WebContents, 'zh-CN')).toBe(true)
    electron.response = 1
    expect(await askPlayMicrophone('https://a.games.example:8443', {} as WebContents, 'en')).toBe(false)
    expect(await askPlayMicrophone('https://a.games.example', {} as WebContents, 'xx')).toBe(false)
    expect(electron.shown.map(options => options.message)).toEqual([
      '允许 a.games.example 使用你的麦克风吗？',
      'Allow a.games.example:8443 to use your microphone?',
      'Allow a.games.example to use your microphone?',
    ])
    expect(electron.shown[1]?.buttons).toEqual(['Allow', 'Don’t Allow'])
  })
})
