/**
 * The Your games slides' stylesheet as the client build minifies it: with hover, the prompts and the part's name, pitch,
 * and add-ons take the pointer only when the delay before their fade ends, and the prompts are as tall as their list.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { transform } from 'lightningcss'
import { expect, it } from 'vitest'

const file = fileURLToPath(new URL('../src/client/AreaShowcase.module.css', import.meta.url))

/**
 * The declarations of one rule in the stylesheet's `(hover: hover)` blocks, minified with the client build's options.
 * @param selector - the rule's selector list as minification writes it.
 * @returns each declaration's property and value, in order.
 */
function hoverDeclarations(selector: string): Array<readonly [string, string]> {
  const css = transform({ filename: file, code: readFileSync(file), minify: true, cssModules: { pattern: '[local]' } }).code.toString()
  for (const [, block = ''] of css.matchAll(/@media \(hover:hover\)\{((?:[^{}]*\{[^{}]*\})*)\}/g)) {
    for (const [, selectors = '', body = ''] of block.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (selectors !== selector) continue
      return body.split(';').map((declaration) => {
        const colon = declaration.indexOf(':')
        return [declaration.slice(0, colon), declaration.slice(colon + 1)] as const
      })
    }
  }
  return []
}

it('switches the pointer between the prompts and the rest when the delay before their fade ends', () => {
  const transitions = hoverDeclarations('.prompts,.about').filter(([property]) => property.startsWith('transition'))
  // One shorthand: a `transition-behavior` declaration, which minification moves before it, would be reset by it.
  expect(transitions.map(([property]) => property)).toEqual(['transition'])
  const [opacity, pointer] = transitions[0]![1].split(',').map(item => item.trim().split(/\s+/))
  expect(opacity?.[0]).toBe('opacity')
  expect(pointer).toEqual(['pointer-events', '0s', opacity?.at(-1), 'allow-discrete'])
})

it('makes the prompts as tall as their list, so that a pointer below it leaves them', () => {
  expect(new Map(hoverDeclarations('.prompts')).get('align-self')).toBe('start')
})
