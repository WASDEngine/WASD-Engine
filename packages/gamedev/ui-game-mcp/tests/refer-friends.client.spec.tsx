// @vitest-environment jsdom
/**
 * The refer friends banner over the games: the account's referral link with the button that copies it, how it earns free
 * credits in three steps, and the user's camp, whose five places fill with the friends who joined, then with those on
 * the way; the line under it counts them, in every language. The banner shows numbers only: it names no friend and no
 * amount of credits. Its drawings come to rest.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { AccountReferral } from '@deepseek-ai/dsh-client-ui-settings-account/client'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { campCaption, campPlaces, ReferFriends } from '../src/client/ReferFriends.tsx'

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
  Reflect.deleteProperty(navigator, 'clipboard')
  vi.useRealTimers()
})

const t = makeTranslate(en)
const LANGUAGES = { en, zh, ja, es, fr, de, ru, pt }

/** The referral link of an account, with how many friends joined and are on the way; an older service counts only the first. */
function referral(joined: number, onTheWay?: number): AccountReferral {
  return { url: 'https://wasdengine.com/?ref=ab12cd34', joined, ...(onTheWay === undefined ? {} : { onTheWay }) }
}

describe('the camp', () => {
  it.each([
    [0, 0, 'free free free free free'],
    [2, 3, 'joined joined coming coming coming'],
    [1, undefined, 'joined free free free free'],
    [0, 1, 'coming free free free free'],
    [4, 3, 'joined joined joined joined coming'],
    [14, 3, 'joined joined joined joined joined'],
  ])('places %s friends who joined and %s on the way', (joined, onTheWay, places) => {
    expect(campPlaces(referral(joined, onTheWay)).join(' ')).toBe(places)
  })

  it.each([
    [0, 0, 'There’s room by the fire for your friends'],
    [0, undefined, 'There’s room by the fire for your friends'],
    [1, 0, '1 friend joined'],
    [2, undefined, '2 friends joined'],
    [0, 1, '1 friend on the way'],
    [0, 3, '3 friends on the way'],
    [1, 1, '1 friend joined, 1 on the way'],
    [1200, 3, '1,200 friends joined, 3 on the way'],
  ])('counts %s friends who joined and %s on the way', (joined, onTheWay, caption) => {
    document.documentElement.lang = 'en'
    expect(campCaption(referral(joined, onTheWay), t)).toBe(caption)
  })

  it.each(Object.entries(LANGUAGES))('counts them in %s', (lang, copy) => {
    document.documentElement.lang = lang
    const caption = (joined: number, onTheWay: number) => campCaption(referral(joined, onTheWay), makeTranslate(copy))
    const captions = [caption(0, 0), caption(1, 0), caption(7, 0), caption(0, 1), caption(0, 8), caption(1, 8), caption(7, 8)]
    expect(captions.map(line => line.match(/\d+/gu) ?? [])).toEqual([[], ['1'], ['7'], ['1'], ['8'], ['1', '8'], ['7', '8']])
    expect(captions.join('')).not.toMatch(/[{}]/u)
    expect(new Set(captions).size).toBe(captions.length)
  })
})

describe('the banner', () => {
  it('shows the link, the three steps, and the camp with its friends', () => {
    render(<ReferFriends referral={referral(2, 1)} t={t} />)
    const banner = screen.getByRole('region', { name: 'Refer friends, earn free credits' })
    expect(within(banner).getByRole('heading', { level: 2 }).textContent).toBe('Refer friends, earn free credits')
    expect(within(banner).getByText('https://wasdengine.com/?ref=ab12cd34').tagName).toBe('CODE')
    expect(within(banner).getAllByRole('listitem').map(step => step.textContent)).toEqual([
      'Share your link with friends who’d love to make games.',
      'They sign in to the WASD Engine app. Each computer counts once.',
      'You earn free credits within about a week. They never expire.',
    ])
    // The picture is for the eye: the line under it says how many friends its figures show.
    expect(within(banner).queryAllByRole('img')).toEqual([])
    expect(within(banner).getByText('2 friends joined, 1 on the way')).toBeTruthy()
    const figures = [...banner.querySelectorAll('img[data-stands]')]
    expect(figures.map(figure => figure.getAttribute('data-stands')).sort()).toEqual(['coming', 'free', 'free', 'joined', 'joined'])
    // Each friend has a figure of its own, and the free places share one.
    expect(new Set(figures.map(figure => figure.getAttribute('src'))).size).toBe(4)
    // The figures in front, lower in the picture, come later and so cover the ones behind.
    const heights = figures.map(figure => Number.parseFloat((figure as HTMLElement).style.top))
    expect(heights).toEqual(heights.toSorted((a, b) => a - b))
  })

  it('has no drawing that moves for ever, which would keep the processor busy while the games stay open', () => {
    const folder = resolve(import.meta.dirname, '../src/client/assets/refer')
    const drawings = readdirSync(folder).map(name => readFileSync(resolve(folder, name), 'utf8'))
    expect(drawings.filter(drawing => drawing.includes('animation:'))).toHaveLength(1)
    expect(drawings.join('')).not.toMatch(/infinite|indefinite/u)
  })

  it('names no amount of credits in any language', () => {
    for (const copy of Object.values(LANGUAGES)) {
      const { container, unmount } = render(<ReferFriends referral={referral(0, 0)} t={makeTranslate(copy)} />)
      expect(container.textContent).not.toMatch(/[$€£¥%]/u)
      unmount()
    }
  })

  it('copies the link and says so for a moment', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    render(<ReferFriends referral={referral(2, 3)} t={t} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy link' })) })
    expect(writeText).toHaveBeenCalledExactlyOnceWith('https://wasdengine.com/?ref=ab12cd34')
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy()
  })
})
