/** Agent playtests in the Desktop tray. Only an explicit opt-in reserves a global shortcut while games are active. */
import type { GlobalShortcut, MenuItemConstructorOptions } from 'electron'
import type { DesktopHostChannel, DesktopHostChild } from './host-process.ts'
import type { DesktopLocale } from './locale.ts'

const STOP_KEYS = 'Control+Alt+Shift+F9'

interface TrayCopy {
  readonly running: string
  readonly stop: string
  readonly shortcut: string
  readonly unavailable: string
}

const COPY: Record<DesktopLocale['id'], TrayCopy> = {
  en: { running: 'Agent playtests', stop: 'Stop all agent playtests', shortcut: 'Enable playtest stop shortcut', unavailable: 'Shortcut unavailable' },
  'zh-CN': { running: '智能体测试中', stop: '停止所有智能体测试', shortcut: '启用停止测试快捷键', unavailable: '快捷键不可用' },
  ja: { running: 'エージェントのテスト', stop: 'エージェントのテストをすべて停止', shortcut: 'テスト停止キーを有効にする', unavailable: '停止キーを利用できません' },
  es: { running: 'Pruebas de agentes', stop: 'Detener todas las pruebas de agentes', shortcut: 'Activar atajo para detener pruebas', unavailable: 'Atajo no disponible' },
  fr: { running: 'Tests des agents', stop: 'Arrêter tous les tests des agents', shortcut: 'Activer le raccourci d’arrêt des tests', unavailable: 'Raccourci indisponible' },
  de: { running: 'Agententests', stop: 'Alle Agententests stoppen', shortcut: 'Tastenkürzel für Teststopp aktivieren', unavailable: 'Tastenkürzel nicht verfügbar' },
  ru: { running: 'Тесты агентов', stop: 'Остановить все тесты агентов', shortcut: 'Включить сочетание для остановки тестов', unavailable: 'Сочетание недоступно' },
  pt: { running: 'Testes de agentes', stop: 'Parar todos os testes de agentes', shortcut: 'Ativar atalho para parar testes', unavailable: 'Atalho indisponível' },
}

/** One shell's tray control. Events from a replaced Host cannot change the new Host's count. */
export class PlaytestTray implements DesktopHostChannel {
  private child: DesktopHostChild | undefined
  private count = 0
  private project: string | undefined
  private enabled = false
  private registered = false

  /**
   * @param keys - native shortcut registration, on Windows only.
   * @param changed - refreshes the tray icon, tooltip, and menu.
   */
  constructor(private readonly keys: Pick<GlobalShortcut, 'register' | 'unregister'> | undefined, private readonly changed: () => void) {}

  attach(child: DesktopHostChild, host: { stopping(): boolean }): (message: unknown) => boolean {
    this.reset()
    this.child = child
    return (message) => {
      if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== 'wasd-playtests') return false
      if (this.child !== child || host.stopping()) return true
      if ('count' in message && typeof message.count === 'number' && Number.isSafeInteger(message.count) && message.count >= 0) {
        const project = 'project' in message && typeof message.project === 'string' && !/[\\/\r\n]/u.test(message.project)
          ? message.project : undefined
        this.setCount(message.count, project)
      }
      return true
    }
  }

  /** Drop a stopping Host and release only our own shortcut. */
  reset(): void {
    this.child = undefined
    this.setCount(0)
  }

  /** Whether at least one agent playtest is starting, running, or stopping. */
  get active(): boolean { return this.count > 0 }

  private setCount(count: number, project?: string): void {
    if (count === this.count && project === this.project) return
    this.count = count
    this.project = project
    this.refresh()
  }

  private refresh(): void {
    if (this.keys !== undefined) {
      if (this.active && this.enabled && !this.registered) {
        const child = this.child
        try { this.registered = this.keys.register(STOP_KEYS, () => { this.stop(child) }) }
        catch (error) { console.warn('Playtest stop shortcut unavailable', error) }
      } else if ((!this.active || !this.enabled) && this.registered) {
        this.keys.unregister(STOP_KEYS)
        this.registered = false
      }
    }
    this.changed()
  }

  private stop(child: DesktopHostChild | undefined): void {
    if (!this.active || child === undefined || child !== this.child || !child.connected) return
    child.send({ type: 'wasd-stop-playtests' }, (error) => {
      if (error !== null) console.warn('Could not send the playtest stop command', error)
    })
  }

  /**
   * @param locale - the shell's current language.
   * @returns the tooltip and menu additions before the usual Open and Quit commands.
   */
  presentation(locale: DesktopLocale): { tooltip: string; items: MenuItemConstructorOptions[] } {
    const product = locale.messages.aboutProduct
    const copy = COPY[locale.id]
    const items: MenuItemConstructorOptions[] = []
    let tooltip = product
    if (this.active) {
      const child = this.child
      const suffix = this.project === undefined ? '' : ' · ' + this.project
      const status = `${copy.running} (${String(this.count)})`
      tooltip = `${product} · ${status}${suffix}`
      items.push({ label: status + suffix.replaceAll('&', '&&'), enabled: false }, { label: copy.stop, click: () => { this.stop(child) } })
    }
    // Let the user opt in before a game can capture the pointer.
    if (this.keys !== undefined) {
      const label = this.active && this.enabled && !this.registered ? copy.unavailable : copy.shortcut
      items.push({
        type: 'checkbox', label: `${label} · Ctrl+Alt+Shift+F9`, checked: this.enabled,
        click: () => { this.enabled = !this.enabled; this.refresh() },
      })
    }
    if (items.length > 0) items.push({ type: 'separator' })
    return { tooltip, items }
  }
}

/**
 * Draw a red dot with a white rim on a copy of the native tray image.
 * @param pixels - 32 by 32 BGRA pixels.
 * @returns the marked icon pixels.
 */
export function playtestBadge(pixels: Buffer): Buffer {
  const marked = Buffer.from(pixels)
  for (let y = 16; y < 32; y++) {
    for (let x = 16; x < 32; x++) {
      const d = (x - 23.5) ** 2 + (y - 23.5) ** 2
      if (d <= 64) marked.writeUInt32LE(d <= 36 ? 0xffed3737 : 0xffffffff, (y * 32 + x) * 4)
    }
  }
  return marked
}
