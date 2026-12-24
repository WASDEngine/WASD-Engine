/** The words of the set-up's progress, and that every language has all of them with their values. */
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { describe, expect, it } from 'vitest'
import { de, en, es, fr, ja, pt, ru, zh, type ToolSetupUiKey } from '../src/client/locales.ts'
import type { SetupPhase, SetupSnapshot } from '../src/client/progress.ts'
import { itemText, leftText, setupText, summaryText, waitText } from '../src/client/texts.ts'
import type { ToolSetupId, ToolSetupItem, ToolSetupState } from '../src/types.ts'

const t = makeTranslate(en)

const item = (id: ToolSetupId, state: ToolSetupState, receivedBytes = 0, totalBytes?: number): ToolSetupItem =>
  ({ id, state, receivedBytes, ...totalBytes === undefined ? {} : { totalBytes }, calls: [{ prefix: `${id}_` }] })

const setup = (phase: SetupPhase, items: readonly ToolSetupItem[] = [], percent?: number): SetupSnapshot =>
  ({ phase, items, percent, secondsLeft: undefined })

describe('what the set-up does', () => {
  it.each<[string, SetupSnapshot]>([
    ['Setting up your tools', setup('running', [], 42)],
    ['Your tools are ready', setup('ready')],
    ['Your tools are ready', setup('idle')],
    ['MakeHuman could not be installed', setup('failed', [item('blender', 'ready'), item('makehuman', 'failed')])],
    ['The animations could not be installed', setup('failed', [item('animations', 'failed')])],
    ['2 tools could not be installed', setup('failed', [item('blender', 'failed'), item('makehuman', 'failed')])],
  ])('reads "%s"', (text, snapshot) => {
    expect(setupText(snapshot, t)).toBe(text)
  })

  it('names its percentage where the words stand alone', () => {
    expect(summaryText(setup('running', [], 42), t)).toBe('Setting up your tools: 42%')
    expect(summaryText(setup('running'), t)).toBe('Setting up your tools')
  })
})

describe('how far one tool is', () => {
  it.each<[string, Exclude<ToolSetupState, 'failed'>, number, number | undefined]>([
    ['Next', 'waiting', 0, undefined],
    ['Next, 24 MB', 'waiting', 0, 24_400_000],
    ['Next, 6 GB', 'waiting', 0, 5_600_000_000],
    ['Downloading', 'downloading', 5, undefined],
    ['64 of 309 MB', 'downloading', 64_900_000, 309_000_000],
    ['1 of 4 GB', 'downloading', 1_900_000_000, 4_100_000_000],
    ['Installing', 'installing', 24, 24],
    ['Ready', 'ready', 24, 24],
  ])('reads "%s"', (text, state, received, total) => {
    expect(itemText(state, item('blender', state, received, total), t)).toBe(text)
  })
})

describe('how long the downloads still take', () => {
  it.each<[string, number | undefined]>([
    ['Working out the time left…', undefined],
    ['Less than a minute left', 0],
    ['Less than a minute left', 59],
    ['About 1 minute left', 60],
    ['About 2 minutes left', 100],
    ['About 59 minutes left', 59 * 60],
    ['About 1 hour left', 59.6 * 60],
    ['About 3 hours left', 170 * 60],
  ])('reads "%s"', (text, seconds) => {
    expect(leftText(seconds, t)).toBe(text)
  })
})

describe('what a call waits for', () => {
  it.each<[string, ToolSetupItem]>([
    ['Waiting for Blender to download', item('blender', 'downloading')],
    ['Waiting for MakeHuman to download', item('makehuman', 'waiting')],
    ['Waiting for Blender to install', item('blender', 'installing')],
    ['Waiting for the animations to download', item('animations', 'downloading')],
    ['Waiting for the animations to install', item('animations', 'installing')],
  ])('reads "%s"', (text, awaited) => {
    expect(waitText(awaited, t)).toBe(text)
  })
})

describe('the dictionaries', () => {
  const values = (text: string): string[] => [...text.matchAll(/\{\w+\}/g)].map(([name]) => name).sort()

  it.each(Object.entries({ zh, ja, es, fr, de, ru, pt }))('%s has every key with the values of the English one', (_language, dictionary: Record<ToolSetupUiKey, string>) => {
    expect(Object.keys(dictionary)).toEqual(Object.keys(en))
    for (const [key, text] of Object.entries(en) as [ToolSetupUiKey, string][]) {
      expect(values(dictionary[key]), key).toEqual(values(text))
      expect(dictionary[key].trim(), key).toBe(dictionary[key])
      expect(dictionary[key], key).not.toBe('')
    }
  })
})
