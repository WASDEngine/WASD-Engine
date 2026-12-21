/**
 * One installation runs at a time and every caller shares it; its view tells how far it is, and a failure stays until
 * another installation succeeds.
 */
import { describe, expect, it, vi } from 'vitest'
import { Installation, type InstallationProgress, type InstallationSteps, type InstallationView } from '../src/installation.ts'

const live = new AbortController().signal

/** Something to install, whose installation runs until the test ends it. */
function thing(options: { readonly there?: boolean; readonly bytes?: number } = {}): {
  readonly installation: Installation
  readonly runs: { readonly progress: InstallationProgress; readonly signal: AbortSignal; readonly end: PromiseWithResolvers<undefined> }[]
  /** The views that a watcher saw after each change. */
  readonly seen: Promise<InstallationView>[]
} {
  let there = options.there ?? false
  const runs: ReturnType<typeof thing>['runs'] = []
  const steps: InstallationSteps = {
    look: () => Promise.resolve(there ? 'ready' : 'missing'),
    ...options.bytes === undefined ? {} : { bytes: () => options.bytes },
    async install(progress, signal) {
      const end = Promise.withResolvers<undefined>()
      runs.push({ progress, signal, end })
      signal.addEventListener('abort', () => { end.reject(signal.reason as Error) })
      await end.promise
      there = true
    },
  }
  const installation = new Installation(steps)
  const seen: Promise<InstallationView>[] = []
  installation.watch(() => { seen.push(installation.view(live)) })
  return { installation, runs, seen }
}

describe('Installation', () => {
  it('installs nothing that is there or that this computer cannot use', async () => {
    const { installation, runs } = thing({ there: true })
    await expect(installation.view(live)).resolves.toEqual({ state: 'ready' })
    await expect(installation.install(live)).resolves.toEqual({ state: 'ready' })
    expect(runs).toEqual([])
    const install = vi.fn<InstallationSteps['install']>()
    const unsupported = new Installation({ look: () => Promise.resolve('unsupported'), install })
    await expect(unsupported.install(live)).resolves.toEqual({ state: 'unsupported' })
    expect(install).not.toHaveBeenCalled()
  })

  it('shares one installation between its callers, and tells each of its steps and every megabyte', async () => {
    const { installation, runs, seen } = thing({ bytes: 5_000_000 })
    await expect(installation.view(live)).resolves.toEqual({ state: 'missing', totalBytes: 5_000_000 })
    const first = installation.install(live)
    const second = installation.install(live)
    await vi.waitFor(() => { expect(runs).toHaveLength(1) })
    const { progress, end } = runs[0]!
    for (const bytes of [0, 400_000, 999_999, 1_000_000, 1_900_000, 5_000_000]) progress.downloading(bytes, 5_000_000)
    // A caller that comes later, and one that only looks, see the running installation.
    await expect(installation.view(live)).resolves.toEqual({ state: 'downloading', receivedBytes: 5_000_000, totalBytes: 5_000_000 })
    progress.installing()
    end.resolve(undefined)
    const ready: InstallationView = { state: 'ready', totalBytes: 5_000_000 }
    await expect(Promise.all([first, second])).resolves.toEqual([ready, ready])
    expect(runs).toHaveLength(1)
    const downloading = (receivedBytes: number): InstallationView => ({ state: 'downloading', receivedBytes, totalBytes: 5_000_000 })
    await expect(Promise.all(seen)).resolves.toEqual([
      downloading(0), downloading(1_000_000), downloading(5_000_000), { state: 'installing', totalBytes: 5_000_000 }, ready,
    ])
  })

  it('keeps the reason of a failure, and what had arrived, until another installation succeeds', async () => {
    const { installation, runs } = thing()
    const first = installation.install(live)
    await vi.waitFor(() => { expect(runs).toHaveLength(1) })
    runs[0]!.progress.downloading(1_500_000, 5_000_000)
    runs[0]!.end.reject(new Error('The server is busy.'))
    const failed: InstallationView = { state: 'failed', message: 'The server is busy.', receivedBytes: 1_500_000, totalBytes: 5_000_000 }
    await expect(first).resolves.toEqual(failed)
    await expect(installation.view(live)).resolves.toEqual(failed)
    const again = installation.install(live)
    await vi.waitFor(() => { expect(runs).toHaveLength(2) })
    await expect(installation.view(live)).resolves.toEqual({ state: 'downloading', receivedBytes: 0 })
    runs[1]!.end.resolve(undefined)
    await expect(again).resolves.toEqual({ state: 'ready' })
  })

  it('fails an installation whose steps throw before they return a promise, and installs again on the next call', async () => {
    let attempts = 0
    const installation = new Installation({
      look: () => Promise.resolve(attempts === 2 ? 'ready' : 'missing'),
      install: () => {
        attempts += 1
        if (attempts === 1) throw new Error('The folder is not writable.')
        return Promise.resolve()
      },
    })
    await expect(installation.install(live)).resolves.toEqual({ state: 'failed', message: 'The folder is not writable.', receivedBytes: 0 })
    await expect(installation.view(live)).resolves.toEqual({ state: 'failed', message: 'The folder is not writable.', receivedBytes: 0 })
    await expect(installation.install(live)).resolves.toEqual({ state: 'ready' })
    expect(attempts).toBe(2)
  })

  it('fails an installation that ended without putting the thing in its place', async () => {
    const installation = new Installation({ look: () => Promise.resolve('missing'), install: () => Promise.resolve() })
    await expect(installation.install(live)).resolves.toEqual({
      state: 'failed', message: 'The installation ended, but did not put everything in its place.', receivedBytes: 0,
    })
  })

  it('ends every caller\'s wait with a failed view, and tells its watchers, when the look after the installation fails', async () => {
    let installed = false
    const busy = Object.assign(new Error('EBUSY: resource busy or locked, open runtime.json'), { code: 'EBUSY' })
    const installation = new Installation({
      look: () => installed ? Promise.reject(busy) : Promise.resolve('missing'),
      async install(progress) {
        progress.installing()
        installed = true
      },
    })
    const listener = vi.fn()
    installation.watch(listener)
    const failed: InstallationView = { state: 'failed', message: busy.message, receivedBytes: 0 }
    const settled: InstallationView[] = []
    for (const caller of [installation.install(live), installation.install(live)]) void caller.then((view) => { settled.push(view) })
    await vi.waitFor(() => { expect(settled).toEqual([failed, failed]) })
    // Its start, its installing step, and its end.
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('passes a failure at the end of the installation on to every caller', async () => {
    const installation = new Installation({ look: () => Promise.resolve('missing'), install: () => Promise.resolve() })
    let changes = 0
    installation.watch(() => {
      changes += 1
      if (changes === 2) throw new Error('A watcher failed.')
    })
    const ends = await Promise.allSettled([installation.install(live), installation.install(live)])
    expect(ends.map(end => end.status === 'rejected' ? (end.reason as Error).message : end.status)).toEqual(['A watcher failed.', 'A watcher failed.'])
  })

  it('goes on without a caller that stops waiting', async () => {
    const { installation, runs } = thing()
    const gone = new AbortController()
    const waiting = installation.install(gone.signal)
    await vi.waitFor(() => { expect(runs).toHaveLength(1) })
    gone.abort(new Error('The call was cancelled.'))
    await expect(waiting).rejects.toThrow('The call was cancelled.')
    expect(runs[0]!.signal.aborted).toBe(false)
    const other = installation.install(live)
    runs[0]!.end.resolve(undefined)
    await expect(other).resolves.toEqual({ state: 'ready' })
    await expect(installation.install(gone.signal)).resolves.toEqual({ state: 'ready' })
  })

  it('sees the installation that begins while it looks', async () => {
    const looks: PromiseWithResolvers<'missing'>[] = []
    const { promise } = Promise.withResolvers<undefined>()
    const installation = new Installation({
      look: () => {
        const look = Promise.withResolvers<'missing'>()
        looks.push(look)
        return look.promise
      },
      install: () => promise,
    })
    void installation.install(live)
    const view = installation.view(live)
    looks[0]!.resolve('missing')
    await vi.waitFor(() => { expect(looks).toHaveLength(2) })
    await Promise.resolve()
    looks[1]!.resolve('missing')
    await expect(view).resolves.toEqual({ state: 'downloading', receivedBytes: 0 })
  })

  it('ends the running installation when the plugin stops, and installs nothing after that', async () => {
    const { installation, runs } = thing()
    const waiting = installation.install(live)
    await vi.waitFor(() => { expect(runs).toHaveLength(1) })
    await installation.dispose()
    await expect(waiting).resolves.toEqual({ state: 'failed', message: 'WASD Engine stopped.', receivedBytes: 0 })
    await expect(installation.install(live)).rejects.toThrow('WASD Engine stopped.')
    expect(runs).toHaveLength(1)
  })

  it('tells its watchers when something else changed what it finds', async () => {
    let allowed = true
    const installation = new Installation({ look: () => Promise.resolve(allowed ? 'missing' : 'unsupported'), install: () => Promise.resolve() })
    const seen: Promise<InstallationView>[] = []
    installation.watch(() => { seen.push(installation.view(live)) })
    allowed = false
    installation.refresh()
    await expect(Promise.all(seen)).resolves.toEqual([{ state: 'unsupported' }])
  })

  it('tells a watcher nothing more once it stopped watching', async () => {
    const { installation, runs } = thing()
    const listener = vi.fn()
    const unwatch = installation.watch(listener)
    const done = installation.install(live)
    await vi.waitFor(() => { expect(runs).toHaveLength(1) })
    expect(listener).toHaveBeenCalledTimes(1)
    unwatch()
    runs[0]!.end.resolve(undefined)
    await done
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
