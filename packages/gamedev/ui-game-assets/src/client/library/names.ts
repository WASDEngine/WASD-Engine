/**
 * The library's fixed names in the page's language: the site sends its kinds, categories, colors, levels, reasons, and
 * faults with their English names, which this table turns into the dictionary's messages. A name that a newer site added keeps
 * the site's own words.
 */
import type { LibraryFault, LibraryKind, LibraryKnownLevel, LibraryLevel } from '@deepseek-ai/dsh-asset-library/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from '../locales.ts'
import type { LibraryLocaleKey } from './locales.ts'

/** The tab's copy. */
export type Translate = PropsLocale<typeof NS>['t']

/** The site's names with the messages for them. */
type Names = Readonly<Partial<Record<string, LibraryLocaleKey>>>

/** The kinds, in the order that the filter lists them. */
export const KINDS = [
  ['model', 'library.kind.model'],
  ['animation', 'library.kind.animation'],
  ['image', 'library.kind.image'],
  ['sound_effect', 'library.kind.sound_effect'],
  ['music', 'library.kind.music'],
] as const satisfies readonly (readonly [LibraryKind, LibraryLocaleKey])[]

const GROUPS: Names = {
  'Things': 'library.group.things',
  'Nature': 'library.group.nature',
  'Buildings': 'library.group.buildings',
  'Living': 'library.group.living',
  '2D': 'library.group.flat',
  'Sound': 'library.group.sound',
  'Music': 'library.group.music',
}

const CATEGORIES: Names = {
  'container': 'library.category.container',
  'furniture': 'library.category.furniture',
  'light or fire': 'library.category.light',
  'sign or flag': 'library.category.sign',
  'tool': 'library.category.tool',
  'weapon': 'library.category.weapon',
  'machine': 'library.category.machine',
  'vehicle': 'library.category.vehicle',
  'food': 'library.category.food',
  'other thing': 'library.category.other',
  'plant': 'library.category.plant',
  'rock or terrain': 'library.category.rock',
  'building': 'library.category.building',
  'building part': 'library.category.buildingPart',
  'character': 'library.category.character',
  'creature': 'library.category.creature',
  'icon': 'library.category.icon',
  'user interface': 'library.category.interface',
  'texture': 'library.category.texture',
  'background': 'library.category.background',
  'effect': 'library.category.effect',
  'sound: action': 'library.category.soundAction',
  'sound: creature or voice': 'library.category.soundVoice',
  'sound: interface': 'library.category.soundInterface',
  'sound: ambience': 'library.category.soundAmbience',
  'music': 'library.category.music',
}

const COLORS: Names = {
  red: 'library.color.red',
  orange: 'library.color.orange',
  yellow: 'library.color.yellow',
  green: 'library.color.green',
  blue: 'library.color.blue',
  purple: 'library.color.purple',
  pink: 'library.color.pink',
  brown: 'library.color.brown',
  beige: 'library.color.beige',
  white: 'library.color.white',
  gray: 'library.color.gray',
  black: 'library.color.black',
}

const REASONS: Names = {
  faulty: 'library.reason.faulty',
  wrong: 'library.reason.wrong',
  copied: 'library.reason.copied',
  harmful: 'library.reason.harmful',
  other: 'library.reason.other',
}

const FAULTS: Names = {
  no_texture: 'library.fault.noTexture',
  holes: 'library.fault.holes',
  spikes: 'library.fault.spikes',
  loose_parts: 'library.fault.looseParts',
  wrong_size: 'library.fault.wrongSize',
  heavy: 'library.fault.heavy',
  low_resolution: 'library.fault.lowResolution',
  dirty_edges: 'library.fault.dirtyEdges',
  cut_off: 'library.fault.cutOff',
  silent: 'library.fault.silent',
  distorted: 'library.fault.distorted',
  loop_click: 'library.fault.loopClick',
  garbled: 'library.fault.garbled',
  unrecognizable: 'library.fault.unrecognizable',
  mismatch: 'library.fault.mismatch',
}

const LEVELS: Readonly<Record<LibraryKnownLevel, LibraryLocaleKey>> = {
  high: 'library.level.high',
  middle: 'library.level.middle',
  basic: 'library.level.basic',
}

/** The names of what the filters offer. */
const TABLES = {
  kind: Object.fromEntries(KINDS), group: GROUPS, category: CATEGORIES, color: COLORS, level: LEVELS,
} as const satisfies Readonly<Record<string, Names>>

/**
 * A kind, a category or its group, a color, or a level in the page's language.
 * @param table - which of them it is.
 * @param name - the site's name.
 * @param t - copy.
 * @returns the message, or the site's name where the dictionary has none.
 */
export function nameOf(table: keyof typeof TABLES, name: string, t: Translate): string {
  const names: Names = TABLES[table]
  const key = names[name]
  return key === undefined ? name : t(key)
}

/**
 * A reason to report an asset in the page's language.
 * @param reason - the reason as the catalog has it.
 * @param t - copy.
 * @returns the message, or the site's name where the dictionary has none.
 */
export function reasonText(reason: { readonly id: string; readonly name: string }, t: Translate): string {
  const key = REASONS[reason.id]
  return key === undefined ? reason.name : t(key)
}

/**
 * A known fault in the page's language.
 * @param fault - the fault as the asset has it.
 * @param t - copy.
 * @returns the message, or the site's words where the dictionary has none.
 */
export function faultText(fault: LibraryFault, t: Translate): string {
  const key = FAULTS[fault.fault]
  return key === undefined ? fault.says : t(key)
}

/**
 * How good the AI model was that made an asset, in the page's language.
 * @param level - the level.
 * @param t - copy.
 * @returns the message; undefined where nobody knows.
 */
export function levelText(level: LibraryLevel, t: Translate): string | undefined {
  return level === 'unknown' ? undefined : t(LEVELS[level])
}
