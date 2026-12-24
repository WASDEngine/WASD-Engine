/**
 * The browser half's registrations: the Remote mounts before the line in the introduction, the row at the sidebar's foot,
 * and the line in the Chat, and unmounts after them; all three read one set-up, which follows the Host only while
 * something reads it; and a retry that was refused or lost is logged.
 */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { StaticRemoteAccess, TestRemote, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { NS } from '../src/client/locales.ts'
import { inject, mountToolSetup } from '../src/client/mount.ts'
import { SetupLine } from '../src/client/SetupLine.tsx'
import type { SetupInjected } from '../src/client/SetupParts.tsx'
import { SetupRow } from '../src/client/SetupRow.tsx'
import { SetupWait } from '../src/client/SetupWait.tsx'
import type { ToolSetupView } from '../src/types.ts'

usePinnedBrowserLanguages('en-US')

const CONTRIBUTION: TypertRemoteContribution = { package: '@deepseek-ai/dsh-game-tool-setup', descriptors: [] }
const VIEW: ToolSetupView = { items: [{ id: 'blender', state: 'downloading', receivedBytes: 1, totalBytes: 4, calls: [{ prefix: 'mcp__wasd_blender__' }] }] }
const SLOTS = ['settings.account.onboarding.status', 'sidebar.footer.action', 'conversation.chat.process.status'] as const
type Answer = { ok: true; value: undefined } | { ok: false; error: { message: string } }

async function bench(allows: (action: string) => boolean = () => true) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  new StaticRemoteAccess(ctx, allows)
  const signals: AbortSignal[] = []
  const toolSetup = {
    follow: vi.fn(async function* (signal: AbortSignal): AsyncGenerator<ToolSetupView> {
      signals.push(signal)
      yield VIEW
      await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }) })
    }),
    retry: vi.fn<() => Promise<Answer>>(async () => ({ ok: true, value: undefined })),
  }
  const remote = new TestRemote(ctx)
  const entries = () => SLOTS.flatMap(slot => ctx.slots.entries(slot))
  /** What was registered when the Remote mounted and unmounted. */
  const order: string[] = []
  const record = (event: string): void => { order.push(`${event} with ${String(entries().length)} entries`) }
  Object.assign(remote, {
    $mount: async (contribution: TypertRemoteContribution) => {
      expect(contribution).toBe(CONTRIBUTION)
      record('mounted')
      remote.provideNamespaces({ toolSetup })
      return async () => { record('unmounted') }
    },
  })
  ctx.slots.register({
    name: 'root',
    children: {
      'settings.account.onboarding.status': { kind: 'single', scope: 'root' },
      'sidebar.footer.action': { kind: 'list', scope: 'root' },
      'conversation.chat.process.status': { kind: 'list', scope: 'session' },
    },
  } as never, () => null)
  return {
    ctx, toolSetup, signals, order, entries,
    mount: () => mountToolSetup(ctx, CONTRIBUTION),
    warnings: () => ctx.logger.buffer.filter(message => message.type === 'warn').map(message => message.args.map(String).join(' ')),
  }
}

type Bench = Awaited<ReturnType<typeof bench>>
const injected = (entry: ReturnType<Bench['entries']>[number]): SetupInjected => ((entry.inject as () => object)()) as SetupInjected

describe('the registrations', () => {
  it('mount the Remote first and unmount it last', async () => {
    const b = await bench()
    expect(inject).toEqual(['remote', 'slots', 'locale', 'remoteAccess'])
    const unmount = await b.mount()
    expect(b.entries().map(entry => [entry.component, entry.locale, entry.options.id, entry.options.order])).toEqual([
      [SetupLine, NS, undefined, undefined],
      [SetupRow, NS, 'game-tool-setup', -20],
      [SetupWait, NS, 'game-tool-setup', undefined],
    ])
    // The introduction, the sidebar, and the Chat show the same set-up.
    expect(new Set(b.entries().map(entry => injected(entry).hooks.setup)).size).toBe(1)
    expect(b.ctx.locale.bind(NS)('setup.running')).toBe('Setting up your tools')
    await unmount()
    expect(b.order).toEqual(['mounted with 0 entries', 'unmounted with 0 entries'])
  })

  it('show nothing to a Peer that may not follow the set-up', async () => {
    const b = await bench(action => action !== 'toolSetup/follow')
    await b.mount()
    expect(b.entries()).toEqual([])
  })

  it('unmount the Remote when they fail', async () => {
    const b = await bench()
    vi.spyOn(b.ctx.slots, 'inject').mockImplementationOnce(() => { throw new Error('registration failed') })
    await expect(b.mount()).rejects.toThrow('registration failed')
    expect(b.order).toEqual(['mounted with 0 entries', 'unmounted with 0 entries'])
  })
})

describe('the set-up', () => {
  it('follows the Host while something reads it, and stops with the plugin', async () => {
    const b = await bench()
    const unmount = await b.mount()
    const { setup } = injected(b.entries()[0]!).hooks
    expect(b.toolSetup.follow).not.toHaveBeenCalled()
    const leave = setup.subscribe(() => {})
    await vi.waitFor(() => { expect(setup.getSnapshot()).toMatchObject({ phase: 'running', percent: 25 }) })
    leave()
    await vi.waitFor(() => { expect(b.signals[0]!.aborted).toBe(true) })
    setup.subscribe(() => {})
    await vi.waitFor(() => { expect(b.signals).toHaveLength(2) })
    await unmount()
    await vi.waitFor(() => { expect(b.signals[1]!.aborted).toBe(true) })
  })

  it('follows the Host again after it ended the stream', async () => {
    const b = await bench()
    b.toolSetup.follow.mockImplementationOnce(async function* () { yield VIEW })
    await b.mount()
    injected(b.entries()[0]!).hooks.setup.subscribe(() => {})
    await vi.waitFor(() => { expect(b.toolSetup.follow).toHaveBeenCalledTimes(2) })
  })

  it('tries failed tools again, and logs a call that was refused or lost', async () => {
    const b = await bench()
    await b.mount()
    const { retry } = injected(b.entries()[1]!)
    retry()
    await vi.waitFor(() => { expect(b.toolSetup.retry).toHaveBeenCalledExactlyOnceWith() })
    b.toolSetup.retry.mockResolvedValueOnce({ ok: false, error: { message: 'Not allowed.' } })
    retry()
    await vi.waitFor(() => { expect(b.warnings()).toHaveLength(1) })
    b.toolSetup.retry.mockRejectedValueOnce(new Error('connection lost'))
    retry()
    await vi.waitFor(() => {
      expect(b.warnings()).toEqual(['game-tool-setup: trying again failed Not allowed.', 'game-tool-setup: trying again failed Error: connection lost'])
    })
  })
})
