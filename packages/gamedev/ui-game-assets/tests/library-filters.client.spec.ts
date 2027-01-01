/**
 * The filters of the library's search: each offers what the chosen kind has, one that has nothing to choose offers
 * nothing, and another kind drops the choices that would find nothing.
 */
import type { LibraryKind } from '@deepseek-ai/dsh-asset-library/types'
import { describe, expect, it } from 'vitest'
import { choiceText, FILTERS, offered, withChoice, type FilterName } from '../src/client/library/filters.ts'
import type { Translate } from '../src/client/library/names.ts'
import { UNFILTERED } from '../src/client/library/source.ts'
import { CATALOG } from './library-fixtures.client.ts'

const KINDS: readonly LibraryKind[] = ['model', 'animation', 'image', 'sound_effect', 'music']
/** Says which text was asked for. */
const t: Translate = key => key

/** The filters that have something to choose for a kind. */
const shown = (kind: LibraryKind | undefined): FilterName[] =>
  FILTERS.map(({ name }) => name).filter(name => offered(CATALOG, name, kind).length > 0)

describe('offered', () => {
  it('has what the library has of every kind, in groups where there are several', () => {
    expect(shown(undefined)).toEqual(['kind', 'category', 'style', 'theme', 'color', 'level'])
    expect(offered(CATALOG, 'kind', undefined)).toEqual([{ choices: KINDS }])
    expect(offered(CATALOG, 'category', undefined)).toEqual(CATALOG.categories.map(({ name, categories }) => ({ name, choices: categories })))
    expect(offered(CATALOG, 'style', undefined)).toEqual([{ choices: ['ambient', 'flat', 'low-poly'] }])
    expect(offered(CATALOG, 'theme', undefined)).toEqual([{ choices: ['fantasy', 'pirate'] }])
    expect(offered(CATALOG, 'color', undefined)).toEqual([{ choices: ['yellow', 'brown', 'gray'] }])
    expect(offered(CATALOG, 'level', undefined)).toEqual([{ choices: ['high', 'basic'] }])
  })

  it('has for one kind only what that kind has', () => {
    expect(shown('model')).toEqual(['kind', 'category', 'style', 'theme', 'color', 'level'])
    expect(offered(CATALOG, 'style', 'model')).toEqual([{ choices: ['low-poly'] }])
    // The library knows no style and no theme of these, sounds have no color, and all music is of one category.
    expect(shown('animation')).toEqual(['kind', 'category', 'color', 'level'])
    expect(shown('sound_effect')).toEqual(['kind', 'category', 'level'])
    expect(offered(CATALOG, 'category', 'sound_effect')).toEqual([{ choices: ['sound: action', 'sound: ambience'] }])
    expect(shown('music')).toEqual(['kind', 'style', 'level'])
  })

  it('has only the kinds while nobody knows what the library has', () => {
    expect(FILTERS.filter(({ name }) => offered(null, name, undefined).length > 0).map(({ name }) => name)).toEqual(['kind'])
  })
})

describe('withChoice', () => {
  const chosen = { ...UNFILTERED, category: 'container', style: 'flat', theme: 'fantasy', color: 'brown', level: 'high', faulty: true } as const

  it('changes one filter and leaves the others', () => {
    expect(withChoice(CATALOG, chosen, 'style', 'low-poly')).toEqual({ ...chosen, style: 'low-poly' })
    expect(withChoice(CATALOG, chosen, 'level', 'basic')).toEqual({ ...chosen, level: 'basic' })
    for (const { name } of FILTERS) expect(withChoice(CATALOG, chosen, name, undefined)).toEqual({ ...chosen, [name]: undefined })
  })

  it('keeps with another kind what that kind has, and drops the rest', () => {
    expect(withChoice(CATALOG, chosen, 'kind', 'image')).toEqual({ ...chosen, kind: 'image' })
    expect(withChoice(CATALOG, chosen, 'kind', 'model')).toEqual({ ...chosen, kind: 'model', style: undefined })
    expect(withChoice(CATALOG, chosen, 'kind', 'music'))
      .toEqual({ ...UNFILTERED, kind: 'music', level: 'high', faulty: true })
  })
})

describe('choiceText', () => {
  it('says the names of the site in the reader’s language, and styles and themes in the site’s words', () => {
    const said = (name: FilterName, choice: string): string => choiceText(name, choice, t)
    expect([said('kind', 'music'), said('category', 'container'), said('color', 'brown'), said('level', 'high')])
      .toEqual(['library.kind.music', 'library.category.container', 'library.color.brown', 'library.level.high'])
    expect([said('style', 'low-poly'), said('theme', 'pirate'), said('color', 'mauve')]).toEqual(['low-poly', 'pirate', 'mauve'])
  })
})
