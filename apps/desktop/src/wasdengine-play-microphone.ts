/**
 * WASD Engine: the microphone of the games on the Play page. Every Browser guest session refuses every permission; the
 * Play page's session instead asks the user in a dialog whether a game's origin may use the microphone, audio alone,
 * and keeps the answer for the application's run, so a Web game's voice chat works there as in a browser. Only a
 * request from an HTTPS page, or a plain-HTTP page on a loopback host, whose origin a frame directly inside the guest's
 * page shows, as the site's game frame does, gets a dialog; the guest's page itself and frames of other origins that a
 * game nests inside its own are refused without one. One dialog is open at a time, and after the user refuses one, the
 * guest gets no dialog about another origin until its page navigates, so no page can stack dialogs over the window.
 * Every other permission, and the microphone of an origin the user refused, stays refused without a dialog.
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
 * Whether a microphone request comes from a frame directly inside the guest's page, as the site's game frame is, and
 * not from the page itself or from a frame nested deeper, such as one a game adds. A request names only its page's
 * address, so a deeper frame with the origin of a frame directly inside the page counts as that frame; the user's
 * answer covers the whole origin either way.
 * @param contents - the guest that asked.
 * @param origin - the asking page's origin, from {@link microphoneOrigin}.
 * @param isMainFrame - whether the guest's page itself asked.
 * @returns true when a frame directly inside the guest's page shows a page of that origin.
 */
export function gameFrameAsked(contents: Pick<WebContents, 'mainFrame'>, origin: string, isMainFrame: boolean): boolean {
  return !isMainFrame && contents.mainFrame.frames.some(frame => URL.canParse(frame.url) && new URL(frame.url).origin === origin)
}

/** The dialog the user has open: the origin it asks about, and the user's answer. */
interface Question {
  readonly origin: string
  readonly answer: Promise<boolean>
}

/**
 * Decides, and remembers for the application's run, which origins of the Play page may use the microphone: the user
 * answers once per origin, in one dialog at a time, and an origin they allowed also needs the operating system's
 * microphone access. After the user refuses an origin, the guest that asked gets no dialog about another origin until
 * its main frame navigates.
 */
export class PlayMicrophone {
  private readonly answers = new Map<string, boolean>()
  private question: Question | undefined
  /** Guests whose user refused an origin since their main frame last navigated. */
  private readonly quiet = new WeakSet<WebContents>()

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
      const allowed = async (): Promise<boolean> =>
        gameFrameAsked(contents, origin, details.isMainFrame) && await this.decide(origin, contents)
      allowed().then(callback, (error: unknown) => {
        console.error(error)
        callback(false)
      })
    })
  }

  /**
   * Whether an origin may use the microphone now. An origin the user has not answered gets a dialog, unless another
   * origin's dialog is open or the user refused an origin in this guest since its main frame last navigated; then the
   * request is refused without one, and nothing is remembered for the origin.
   * @param origin - the asking page's origin.
   * @param contents - the guest that asked.
   * @returns true once the user allowed the origin and the operating system allows the application.
   */
  async decide(origin: string, contents: WebContents): Promise<boolean> {
    let allowed = this.answers.get(origin)
    if (allowed === undefined) {
      const open = this.question
      if (open === undefined ? this.quiet.has(contents) : open.origin !== origin) return false
      allowed = await (open ?? this.open(origin, contents)).answer
      if (!allowed) this.silence(contents)
    }
    return allowed && await this.systemAccess()
  }

  /**
   * Open the dialog about an origin, whose answer the origin keeps for the application's run.
   * @param origin - the asking page's origin.
   * @param contents - the guest that asked, over whose window the dialog opens.
   * @returns the open dialog.
   */
  private open(origin: string, contents: WebContents): Question {
    const answer = this.ask(origin, contents).then((allowed) => {
      this.answers.set(origin, allowed)
      return allowed
    }).finally(() => { this.question = undefined })
    const question = { origin, answer }
    this.question = question
    return question
  }

  /**
   * Give a guest no dialog about another origin until its main frame navigates, to another page or within its own.
   * @param contents - the guest whose user refused an origin.
   */
  private silence(contents: WebContents): void {
    if (this.quiet.has(contents)) return
    this.quiet.add(contents)
    const navigated = (): void => {
      this.quiet.delete(contents)
      contents.off('did-navigate', navigated)
      contents.off('did-navigate-in-page', navigatedInPage)
    }
    const navigatedInPage = (_event: unknown, _url: string, isMainFrame: boolean): void => {
      if (isMainFrame) navigated()
    }
    contents.on('did-navigate', navigated)
    contents.on('did-navigate-in-page', navigatedInPage)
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
