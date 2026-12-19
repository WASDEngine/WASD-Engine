/**
 * The engines' logos on the cards of the introduction and of the dialogs for a new game, and the trademark notice that
 * goes with Epic's.
 */
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { GameEngineId, GameEngineView } from '../types.ts'
import godotLogo from './assets/godot.svg'
import unrealLogo from './assets/unreal-engine.png'
import type { NS } from './locales.ts'
import css from './EngineIcon.module.css'

/**
 * The logos on the same light tile: Godot's, and Epic's Unreal Engine icon in black, the file of Epic's Brand Hub
 * (https://brand.epicgames.com, Unreal Engine logo › Icon) only scaled down, whose use Epic licenses under its Unreal
 * Engine Trademark License Agreement and allows only with Epic's trademark notice.
 */
const ICONS: Readonly<Record<GameEngineId, ReactNode>> = {
  godot: <img src={godotLogo} width={40} height={40} alt="" />,
  unreal: <span className={css.tile} aria-hidden="true"><img src={unrealLogo} width={24} height={24} alt="" /></span>,
}

/**
 * Draw an engine's logo in a box of 40 pixels. What shows Unreal Engine's also shows {@link TrademarkNotice}.
 * @param props - the engine's id.
 * @returns the logo, hidden from screen readers, which read the engine's name beside it.
 */
export function EngineIcon({ engine }: { readonly engine: GameEngineId }): ReactNode {
  return ICONS[engine]
}

/**
 * Print Epic's trademark notice, word for word in Epic's English in every language, while Unreal Engine's logo shows.
 * @param props - the engines whose logos show, the class that places the notice, and localized copy.
 * @returns the notice, or nothing without Unreal Engine.
 */
export function TrademarkNotice({ engines, className, t }: {
  readonly engines: readonly GameEngineView[] | undefined
  readonly className: string | undefined
} & Pick<PropsLocale<typeof NS>, 't'>): ReactNode {
  return engines?.some(engine => engine.id === 'unreal') ? <p className={className} lang="en">{t('unreal.notice')}</p> : null
}
