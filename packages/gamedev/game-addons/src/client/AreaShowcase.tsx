/**
 * The Your Games section on each part of a game (`game-mcp.projects.areas` of `ui-game-mcp`), which the projects view
 * shows under the games while the user builds games with another agent: the heading and sentence of the WASD Engine
 * site's section, a tab for each part of areas.ts, and the chosen part's frame, name, pitch, and the add-ons or tools
 * that do its work, so the user can see what the agent can do with WASD Engine.
 */
import { useId, useRef, useState, type KeyboardEvent } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-game-mcp/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { AreaFrame, AreaWork } from './AreaPage.tsx'
import { AREA_ADDON_COUNT, AREAS } from './areas.ts'
import type { NS } from './locales.ts'
import type { AreaPagesInjected } from './OnboardingAreas.tsx'
import css from './AreaShowcase.module.css'

/** Props of {@link AreaShowcase}. */
export type AreaShowcaseProps = PropsRuntime<'game-mcp.projects.areas'> & PropsLocale<typeof NS> & InjectFace<AreaPagesInjected>

/**
 * Render the section.
 * @param props - the catalog and copy.
 * @returns the section, which fills the projects view's column.
 */
export function AreaShowcase({ useCatalog, t }: AreaShowcaseProps) {
  const id = useId()
  const [selected, setSelected] = useState(0)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const catalog = useCatalog(value => value)
  const area = AREAS[selected] ?? AREAS[0]
  const select = (index: number, focus: boolean): void => {
    setSelected(index)
    if (focus) tabs.current[index]?.focus()
  }
  // The tab list's keys, as the WAI-ARIA tabs pattern has them: the arrows move between tabs, Home and End to the ends.
  const keyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const count = AREAS.length
    const next = ({ ArrowRight: selected + 1, ArrowLeft: selected - 1, Home: 0, End: count - 1 } as Record<string, number>)[event.key]
    if (next === undefined) return
    event.preventDefault()
    select((next + count) % count, true)
  }
  return <section className={css.section} aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`} className={css.title}>{t('areas.heading')}</h2>
    <p className={css.description}>{t('areas.description', { count: AREA_ADDON_COUNT })}</p>
    <div role="tablist" aria-label={t('areas.list')} className={css.tabs} onKeyDown={keyDown}>
      {AREAS.map((each, index) => <button key={each.key} ref={(element) => { tabs.current[index] = element }} type="button"
        role="tab" id={`${id}-tab-${each.key}`} aria-selected={index === selected} aria-controls={`${id}-panel`}
        tabIndex={index === selected ? 0 : -1} className={css.tab} onClick={() => { select(index, false) }}>
        {t(`areas.${each.key}.title`)}
      </button>)}
    </div>
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${area.key}`} className={css.panel}>
      <AreaFrame key={area.key} area={area} catalog={catalog} t={t} />
      <div className={css.body}>
        <div>
          <h3 className={css.name}>{t(`areas.${area.key}.title`)}</h3>
          <p className={css.pitch}>{t(`areas.${area.key}.pitch`)}</p>
        </div>
        <AreaWork key={area.key} area={area} catalog={catalog} t={t} />
      </div>
    </div>
  </section>
}
