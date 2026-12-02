/**
 * WASD Engine: the microphone of the games on the Play page. Every Browser guest session refuses every permission; the
 * Play page's session instead lets a game frame have the microphone, audio alone, once the user allows that game's
 * origin in a dialog, for the rest of the application's run, so a Web game's voice chat works there as in a browser.
 * Each other permission, and the microphone of an origin the user refused, stays refused without a prompt.
 */
import { BrowserWindow, dialog, systemPreferences, type Session, type WebContents } from 'electron'
import type { WasdPlayStorage } from '@deepseek-ai/dsh-wasd-plugins/types'

/** The storage identity of the Play page's guest, as the WASD plugins' Play page reserves it. */
export const PLAY_STORAGE: WasdPlayStorage = 'wasd-engine-play'

/** The dialog's words in one language; `{host}` stands for the game's host. */
interface MicrophoneCopy {
  readonly message: string
  readonly detail: string
  readonly allow: string
  readonly deny: string
}

/** The dialog's words in English, which every language the app lacks gets. */
const ENGLISH: MicrophoneCopy = {
  message: 'Allow {host} to use your microphone?',
  detail: 'The game asks for it for voice chat. WASD Engine asks again after it restarts.',
  allow: 'Allow',
  deny: 'Don’t Allow',
}

/** The dialog's words in each language of the Desktop app, by the first part of its locale id. */
const COPY: Readonly<Record<string, MicrophoneCopy>> = {
  en: ENGLISH,
  zh: { message: '允许 {host} 使用你的麦克风吗？', detail: '该游戏需要麦克风来进行语音聊天。WASD Engine 重启后会再次询问。', allow: '允许', deny: '不允许' },
  ja: { message: '{host} にマイクの使用を許可しますか？', detail: 'このゲームはボイスチャットにマイクを使います。WASD Engine を再起動すると、もう一度確認します。', allow: '許可', deny: '許可しない' },
  es: { message: '¿Permitir que {host} use tu micrófono?', detail: 'El juego lo pide para el chat de voz. WASD Engine volverá a preguntar cuando se reinicie.', allow: 'Permitir', deny: 'No permitir' },
  fr: { message: 'Autoriser {host} à utiliser votre micro ?', detail: 'Le jeu le demande pour le chat vocal. WASD Engine redemandera après son redémarrage.', allow: 'Autoriser', deny: 'Ne pas autoriser' },
  de: { message: '{host} die Nutzung deines Mikrofons erlauben?', detail: 'Das Spiel braucht es für den Sprachchat. WASD Engine fragt nach einem Neustart erneut.', allow: 'Erlauben', deny: 'Nicht erlauben' },
  ru: { message: 'Разрешить {host} использовать микрофон?', detail: 'Игра просит его для голосового чата. WASD Engine спросит снова после перезапуска.', allow: 'Разрешить', deny: 'Не разрешать' },
  pt: { message: 'Permitir que {host} use seu microfone?', detail: 'O jogo o solicita para o chat de voz. O WASD Engine perguntará de novo após reiniciar.', allow: 'Permitir', deny: 'Não permitir' },
}

/** Loopback hosts, whose plain-HTTP pages may ask too, as a local site in development serves its games. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The origin that a permission request asks the microphone for: a request for audio alone from an HTTPS page, or a
 * plain-HTTP page on a loopback host.
 * @param permission - Electron's permission name.
 * @param details - the request's page and media types.
 * @returns the page's origin, or undefined for any other request.
 */
export function microphoneOrigin(
  permission: string, details: { readonly requestingUrl?: string; readonly mediaTypes?: readonly string[] },
): string | undefined {
  if (permission !== 'media') return undefined
  const types = details.mediaTypes ?? []
  if (types.length !== 1 || types[0] !== 'audio') return undefined
  if (details.requestingUrl === undefined || !URL.canParse(details.requestingUrl)) return undefined
  const url = new URL(details.requestingUrl)
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))
  return secure ? url.origin : undefined
}

/**
 * Decides, and remembers for the application's run, which origins of the Play page may use the microphone: the user
 * answers once per origin, and an origin they allowed also needs the operating system's microphone access.
 */
export class PlayMicrophone {
  private readonly answers = new Map<string, boolean>()
  private readonly asking = new Map<string, Promise<boolean>>()

  /**
   * @param ask - asks the user whether an origin may use the microphone, over the guest that asked.
   * @param systemAccess - whether the operating system lets the application use the microphone, asking it when it
   *   has not decided.
   */
  constructor(
    private readonly ask: (origin: string, contents: WebContents) => Promise<boolean>,
    private readonly systemAccess: () => Promise<boolean>,
  ) {}

  /**
   * Install the handlers on the Play page's session, in place of the Browser guests' refusals.
   * @param browserSession - the Play page guest's session.
   */
  install(browserSession: Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>): void {
    browserSession.setPermissionCheckHandler((_contents, permission, origin, details) => {
      if (permission !== 'media' || details.mediaType !== 'audio') return false
      const page = details.requestingUrl ?? origin
      return URL.canParse(page) && this.answers.get(new URL(page).origin) === true
    })
    browserSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      const origin = microphoneOrigin(permission, details)
      if (origin === undefined) {
        callback(false)
        return
      }
      this.decide(origin, contents).then(callback, (error: unknown) => {
        console.error(error)
        callback(false)
      })
    })
  }

  /**
   * Whether an origin may use the microphone now.
   * @param origin - the asking page's origin.
   * @param contents - the guest that asked.
   * @returns true once the user allowed the origin and the operating system allows the application.
   */
  async decide(origin: string, contents: WebContents): Promise<boolean> {
    let allowed = this.answers.get(origin)
    if (allowed === undefined) {
      let pending = this.asking.get(origin)
      if (pending === undefined) {
        pending = this.ask(origin, contents).finally(() => { this.asking.delete(origin) })
        this.asking.set(origin, pending)
      }
      allowed = await pending
      this.answers.set(origin, allowed)
    }
    return allowed && await this.systemAccess()
  }
}

/**
 * Ask the user, over the application window that holds the guest, whether a game's origin may use the microphone.
 * @param origin - the game's origin.
 * @param contents - the guest that asked.
 * @param localeId - the Desktop app's locale id, such as `zh-CN`.
 * @returns whether the user allowed it.
 */
export async function askPlayMicrophone(origin: string, contents: WebContents, localeId: string): Promise<boolean> {
  const copy = COPY[localeId.toLowerCase().split('-')[0] ?? 'en'] ?? ENGLISH
  const options = {
    type: 'question' as const,
    message: copy.message.replace('{host}', new URL(origin).host),
    detail: copy.detail,
    buttons: [copy.allow, copy.deny],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  }
  const window = BrowserWindow.fromWebContents(contents.hostWebContents ?? contents)
  const answer = window === null ? await dialog.showMessageBox(options) : await dialog.showMessageBox(window, options)
  return answer.response === 0
}

/**
 * Whether macOS lets the application use the microphone, asking the user when they have not decided; other systems
 * leave the choice to their own settings, which the browser engine meets when it opens the device.
 * @returns true when the application may use the microphone.
 */
export async function systemMicrophoneAccess(): Promise<boolean> {
  if (process.platform !== 'darwin') return true
  if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') return true
  return await systemPreferences.askForMediaAccess('microphone')
}
