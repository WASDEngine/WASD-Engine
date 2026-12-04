// @vitest-environment jsdom
/**
 * The add-ons' pages on each part of a game (areas.ts): every add-on of the shipped catalog belongs to exactly one part.
 * The Desktop introduction's page shows the parts in order, turns to the next one, and leaves after the last; the Your
 * Games section shows a tab for each part. A compare frame's divider follows its range, the Audio frame's sounds play
 * one version at a time, and the add-ons wait for the catalog, which loads once and is read again after a failure; a
 * list longer than two rows folds until its button opens it.
 */
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createAreaCatalog } from '../src/client/area-catalog.ts'
import { AreaShowcase, type AreaShowcaseProps } from '../src/client/AreaShowcase.tsx'
import { AREA_ADDON_COUNT, AREAS } from '../src/client/areas.ts'
import { en } from '../src/client/locales.ts'
import { OnboardingAreas, type OnboardingAreasProps } from '../src/client/OnboardingAreas.tsx'
import type { GameAddonsCatalogView, GameAddonView } from '../src/types.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const t = makeTranslate(en)

/** The shipped catalog, as `shipped-catalog.ts` names it; under jsdom only the spec's own URL converts to a path. */
const CATALOG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../bundle/web-app/wasdengine/addons')

/**
 * The ids of the shipped catalog's add-ons, read from its folders because the catalog loader belongs to the Host
 * program: each folder that holds an `addon.json`, whose id the loader requires to equal the folder's name.
 * @returns the add-on ids.
 */
function shippedAddonIds(): string[] {
  return readdirSync(CATALOG_DIR, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(CATALOG_DIR, entry.name, 'addon.json')))
    .map(entry => entry.name)
}

/** The icon of the first add-on of the first part; the others show their letter. */
const ICON = 'data:image/png;base64,aWNvbg=='

function addonView(id: string): GameAddonView {
  return {
    id, title: `Title ${id}`, host: 'godot', version: '1.0', category: 'gameplay', cue: `${id} in a few words`, summary: `Summary of ${id}.`,
    useWhen: `${id} use.`, tags: [], stages: ['content'], license: 'MIT', homepage: `https://example.test/${id}`, bytes: 1024,
    conflicts: [], allowed: true,
  }
}

function catalogView(): GameAddonsCatalogView {
  return { addons: AREAS.flatMap(area => area.addons).map(addonView), icons: { [AREAS[0].addons[0]!]: ICON } }
}

/** The media elements that the page started, in order. */
let played: HTMLMediaElement[] = []

function stubPlayback(): void {
  played = []
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    played.push(this)
    return Promise.resolve()
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
}

/** The introduction's page on one part, with the catalog read through `read`. */
function pages(options: { readonly page?: number; readonly busy?: boolean } = {}) {
  const read = vi.fn(() => Promise.resolve<GameAddonsCatalogView | undefined>(catalogView()))
  const setPage = vi.fn<(page: number) => void>()
  const next = vi.fn<() => void>()
  const props: OnboardingAreasProps = {
    ...({} as OnboardingAreasProps),
    heading: createRef<HTMLHeadingElement>(), headingId: 'intro-title', busy: options.busy ?? false, page: options.page ?? 0,
    setPage, next, classNames: { copy: 'intro-copy', subtitle: 'intro-subtitle', action: 'intro-action' },
    useCatalog: bindSnapshotSelector(createAreaCatalog(read)), t,
  }
  const view = render(<OnboardingAreas {...props} />)
  return { view, read, setPage, next }
}

/** The Your Games section, with the catalog read through `read`. */
function showcase(read = vi.fn(() => Promise.resolve<GameAddonsCatalogView | undefined>(catalogView()))) {
  const props: AreaShowcaseProps = { ...({} as AreaShowcaseProps), useCatalog: bindSnapshotSelector(createAreaCatalog(read)), t }
  render(<AreaShowcase {...props} />)
  return { read }
}

const heading = (): HTMLElement => screen.getByRole('heading', { level: 1 })

it('lists every add-on of the shipped catalog on exactly one part, and names on each Gameplay note add-ons of its part', () => {
  const shipped = shippedAddonIds()
  const listed = AREAS.flatMap(area => area.addons)
  expect(new Set(listed).size).toBe(listed.length)
  expect([...listed].sort()).toEqual(shipped.sort())
  expect(AREA_ADDON_COUNT).toBe(shipped.length)
  for (const area of AREAS) {
    // A part shows its tools or its add-ons: Audio's work is the tools'.
    expect(area.tools.length === 0 || area.addons.length === 0).toBe(true)
    if (area.kind !== 'callouts') continue
    for (const callout of area.callouts) {
      expect(callout.addons.length).toBeGreaterThan(0)
      for (const id of callout.addons) expect(area.addons).toContain(id)
    }
  }
})

it('shows a page for each part, whose Continue turns to the next page and, on the last, leaves the pages', async () => {
  const first = pages()
  await act(async () => {})
  expect(heading().textContent).toBe(en['areas.environments.title'])
  expect(heading().id).toBe('intro-title')
  expect(document.activeElement).toBe(heading())
  expect(heading().parentElement?.className).toContain('intro-copy')
  expect(screen.getByText(en['areas.environments.pitch']).className).toBe('intro-subtitle')
  expect(screen.getByText(`1 of ${AREAS.length}`)).toBeTruthy()
  const proceed = screen.getByRole('button', { name: en['areas.continue'] })
  expect(proceed.className).toContain('intro-action')
  fireEvent.click(proceed)
  expect(first.setPage).toHaveBeenCalledWith(1)
  expect(first.next).not.toHaveBeenCalled()
  expect(first.read).toHaveBeenCalledOnce()
  cleanup()

  const last = pages({ page: AREAS.length - 1 })
  expect(heading().textContent).toBe(en['areas.audio.title'])
  expect(screen.getByText(`${AREAS.length} of ${AREAS.length}`)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['areas.continue'] }))
  expect(last.next).toHaveBeenCalledOnce()
  expect(last.setPage).not.toHaveBeenCalled()
})

it('shows only the frame of the page it turns to', async () => {
  const useCatalog = bindSnapshotSelector(createAreaCatalog(() => Promise.resolve<GameAddonsCatalogView | undefined>(catalogView())))
  const headingRef = createRef<HTMLHeadingElement>()
  const classNames = { copy: 'intro-copy', subtitle: 'intro-subtitle', action: 'intro-action' }
  function Turning() {
    const [page, setPage] = useState(0)
    return <OnboardingAreas {...({} as OnboardingAreasProps)} heading={headingRef} headingId="intro-title" busy={false}
      page={page} setPage={setPage} next={() => {}} classNames={classNames} useCatalog={useCatalog} t={t} />
  }
  render(<Turning />)
  await act(async () => {})
  for (const [index, area] of AREAS.entries()) {
    expect(heading().textContent).toBe(en[`areas.${area.key}.title`])
    // Every frame declines the window drag, so this counts the frames on the page.
    expect(document.querySelectorAll('[data-window-drag-exclude]')).toHaveLength(1)
    if (index < AREAS.length - 1) fireEvent.click(screen.getByRole('button', { name: en['areas.continue'] }))
  }
})

it('shows Continue in the introduction\'s forward row while the introduction gives one, and in its own row otherwise', () => {
  const useCatalog = bindSnapshotSelector(createAreaCatalog(() => Promise.resolve<GameAddonsCatalogView | undefined>(catalogView())))
  const classNames = { copy: 'intro-copy', subtitle: 'intro-subtitle', action: 'intro-action' }
  const page = (forward: string | undefined) => <OnboardingAreas {...({} as OnboardingAreasProps)} heading={createRef<HTMLHeadingElement>()}
    headingId="intro-title" busy={false} page={0} setPage={() => {}} next={() => {}} classNames={{ ...classNames, forward }}
    useCatalog={useCatalog} t={t} />
  const view = render(page('intro-forward'))
  const row = (): string | undefined => screen.getByRole('button', { name: en['areas.continue'] }).parentElement?.className
  expect(row()).toBe('intro-forward')
  view.rerender(page(undefined))
  expect(row()).not.toBe('intro-forward')
  expect(row()).toBeTruthy()
})

it('shows the last page for a page past the last and sets the page to it, and waits while the introduction is busy', () => {
  const back = pages({ page: Number.POSITIVE_INFINITY })
  expect(heading().textContent).toBe(en['areas.audio.title'])
  expect(back.setPage).toHaveBeenCalledWith(AREAS.length - 1)
  cleanup()

  const busy = pages({ busy: true })
  const proceed = screen.getByRole('button', { name: en['areas.continue'] })
  expect(proceed.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(proceed)
  expect(busy.setPage).not.toHaveBeenCalled()
  expect(busy.next).not.toHaveBeenCalled()
})

it('shows the Your Games section with a tab for each part, the chosen part\'s frame, and its add-ons from the catalog', async () => {
  const { read } = showcase()
  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(en['areas.heading'])
  expect(screen.getByText(new RegExp(`and ${AREA_ADDON_COUNT} proven add-ons`))).toBeTruthy()
  const tabs = within(screen.getByRole('tablist', { name: en['areas.list'] })).getAllByRole('tab')
  expect(tabs.map(tab => tab.textContent)).toEqual(AREAS.map(area => en[`areas.${area.key}.title`]))
  expect(tabs.map(tab => tab.getAttribute('aria-selected'))).toEqual(AREAS.map((_area, index) => String(index === 0)))
  const panel = screen.getByRole('tabpanel')
  expect(within(panel).getByRole('heading', { level: 3 }).textContent).toBe(en['areas.environments.title'])
  // The chips wait for the catalog's names.
  expect(within(panel).getByText(en['areas.addons']).nextElementSibling?.tagName).toBe('UL')
  await act(async () => {})
  const environments = AREAS[0]
  // In the part's order, each named by its title: its icon, or the title's letter while it has none, is decorative.
  const links = within(panel).getAllByRole('link')
  expect(links.map(link => link.getAttribute('href'))).toEqual(environments.addons.map(id => `https://example.test/${id}`))
  expect(environments.addons.map(id => within(panel).getByRole('link', { name: `Title ${id}` }))).toEqual(links)
  expect(links[0]?.getAttribute('target')).toBe('_blank')
  expect(links[0]?.getAttribute('title')).toBe(`Summary of ${environments.addons[0]}.`)
  expect(links[0]?.querySelector('img')?.getAttribute('src')).toBe(ICON)
  expect(links[1]?.querySelector('img')).toBeNull()
  expect(read).toHaveBeenCalledOnce()

  // The WAI-ARIA tab keys, then the Gameplay notes, which name their add-ons.
  fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' })
  expect(document.activeElement).toBe(tabs[1])
  expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
  fireEvent.keyDown(tabs[1]!, { key: 'End' })
  expect(document.activeElement).toBe(tabs.at(-1))
  expect(within(screen.getByRole('tabpanel', { name: en['areas.audio.title'] })).getAllByRole('link').map(link => link.textContent))
    .toEqual(['ElevenLabs', 'SuperCollider'])
  fireEvent.keyDown(tabs.at(-1)!, { key: 'Home' })
  expect(document.activeElement).toBe(tabs[0])
  fireEvent.click(screen.getByRole('tab', { name: en['areas.gameplay.title'] }))
  const notes = screen.getByRole('list', { name: t('areas.callouts', { title: en['areas.gameplay.title'] }) })
  expect(within(notes).getAllByRole('listitem').map(item => item.textContent)).toEqual([
    `${en['areas.gameplay.quests']}with Title godot-state-charts`, `${en['areas.gameplay.people']}with Title beehave`,
    `${en['areas.gameplay.items']}with Title gloot`, `${en['areas.gameplay.conversations']}with Title dialogue-manager`,
  ])
})

it('moves a compare frame\'s divider with its range, and labels both pictures', () => {
  showcase()
  const range = screen.getByRole('slider', { name: t('areas.divider', { title: en['areas.environments.title'] }) })
  const frame = range.parentElement!
  expect(frame.style.getPropertyValue('--area-position')).toBe('50%')
  expect(frame.hasAttribute('data-window-drag-exclude')).toBe(true)
  fireEvent.change(range, { target: { value: '30' } })
  expect(frame.style.getPropertyValue('--area-position')).toBe('30%')
  expect(screen.getByAltText(t('areas.pictureWith', { description: en['areas.environments.with'] }))).toBeTruthy()
  expect(screen.getByAltText(t('areas.pictureWithout', { description: en['areas.environments.without'] }))).toBeTruthy()
})

it('plays one version of a sound at a time, loads the other then, and sends a sound back to its start when its tab is left', () => {
  stubPlayback()
  showcase()
  fireEvent.click(screen.getByRole('tab', { name: en['areas.audio.title'] }))
  const sounds = within(screen.getByRole('tablist', { name: en['areas.listenTabs'] })).getAllByRole('tab')
  expect(sounds.map(tab => tab.textContent)).toEqual(['Voice', 'Sound effects', 'Music', 'Whole scene'])
  const voice = screen.getByRole('tabpanel', { name: 'Voice' })
  const withVoice = within(voice).getByRole('button', { name: 'Play Voice, made with WASD Engine' })
  const withoutVoice = within(voice).getByRole('button', { name: 'Play Voice, made without WASD Engine' })
  const clips = voice.querySelectorAll('audio')
  expect(Array.from(clips, clip => clip.preload)).toEqual(['none', 'none'])
  fireEvent.click(withVoice)
  expect(withVoice.getAttribute('aria-pressed')).toBe('true')
  expect(played).toHaveLength(1)
  expect(Array.from(clips, clip => clip.preload)).toEqual(['auto', 'auto'])
  expect(voice.hasAttribute('data-started')).toBe(true)
  fireEvent.click(withoutVoice)
  expect(withoutVoice.getAttribute('aria-pressed')).toBe('true')
  expect(withVoice.getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(withoutVoice)
  expect(withoutVoice.getAttribute('aria-pressed')).toBe('false')
  fireEvent.keyDown(sounds[0]!, { key: 'ArrowRight' })
  expect(document.activeElement).toBe(sounds[1])
  expect(voice.hidden).toBe(true)
  expect(voice.hasAttribute('data-started')).toBe(false)
})

it('folds a list longer than two rows until its button opens it', async () => {
  // jsdom lays nothing out: three chips to a row.
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    const siblings = this.parentElement === null ? [] : Array.from(this.parentElement.children)
    return Math.floor(siblings.indexOf(this) / 3) * 40
  })
  showcase()
  await act(async () => {})
  const environments = AREAS[0]
  expect(environments.addons.length).toBeGreaterThan(7)
  const more = screen.getByRole('button', { name: t('areas.showAll', { count: environments.addons.length }) })
  expect(more.getAttribute('aria-expanded')).toBe('false')
  const chips = (): HTMLElement[] => Array.from(document.getElementById(more.getAttribute('aria-controls')!)!.children) as HTMLElement[]
  expect(chips().map(chip => chip.hidden)).toEqual(environments.addons.map((_id, index) => index >= 6))
  fireEvent.click(more)
  expect(more.getAttribute('aria-expanded')).toBe('true')
  expect(more.textContent).toBe(en['areas.showFewer'])
  expect(chips().every(chip => !chip.hidden)).toBe(true)
})

it('reads the catalog when the first page subscribes, keeps it, and reads it again after a failure', async () => {
  const read = vi.fn<() => Promise<GameAddonsCatalogView | undefined>>()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(catalogView())
  const catalog = createAreaCatalog(read)
  expect(catalog.getSnapshot()).toEqual({ status: 'loading' })
  expect(read).not.toHaveBeenCalled()
  const listener = vi.fn()
  const stop = catalog.subscribe(listener)
  expect(read).toHaveBeenCalledOnce()
  await vi.waitFor(() => { expect(catalog.getSnapshot()).toEqual({ status: 'failed' }) })
  expect(listener).toHaveBeenCalledOnce()
  stop()
  const again = catalog.subscribe(() => {})
  expect(read).toHaveBeenCalledTimes(2)
  expect(catalog.getSnapshot()).toEqual({ status: 'loading' })
  await vi.waitFor(() => { expect(catalog.getSnapshot()).toEqual({ status: 'ready', view: catalogView() }) })
  again()
  catalog.subscribe(() => {})
  expect(read).toHaveBeenCalledTimes(2)
})
