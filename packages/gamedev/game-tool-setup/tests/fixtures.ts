/** Installations that stand in for the ones of the tools' plugins: tests decide how far each one is. */
import type { InstallationView } from '../src/installation.ts'
import { vi } from 'vitest'
import type { SetupInstallation } from '../src/tool.ts'

/** Settle the promises that a synchronous call started. */
export const settle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve) })

/**
 * An installation whose view the test sets, and whose `install` waits for the test to settle it.
 * @param view - the view at the start.
 * @returns the installation and its controls.
 */
export function fakeInstallation(view: InstallationView = { state: 'missing' }) {
  const watchers = new Set<() => void>()
  let current = view
  let running: PromiseWithResolvers<InstallationView> | undefined
  const show = (next: InstallationView): void => {
    current = next
    for (const watcher of [...watchers]) watcher()
  }
  return {
    watchers,
    /** Show another view, as a download's progress does. */
    show,
    /** End the running installation with a view. */
    async end(next: InstallationView): Promise<void> {
      const settled = running
      running = undefined
      show(next)
      settled?.resolve(next)
      await settle()
    },
    view: vi.fn<SetupInstallation['view']>(async () => current),
    install: vi.fn<SetupInstallation['install']>(async (signal) => {
      if (running === undefined) {
        running = Promise.withResolvers<InstallationView>()
        show({ state: 'downloading', receivedBytes: 0 })
      }
      const aborted = Promise.withResolvers<never>()
      signal.addEventListener('abort', () => { aborted.reject(signal.reason as Error) }, { once: true })
      return await Promise.race([running.promise, aborted.promise])
    }),
    watch: (listener: () => void) => {
      watchers.add(listener)
      return () => { watchers.delete(listener) }
    },
  }
}

/** What {@link fakeInstallation} returns. */
export type FakeInstallation = ReturnType<typeof fakeInstallation>
