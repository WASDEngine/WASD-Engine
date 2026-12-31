// @vitest-environment jsdom
/**
 * WASD Engine's look of the notice cards (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): a drawing
 * beside the title, which on the card about an open payment is a payment card with a warning, and a text whose
 * paragraphs a blank line parts, both from a fork-owned style sheet in place of upstream's. The card stands above the
 * account row with a height of its own wherever the window has room for it and for the rows of the sidebar's foot.
 */
import { readFileSync } from 'node:fs'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AccountNotification } from '@deepseek-ai/dsh-deepseek-account/types'
import { AccountNoticeStack } from '../src/client/AccountNotifications.tsx'
import { notification } from './notification-fixture.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

/** The source of a file by its path from this one. */
const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
/** An SVG's source without quotes and white space, which an inlined copy writes in its own way. */
const plain = (svg: string): string => svg.replaceAll(/["'\s]/gu, '')
/** The source of the drawing that `image` shows, as {@link plain} writes it. */
const drawn = (image: HTMLImageElement | null): string =>
  plain(decodeURIComponent(image?.getAttribute('src')?.replace('data:image/svg+xml,', '') ?? ''))

const PAY = { label: 'Go to payment', style: 'primary', target: { type: 'app_route', name: 'plans' } } as const
const SETTINGS = { label: 'Open account settings', style: 'primary', target: { type: 'app_route', name: 'account' } } as const
const LATER = { label: 'Later', style: 'secondary', target: { type: 'dismiss' } } as const

/** The cards of `notices`, the one in front first. */
function cards(...notices: readonly AccountNotification[]): HTMLElement[] {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const { container } = render(<AccountNoticeStack notices={notices} closeLabel="Close" onShown={vi.fn()} onCtaClicked={vi.fn()}
    onDismiss={vi.fn()} onOpenAccount={vi.fn()} />)
  return [...container.querySelectorAll('aside')]
}

it('draws a payment card on the card about an open payment and a bell on any other', () => {
  const kinds = cards(
    notification('payment', { actions: [PAY] }), notification('news', { actions: [LATER, SETTINGS] }), notification('words'),
  ).map((card) => {
    const image = card.querySelector('img')
    // The drawing says nothing that the words do not.
    expect(image?.getAttribute('alt')).toBe('')
    return [card.dataset.wasdengineNotice, drawn(image)]
  })
  const [payment, bell] = ['payment', 'bell'].map(name => plain(read(`../src/client/assets/wasdengine-notice-${name}.svg`)))
  expect(kinds).toEqual([['payment', payment], ['news', bell], ['news', bell]])
})

describe('the text', () => {
  const paragraphs = (body: string): (string | null)[] =>
    [...cards(notification('notice', { body }))[0]!.querySelectorAll('p')].map(paragraph => paragraph.textContent)

  it('has a paragraph for each part between blank lines, with the line breaks inside one', () => {
    expect(paragraphs('Your bank declined $40.\n\nPay by January 12\nto keep Max.')).toEqual([
      'Your bank declined $40.', 'Pay by January 12\nto keep Max.',
    ])
    expect(paragraphs('One line.')).toEqual(['One line.'])
    expect(paragraphs('\n\nFirst.\n\n\n\nLast.\n\n')).toEqual(['First.', 'Last.'])
  })

  it('takes no room on a notice that is only its title', () => {
    const [card] = cards(notification('notice', { title: 'Maintenance on Sunday', body: '' }))
    expect(card!.querySelector('[role=status]')?.childElementCount).toBe(1)
    expect(card!.querySelector('[role=status]')?.textContent).toBe('Maintenance on Sunday')
  })

  it('shows markup as text', () => {
    const [card] = cards(notification('notice', { title: '<b>Hi</b>', body: '<img src=x>' }))
    expect(card!.querySelector('b')).toBeNull()
    expect(card!.querySelectorAll('img')).toHaveLength(1)
    expect(card!.querySelector('p')?.textContent).toBe('<img src=x>')
  })
})

describe('the style sheet', () => {
  const sheet = read('../src/client/wasdengine-notice-card.module.css')

  it('has every class that the card names', () => {
    // Upstream's sheet stays in the package unused, so a class that upstream gives the card needs its rules here too.
    const named = ['AccountNotifications.tsx', 'wasdengine-notice-card.tsx']
      .flatMap(file => [...read(`../src/client/${file}`).matchAll(/\bcss\.(\w+)/gu)].map(match => match[1]!))
    expect(new Set(named)).toEqual(new Set(['stack', 'card', 'copy', 'title', 'icon', 'text', 'actions', 'action', 'close']))
    for (const name of new Set(named)) expect(sheet).toMatch(new RegExp(`^\\.${name}[^{}]*\\{`, 'mu'))
    expect(read('../src/client/AccountNotifications.tsx')).not.toContain('./AccountNotifications.module.css')
  })

  it('leaves the sidebar\'s rows whole in every window where the card has a height of its own', () => {
    const shell = read('../../ui-settings-general/src/client/SettingsRoot.module.css')
    const [, from] = /@media \(min-height: (\d+)px\) \{\s*\.noticeRow \{\s*height: auto;\s*\}\s*\.notice \{\s*position: relative;\s*\}/u
      .exec(shell)?.map(Number) ?? []
    const [, least, rest] = /\.text \{[^}]*max-height: clamp\((\d+)px, 100dvh - (\d+)px, 40vh\);/u.exec(sheet)?.map(Number) ?? []
    // Above the card: the brand and the switch, 108px in a browser, 128px on Windows, and 142px on macOS, the sidebar's
    // least room for the lists, and the rows of the AI usage, 44px, and of the connected agent, 42px with the gap.
    const [, lists] = /min-height: clamp\(\d+px, 100dvh - \d+px, (\d+)px\);/u
      .exec(read('../../ui-sidebar/src/client/SidebarRoot.module.css'))?.map(Number) ?? []
    // The card without its text, with a title of three lines and one button: 124px. Under it, the account row's 58px.
    const [, gap] = /\.stack:not\(:empty\) \{\s*margin-top: (\d+)px;/u.exec(sheet)?.map(Number) ?? []
    expect(rest).toBe(142 + lists! + 44 + 42 + gap! + 124 + 58)
    // In lower windows, where that much text would push the rows out, the card floats above them as upstream's does.
    expect(from).toBe(rest! + least!)
    expect(shell).toMatch(/^\.noticeRow \{\s*position: relative;\s*height: 0;\s*\}/mu)
  })
})
