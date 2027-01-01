/** Assets and answers of the Asset Library for the specs of its tab. */
import type {
  LibraryAsset, LibraryAssetPage, LibraryCatalog, LibraryKind, LibraryQuery, LibraryResults,
} from '@deepseek-ai/dsh-asset-library/types'
import { vi } from 'vitest'
import type { LibraryAnswer, LibraryCalls } from '../src/client/library/source.ts'

/** What the site says that the library has: one group of categories for each kind of thing, and the words of a few assets. */
export const CATALOG: LibraryCatalog = {
  kinds: ['model', 'animation', 'image', 'sound_effect', 'music'],
  categories: [
    { name: 'Things', kinds: ['model', 'animation', 'image'], categories: ['container', 'food'] },
    { name: 'Nature', kinds: ['model', 'animation', 'image'], categories: ['plant'] },
    { name: '2D', kinds: ['image'], categories: ['icon'] },
    { name: 'Sound', kinds: ['sound_effect'], categories: ['sound: action', 'sound: ambience'] },
    { name: 'Music', kinds: ['music'], categories: ['music'] },
  ],
  styles: { all: ['ambient', 'flat', 'low-poly'], model: ['low-poly'], image: ['flat', 'low-poly'], music: ['ambient'] },
  themes: { all: ['fantasy', 'pirate'], model: ['fantasy', 'pirate'], image: ['fantasy'] },
  colors: ['yellow', 'brown', 'gray'],
  levels: ['high', 'basic'],
  reasons: [{ id: 'faulty', name: 'It is broken or faulty' }, { id: 'odd', name: 'It is odd' }],
}

/**
 * An asset as the site lists it.
 * @param id - its id, which is also its title.
 * @param part - what differs from a barrel without faults.
 * @returns the asset.
 */
export function asset(id: string, part: Partial<LibraryAsset> = {}): LibraryAsset {
  return {
    id, kind: 'model', title: id, summary: `A ${id}.`, category: 'container', styles: ['low-poly'], themes: ['pirate'], colors: ['brown', 'gray'],
    shelf: 'good', faults: [], level: 'high', measures: { triangles: 1200 }, downloads: 0, picture: `https://files.test/${id}.webp`, ...part,
  }
}

const FILE_TYPES: Readonly<Record<LibraryKind, string>> = { model: 'glb', animation: 'glb', image: 'png', sound_effect: 'wav', music: 'mp3' }

/**
 * An asset's page.
 * @param listed - the asset.
 * @param set - others that were made for the same game.
 * @returns the page, with a link to its file.
 */
export function pageOf(listed: LibraryAsset, set: readonly LibraryAsset[] = []): LibraryAssetPage {
  const type = FILE_TYPES[listed.kind]
  return {
    ...listed, uses: ['Decorate a dock'], words: ['cask'], set, file: { url: `https://files.test/${listed.id}.${type}`, type, bytes: 3 },
  }
}

/**
 * The results of a search.
 * @param assets - what it lists.
 * @param part - its count, words, and id where they matter.
 * @returns the answer.
 */
export function results(assets: readonly LibraryAsset[], part: Partial<LibraryResults> = {}): LibraryAnswer<LibraryResults> {
  return { ok: true, value: { assets, total: assets.length, words: [], ...part } }
}

/**
 * The library's calls, whose answers a spec scripts; each records what it was asked.
 * @param search - answers a search.
 * @returns the calls.
 */
export function scriptedCalls(search: (query: LibraryQuery) => LibraryAnswer<LibraryResults> | Promise<LibraryAnswer<LibraryResults>>) {
  return {
    search: vi.fn<LibraryCalls['search']>(async query => await search(query)),
    open: vi.fn<LibraryCalls['open']>(async id => ({ ok: true, value: pageOf(asset(id)) })),
    add: vi.fn<LibraryCalls['add']>(async id => ({ ok: true, value: { path: `assets/library/${id}.glb`, inPlace: false } })),
    report: vi.fn<LibraryCalls['report']>(async () => ({ ok: true, value: undefined })),
  } satisfies LibraryCalls
}

/** An answer that a spec gives when it is ready. */
export function pending<Value>() {
  return Promise.withResolvers<Value>()
}

/** An audio element that plays when it is told to; the spec moves it on and ends it. */
export class ScriptedAudio extends EventTarget {
  static readonly made: ScriptedAudio[] = []
  static refuses = false
  src = ''
  loop = false
  currentTime = 0
  duration = Number.NaN
  loads = 0
  private playing = false

  constructor() {
    super()
    ScriptedAudio.made.push(this)
  }

  async play(): Promise<void> {
    if (ScriptedAudio.refuses) throw new DOMException('no codec', 'NotSupportedError')
    this.playing = true
    this.dispatchEvent(new Event('playing'))
  }

  pause(): void {
    if (!this.playing) return
    this.playing = false
    this.dispatchEvent(new Event('pause'))
  }

  removeAttribute(): void { this.src = '' }
  load(): void { this.loads += 1 }

  tell(event: string, part: Partial<Pick<ScriptedAudio, 'currentTime' | 'duration'>> = {}): void {
    Object.assign(this, part)
    if (event === 'ended') this.playing = false
    this.dispatchEvent(new Event(event))
  }
}
