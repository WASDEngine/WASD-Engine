/**
 * What the Asset Library's tab asks for: the Remote's calls with their failures as the problems that the tab tells apart,
 * an asset's file through the Host's route, and the stream that says whether the account may use the library.
 */
import type {} from '@deepseek-ai/dsh-asset-library/remote'
import type { LibraryCatalog, LibraryView } from '@deepseek-ai/dsh-asset-library/types'
import type { ClientRemote } from '@deepseek-ai/dsh-api-remotes/client'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { libraryCalls, readLibraryFile } from '../src/client/library/calls.ts'
import {
  FOLLOW_RETRY_INITIAL_MS, FOLLOW_RETRY_MAX_MS, followLibrary, type ViewDelivery, type ViewStream,
} from '../src/client/library/follow.ts'
import { asset, CATALOG, pageOf } from './library-fixtures.client.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const SIGNAL = new AbortController().signal

type Remote = ClientRemote['assetLibrary']

/** A Remote whose every call answers with one failure. */
function failing(error: RemoteError): Remote {
  const fails = async () => ({ ok: false as const, error })
  return { follow: () => { throw new Error('not followed here') }, search: fails, open: fails, add: fails, report: fails } as never
}

describe('the library’s calls', () => {
  it('carry the Remote’s answers', async () => {
    const page = pageOf(asset('barrel'))
    const add = vi.fn(async () => ({ ok: true as const, value: { path: 'assets/library/barrel.glb', inPlace: false } }))
    const remote = { ...failing(new RemoteError('asset-library/gone', 'gone', {})), open: async () => ({ ok: true as const, value: page }), add } as never as Remote
    const calls = libraryCalls(remote, () => '/project')
    expect(await calls.open('barrel', SIGNAL)).toMatchObject({ ok: true, value: page })
    expect(await calls.add('barrel', 's1', SIGNAL)).toMatchObject({ ok: true, value: { path: 'assets/library/barrel.glb' } })
    expect(add).toHaveBeenCalledExactlyOnceWith('barrel', '/project', 's1', SIGNAL)
  })

  it.each([
    ['asset-library/signed-out', 'signedOut'],
    ['asset-library/closed', 'closed'],
    ['asset-library/limit', 'limit'],
    ['asset-library/gone', 'gone'],
    ['asset-library/not-saved', 'notSaved'],
    ['asset-library/unreachable', 'unreachable'],
  ] as const)('say of %s that it is %s', async (code, problem) => {
    const calls = libraryCalls(failing(new RemoteError(code, 'no', {})), () => '/project')
    const query = { text: '', kinds: [], shelf: 'good', limit: 24, offset: 0 } as const
    const answers = await Promise.all([
      calls.search(query, SIGNAL), calls.open('barrel', SIGNAL), calls.add('barrel', null, SIGNAL), calls.report('barrel', 'faulty', '', SIGNAL),
    ])
    expect(answers).toEqual(Array.from({ length: 4 }, () => ({ ok: false, problem })))
  })

  it('add nothing while the Session has no folder', async () => {
    const calls = libraryCalls(failing(new RemoteError('asset-library/gone', 'gone', {})), () => undefined)
    expect(await calls.add('barrel', null, SIGNAL)).toEqual({ ok: false, problem: 'noProject' })
  })
})

describe('an asset’s file', () => {
  it('comes through the Host’s route under the page’s address', async () => {
    const fetched = vi.fn<typeof fetch>(async () => new Response(new Uint8Array([1, 2, 3])))
    vi.stubGlobal('fetch', fetched)
    const answer = await readLibraryFile('https://host.test/app/', 'a b&c', SIGNAL)
    expect(answer).toEqual({ ok: true, value: { data: new Uint8Array([1, 2, 3]), version: 'a b&c' } })
    expect(fetched.mock.calls[0]?.[0]).toEqual(new URL('https://host.test/app/api/asset-library.file?asset=a+b%26c'))
  })

  it.each([[401, 'signedOut'], [403, 'closed'], [404, 'gone'], [413, 'tooLarge'], [429, 'limit'], [502, 'unreachable']])('says of a refusal with %i that it is %s', async (status, problem) => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status }))
    expect(await readLibraryFile('https://host.test/', 'barrel', SIGNAL)).toEqual({ ok: false, problem })
  })

  it('does not reject when the request fails or is cancelled', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed') })
    expect(await readLibraryFile('https://host.test/', 'barrel', SIGNAL)).toEqual({ ok: false, problem: 'unreachable' })
    vi.stubGlobal('fetch', async (_url: URL, { signal }: RequestInit) => { signal?.throwIfAborted() })
    expect(await readLibraryFile('https://host.test/', 'barrel', AbortSignal.abort())).toEqual({ ok: false, problem: 'unreachable' })
  })
})

describe('following the library', () => {
  /** Streams that a spec scripts, one for each time that the library is followed. */
  function streams(...scripts: readonly ((ended: Promise<undefined>) => AsyncIterable<LibraryView>)[]) {
    const accepted: LibraryView[] = []
    const disposed: number[] = []
    let opened = 0
    const open = (): ViewStream => {
      const number = opened++
      const gone = Promise.withResolvers<undefined>()
      const script = scripts[Math.min(number, scripts.length - 1)]
      if (script === undefined) throw new Error('no script')
      return {
        async* [Symbol.asyncIterator](): AsyncGenerator<ViewDelivery> {
          for await (const value of script(gone.promise)) yield { value, accept: () => { accepted.push(value) } }
        },
        dispose: async () => {
          disposed.push(number)
          gone.resolve(undefined)
        },
      }
    }
    return { open: vi.fn(open), accepted, disposed }
  }

  const OPEN: LibraryView = { catalog: CATALOG }
  const CLOSED: LibraryView = { catalog: null }

  it('tells of every view, and opens an ended stream again at once', async () => {
    vi.useFakeTimers()
    const { open, accepted } = streams(
      async function* () { yield CLOSED; yield OPEN },
      async function* (ended) { yield CLOSED; await ended },
    )
    const told: (LibraryCatalog | null)[] = []
    const stop = followLibrary(open, (catalog) => { told.push(catalog) })
    onTestFinished(stop)
    await vi.advanceTimersByTimeAsync(0)
    expect(told).toEqual([null, CATALOG, null])
    expect(accepted).toEqual([CLOSED, OPEN, CLOSED])
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('waits longer each time that a stream brings nothing, up to a limit', async () => {
    vi.useFakeTimers()
    const { open } = streams(async function* () { throw new Error('refused') })
    onTestFinished(followLibrary(open, () => {}))
    await vi.advanceTimersByTimeAsync(0)
    for (const [index, wait] of [1, 2, 4, 8, 16].entries()) {
      await vi.advanceTimersByTimeAsync(wait * FOLLOW_RETRY_INITIAL_MS - 1)
      expect(open).toHaveBeenCalledTimes(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(open).toHaveBeenCalledTimes(index + 2)
    }
    await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_MAX_MS)
    expect(open).toHaveBeenCalledTimes(7)
  })

  it('hears nothing more once it stopped, also while it waits to open a stream again', async () => {
    vi.useFakeTimers()
    const late = Promise.withResolvers<undefined>()
    const { open, disposed } = streams(async function* () {
      yield CLOSED
      await late.promise
      yield OPEN
    })
    const told: (LibraryCatalog | null)[] = []
    const stop = followLibrary(open, (catalog) => { told.push(catalog) })
    await vi.advanceTimersByTimeAsync(0)
    stop()
    late.resolve(undefined)
    await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_MAX_MS)
    expect(told).toEqual([null])
    expect(disposed).toEqual([0])
    expect(open).toHaveBeenCalledTimes(1)

    const failing = streams(async function* () { throw new Error('refused') })
    const stopWaiting = followLibrary(failing.open, () => {})
    await vi.advanceTimersByTimeAsync(0)
    stopWaiting()
    await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_MAX_MS)
    expect(failing.open).toHaveBeenCalledTimes(1)
  })
})
