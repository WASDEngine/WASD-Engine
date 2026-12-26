/** Desktop system tray: the always-present way back to a hidden window and the explicit quit entry. */

import { Menu, nativeImage, Tray } from 'electron'
import { playtestBadge, type PlaytestTray } from './wasdengine-playtests.ts'
import type { DesktopLocale } from './locale.ts'

/** Main-process actions the tray triggers; both run the same paths as the window and application menu. */
export interface DesktopTrayOptions {
  /** Windows multi-size ICO or Linux application PNG. */
  readonly iconPath: string
  /** Agent playtests in this instance of the app. */
  readonly playtests?: PlaytestTray
  readonly locale: () => DesktopLocale
  /** Show and focus the primary window. */
  readonly open: () => void
  /** Request quit through the same confirmation as every other quit entry. */
  readonly quit: () => void
}

/** Tray icon present for the whole run, not only while the window is hidden. */
export class DesktopTray {
  private tray: Tray | undefined
  private badged = false

  /** @param options - Icon path, locale reader, and the open and quit actions. */
  constructor(private readonly options: DesktopTrayOptions) {
    const tray = new Tray(nativeImage.createFromPath(options.iconPath))
    this.tray = tray
    tray.on('click', () => { options.open() })
    this.relabel()
  }

  /** Rebuild the tooltip and context menu in the current locale. */
  relabel(): void {
    const tray = this.tray
    if (tray === undefined) return
    const locale = this.options.locale()
    const { messages } = locale
    const playtests = this.options.playtests
    const state = playtests?.presentation(locale)
    if (this.badged !== (playtests?.active === true)) {
      const image = nativeImage.createFromPath(this.options.iconPath)
      if (!image.isEmpty()) {
        const size = { width: 32, height: 32 }
        tray.setImage(this.badged ? image : nativeImage.createFromBitmap(playtestBadge(image.resize(size).toBitmap()), size))
      }
      this.badged = playtests?.active === true
    }
    tray.setToolTip(state?.tooltip ?? messages.aboutProduct)
    tray.setContextMenu(Menu.buildFromTemplate([
      ...state?.items ?? [],
      { label: messages.openApplication, click: () => { this.options.open() } },
      { type: 'separator' },
      { label: messages.quitApplication, click: () => { this.options.quit() } },
    ]))
  }

  /** Remove the icon; called once the quit is confirmed so no dead icon outlives the process. */
  dispose(): void {
    const tray = this.tray
    this.tray = undefined
    this.options.playtests?.reset()
    tray?.destroy()
  }
}
