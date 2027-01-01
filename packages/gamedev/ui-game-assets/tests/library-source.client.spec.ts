/**
 * One Session's Asset Library outside React: a search asks with the typed words and then once more with words that the
 * site adds, typing rests before it searches, filters search again with the words that are known, more results follow
 * without repeats, links that grew old are asked for again, and an asset opens, is added to the project, and is reported.
 */
import type { LibraryQuery, LibraryResults } from '@deepseek-ai/dsh-asset-library/types'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  LibrarySource, LINKS_MS, PAGE_SIZE, TYPING_MS, UNFILTERED, type LibraryAnswer, type LibraryCalls,
} from '../src/client/library/source.ts'
import { asset, pageOf, pending, results, scriptedCalls } from './library-fixtures.client.ts'

beforeEach(() => { vi.useFakeTimers({ now: 1_000_000 }) })
afterEach(() => { vi.useRealTimers() })

function library(calls: LibraryCalls) {
  const warn = vi.fn()
  const source = new LibrarySource(calls, () => Date.now(), warn)
  onTestFinished(() => { source.close() })
  return {
    source, warn,
    state: () => source.state.getSnapshot(),
    titles: () => source.state.getSnapshot().found?.assets.map(found => found.title),
  }
}

/** Every answer that is ready arrives. */
const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0) }

/** The queries that were asked, without what every one of them has. */
const asked = (calls: ReturnType<typeof scriptedCalls>): Partial<LibraryQuery>[] => calls.search.mock.calls.map(([query]) => query)

describe('the search', () => {
  it('starts without words as the tab first shows, and not again while its links work', async () => {
    const calls = scriptedCalls(() => results([asset('barrel')]))
    const { source, state, titles } = library(calls)
    expect(state().found).toBeUndefined()
    source.show()
    expect(state().found).toMatchObject({ status: 'searching', assets: [] })
    await settle()
    expect(titles()).toEqual(['barrel'])
    expect(state().found).toMatchObject({ status: 'ready', widening: false, hasMore: false })
    expect(asked(calls)).toEqual([{ text: '', kinds: [], shelf: 'good', limit: PAGE_SIZE, offset: 0 }])
    source.show()
    vi.setSystemTime(Date.now() + LINKS_MS + 1)
    expect(calls.search).toHaveBeenCalledTimes(1)
    source.show()
    await settle()
    expect(calls.search).toHaveBeenCalledTimes(2)
  })

  it('shows the typed words’ results at once, and the ones of the added words after them', async () => {
    const wider = pending<LibraryAnswer<LibraryResults>>()
    const calls = scriptedCalls(query => query.addWords === true
      ? wider.promise
      : results([asset('telephone')], { searchId: 's1' }))
    const { source, state, titles } = library(calls)
    source.setText('  call for   rescue ')
    await vi.advanceTimersByTimeAsync(TYPING_MS - 1)
    expect(calls.search).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(titles()).toEqual(['telephone'])
    expect(state().found).toMatchObject({ status: 'ready', widening: true })
    wider.resolve(results([asset('radio tower'), asset('telephone')], { words: ['radio', 'signal'] }))
    await settle()
    expect(titles()).toEqual(['radio tower', 'telephone'])
    expect(state().found).toMatchObject({ widening: false })
    expect(asked(calls)).toEqual([
      { text: 'call for rescue', kinds: [], shelf: 'good', limit: PAGE_SIZE, offset: 0 },
      { text: 'call for rescue', kinds: [], shelf: 'good', limit: PAGE_SIZE, offset: 0, addWords: true, searchId: 's1' },
    ])
  })

  it('keeps the typed words’ results when the added words fail', async () => {
    const calls = scriptedCalls(query => query.addWords === true
      ? { ok: false, problem: 'unreachable' }
      : results([asset('barrel')], { searchId: 's1' }))
    const { source, state, titles } = library(calls)
    source.setText('barrel')
    source.submit()
    await settle()
    expect(titles()).toEqual(['barrel'])
    expect(state().found).toMatchObject({ status: 'ready', widening: false })
  })

  it('waits while an input method composes, and searches at once on submit, once for the same words', async () => {
    const calls = scriptedCalls(() => results([]))
    const { source } = library(calls)
    source.setText('ta', true)
    await vi.advanceTimersByTimeAsync(TYPING_MS * 2)
    expect(calls.search).not.toHaveBeenCalled()
    source.setText('樽')
    source.submit()
    source.submit()
    await vi.advanceTimersByTimeAsync(TYPING_MS * 2)
    expect(asked(calls).map(query => query.text)).toEqual(['樽'])
  })

  it('searches again with a filter and the words that are known, and shows what a new search replaces until it answers', async () => {
    const calls = scriptedCalls(query => query.addWords === true
      ? results([asset('barrel')], { words: ['cask'] })
      : results([asset('barrel')], { searchId: 's1' }))
    const { source, state, titles } = library(calls)
    source.setText('barrel')
    source.submit()
    await settle()
    const choices = { category: 'icon', style: 'flat', theme: 'fantasy', color: 'yellow', level: 'high' } as const
    source.setFilter({ kind: 'image', ...choices, faulty: true })
    expect(state().found).toMatchObject({ status: 'searching' })
    expect(titles()).toEqual(['barrel'])
    await settle()
    expect(asked(calls).at(-1)).toEqual({
      text: 'barrel', kinds: ['image'], ...choices, shelf: 'rough', limit: PAGE_SIZE, words: ['cask'], offset: 0,
    })
    expect(calls.search).toHaveBeenCalledTimes(3)
    expect(state().found).toMatchObject({ status: 'ready', widening: false })
  })

  it('drops the answer of a search that another one replaced', async () => {
    const slow = pending<LibraryAnswer<LibraryResults>>()
    const calls = scriptedCalls(query => query.text === 'slow' ? slow.promise : results([asset('quick')]))
    const { source, titles, warn } = library(calls)
    source.setText('slow')
    source.submit()
    source.setText('')
    source.submit()
    await settle()
    slow.resolve(results([asset('slow')]))
    await settle()
    expect(titles()).toEqual(['quick'])
    expect(calls.search.mock.calls[0]?.[1].aborted).toBe(true)
    expect(warn).not.toHaveBeenCalled()
  })

  it('says why it failed, tries again, and tries by itself as the tab shows again', async () => {
    let answer: LibraryAnswer<LibraryResults> = { ok: false, problem: 'signedOut' }
    const calls = scriptedCalls(() => answer)
    const { source, state, titles } = library(calls)
    source.show()
    await settle()
    expect(state().found).toMatchObject({ status: 'failed', problem: 'signedOut', assets: [] })
    source.retry()
    await settle()
    expect(calls.search).toHaveBeenCalledTimes(2)
    answer = results([asset('barrel')])
    source.show()
    await settle()
    expect(titles()).toEqual(['barrel'])
  })

  it('counts a call that throws as a library out of reach, and logs it', async () => {
    const calls = scriptedCalls(() => { throw new Error('no carrier') })
    const { source, state, warn } = library(calls)
    source.show()
    await settle()
    expect(state().found).toMatchObject({ status: 'failed', problem: 'unreachable' })
    expect(warn).toHaveBeenCalledExactlyOnceWith(new Error('no carrier'))
  })
})

describe('more results', () => {
  const page = (from: number) => Array.from({ length: PAGE_SIZE }, (_, index) => asset(`asset ${String(from + index)}`))

  it('follow with the words of the search, without assets that show already', async () => {
    const calls = scriptedCalls((query) => {
      if (query.offset > 0) return results([asset('asset 23'), ...page(24).slice(0, 5)], { total: 29 })
      return results(page(0), { total: 30, searchId: 's1', ...query.addWords === true ? { words: ['cask'] } : {} })
    })
    const { source, state, titles } = library(calls)
    source.setText('barrel')
    source.submit()
    await settle()
    expect(state().found).toMatchObject({ hasMore: true, more: 'idle' })
    const loading = source.more()
    expect(state().found?.more).toBe('loading')
    void source.more()
    await loading
    expect(titles()).toEqual(Array.from({ length: 29 }, (_, index) => `asset ${String(index)}`))
    expect(state().found).toMatchObject({ hasMore: false, more: 'idle', total: 29 })
    expect(asked(calls).at(-1)).toMatchObject({ words: ['cask'], offset: PAGE_SIZE })
    expect(calls.search).toHaveBeenCalledTimes(3)
    await source.more()
    expect(calls.search).toHaveBeenCalledTimes(3)
  })

  it('can be asked for again after they failed', async () => {
    let fails = true
    const calls = scriptedCalls((query) => {
      if (query.offset === 0) return results(page(0), { total: 25 })
      return fails ? { ok: false, problem: 'unreachable' } : results([asset('last')], { total: 25 })
    })
    const { source, state, titles } = library(calls)
    source.show()
    await settle()
    await source.more()
    expect(state().found).toMatchObject({ status: 'ready', more: 'failed', hasMore: true })
    fails = false
    await source.more()
    expect(titles()?.at(-1)).toBe('last')
  })

  it('end with the search that they belong to', async () => {
    const next = pending<LibraryAnswer<LibraryResults>>()
    const calls = scriptedCalls((query) => {
      if (query.offset > 0) return next.promise
      return results(query.shelf === 'rough' ? [asset('rough')] : page(0), { total: 40 })
    })
    const { source, titles } = library(calls)
    source.show()
    await settle()
    void source.more()
    source.setFilter({ ...UNFILTERED, faulty: true })
    await settle()
    next.resolve(results([asset('late')]))
    await settle()
    expect(titles()).toEqual(['rough'])
  })
})

describe('an opened asset', () => {
  it('shows what the results know until its page arrives, and is asked for again once its links are old', async () => {
    const calls = scriptedCalls(() => results([]))
    const { source, state } = library(calls)
    const barrel = asset('barrel')
    source.open(barrel)
    expect(state().opened).toEqual({ asset: barrel })
    await settle()
    expect(state().opened).toEqual({ asset: pageOf(barrel), page: pageOf(barrel) })
    source.leave()
    expect(state().opened).toBeUndefined()
    source.open(barrel)
    await settle()
    expect(calls.open).toHaveBeenCalledTimes(1)
    source.show()
    await settle()
    expect(calls.open).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + LINKS_MS + 1)
    source.show()
    await settle()
    expect(calls.open).toHaveBeenCalledTimes(2)
  })

  it('says why its page did not arrive, and ignores a page that comes after another asset was opened', async () => {
    const calls = scriptedCalls(() => results([]))
    const { source, state } = library(calls)
    calls.open.mockResolvedValueOnce({ ok: false, problem: 'gone' })
    source.open(asset('barrel'))
    await settle()
    expect(state().opened).toMatchObject({ asset: { id: 'barrel' }, problem: 'gone' })
    // As the tab shows again, as after signing in, it is asked for again, once.
    source.show()
    source.show()
    await settle()
    expect(state().opened).toEqual({ asset: pageOf(asset('barrel')), page: pageOf(asset('barrel')) })
    expect(calls.open).toHaveBeenCalledTimes(2)
    const late = pending<Awaited<ReturnType<LibraryCalls['open']>>>()
    calls.open.mockReturnValueOnce(late.promise)
    source.open(asset('crate'))
    source.open(asset('lamp'))
    await settle()
    late.resolve({ ok: true, value: pageOf(asset('crate')) })
    await settle()
    expect(state().opened?.page?.id).toBe('lamp')
  })

  it('goes into the project with the search that found it, and again after it failed', async () => {
    const calls = scriptedCalls(query => results([asset('barrel')], query.text === '' ? {} : { searchId: 's7' }))
    const { source, state } = library(calls)
    source.show()
    await settle()
    calls.add.mockResolvedValueOnce({ ok: false, problem: 'noProject' })
    const adding = source.add('barrel')
    expect(state().added).toEqual({ barrel: { status: 'adding' } })
    void source.add('barrel')
    await adding
    expect(state().added).toEqual({ barrel: { status: 'failed', problem: 'noProject' } })
    source.setText('barrel')
    source.submit()
    await settle()
    await source.add('barrel')
    expect(state().added).toEqual({ barrel: { status: 'added', path: 'assets/library/barrel.glb', inPlace: false } })
    expect(calls.add.mock.calls.map(([id, searchId]) => [id, searchId])).toEqual([['barrel', null], ['barrel', 's7']])
  })

  it('is reported once at a time', async () => {
    const calls = scriptedCalls(() => results([]))
    const { source, state } = library(calls)
    calls.report.mockResolvedValueOnce({ ok: false, problem: 'unreachable' })
    const sending = source.report('barrel', 'faulty', 'It has a hole.')
    expect(state().reported).toEqual({ barrel: 'sending' })
    void source.report('barrel', 'faulty', 'It has a hole.')
    await sending
    expect(state().reported).toEqual({ barrel: 'failed' })
    calls.report.mockResolvedValueOnce({ ok: false, problem: 'limit' })
    await source.report('barrel', 'faulty', 'It has a hole.')
    expect(state().reported).toEqual({ barrel: 'limit' })
    await source.report('barrel', 'faulty', 'It has a hole.')
    expect(state().reported).toEqual({ barrel: 'sent' })
    expect(calls.report.mock.calls.map(call => call.slice(0, 3))).toEqual(Array.from({ length: 3 }, () => ['barrel', 'faulty', 'It has a hole.']))
  })
})

it('changes nothing after it closed', async () => {
  const answer = pending<LibraryAnswer<LibraryResults>>()
  const calls = scriptedCalls(() => answer.promise)
  const { source, state } = library(calls)
  source.show()
  source.setText('barrel')
  source.close()
  const before = state()
  answer.resolve(results([asset('barrel')]))
  await vi.advanceTimersByTimeAsync(TYPING_MS * 2)
  expect(state()).toBe(before)
  expect(calls.search).toHaveBeenCalledTimes(1)
  expect(calls.search.mock.calls[0]?.[1].aborted).toBe(true)
})
