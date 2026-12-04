/**
 * One part of a game as the add-ons' pages show it (areas.ts): its frame, and the add-ons or tools that do its work,
 * which the Desktop introduction's page and the Your Games section put under their own headings. A frame shows one
 * scene made twice, without WASD Engine over the version made with it, cut at a divider the user drags; or one picture
 * made with WASD Engine with notes on what its add-ons make happen; or, for Audio, a tab for each sound, whose two
 * versions the user plays in turn and switches between at the same moment. Each add-on links to its homepage with its
 * summary as the tooltip, and a list longer than two rows shows those two until its button opens the rest. On macOS
 * the introduction drags the window wherever nothing declines to, so every frame declines, and the divider and the
 * waveforms take the pointer.
 */
import {
  useEffect, useId, useLayoutEffect, useRef, useState,
  type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject,
} from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { GameAddonView } from '../types.ts'
import { tileLetter } from './AddonsButton.tsx'
import type { AreaCatalogState } from './area-catalog.ts'
import {
  AREA_PICTURE_SIZE, AREA_SIDES, AREA_SOUND_SECONDS,
  type Area, type AreaSide, type AreaSound, type CalloutArea, type CompareArea, type ListenArea,
} from './areas.ts'
import type { NS } from './locales.ts'
import css from './AreaPage.module.css'

/** Copy of the add-ons' browser half. */
export type AreaTranslate = PropsLocale<typeof NS>['t']

/** Once a finger or pen has moved this many pixels it has a direction: sideways drags the divider, up or down scrolls. */
const TOUCH_SLOP = 6

/** A press on a compare frame, until it ends. */
interface Drag {
  readonly pointerId: number
  readonly x: number
  readonly y: number
  /** How far right of the divider the press landed on the handle, so the divider does not jump under it; 0 elsewhere. */
  readonly offset: number
  moving: boolean
}

/** Whether a point of the window lies inside a box. */
function inside(box: DOMRect, x: number, y: number): boolean {
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
}

/** The picture's pixel size, which reserves its box before it loads. */
const PICTURE_ATTRIBUTES = { ...AREA_PICTURE_SIZE, decoding: 'async', draggable: false } as const

/** Both pictures, the divider between them, and each side's name in its bottom corner. */
function CompareFrame({ area, t }: { readonly area: CompareArea; readonly t: AreaTranslate }) {
  const title = t(`areas.${area.key}.title`)
  // From 0, all of the picture made with WASD Engine, to 100, all of the one made without it.
  const [position, setPosition] = useState(50)
  const [dragging, setDragging] = useState(false)
  const frame = useRef<HTMLDivElement>(null)
  const handle = useRef<HTMLSpanElement>(null)
  const drag = useRef<Drag | null>(null)
  const moveTo = (clientX: number): void => {
    const element = frame.current
    if (element === null) return
    const box = element.getBoundingClientRect()
    const at = ((clientX - (drag.current?.offset ?? 0) - box.left - element.clientLeft) / element.clientWidth) * 100
    setPosition(Math.min(100, Math.max(0, at)))
  }
  const startMoving = (current: Drag, clientX: number): void => {
    current.moving = true
    setDragging(true)
    moveTo(clientX)
  }
  const release = (): void => {
    const current = drag.current
    drag.current = null
    setDragging(false)
    if (current !== null && frame.current?.hasPointerCapture(current.pointerId) === true) {
      frame.current.releasePointerCapture(current.pointerId)
    }
  }
  // A mouse press moves the divider there and drags it; a press on the handle drags it from where it is. A finger or
  // pen drags it once it moves sideways, and a tap moves it to the tap; a swipe up or down scrolls and leaves it.
  const down = (event: PointerEvent<HTMLDivElement>): void => {
    if (drag.current !== null || !event.isPrimary || event.button !== 0) return
    const box = handle.current?.getBoundingClientRect()
    const onHandle = box !== undefined && inside(box, event.clientX, event.clientY)
    const current: Drag = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      offset: onHandle ? event.clientX - (box.left + box.right) / 2 : 0, moving: false,
    }
    drag.current = current
    event.currentTarget.setPointerCapture(event.pointerId)
    if (event.pointerType === 'mouse') startMoving(current, event.clientX)
  }
  const move = (event: PointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    if (current === null || event.pointerId !== current.pointerId) return
    if (current.moving) {
      moveTo(event.clientX)
      return
    }
    const dx = Math.abs(event.clientX - current.x)
    const dy = Math.abs(event.clientY - current.y)
    if (Math.max(dx, dy) < TOUCH_SLOP) return
    if (dy > dx) release()
    else startMoving(current, event.clientX)
  }
  const end = (event: PointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    if (current === null || event.pointerId !== current.pointerId) return
    if (event.type === 'pointerup' && !current.moving) moveTo(event.clientX)
    release()
  }
  return <div ref={frame} className={`${css.frame} ${css.compare}`} data-dragging={dragging ? '' : undefined}
    style={{ '--area-position': `${position}%` } as CSSProperties} data-window-drag-exclude
    onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
    <img {...PICTURE_ATTRIBUTES} className={css.picture} src={area.pictures.with}
      alt={t('areas.pictureWith', { description: t(`areas.${area.key}.with`) })} />
    <img {...PICTURE_ATTRIBUTES} className={`${css.picture} ${css.pictureWithout}`} src={area.pictures.without}
      alt={t('areas.pictureWithout', { description: t(`areas.${area.key}.without`) })} />
    <input className={css.range} type="range" min={0} max={100} value={Math.round(position)}
      aria-label={t('areas.divider', { title })} onChange={(event) => { setPosition(Number(event.currentTarget.value)) }} />
    <span className={css.divider} aria-hidden="true">
      <span ref={handle} className={css.handle}>
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m9 7-5 5 5 5" />
          <path d="m15 7 5 5-5 5" />
        </svg>
      </span>
    </span>
    <SideLabels t={t} />
  </div>
}

/** Each side's name in its frame's bottom corner, or only the side made with WASD Engine. */
function SideLabels({ t, sides = AREA_SIDES }: { readonly t: AreaTranslate; readonly sides?: readonly AreaSide[] }) {
  return <>{sides.map(side => <span key={side} className={`${css.label} ${side === 'with' ? css.labelWith : css.labelWithout}`}
    aria-hidden="true">{t(side === 'with' ? 'areas.with' : 'areas.without')}</span>)}</>
}

/** The add-ons of a catalog view by id. */
function addonsById(catalog: AreaCatalogState): ReadonlyMap<string, GameAddonView> {
  return new Map(catalog.status === 'ready' ? catalog.view.addons.map(addon => [addon.id, addon]) : [])
}

/** The one picture, made with WASD Engine, and a note beside each thing its add-ons make happen. */
function CalloutFrame({ area, catalog, t }: { readonly area: CalloutArea; readonly catalog: AreaCatalogState; readonly t: AreaTranslate }) {
  const title = t(`areas.${area.key}.title`)
  const addons = addonsById(catalog)
  return <div className={`${css.frame} ${css.single}`} data-window-drag-exclude>
    <div className={css.singlePicture}>
      <img {...PICTURE_ATTRIBUTES} className={css.picture} src={area.picture}
        alt={t('areas.pictureWith', { description: t(`areas.${area.key}.with`) })} />
      <SideLabels t={t} sides={['with']} />
    </div>
    <ul className={css.callouts} aria-label={t('areas.callouts', { title })}>
      {area.callouts.map((callout) => {
        const names = callout.addons.flatMap(id => addons.get(id)?.title ?? [])
        return <li key={callout.key} className={css.callout} style={{ left: `${callout.x}%`, top: `${callout.y}%` }}>
          <span className={css.calloutMark} aria-hidden="true" />
          <span className={css.calloutText}>
            <span className={css.calloutTitle}>{t(`areas.gameplay.${callout.key}`)}</span>
            {names.length > 0 && <span className={css.calloutAddons}>{t('areas.calloutWith', { addons: names.join(', ') })}</span>}
          </span>
        </li>
      })}
    </ul>
  </div>
}

/** How long a clip lasts: its file's duration once known, else the scene's. */
function clipLength(clip: HTMLAudioElement): number {
  return Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : AREA_SOUND_SECONDS
}

/**
 * A sound's tab panel: what it is, then its two versions, each with a Play button that reads Pause while it plays, the
 * side's name over how it was made, its waveform, which fills with color as it plays, and the clip, which loads when its
 * sound first plays; the other version loads then too, so that switching is instant. Playing a version while the other
 * plays switches at the same moment; a press on a waveform plays its version from there. A sound that ends, or whose
 * tab is left, goes back to its start. A version that has played stops sending the ripple out from its Play button.
 */
function SoundPanel({ sound, shown, panelId, tabId, t }: {
  readonly sound: AreaSound
  readonly shown: boolean
  readonly panelId: string
  readonly tabId: string
  readonly t: AreaTranslate
}) {
  const panel = useRef<HTMLDivElement>(null)
  const clips = useRef<Partial<Record<AreaSide, HTMLAudioElement | null>>>({})
  // The version that plays or played last, and where the sound has got to while none plays.
  const active = useRef<AreaSide | null>(null)
  const moment = useRef(0)
  const frame = useRef(0)
  const [activeSide, setActiveSide] = useState<AreaSide | null>(null)
  const [playing, setPlaying] = useState<AreaSide | null>(null)
  const [started, setStarted] = useState(false)
  const [heard, setHeard] = useState<readonly AreaSide[]>([])
  const clipOf = (side: AreaSide): HTMLAudioElement | null => clips.current[side] ?? null
  const playingSide = (): AreaSide | null => AREA_SIDES.find(side => clipOf(side)?.paused === false) ?? null
  const paint = (): void => {
    const side = active.current
    const clip = side === null ? null : clipOf(side)
    const at = clip !== null && clip.readyState > 0 ? clip.currentTime : moment.current
    const total = clip === null ? AREA_SOUND_SECONDS : clipLength(clip)
    panel.current?.style.setProperty('--area-progress', `${Math.min(100, (at / total) * 100)}%`)
  }
  // One painting for each frame while a version plays.
  const tick = (): void => {
    frame.current = 0
    if (playingSide() === null) return
    paint()
    frame.current = requestAnimationFrame(tick)
  }
  const reset = (): void => {
    for (const side of AREA_SIDES) {
      const clip = clipOf(side)
      if (clip !== null && !clip.paused) clip.pause()
    }
    active.current = null
    moment.current = 0
    setActiveSide(null)
    setPlaying(null)
    setStarted(false)
    panel.current?.style.setProperty('--area-progress', '0%')
  }
  const play = (side: AreaSide, at: number): void => {
    const clip = clipOf(side)
    if (clip === null) return
    for (const other of AREA_SIDES) {
      const sibling = clipOf(other)
      if (other === side || sibling === null) continue
      if (!sibling.paused) sibling.pause()
      if (sibling.preload === 'none') {
        sibling.preload = 'auto'
        if (sibling.readyState === 0) sibling.load()
      }
    }
    clip.preload = 'auto'
    active.current = side
    setActiveSide(side)
    setStarted(true)
    setHeard(sides => sides.includes(side) ? sides : [...sides, side])
    const start = Math.max(0, Math.min(at, clipLength(clip) - 0.05))
    moment.current = start
    // Before its file has loaded, a clip keeps the moment to start from until it can seek there.
    if (clip.readyState === 0 && start > 0) {
      clip.addEventListener('loadedmetadata', () => {
        if (Math.abs(clip.currentTime - start) > 0.05) clip.currentTime = start
      }, { once: true })
    }
    clip.currentTime = start
    setPlaying(side)
    // A play cut short, by a pause or by the other version, leaves pressed only the button of the version that plays.
    clip.play().catch(() => { setPlaying(playingSide()) })
    paint()
    if (frame.current === 0) frame.current = requestAnimationFrame(tick)
  }
  const pause = (side: AreaSide): void => {
    const clip = clipOf(side)
    if (clip === null) return
    clip.pause()
    moment.current = clip.currentTime
    setPlaying(null)
    paint()
  }
  const press = (side: AreaSide): void => {
    if (playing === side) {
      pause(side)
      return
    }
    // The version that plays hands over its moment.
    const other = playingSide()
    const clip = other === null ? null : clipOf(other)
    play(side, clip === null ? moment.current : clip.currentTime)
  }
  const seek = (side: AreaSide, event: PointerEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect()
    const clip = clipOf(side)
    if (clip === null || box.width === 0) return
    play(side, Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * clipLength(clip))
  }
  // A clip paused from elsewhere, such as the system's media keys, leaves its button reading Play and keeps its moment.
  const paused = (side: AreaSide): void => {
    if (playingSide() !== null) return
    setPlaying(null)
    const clip = clipOf(side)
    if (clip !== null && !clip.ended && active.current === side) moment.current = clip.currentTime
  }
  // Leaving the tab sends the sound back to its start; unmounting stops it.
  useEffect(() => { if (!shown) reset() }, [shown])
  useEffect(() => () => {
    cancelAnimationFrame(frame.current)
    for (const side of AREA_SIDES) clips.current[side]?.pause()
  }, [])
  return <div ref={panel} id={panelId} role="tabpanel" aria-labelledby={tabId} hidden={!shown} className={css.sound}
    data-started={started ? '' : undefined}>
    <p className={css.soundWhat}>{t(`areas.audio.${sound.key}.what`)}</p>
    <div className={css.soundLanes}>
      {AREA_SIDES.map(side => <div key={side} className={`${css.lane} ${side === 'with' ? css.laneWith : ''}`}
        data-active={activeSide === side ? '' : undefined} data-heard={heard.includes(side) ? '' : undefined}>
        <button type="button" className={css.play} aria-pressed={playing === side} onClick={() => { press(side) }}
          aria-label={t(side === 'with' ? 'areas.playWith' : 'areas.playWithout', { sound: t(`areas.audio.${sound.key}`) })}>
          <svg className={css.playIcon} viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z" fill="currentColor" /></svg>
          <svg className={css.pauseIcon} viewBox="0 0 24 24" aria-hidden="true">
            <rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor" />
            <rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor" />
          </svg>
        </button>
        <div className={css.soundName}>
          <span className={css.soundSide}>{t(side === 'with' ? 'areas.with' : 'areas.without')}</span>
          <span className={css.soundHow}>{t(`areas.audio.${sound.key}.${side}`)}</span>
        </div>
        <div className={css.wave} aria-hidden="true" onPointerDown={(event) => { if (event.button === 0) seek(side, event) }}>
          <img className={css.bars} src={sound.waves[side]} alt="" decoding="async" draggable={false} />
          <img className={`${css.bars} ${css.played}`} src={sound.waves[side]} alt="" decoding="async" draggable={false} />
          <span className={css.head} />
        </div>
        <audio ref={(element) => { clips.current[side] = element }} src={sound.clips[side]} preload="none"
          onPause={() => { paused(side) }} onEnded={reset} />
      </div>)}
    </div>
  </div>
}

/** The Audio frame: the tavern the sounds come from, under a veil, behind a tab for each sound and its panel. */
function ListenFrame({ area, t }: { readonly area: ListenArea; readonly t: AreaTranslate }) {
  const id = useId()
  const [selected, setSelected] = useState(0)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const count = area.sounds.length
  const select = (index: number, focus: boolean): void => {
    setSelected(index)
    if (focus) tabs.current[index]?.focus()
  }
  // The tab list's keys, as the WAI-ARIA tabs pattern has them: the arrows move between tabs, Home and End to the ends.
  const keyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const next = ({ ArrowRight: selected + 1, ArrowLeft: selected - 1, Home: 0, End: count - 1 } as Record<string, number>)[event.key]
    if (next === undefined) return
    event.preventDefault()
    select((next + count) % count, true)
  }
  return <div className={`${css.frame} ${css.listen}`} data-window-drag-exclude>
    {/* The picture only sets the scene, so it has no alternative text. */}
    <img {...PICTURE_ATTRIBUTES} className={css.backdrop} src={area.backdrop} alt="" />
    <div className={css.listenBody}>
      <div className={css.listenHead}>
        <p className={css.listenTitle}>{t('areas.listenTitle')}</p>
        <div role="tablist" aria-label={t('areas.listenTabs')} className={css.listenTabs} onKeyDown={keyDown}>
          {area.sounds.map((sound, index) => <button key={sound.key} ref={(element) => { tabs.current[index] = element }}
            type="button" role="tab" id={`${id}-tab-${sound.key}`} aria-selected={index === selected}
            aria-controls={`${id}-panel-${sound.key}`} tabIndex={index === selected ? 0 : -1} className={css.listenTab}
            onClick={() => { select(index, false) }}>{t(`areas.audio.${sound.key}`)}</button>)}
        </div>
      </div>
      {area.sounds.map((sound, index) => <SoundPanel key={sound.key} sound={sound} shown={index === selected}
        panelId={`${id}-panel-${sound.key}`} tabId={`${id}-tab-${sound.key}`} t={t} />)}
    </div>
  </div>
}

/**
 * Render a part's frame.
 * @param props.area - the part.
 * @param props.catalog - the add-on catalog, which names the add-ons on the Gameplay notes.
 * @param props.t - copy.
 * @returns the 16:9 frame, which fills its container's width.
 */
export function AreaFrame({ area, catalog, t }: { readonly area: Area; readonly catalog: AreaCatalogState; readonly t: AreaTranslate }) {
  switch (area.kind) {
    case 'compare': return <CompareFrame area={area} t={t} />
    case 'callouts': return <CalloutFrame area={area} catalog={catalog} t={t} />
    case 'listen': return <ListenFrame area={area} t={t} />
    default: return assertNever(area, 'Area.kind')
  }
}

/** One add-on or tool: its picture on a white disc, then its name, linking to its homepage with `blurb` as its tooltip. */
function Chip({ picture, name, homepage, blurb, hidden }: {
  readonly picture: ReactNode
  readonly name: string
  readonly homepage: string
  readonly blurb: string
  readonly hidden?: boolean
}) {
  return <li hidden={hidden}>
    <a className={css.chip} href={homepage} target="_blank" rel="noreferrer noopener" title={blurb}>
      <span className={css.chipIcon} aria-hidden="true">{picture}</span>
      {name}
    </a>
  </li>
}

/**
 * Where a list of add-ons folds while it is closed: the index of the first add-on below its second row, or the number of
 * add-ons when nothing folds, as when only one add-on starts below those rows, where the button would take the room
 * that folding saves. Undefined while every add-on shows to be measured, which happens before the browser paints.
 */
function useFold(list: RefObject<HTMLUListElement | null>, content: string): number | undefined {
  // Where the rows break depends on the list's width and on the names, which the catalog fills in, so a measurement
  // holds for the width and names it was made with.
  const [width, setWidth] = useState(0)
  const [fold, setFold] = useState<{ readonly content: string; readonly width: number; readonly cut: number } | undefined>(undefined)
  const current = fold !== undefined && fold.content === content && fold.width === width ? fold.cut : undefined
  useLayoutEffect(() => {
    const element = list.current
    if (current !== undefined || element === null) return
    const items = Array.from(element.children, item => (item as HTMLElement).offsetTop)
    const rows = Array.from(new Set(items)).sort((a, b) => a - b)
    const third = rows[2]
    const past = third === undefined ? -1 : items.findIndex(top => top >= third)
    setFold({ content, width, cut: past === -1 || items.length - past < 2 ? items.length : past })
  })
  useEffect(() => {
    const element = list.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => { setWidth(element.clientWidth) })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [list])
  return current
}

/**
 * Render the add-ons that do a part's work, or the tools that WASD Engine comes with for it: a label with their count,
 * then their chips; a list of add-ons longer than two rows shows those two until its button opens the rest. The names
 * and icons come from the catalog, so the chips wait for it.
 * @param props.area - the part.
 * @param props.catalog - the add-on catalog.
 * @param props.t - copy.
 * @returns the list.
 */
export function AreaWork({ area, catalog, t }: { readonly area: Area; readonly catalog: AreaCatalogState; readonly t: AreaTranslate }) {
  const listId = useId()
  const list = useRef<HTMLUListElement>(null)
  const [open, setOpen] = useState(false)
  const addons = addonsById(catalog)
  const shown = area.addons.flatMap(id => addons.get(id) ?? [])
  const cut = useFold(list, shown.map(addon => addon.title).join('\n'))
  if (area.tools.length > 0) {
    return <div className={css.work}>
      <p className={css.workLabel}>{t('areas.tools')}<span className={css.workCount}>{area.tools.length}</span></p>
      <ul className={css.chips}>
        {area.tools.map(tool => <Chip key={tool.slug} name={tool.name} homepage={tool.homepage} blurb={t(`areas.tool.${tool.slug}`)}
          picture={<img src={tool.logo} alt="" draggable={false} />} />)}
      </ul>
    </div>
  }
  const icons = catalog.status === 'ready' ? catalog.view.icons : {}
  const folds = cut !== undefined && cut < shown.length
  return <div className={css.work}>
    <p className={css.workLabel}>{t('areas.addons')}<span className={css.workCount}>{area.addons.length}</span></p>
    <ul ref={list} id={listId} className={css.chips} data-loading={catalog.status === 'loading' ? '' : undefined}>
      {shown.map((addon, index) => {
        const icon = icons[addon.id]
        return <Chip key={addon.id} name={addon.title} homepage={addon.homepage} blurb={addon.summary}
          hidden={folds && !open && index >= cut}
          picture={icon === undefined ? <span className={css.chipLetter}>{tileLetter(addon.title)}</span> : <img src={icon} alt="" draggable={false} />} />
      })}
    </ul>
    {folds && <button type="button" className={css.more} aria-expanded={open} aria-controls={listId} onClick={() => { setOpen(value => !value) }}>
      {open ? t('areas.showFewer') : t('areas.showAll', { count: shown.length })}
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>}
  </div>
}
