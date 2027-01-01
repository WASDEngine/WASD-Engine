/**
 * The filters under the library's search field: a button for each one that has something to choose, which says the
 * choice and opens the menu of all of them, and a box that brings in assets with faults.
 */
import { useCallback, useState, type ReactNode } from 'react'
import { Checkbox, IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LibraryCatalog } from '@deepseek-ai/dsh-asset-library/types'
import { choiceText, FILTERS, offered, withChoice, type ChoiceGroup, type FilterName, type FilterText } from './filters.ts'
import { nameOf, type Translate } from './names.ts'
import type { LibraryFilter, LibrarySource } from './source.ts'
import css from './LibraryFilters.module.css'

/** Props of {@link LibraryFilters}. */
export interface LibraryFiltersProps {
  readonly source: LibrarySource
  /** What is chosen. */
  readonly filter: LibraryFilter
  /** What the library has; null while the account may not use it. */
  readonly catalog: LibraryCatalog | null
  readonly t: Translate
}

/** The menus' entry for everything; no choice has this id. */
const ALL = ''

/** How the colors look that the site tells assets apart by. */
const SWATCHES: Readonly<Partial<Record<string, string>>> = {
  red: '#d13b3b', orange: '#ee8a2c', yellow: '#ecca3a', green: '#4f9e52', blue: '#3d74d6', purple: '#8a55cf', pink: '#ef7fb2',
  brown: '#7d5536', beige: '#dcc7a2', white: '#ffffff', gray: '#8b8d92', black: '#1b1b1d',
}

/** The menu's entries: everything, and then the choices under their groups' names. */
function entriesOf({ name, all }: FilterText, groups: readonly ChoiceGroup[], t: Translate): MenuEntry[] {
  const entries: MenuEntry[] = [{ id: ALL, label: t(all) }]
  for (const group of groups) {
    if (group.name !== undefined) entries.push({ type: 'label', id: `group:${group.name}`, text: nameOf('group', group.name, t) })
    for (const choice of group.choices) {
      const swatch = name === 'color' ? <span className={css.swatch} style={{ background: SWATCHES[choice] }} /> : undefined
      entries.push({ id: choice, label: choiceText(name, choice, t), icon: swatch })
    }
  }
  return entries
}

/** One filter: a button that says the choice, or what the filter is for while there is none, over its menu. */
function FilterMenu({ text, groups, choice, onChoose, t }: {
  readonly text: FilterText
  readonly groups: readonly ChoiceGroup[]
  readonly choice: string | undefined
  readonly onChoose: (name: FilterName, choice: string | undefined) => void
  readonly t: Translate
}): ReactNode {
  const { name, label, all } = text
  const [open, setOpen] = useState(false)
  const close = useCallback((): void => { setOpen(false) }, [])
  const choose = useCallback((id: string): void => {
    setOpen(false)
    onChoose(name, id === ALL ? undefined : id)
  }, [name, onChoose])
  const said = choice === undefined ? undefined : choiceText(name, choice, t)
  return (
    <Menu
      open={open}
      portal
      compact
      maxVisibleRows={13}
      className={css.seat}
      anchor={(
        <button
          type="button"
          className={css.filter}
          data-chosen={choice === undefined ? undefined : ''}
          aria-label={t('library.filter', { filter: t(label), choice: said ?? t(all) })}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => { setOpen(now => !now) }}
        >
          <span className={css.name}>{said ?? t(label)}</span>
          <IconChevronDownOutlineRegular size={12} />
        </button>
      )}
      items={entriesOf(text, groups, t)}
      selectedId={choice ?? ALL}
      onClose={close}
      onSelect={choose}
    />
  )
}

/**
 * Render the filters.
 * @param props - the library, what is chosen, what there is to choose, and copy.
 * @returns the buttons and the box.
 */
export function LibraryFilters({ source, filter, catalog, t }: LibraryFiltersProps): ReactNode {
  const choose = useCallback((name: FilterName, choice: string | undefined): void => {
    source.setFilter(withChoice(catalog, filter, name, choice))
  }, [catalog, filter, source])
  const chooseFaulty = useCallback((faulty: boolean): void => { source.setFilter({ ...filter, faulty }) }, [filter, source])
  const filters = FILTERS.map(text => ({ text, groups: offered(catalog, text.name, filter.kind) }))
  return (
    <div className={css.root}>
      {filters.filter(({ groups }) => groups.length > 0).map(({ text, groups }) => (
        <FilterMenu key={text.name} text={text} groups={groups} choice={filter[text.name]} onChoose={choose} t={t} />
      ))}
      <Checkbox className={css.faulty} label={t('library.faulty')} checked={filter.faulty} onChange={chooseFaulty} />
    </div>
  )
}
