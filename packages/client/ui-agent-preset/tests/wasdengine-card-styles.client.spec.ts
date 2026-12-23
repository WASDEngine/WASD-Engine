/** WASD Engine: a mode's card in Settings shows the whole name, however long its tags and labels are in a language. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const sheet = readFileSync(new URL('../src/client/AgentPresetSection.module.css', import.meta.url), 'utf8')

/** The declarations of the last rule with exactly `selector`, which wins over earlier ones. */
const rule = (selector: string): string =>
  [...sheet.matchAll(/^ *([^{}\n]+) \{([^}]*)\}/gm)].filter(([, name]) => name === selector).at(-1)?.[2] ?? ''

it('gives the name the width of the card, and the tags and the id the lines below it', () => {
  expect(rule('.cardHead')).toContain('flex-wrap: wrap;')
  expect(rule('.cardIdentity')).toContain('display: contents;')
  expect(rule('.cardName')).toContain('flex: 0 0 100%;')
})

it('breaks a long name and a long id instead of cutting them', () => {
  for (const selector of ['.cardName', '.cardId']) {
    expect(rule(selector)).toContain('overflow-wrap: anywhere;')
    expect(rule(selector)).not.toMatch(/nowrap|ellipsis|max-width/)
  }
})

it('keeps every help label on one line beside the view button', () => {
  expect(rule('.helpButton')).toContain('white-space: nowrap;')
  expect(rule('.cardHelp')).toContain('flex: 1;')
  expect(rule('.cardHelp')).toContain('flex-wrap: wrap;')
})

it('lets the create button grow with a label of two lines', () => {
  expect(rule('.creatorButton')).toContain('min-height: 44px;')
  expect(rule('.creatorButton')).not.toMatch(/^\s*height:/m)
})
