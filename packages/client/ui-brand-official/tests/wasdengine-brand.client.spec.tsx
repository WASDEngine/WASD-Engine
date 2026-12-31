// @vitest-environment jsdom
/**
 * WASDEngine fork guard for the in-app brand mark: the occupants the plugin registers, the keycap
 * paths and colors the mark shares with the Web favicons, and the paths it shares with the Desktop
 * icon sources, which shade them on a dark tile.
 * `wasdengine/FORK.md` (repository root) runs this spec after every upstream merge.
 */
import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import { cleanup, render } from '@testing-library/react'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { afterEach, describe, expect, it } from 'vitest'
import { WASDENGINE_KEYCAP, WASDENGINE_KEYS, WasdengineMark, applyWasdengineBrand } from '../src/client/wasdengine-brand.tsx'

afterEach(cleanup)

const MARK_SLOTS = ['sidebar.brand.mark', 'conversation.hero.brand.mark'] as const

const DESKTOP_SOURCES = ['icon-macos.svg', 'icon-windows.svg'] as const

/**
 * The icon sources' gradient for each face of a keycap, named after the key: `w-` or, for A, S, and D, `plain-`.
 * The other parts are white lines.
 */
const ICON_FACES: Partial<Record<(typeof WASDENGINE_KEYCAP)[number]['part'], string>> = {
  body: 'left', leftSide: 'left', rightSide: 'right', front: 'front', top: 'top',
}

/** The drop shadow a keycap carries on a light ground; the mark omits it. */
const SHADOW = { fill: '#2B3A55', opacity: '0.16' } as const

/** One keycap group: its placement, its drawn paths with their fills, and how many shadow paths it carries. */
interface KeyGroup {
  transform: string | null
  paths: (string | null)[][]
  shadows: number
}

/** The WCAG contrast ratio of a `#RRGGBB` color with white. */
function contrastWithWhite(color: string): number {
  const luminance = [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
    const level = Number.parseInt(color.slice(1 + 2 * index, 3 + 2 * index), 16) / 255
    return sum + weight * (level <= 0.04045 ? level / 12.92 : ((level + 0.055) / 1.055) ** 2.4)
  }, 0)
  return 1.05 / (luminance + 0.05)
}

function svgDocument(path: string): Document {
  return new DOMParser().parseFromString(readFileSync(new URL(path, import.meta.url), 'utf8'), 'image/svg+xml')
}

function keyGroups(groups: Iterable<Element>): KeyGroup[] {
  return [...groups].map((group) => {
    const paths = [...group.children].filter(child => child.tagName === 'path')
    const shadow = (path: Element): boolean => path.getAttribute('fill-opacity') !== null
    for (const path of paths.filter(shadow)) {
      expect([path.getAttribute('fill'), path.getAttribute('fill-opacity')]).toEqual([SHADOW.fill, SHADOW.opacity])
    }
    return {
      transform: group.getAttribute('transform'),
      paths: paths.filter(path => !shadow(path)).map(path => [path.getAttribute('d'), path.getAttribute('fill')]),
      shadows: paths.filter(shadow).length,
    }
  })
}

function markGroups(container: ParentNode): KeyGroup[] {
  return keyGroups(container.querySelectorAll('svg > g'))
}

describe('WASDEngine brand mark', () => {
  it('renders the four keycaps in their brand colors at the requested width', () => {
    const sidebar = render(<WasdengineMark size={24} />)
    const mark = sidebar.container.querySelector('svg')
    expect(mark?.getAttribute('width')).toBe('24')
    expect(Number(mark?.getAttribute('height'))).toBeCloseTo(24 * 501.75 / 762.75)
    expect(mark?.getAttribute('viewBox')).toBe('176.125 284.125 762.75 501.75')
    expect(mark?.getAttribute('aria-hidden')).toBe('true')
    expect(mark?.getAttribute('class')).toBeNull()
    const groups = markGroups(sidebar.container)
    expect(groups.map(group => group.transform)).toEqual(WASDENGINE_KEYS.map(({ x, y }) => `translate(${String(x)} ${String(y)})`))
    for (const group of groups) {
      expect(group.paths.map(([d]) => d)).toEqual(WASDENGINE_KEYCAP.map(({ d }) => d))
      expect(group.shadows).toBe(0)
    }
    // The raised W key is purple; A, S, and D are white keys; every outline is ink.
    expect(groups.map(group => group.paths.find((_, index) => WASDENGINE_KEYCAP[index]?.part === 'top')?.[1]))
      .toEqual(['#A585FF', '#FFFFFF', '#FFFFFF', '#FFFFFF'])
    expect(new Set(groups.map(group => group.paths.at(-1)?.[1]))).toEqual(new Set(['#17181D']))

    const hero = render(<WasdengineMark size={34} />)
    expect(hero.container.querySelector('svg')?.getAttribute('width')).toBe('34')
  })

  it.each(DESKTOP_SOURCES)('shares its keycap paths with the Desktop icon source %s, which outlines them in white on a dark tile', (file) => {
    const icon = svgDocument(`../../../../apps/desktop/wasdengine/${file}`)
    expect(keyGroups(icon.querySelectorAll('[id="tray-glyph"] > g[transform]'))).toEqual(WASDENGINE_KEYS.map(({ x, y, tone }) => {
      const key = tone === 'highlight' ? 'w' : 'plain'
      return {
        transform: `translate(${String(x)} ${String(y)})`,
        paths: WASDENGINE_KEYCAP.map(({ part, d }) => {
          const face = ICON_FACES[part]
          return [d, face === undefined ? '#FFFFFF' : `url(#${key}-${face})`]
        }),
        shadows: 0,
      }
    }))
    // A name that no element carries paints nothing, so a renamed gradient would leave its faces out of the icon.
    for (const [, id] of icon.documentElement.outerHTML.matchAll(/(?:url\(|href=")#([\w-]+)/gu)) {
      expect(icon.querySelector(`[id="${id}"]`), id).not.toBeNull()
    }
    expect(icon.querySelector('rect')?.getAttribute('fill')).toBe('url(#tile)')
    // A white line shows only beside something dark: the tile, the sides and front of each key, and the edge around its top.
    const edges = [...icon.querySelectorAll('[id="tray-glyph"] use[stroke]:not([filter])')].map(edge => edge.getAttribute('stroke'))
    expect(edges).toHaveLength(WASDENGINE_KEYS.length)
    const beside = ['tile', 'w-left', 'w-right', 'w-front', 'plain-left', 'plain-right', 'plain-front'].flatMap((gradient) => {
      const stops = [...icon.querySelectorAll(`[id="${gradient}"] > stop`)]
      expect(stops, gradient).not.toHaveLength(0)
      return stops.map(stop => stop.getAttribute('stop-color'))
    })
    for (const color of [...edges, ...beside]) expect(contrastWithWhite(color ?? ''), color ?? 'no color').toBeGreaterThan(4.5)
  })

  it('ships the same keycaps as the Web favicons, with the shadow only on the light one', () => {
    const view = render(<WasdengineMark size={24} />)
    const mark = markGroups(view.container).map(({ transform, paths }) => ({ transform, paths }))
    for (const [file, shadows] of [['favicon.svg', 1], ['favicon-dark.svg', 0]] as const) {
      const favicon = keyGroups(svgDocument(`../../../../apps/web/public/${file}`).querySelectorAll('svg > g'))
      expect(favicon.map(({ transform, paths }) => ({ transform, paths })), file).toEqual(mark)
      expect(favicon.map(group => group.shadows), file).toEqual([shadows, shadows, shadows, shadows])
    }
  })

  it('fills both brand-mark slots with the mark and withdraws them on dispose', async () => {
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    const slots = ctx.get('slots') as SlotRegistry
    slots.register({
      name: 'root',
      children: Object.fromEntries(MARK_SLOTS.map(name => [name, { kind: 'single', scope: 'root' }])),
    } as never, () => null)
    const fiber = ctx.plugin({ inject: ['slots'], apply: applyWasdengineBrand })
    await fiber.await()
    for (const name of MARK_SLOTS) expect(slots.entries(name).map(entry => entry.component)).toEqual([WasdengineMark])
    await fiber.dispose()
    for (const name of MARK_SLOTS) expect(slots.entries(name)).toHaveLength(0)
  })
})
