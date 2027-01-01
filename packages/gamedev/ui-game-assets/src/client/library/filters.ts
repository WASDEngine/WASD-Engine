/**
 * The filters of the library's search: which there are, what each one offers for the chosen kind, and what a choice in
 * one of them leaves of the choices in the others.
 */
import type { LibraryCatalog, LibraryKind } from '@deepseek-ai/dsh-asset-library/types'
import type { LibraryLocaleKey } from './locales.ts'
import { KINDS, nameOf, type Translate } from './names.ts'
import type { LibraryFilter } from './source.ts'

/** A filter with a menu. */
export type FilterName = Exclude<keyof LibraryFilter, 'faulty'>

/** A filter with what its button says while nothing is chosen, and what its menu calls everything. */
export interface FilterText {
  readonly name: FilterName
  readonly label: LibraryLocaleKey
  readonly all: LibraryLocaleKey
}

/** The filters in the order of their buttons. */
export const FILTERS: readonly FilterText[] = [
  { name: 'kind', label: 'library.kind', all: 'library.kind.all' },
  { name: 'category', label: 'library.category', all: 'library.category.all' },
  { name: 'style', label: 'library.style', all: 'library.style.all' },
  { name: 'theme', label: 'library.theme', all: 'library.theme.all' },
  { name: 'color', label: 'library.color', all: 'library.color.all' },
  { name: 'level', label: 'library.level', all: 'library.level.all' },
]

/** Choices that stand together in a menu. */
export interface ChoiceGroup {
  /** The group's name on the site; undefined where the menu has one group. */
  readonly name?: string
  readonly choices: readonly string[]
}

/** The catalog's key for what assets of every kind have. */
const EVERY_KIND = 'all'

/** The groups of categories that a kind has assets in; none where that is a single category, which has all of its assets. */
function categoriesOf(catalog: LibraryCatalog | null, kind: LibraryKind | undefined): readonly ChoiceGroup[] {
  const groups = (catalog?.categories ?? []).filter(group => kind === undefined || group.kinds.includes(kind))
  if (groups.flatMap(group => group.categories).length < 2) return []
  return groups.map(({ name, categories }) => groups.length > 1 ? { name, choices: categories } : { choices: categories })
}

/**
 * What a filter offers.
 * @param catalog - what the library has; null while the account may not use it.
 * @param name - the filter.
 * @param kind - the chosen kind; undefined for all.
 * @returns the choices in their groups; no group where there is nothing to choose.
 */
export function offered(catalog: LibraryCatalog | null, name: FilterName, kind: LibraryKind | undefined): readonly ChoiceGroup[] {
  let choices: readonly string[] | undefined
  switch (name) {
    case 'kind':
      choices = KINDS.map(([id]) => id)
      break
    case 'category':
      return categoriesOf(catalog, kind)
    case 'style':
      choices = catalog?.styles[kind ?? EVERY_KIND]
      break
    case 'theme':
      choices = catalog?.themes[kind ?? EVERY_KIND]
      break
    case 'color':
      choices = kind === 'sound_effect' || kind === 'music' ? undefined : catalog?.colors
      break
    case 'level':
      choices = catalog?.levels
      break
    default: {
      const unexpected: never = name
      return unexpected
    }
  }
  return choices === undefined || choices.length === 0 ? [] : [{ choices }]
}

/**
 * Choose something in a filter. Another kind drops a category, style, theme, or color that it has no assets of, which
 * would find nothing.
 * @param catalog - what the library has; null while the account may not use it.
 * @param filter - what was chosen until now.
 * @param name - the filter.
 * @param choice - the choice; undefined for everything.
 * @returns what is chosen now.
 */
export function withChoice(
  catalog: LibraryCatalog | null, filter: LibraryFilter, name: FilterName, choice: string | undefined,
): LibraryFilter {
  if (name === 'level') return { ...filter, level: catalog?.levels.find(level => level === choice) }
  if (name !== 'kind') return { ...filter, [name]: choice }
  const kind = KINDS.find(([id]) => id === choice)?.[0]
  const kept = (other: 'category' | 'style' | 'theme' | 'color'): string | undefined => {
    const before = filter[other]
    return before !== undefined && offered(catalog, other, kind).some(group => group.choices.includes(before)) ? before : undefined
  }
  return { ...filter, kind, category: kept('category'), style: kept('style'), theme: kept('theme'), color: kept('color') }
}

/**
 * A choice in the page's language. Styles and themes are free words of the site's descriptions, which stay as they are.
 * @param name - the filter.
 * @param choice - the choice.
 * @param t - copy.
 * @returns what the button and the menu say.
 */
export function choiceText(name: FilterName, choice: string, t: Translate): string {
  return name === 'style' || name === 'theme' ? choice : nameOf(name, choice, t)
}
