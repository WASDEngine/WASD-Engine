/** WASD Engine: the Settings navigation shows every label whole, however long it is in a language. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const sheet = readFileSync(new URL('../src/client/SettingsRoot.module.css', import.meta.url), 'utf8')

/** The declarations of the first rule with exactly `selector`, which is the one for the rail. */
const rule = (selector: string): string =>
  [...sheet.matchAll(/^([^{}\n]+) \{([^}]*)\}/gm)].find(([, name]) => name === selector)?.[2] ?? ''

it('wraps a long label and lets its cell grow', () => {
  expect(rule('.navLabel')).toContain('overflow-wrap: anywhere;')
  expect(rule('.navLabel')).not.toMatch(/nowrap|ellipsis|overflow: hidden/)
  expect(rule('.navCell')).toContain('min-height: 40px;')
  expect(rule('.navCell')).not.toMatch(/^\s*height:/m)
})
