/**
 * WASD Engine: the account card and the out-of-usage tile keep their text and controls apart in a narrow window, the
 * promotion card leaves room for the chats above it in a short one, and a server's long name for its state.
 */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const read = (file: string): string => readFileSync(new URL(`../src/client/${file}`, import.meta.url), 'utf8')
const account = read('AccountSection.module.css')
const tile = read('wasdengine-usage-tile.module.css')
const promotion = read('wasdengine-promotion-card.module.css')
const servers = read('wasdengine-game-servers-row.module.css')

/** The declarations of the last rule of `sheet` with exactly `selector`, which wins over earlier ones. */
const rule = (sheet: string, selector: string): string =>
  [...sheet.matchAll(/^ *([^{}\n]+) \{([^}]*)\}/gm)].filter(([, name]) => name === selector).at(-1)?.[2] ?? ''

it('moves the account link under a name and address that leave it no room, in line with them', () => {
  expect(rule(account, '.card')).toContain('flex-wrap: wrap;')
  const link = rule(account, '.card .accountInfo')
  expect(link).toContain('flex: 0 1 auto;')
  // The text starts past the avatar and the gap after it.
  const avatar = Number(/\bwidth: (\d+)px;/.exec(rule(account, '.avatar'))?.[1])
  const gap = Number(/\bgap: (\d+)px;/.exec(rule(account, '.identity'))?.[1])
  expect(link).toMatch(new RegExp(`margin-left: clamp\\(0px, 100% - \\d+px, ${avatar + gap}px\\);`))
})

it('puts a button of the tile under its text where both do not fit, and fills that line with it on a phone', () => {
  expect(rule(tile, '.card')).toContain('container-type: inline-size;')
  const upTo = (width: number): string => new RegExp(`@container \\(max-width: ${width}px\\) \\{\\n([\\s\\S]*?)^\\}`, 'm').exec(tile)?.[1] ?? ''
  const narrow = upTo(480)
  expect(rule(narrow, '.part')).toContain('flex-wrap: wrap;')
  expect(rule(narrow, '.text')).toContain('flex: 1 1 200px;')
  expect(rule(narrow, '.action')).toContain('margin-left: auto;')
  const phone = rule(upTo(360), '.part .action')
  expect(phone).toContain('flex: 1 1 100%;')
  // A label longer than the line takes a second one instead of leaving the button.
  expect(phone).toContain('height: auto;')
})

it('keeps the buttons of a usage reset and of the offers under it in one column, beside texts that take the rest', () => {
  const wide = tile.slice(0, tile.indexOf('@container'))
  const parts = rule(wide, '.parts')
  expect(parts).toContain('grid-template-columns: minmax(0, 1fr) auto;')
  expect(parts).toContain('min-width: 0;')
  expect(wide).toMatch(/^\.parts > \*,\n\.offers > \* \{\n {2}grid-column: 1 \/ -1;\n\}/mu)
  expect(wide).toMatch(/^\.offers,\n\.part \{\n {2}display: grid;\n {2}grid-template-columns: subgrid;\n\}/mu)
  // The line separates the reset, which costs nothing, from the offers; without a reset there is none.
  expect(rule(wide, '.part + .offers')).toContain('border-top: 0.5px solid var(--dsw-alias-border-l1);')
  expect(rule(wide, '.offers')).not.toContain('border')
})

it('lets the promotion card\'s headline take two lines at most in a short window', () => {
  const short = rule(promotion, ".card[data-short='true'] .title")
  expect(short).toContain('line-clamp: 2;')
  expect(short).toContain('overflow: hidden;')
})

it('cuts a server\'s long name off before the state that follows it in the sidebar row', () => {
  const lead = rule(servers, '.lead')
  expect(lead).toContain('display: inline-block;')
  expect(lead).toContain('max-width: 60%;')
  expect(lead).toContain('text-overflow: ellipsis;')
})
