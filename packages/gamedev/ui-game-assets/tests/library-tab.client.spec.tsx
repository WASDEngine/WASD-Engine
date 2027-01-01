// @vitest-environment jsdom
/**
 * The Asset Library in the production right Sidebar, Slot renderer, and Remote stream: the guide and the Assets tab
 * offer it only while the account may use it, its field and filters search it, an asset opens with what is known about
 * it and with others of its set, goes into the Session's project folder, and is shown in the Assets tab, sounds play one
 * at a time and stop with the tab, a problem is reported, and what keeps the library away is said where it matters.
 */
import type {
  LibraryAddition, LibraryAsset, LibraryCatalog, LibraryQuery, LibraryResults, LibraryView,
} from '@deepseek-ai/dsh-asset-library/types'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply as resourcesApply, inject as resourcesInject } from '@deepseek-ai/dsh-client-resources/src/client/index.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { contextMenuHook, SlotTestRuntime, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { apply as sidebarApply, inject as sidebarInject } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/index.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { asset, CATALOG, pageOf, results, ScriptedAudio } from './library-fixtures.client.ts'

vi.mock('../src/client/library/remote.ts', () => ({ assetLibraryRemote: { package: '@deepseek-ai/dsh-asset-library', descriptors: [] } }))

usePinnedBrowserLanguages('en-US')

const SESSION = 'library-session' as SessionId
const NO_SHORTCUTS: readonly never[] = []
const BARREL = asset('Oak barrel', { faults: [{ fault: 'holes', says: 'Holes' }], downloads: 1200 })
const BELL = asset('Ship bell', {
  kind: 'sound_effect', category: 'sound: action', measures: { seconds: 1.25, loudness: -18.34 }, colors: [], level: 'unknown',
})
const SONG = asset('Harbor song', {
  kind: 'music', category: 'music', measures: { seconds: 80, looping: true }, credit: { name: 'ACE Music', url: 'https://acemusic.ai', model: 'ace' },
})

const undo: (() => void)[] = []

function stub(target: object, key: string, value: unknown): void {
  const before = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { configurable: true, writable: true, value })
  undo.push(() => {
    if (before === undefined) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, before)
  })
}

beforeEach(() => {
  stub(Element.prototype, 'getAnimations', () => [])
  stub(Element.prototype, 'scrollIntoView', () => {})
  // jsdom draws no canvas, so the 3D view reports that WebGL is unavailable.
  stub(HTMLCanvasElement.prototype, 'getContext', () => null)
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:library'), revokeObjectURL: vi.fn() }))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  ScriptedAudio.made.length = 0
  ScriptedAudio.refuses = false
  vi.stubGlobal('Audio', ScriptedAudio)
})

afterEach(() => {
  for (const back of undo.splice(0).reverse()) back()
  vi.unstubAllGlobals()
})

/** The Host's word on who may use the library: the first view, and those that the spec tells later. */
function views(first: LibraryView) {
  const waiting: LibraryView[] = [first]
  let wake: (() => void) | undefined
  return {
    tell(view: LibraryView): void {
      waiting.push(view)
      wake?.()
    },
    async* follow(signal: AbortSignal): AsyncGenerator<LibraryView> {
      while (!signal.aborted) {
        const next = waiting.shift()
        if (next !== undefined) {
          yield next
          continue
        }
        await new Promise<void>((resolve) => {
          wake = resolve
          signal.addEventListener('abort', () => { resolve() }, { once: true })
        })
      }
    },
  }
}

/** The library's codes for what keeps it away; none has details. */
type Refusal = 'asset-library/gone' | 'asset-library/limit' | 'asset-library/unreachable'
const failed = (code: Refusal) => ({ ok: false as const, error: new RemoteError(code, 'refused', {}) })

/**
 * The app's right sidebar with the plugin, for a Session in `/project`.
 * @param assets - what every search finds.
 * @param catalog - what the library has; null while the account may not use it.
 * @param set - what else was made for the game of each asset.
 */
async function boot(
  assets: readonly LibraryAsset[] = [BARREL, BELL, SONG], catalog: LibraryCatalog | null = CATALOG, set: readonly LibraryAsset[] = [],
) {
  const rt = await SlotTestRuntime.create()
  onTestFinished(async () => { await rt.dispose() })
  rt.ctx.provide('contextMenus', { register: () => () => {}, open: vi.fn(), active: createSnapshotStore(null) } as never)
  rt.slots.provideRoot({ props: { useContextMenu: contextMenuHook(() => {}) } })
  rt.ctx.provide('layout', { openRightbar: vi.fn(), closeRightbar: vi.fn(), panelInfo: rt.panelInfo } as never)
  rt.ctx.provide('shortcuts', { register: () => () => {}, catalog: { getSnapshot: () => NO_SHORTCUTS, subscribe: () => () => {} } } as never)
  const locale = new LocaleRuntime(rt.ctx)
  rt.ctx.provide('locale', locale)
  rt.slots.installLocale(locale)
  await rt.declare({ 'rightbar': { kind: 'single', scope: 'root' }, 'conversation.session.header.corner': { kind: 'single', scope: 'session' } })
  await rt.sessions.add({ id: SESSION, summary: { cwd: '/project' } })
  await rt.sessions.retainFor(rt.ctx, SESSION, { source: 'mainView' }).ready
  await rt.mount({ inject: [...resourcesInject], apply: resourcesApply })
  rt.remote.provideNamespaces({ workspaceFiles: { list: async () => ({ ok: true, value: { path: '', entries: [], truncated: false } }) } })
  rt.ctx.effect(() => rt.ctx.resources.register({
    protocol: 'file',
    open: async function* () { yield { ok: true as const, value: { absolutePath: '/project/x', version: 'v1' } } },
  }))
  const access = views({ catalog })
  const library = {
    follow: vi.fn((signal: AbortSignal) => access.follow(signal)),
    search: vi.fn(async (_query: LibraryQuery, _signal: AbortSignal): Promise<RemoteResult<LibraryResults>> => {
      const found = results(assets, { searchId: 'search-1' })
      if (!found.ok) throw new Error('the fixture finds assets')
      return found
    }),
    open: vi.fn(async (id: string, _signal: AbortSignal) => {
      const found = [...assets, ...set].find(each => each.id === id)
      return found === undefined ? failed('asset-library/gone') : { ok: true as const, value: pageOf(found, set.filter(other => other !== found)) }
    }),
    add: vi.fn(async (
      id: string, _folder: string, _searchId: string | null, _signal: AbortSignal,
    ): Promise<RemoteResult<LibraryAddition>> => {
      const path = `assets/library/${id.toLowerCase().replaceAll(' ', '-')}.glb`
      return { ok: true, value: { path, inPlace: false } }
    }),
    report: vi.fn(async (_id: string, _reason: string, _note: string, _signal: AbortSignal): Promise<RemoteResult<void>> => {
      return { ok: true, value: undefined }
    }),
  }
  Object.assign(rt.remote, {
    $mount: async () => {
      rt.remote.provideNamespaces({ assetLibrary: library })
      return async () => {}
    },
  })
  const files = vi.fn(async (_input: URL, _init?: RequestInit) => new Response(Uint8Array.from([1, 2, 3])))
  vi.stubGlobal('fetch', files)
  await rt.mount({ inject: [...sidebarInject], apply: sidebarApply })
  const plugin = await rt.mount({ inject: [...inject], apply })
  const view = rt.renderSlot('rightbar', { width: 600, viewportWidth: 1440, canShow: true })
  const { sidebarRight } = rt.ctx
  /** The library's tab, opened as its guide entry does once it is offered. */
  const openLibrary = async (): Promise<HTMLElement> => {
    await waitFor(() => { expect(library.follow).toHaveBeenCalled() })
    await act(async () => { await Promise.resolve() })
    act(() => { sidebarRight.openTab('asset-library') })
    return await waitFor(() => {
      const body = view.container.querySelector<HTMLElement>('[data-asset-library]')
      if (body === null) throw new Error('the library is not open')
      return body
    })
  }
  const guideEntry = (): HTMLElement | null => view.container.querySelector('[data-sidebar-right-guide-entry="asset-library"]')
  return { rt, view, library, access, files, plugin, sidebarRight, openLibrary, guideEntry }
}

/** The titles on the cards. */
const cards = (): (string | null)[] => screen.queryAllByRole('listitem').map(card => card.querySelector('[data-library-asset]')?.getAttribute('title') ?? null)
const card = (title: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`[data-library-asset="${title}"]`)
  if (found === null) throw new Error(`no card of ${title}`)
  return found
}
const button = (name: string): HTMLElement => screen.getByRole('button', { name })
/** The filters' buttons, by what each is for and what is chosen. */
const filters = (): (string | null)[] =>
  screen.getAllByRole('button').filter(each => each.getAttribute('aria-haspopup') === 'menu').map(each => each.getAttribute('aria-label')).filter(name => name?.includes(': '))
/** What the last search asked for. */
const lastQuery = ({ search }: Awaited<ReturnType<typeof boot>>['library']): Partial<LibraryQuery> => search.mock.calls.at(-1)?.[0] ?? {}

/** Picks an entry of one of the filters' menus. */
async function choose(filter: string, entry: string): Promise<void> {
  fireEvent.click(button(filter))
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: entry }))
}

describe('the library in the sidebar', () => {
  it('is offered by the guide and the empty Assets tab, and opens from both, while the account may use it', async () => {
    const h = await boot([BARREL], null)
    act(() => { h.sidebarRight.openTab('guide') })
    await waitFor(() => { expect(h.library.follow).toHaveBeenCalledOnce() })
    expect(h.guideEntry()).toBeNull()
    act(() => { h.access.tell({ catalog: CATALOG }) })
    await waitFor(() => { expect(h.guideEntry()?.textContent).toContain('Asset Library') })
    fireEvent.click(h.guideEntry()!)
    expect(await screen.findByRole('list', { name: 'Found assets' })).toBeTruthy()
    act(() => { h.sidebarRight.openTab('assets') })
    expect(await screen.findByText('No art yet')).toBeTruthy()
    // The toolbar has a button to it, and so has the text that no art is there.
    const ways = screen.getAllByRole('button', { name: 'Browse the Asset Library' })
    expect(ways).toHaveLength(2)
    fireEvent.click(ways[1]!)
    await waitFor(() => { expect(cards()).toEqual(['Oak barrel']) })
    // Signed out: nothing offers it any more, but its open tab stays.
    act(() => { h.access.tell({ catalog: null }) })
    act(() => { h.sidebarRight.openTab('guide') })
    await waitFor(() => { expect(h.guideEntry()).toBeNull() })
    act(() => { h.sidebarRight.openTab('assets') })
    await waitFor(() => { expect(screen.queryAllByRole('button', { name: 'Browse the Asset Library' })).toEqual([]) })
  })

  it('leaves with the plugin', async () => {
    const h = await boot()
    await h.openLibrary()
    await h.plugin.dispose()
    await waitFor(() => { expect(h.view.container.querySelector('[data-asset-library]')).toBeNull() })
    expect(h.library.follow.mock.calls[0]?.[0].aborted).toBe(true)
  })
})

describe('the search', () => {
  it('shows assets before anything was typed, finds what was typed, and clears', async () => {
    const h = await boot()
    await h.openLibrary()
    await waitFor(() => { expect(cards()).toEqual(['Oak barrel', 'Ship bell', 'Harbor song']) })
    expect(lastQuery(h.library)).toMatchObject({ text: '', kinds: [], shelf: 'good', offset: 0 })
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search the library' })
    fireEvent.change(field, { target: { value: 'harbor' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => { expect(lastQuery(h.library)).toMatchObject({ text: 'harbor' }) })
    fireEvent.click(button('Clear search'))
    expect(field.value).toBe('')
    expect(document.activeElement).toBe(field)
    await waitFor(() => { expect(lastQuery(h.library)).toMatchObject({ text: '' }) })
  })

  it('filters by kind, by the categories that the kind has, and by whether faults are known', async () => {
    const h = await boot()
    await h.openLibrary()
    await choose('Category: All categories', 'Food')
    await waitFor(() => { expect(lastQuery(h.library)).toMatchObject({ kinds: [], category: 'food' }) })
    // Sound effects have no food, so that choice goes with it.
    await choose('Kind: All kinds', 'Sound effects')
    await waitFor(() => { expect(lastQuery(h.library)).toMatchObject({ kinds: ['sound_effect'] }) })
    expect(lastQuery(h.library)).not.toHaveProperty('category', 'food')
    fireEvent.click(button('Category: All categories'))
    expect(within(await screen.findByRole('menu')).getAllByRole('menuitem').map(entry => entry.textContent)).toEqual(['All categories', 'Actions', 'Ambience'])
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    // Music has one category, which leaves nothing to choose.
    await choose('Kind: Sound effects', 'Music')
    expect(filters()).toEqual(['Kind: Music', 'Style: All styles', 'AI model: All AI models'])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show assets with faults' }))
    await waitFor(() => { expect(lastQuery(h.library)).toMatchObject({ kinds: ['music'], shelf: 'rough' }) })
  })

  it('filters by style, theme, color, and how good the AI model is, which each say what is chosen', async () => {
    const h = await boot()
    await h.openLibrary()
    expect(filters()).toEqual([
      'Kind: All kinds', 'Category: All categories', 'Style: All styles', 'Theme: All themes', 'Color: All colors', 'AI model: All AI models',
    ])
    expect(button('Style: All styles').textContent).toBe('Style')
    await choose('Style: All styles', 'flat')
    await choose('Theme: All themes', 'fantasy')
    await choose('Color: All colors', 'Brown')
    await choose('AI model: All AI models', 'High end')
    await waitFor(() => { expect(lastQuery(h.library)).toMatchObject({ style: 'flat', theme: 'fantasy', color: 'brown', level: 'high' }) })
    expect(button('Color: Brown').textContent).toBe('Brown')
    // No 3D model is flat, so that choice goes, and what 3D models have stays.
    await choose('Kind: All kinds', '3D models')
    await waitFor(() => { expect(lastQuery(h.library)).toMatchObject({ kinds: ['model'], theme: 'fantasy', color: 'brown', level: 'high' }) })
    expect(lastQuery(h.library)).not.toHaveProperty('style')
    await choose('Color: Brown', 'All colors')
    await waitFor(() => { expect(lastQuery(h.library)).not.toHaveProperty('color') })
  })

  it('says what a card has: its category, how long it is heard, its known faults, and the credit of its music', async () => {
    const h = await boot()
    await h.openLibrary()
    const texts = (await screen.findAllByRole('listitem')).map(each => each.textContent)
    expect(texts).toEqual(['Oak barrelContainers', 'Ship bell0:01.2 · Actions', 'Harbor song1:20 · MusicMusic by ACE Music'])
    expect(screen.getByRole('img', { name: 'Holes, or parts missing from some sides' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'ACE Music' }).getAttribute('href')).toBe('https://acemusic.ai')
  })

  it('leaves out a picture that does not load, and tries the link that the next search gives out', async () => {
    const h = await boot([BARREL])
    await h.openLibrary()
    const picture = (): HTMLImageElement | null => card('Oak barrel').querySelector('img')
    const first = await waitFor(() => {
      const shown = picture()
      if (shown === null) throw new Error('no picture yet')
      return shown
    })
    fireEvent.error(first)
    expect(picture()).toBeNull()
    h.library.search.mockResolvedValueOnce({ ok: true, value: { assets: [{ ...BARREL, picture: 'https://files.test/fresh.webp' }], total: 1, words: [] } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show assets with faults' }))
    await waitFor(() => { expect(picture()?.src).toBe('https://files.test/fresh.webp') })
  })

  it('says that nothing was found, and what keeps the library away with a way to try again', async () => {
    const h = await boot([])
    await h.openLibrary()
    expect(await screen.findByText('No assets found')).toBeTruthy()
    h.library.search.mockResolvedValueOnce(failed('asset-library/unreachable'))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show assets with faults' }))
    expect(await screen.findByText('Could not reach the Asset Library.')).toBeTruthy()
    fireEvent.click(button('Retry'))
    expect(await screen.findByText('No assets found')).toBeTruthy()
    h.library.search.mockResolvedValueOnce(failed('asset-library/limit'))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show assets with faults' }))
    expect(await screen.findByText(/You have reached today’s limit/u)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})

describe('an asset', () => {
  it('opens with what is known about it, reads its file from the Host, and gives the focus back to its card', async () => {
    const h = await boot()
    await h.openLibrary()
    fireEvent.click(await waitFor(() => card('Oak barrel')))
    expect(await screen.findByRole('heading', { name: 'Oak barrel' })).toBeTruthy()
    expect(document.activeElement).toBe(button('Back to the results'))
    await waitFor(() => { expect(h.files).toHaveBeenCalledOnce() })
    expect(h.files.mock.calls[0]?.[0].href).toBe('http://localhost:3000/api/asset-library.file?asset=Oak+barrel')
    const facts = [...document.querySelectorAll('dl > div')].map(fact => [...fact.children].map(part => part.textContent).join(': '))
    expect(facts).toEqual([
      'Category: Containers', 'Style: low-poly', 'Themes: pirate', 'Colors: Brown, Gray', 'Good for: Decorate a dock', 'AI model: High end',
      'Downloads: 1,200',
    ])
    expect(screen.queryByRole('heading', { name: 'More from this set' })).toBeNull()
    expect(screen.getByText('Known faults: Holes, or parts missing from some sides')).toBeTruthy()
    fireEvent.click(button('Back to the results'))
    await waitFor(() => { expect(document.activeElement).toBe(card('Oak barrel')) })
  })

  it('shows others of its set, which open in its place, and leads back to the card that was opened first', async () => {
    const rope = asset('Coil of rope')
    const tiles = asset('Deck planks', { kind: 'image', category: 'texture', measures: { width: 512, height: 512, tiling: true } })
    const h = await boot([BARREL, BELL], CATALOG, [rope, tiles, BELL])
    await h.openLibrary()
    fireEvent.click(await waitFor(() => card('Oak barrel')))
    expect(await screen.findByRole('heading', { name: 'More from this set' })).toBeTruthy()
    expect(screen.getByText('Others that were made for the same game.')).toBeTruthy()
    expect(cards()).toEqual(['Coil of rope', 'Deck planks', 'Ship bell'])
    // A sound of the set plays from its card, and stops as another asset opens.
    fireEvent.click(button('Play Ship bell'))
    expect(await screen.findByRole('button', { name: 'Pause Ship bell' })).toBeTruthy()
    fireEvent.click(card('Deck planks'))
    expect(await screen.findByRole('heading', { name: 'Deck planks' })).toBeTruthy()
    expect(document.activeElement).toBe(button('Back to the results'))
    expect(await screen.findByText('Tiles without a seam')).toBeTruthy()
    fireEvent.click(button('Add to project'))
    expect(await screen.findByText(/^Added as/u)).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Play Ship bell' })).toBeTruthy()
    fireEvent.click(card('Coil of rope'))
    expect(await screen.findByRole('heading', { name: 'Coil of rope' })).toBeTruthy()
    // What was added is marked in every set.
    expect(await screen.findByRole('img', { name: 'In your project' })).toBeTruthy()
    fireEvent.click(button('Back to the results'))
    await waitFor(() => { expect(document.activeElement).toBe(card('Oak barrel')) })
    fireEvent.click(card('Ship bell'))
    expect(await screen.findByText('−18.3 LUFS')).toBeTruthy()
    fireEvent.click(button('Back to the results'))
    await waitFor(() => { expect(document.activeElement).toBe(card('Ship bell')) })
  })

  it('goes into the Session’s project folder, from where the Assets tab shows it', async () => {
    const h = await boot()
    await h.openLibrary()
    fireEvent.click(await waitFor(() => card('Oak barrel')))
    fireEvent.click(await screen.findByRole('button', { name: 'Add to project' }))
    expect(await screen.findByText('Added as assets/library/oak-barrel.glb')).toBeTruthy()
    expect(h.library.add.mock.calls[0]?.slice(0, 3)).toEqual(['Oak barrel', '/project', 'search-1'])
    fireEvent.click(button('Show in Assets'))
    await waitFor(() => { expect(h.view.container.querySelector('[data-game-assets]')?.textContent).toContain('oak-barrel.glb') })
    await h.openLibrary()
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the results' }))
    expect(await screen.findByRole('img', { name: 'In your project' })).toBeTruthy()
  })

  it('says why it could not be added, and why it cannot be shown', async () => {
    const h = await boot()
    await h.openLibrary()
    h.library.open.mockResolvedValueOnce(failed('asset-library/unreachable'))
    fireEvent.click(await waitFor(() => card('Oak barrel')))
    expect(await screen.findByText('Could not reach the Asset Library.')).toBeTruthy()
    h.files.mockResolvedValueOnce(new Response('{}', { status: 413 }))
    fireEvent.click(button('Retry'))
    expect(await screen.findByText('This file is too large to show here. You can still add it to your project.')).toBeTruthy()
    h.library.add.mockResolvedValueOnce(failed('asset-library/limit'))
    fireEvent.click(button('Add to project'))
    expect(await screen.findByText('You have added as many assets as you can today. You can add more after midnight UTC.')).toBeTruthy()
  })

  it('asks for a sign-in when its file needs one, and reads the file again after it', async () => {
    const h = await boot()
    await h.openLibrary()
    h.files.mockResolvedValueOnce(new Response('{}', { status: 401 }))
    fireEvent.click(await waitFor(() => card('Oak barrel')))
    expect(await screen.findByText('Sign in to WASD Engine to use the Asset Library.')).toBeTruthy()
    expect(h.files).toHaveBeenCalledOnce()
    act(() => { h.access.tell({ catalog: { ...CATALOG } }) })
    await waitFor(() => { expect(screen.queryByText('Sign in to WASD Engine to use the Asset Library.')).toBeNull() })
    expect(h.files).toHaveBeenCalledTimes(2)
    // A file that is there stays as it is while the account signs out and in again.
    act(() => { h.access.tell({ catalog: null }) })
    act(() => { h.access.tell({ catalog: CATALOG }) })
    await act(async () => { await Promise.resolve() })
    expect(h.files).toHaveBeenCalledTimes(2)
  })

  it('is reported with a reason and a note', async () => {
    const h = await boot()
    await h.openLibrary()
    fireEvent.click(await waitFor(() => card('Oak barrel')))
    fireEvent.click(await screen.findByRole('button', { name: 'Report a problem' }))
    const send = button('Send report') as HTMLButtonElement
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'It is broken or faulty' }))
    expect(send.disabled).toBe(true)
    fireEvent.click(button('Cancel'))
    expect(document.activeElement).toBe(button('Report a problem'))
    fireEvent.click(button('Report a problem'))
    // A reason that this app does not know shows as the site names it.
    fireEvent.click(screen.getByRole('radio', { name: 'It is odd' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Anything to add? (optional)' }), { target: { value: ' The lid floats. ' } })
    const scrolled = vi.fn()
    stub(Element.prototype, 'scrollIntoView', scrolled)
    h.library.report.mockResolvedValueOnce(failed('asset-library/unreachable'))
    fireEvent.click(button('Send report'))
    expect(await screen.findByText('Could not send the report.')).toBeTruthy()
    // The sentence pushes the buttons down, so the form comes into view again.
    expect(scrolled.mock.contexts).toEqual([(button('Send report') as HTMLButtonElement).form])
    h.library.report.mockResolvedValueOnce(failed('asset-library/limit'))
    fireEvent.click(button('Send report'))
    expect(await screen.findByText('You have reported as many assets as you can today. You can report more after midnight UTC.')).toBeTruthy()
    expect(screen.queryByText('Could not send the report.')).toBeNull()
    expect(scrolled).toHaveBeenCalledTimes(2)
    fireEvent.click(button('Send report'))
    expect(await screen.findByText('Thank you. We will look at it.')).toBeTruthy()
    expect(h.library.report.mock.calls.map(call => call.slice(0, 3))).toEqual(Array.from({ length: 3 }, () => ['Oak barrel', 'odd', 'The lid floats.']))
  })
})

describe('sounds', () => {
  it('play one at a time from their cards, and stop when the tab is hidden', async () => {
    const h = await boot()
    await h.openLibrary()
    fireEvent.click(await screen.findByRole('button', { name: 'Play Ship bell' }))
    expect(await screen.findByRole('button', { name: 'Pause Ship bell' })).toBeTruthy()
    const [audio] = ScriptedAudio.made
    expect(audio?.src).toBe('https://files.test/Ship bell.wav')
    fireEvent.click(button('Play Harbor song'))
    expect(await screen.findByRole('button', { name: 'Pause Harbor song' })).toBeTruthy()
    expect([audio?.src, audio?.loop, ScriptedAudio.made.length]).toEqual(['https://files.test/Harbor song.mp3', true, 1])
    expect(button('Play Ship bell')).toBeTruthy()
    act(() => { h.sidebarRight.openTab('assets') })
    await h.openLibrary()
    expect(await screen.findByRole('button', { name: 'Play Harbor song' })).toBeTruthy()
  })

  it('have a player of their own in their view, where the place in them can be changed', async () => {
    const h = await boot()
    await h.openLibrary()
    fireEvent.click(await waitFor(() => card('Harbor song')))
    const place = await screen.findByRole<HTMLInputElement>('slider', { name: 'Position in Harbor song' })
    expect([place.disabled, place.getAttribute('aria-valuetext')]).toEqual([true, '0:00 / 1:20'])
    fireEvent.click(button('Play Harbor song'))
    await screen.findByRole('button', { name: 'Pause Harbor song' })
    fireEvent.change(place, { target: { value: '30' } })
    expect([ScriptedAudio.made[0]?.currentTime, place.getAttribute('aria-valuetext')]).toEqual([30, '0:30 / 1:20'])
    // An arrow key moves it by a fiftieth of its length, and not past its ends.
    for (const key of ['ArrowRight', 'ArrowUp', 'ArrowLeft']) fireEvent.keyDown(place, { key })
    expect(ScriptedAudio.made[0]?.currentTime).toBeCloseTo(31.6)
    fireEvent.change(place, { target: { value: '0.5' } })
    fireEvent.keyDown(place, { key: 'ArrowDown' })
    expect(ScriptedAudio.made[0]?.currentTime).toBe(0)
    expect(screen.getByText('Repeats without a seam')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'ACE Music' })).toBeTruthy()
    // The project's own tab shows only art, so a sound has no way to it.
    fireEvent.click(button('Add to project'))
    expect(await screen.findByText(/^Added as/u)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show in Assets' })).toBeNull()
  })

  it('say when they cannot be played', async () => {
    const h = await boot()
    await h.openLibrary()
    ScriptedAudio.refuses = true
    fireEvent.click(await screen.findByRole('button', { name: 'Play Ship bell' }))
    expect(await screen.findByText('Could not play this sound.')).toBeTruthy()
  })
})
