/**
 * The Asset Library's copy: every language has each text with the same values in it, the site's fixed names are said in
 * the reader's language and a name that a newer site added in the site's own words, and a clock reads as people write it.
 */
import type { LibraryFault } from '@deepseek-ai/dsh-asset-library/types'
import { describe, expect, it } from 'vitest'
import { clockText } from '../src/client/library/clock.ts'
import {
  libraryDe, libraryEn, libraryEs, libraryFr, libraryJa, libraryPt, libraryRu, libraryZh, type LibraryLocaleKey,
} from '../src/client/library/locales.ts'
import { faultText, KINDS, levelText, nameOf, reasonText, type Translate } from '../src/client/library/names.ts'

const LANGUAGES = { zh: libraryZh, ja: libraryJa, es: libraryEs, fr: libraryFr, de: libraryDe, ru: libraryRu, pt: libraryPt }
const KEYS = Object.keys(libraryEn) as LibraryLocaleKey[]
const values = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/gu)].map(([, name]) => name ?? '').sort()
/** Says which text was asked for. */
const t: Translate = key => key

describe('the library’s copy', () => {
  it.each(Object.entries(LANGUAGES))('has every text in %s, with the same values in it', (_language, dictionary) => {
    expect(Object.keys(dictionary)).toEqual(KEYS)
    for (const key of KEYS) {
      expect(dictionary[key].trim(), key).not.toBe('')
      expect(values(dictionary[key]), key).toEqual(values(libraryEn[key]))
    }
  })

  it('names the kinds, groups, categories, colors, levels, reasons, and faults of the site', () => {
    // The names that the site sends today, as `wasdengine/library` has them.
    const groups = ['Things', 'Nature', 'Buildings', 'Living', '2D', 'Sound', 'Music']
    const categories = [
      'container', 'furniture', 'light or fire', 'sign or flag', 'tool', 'weapon', 'machine', 'vehicle', 'food', 'other thing', 'plant',
      'rock or terrain', 'building', 'building part', 'character', 'creature', 'icon', 'user interface', 'texture', 'background', 'effect',
      'sound: action', 'sound: creature or voice', 'sound: interface', 'sound: ambience', 'music',
    ]
    const colors = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'brown', 'beige', 'white', 'gray', 'black']
    const faults = [
      'no_texture', 'holes', 'spikes', 'loose_parts', 'wrong_size', 'heavy', 'low_resolution', 'dirty_edges', 'cut_off', 'silent',
      'distorted', 'loop_click', 'garbled', 'unrecognizable', 'mismatch',
    ]
    const said = [
      ...KINDS.map(([kind]) => nameOf('kind', kind, t)),
      ...groups.map(name => nameOf('group', name, t)),
      ...categories.map(name => nameOf('category', name, t)),
      ...colors.map(name => nameOf('color', name, t)),
      ...['faulty', 'wrong', 'copied', 'harmful', 'other'].map(id => reasonText({ id, name: '' }, t)),
      ...faults.map(fault => faultText({ fault, says: '' } satisfies LibraryFault, t)),
      ...(['high', 'middle', 'basic'] as const).map(level => levelText(level, t)),
    ]
    // Each has a text of its own, and none of the texts for names is left over.
    expect(new Set(said).size).toBe(said.length)
    const named = KEYS.filter(key => /^library\.(?:kind|group|category|color|reason|fault|level)\./u.test(key) && !key.endsWith('.all'))
    expect([...said].sort()).toEqual([...named].sort())
  })

  it('keeps the site’s words for a name that it does not know', () => {
    expect(nameOf('category', 'spell', t)).toBe('spell')
    expect(nameOf('group', 'Magic', t)).toBe('Magic')
    expect(nameOf('color', 'mauve', t)).toBe('mauve')
    expect(reasonText({ id: 'odd', name: 'It is odd' }, t)).toBe('It is odd')
    expect(faultText({ fault: 'haunted', says: 'Haunted' }, t)).toBe('Haunted')
    expect(levelText('unknown', t)).toBeUndefined()
  })
})

describe('clockText', () => {
  it.each([
    [0, false, '0:00'], [12.9, false, '0:12'], [151, false, '2:31'], [3723, false, '1:02:03'],
    [0.6, true, '0:00.6'], [2.3, true, '0:02.3'], [9.999_999_9, true, '0:10.0'], [-1, false, '0:00'],
  ])('writes %d seconds as a clock does', (seconds, tenths, text) => {
    expect(clockText(seconds, tenths)).toBe(text)
  })
})
