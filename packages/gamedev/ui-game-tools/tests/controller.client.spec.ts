/**
 * The Plugins page tab's state owner: nothing is read before the tab renders, each mount reads again, reads join the
 * inventory with the plugin manager's switch targets, newer reads supersede older ones, and each switch write publishes
 * its busy state and the notice its answer leaves, without dropping another write's notice, before the tools are read
 * again.
 */
import { Context } from '@deepseek-ai/cordis'
import type {
  ChangeResult, PluginEntryId, PluginInfo, PluginInventorySnapshot, RemoteResult,
} from '@deepseek-ai/dsh-api-remotes/client'
import { TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { GameToolsController, type GameToolsState } from '../src/client/controller.ts'
import {
  AMBIENTCG, BLENDER, change, ELEVENLABS, entryId, failed, GAME_ADDONS, GODOT, IMAGE_GENERATION, inventory, MODEL_GENERATION,
  OTHER, plugins, POLY_HAVEN,
} from './fixtures.client.ts'

function bench() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const list = vi.fn<() => Promise<RemoteResult<PluginInventorySnapshot>>>(() => Promise.resolve(inventory()))
  const listPlugins = vi.fn<() => Promise<RemoteResult<PluginInfo[]>>>(() => Promise.resolve(plugins()))
  const setPluginEnabled = vi.fn<(id: PluginEntryId, enabled: boolean) => Promise<RemoteResult<ChangeResult>>>(
    () => Promise.resolve(change()),
  )
  new TestRemote(ctx, { pluginInventory: { list }, pluginManager: { listPlugins, setPluginEnabled } })
  const controller = new GameToolsController(ctx)
  const resolveText = (text: string | { readonly en: string }): string => typeof text === 'string' ? text : text.en
  const face = controller.face(resolveText)
  const notices = controller.noticeFace(resolveText)
  const state = (): GameToolsState => controller.store.getSnapshot()
  return { ctx, list, listPlugins, setPluginEnabled, controller, face, notices, state }
}

/** A promise with its resolver, for answers a spec releases by hand. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('GameToolsController reads', () => {
  it('reads nothing until the tab first renders, then on each mount, and again on each Host change, and lists the tools that Settings → General does not switch', async () => {
    const b = bench()
    b.controller.changed()
    expect(b.list).not.toHaveBeenCalled()
    expect(b.state()).toEqual({ snapshot: null, failure: null, busy: [], notice: null })
    b.face.load()
    await vi.waitFor(() => { expect(b.state().snapshot).not.toBeNull() })
    expect(b.list).toHaveBeenCalledOnce()
    expect(b.listPlugins).toHaveBeenCalledOnce()
    expect(b.state().snapshot).toEqual({
      managed: true,
      tools: [
        { moduleName: AMBIENTCG.moduleName, entry: AMBIENTCG, control: { kind: 'switch' } },
        { moduleName: BLENDER.moduleName, entry: BLENDER, control: { kind: 'switch' } },
        { moduleName: GAME_ADDONS.moduleName, entry: GAME_ADDONS, control: { kind: 'switch' } },
        { moduleName: POLY_HAVEN.moduleName, entry: POLY_HAVEN, control: { kind: 'switch' } },
        // Its row is off, so Settings → General has no switch for it.
        { moduleName: IMAGE_GENERATION.moduleName, entry: IMAGE_GENERATION, control: { kind: 'switch' } },
      ],
    })
    b.controller.changed()
    await vi.waitFor(() => { expect(b.listPlugins).toHaveBeenCalledTimes(2) })
    expect(b.face.resolveText({ en: 'English' })).toBe('English')
  })

  it('reads again when the tab mounts again, so a profile edit that announced nothing shows, keeping the last tools meanwhile', async () => {
    const b = bench()
    b.face.load()
    await vi.waitFor(() => { expect(b.state().snapshot).not.toBeNull() })
    const shown = b.state().snapshot
    // A hand edit of the profile patch applies through HMR without a plugin-manager/changed event.
    b.listPlugins.mockResolvedValue(plugins([BLENDER, IMAGE_GENERATION, { ...POLY_HAVEN, enabled: false }]))
    b.face.load()
    expect(b.state().snapshot).toBe(shown)
    const edited = () => b.state().snapshot?.tools.find(tool => tool.moduleName === POLY_HAVEN.moduleName)
    await vi.waitFor(() => { expect(edited()?.entry?.enabled).toBe(false) })
    expect(b.list).toHaveBeenCalledTimes(2)
  })

  it('lists Godot last while its row is off, as the tab\'s switch left it in earlier releases, until the user turns it on again', async () => {
    const b = bench()
    const off = { ...GODOT, enabled: false, fiberPhase: null }
    b.listPlugins.mockResolvedValueOnce(plugins([off, IMAGE_GENERATION]))
    b.face.load()
    await vi.waitFor(() => { expect(b.state().snapshot).not.toBeNull() })
    expect(b.state().snapshot?.tools.at(-1)).toEqual({ moduleName: GODOT.moduleName, entry: off, control: { kind: 'switch' } })
    b.face.setEnabled(GODOT.entryId, true)
    await vi.waitFor(() => { expect(b.state().snapshot?.tools.some(tool => tool.moduleName === GODOT.moduleName)).toBe(false) })
    expect(b.setPluginEnabled).toHaveBeenCalledExactlyOnceWith(GODOT.entryId, true)
  })

  it('lists a tool that Settings → General switches while its plugin is off or failed to start, after the others', async () => {
    const b = bench()
    const broken = { ...ELEVENLABS, fiberPhase: 'failed' as const }
    const off = { ...MODEL_GENERATION, enabled: false, fiberPhase: null }
    b.listPlugins.mockResolvedValue(plugins([broken, GODOT, { ...IMAGE_GENERATION, enabled: true, fiberPhase: 'active' }, off, POLY_HAVEN]))
    b.face.load()
    await vi.waitFor(() => { expect(b.state().snapshot).not.toBeNull() })
    expect(b.state().snapshot?.tools.slice(-3)).toEqual([
      { moduleName: POLY_HAVEN.moduleName, entry: POLY_HAVEN, control: { kind: 'switch' } },
      { moduleName: MODEL_GENERATION.moduleName, entry: off, control: { kind: 'switch' } },
      { moduleName: ELEVENLABS.moduleName, entry: broken, control: { kind: 'switch' } },
    ])
  })

  it('lists the inventory read-only while the Host manages no profile', async () => {
    const b = bench()
    b.list.mockResolvedValue(inventory([IMAGE_GENERATION], false))
    b.face.load()
    await vi.waitFor(() => { expect(b.state().snapshot).not.toBeNull() })
    expect(b.listPlugins).not.toHaveBeenCalled()
    expect(b.state().snapshot).toEqual({
      managed: false,
      tools: [
        { moduleName: AMBIENTCG.moduleName, entry: undefined },
        { moduleName: BLENDER.moduleName, entry: undefined },
        { moduleName: GAME_ADDONS.moduleName, entry: undefined },
        { moduleName: POLY_HAVEN.moduleName, entry: undefined },
        { moduleName: IMAGE_GENERATION.moduleName, entry: IMAGE_GENERATION },
      ],
    })
  })

  it('locks a tool the Host cannot switch and leaves a tool the profile does not mount without a control', async () => {
    const b = bench()
    const locked: PluginInfo = {
      entryId: entryId('polyhaven-copy'), moduleName: POLY_HAVEN.moduleName, enabled: true, fiberPhase: 'active', readOnlyReason: 'unaddressable',
    }
    b.listPlugins.mockResolvedValue(plugins([BLENDER, locked]))
    b.face.load()
    await vi.waitFor(() => { expect(b.state().snapshot).not.toBeNull() })
    expect(b.state().snapshot?.tools).toEqual([
      { moduleName: AMBIENTCG.moduleName, entry: undefined },
      { moduleName: BLENDER.moduleName, entry: BLENDER, control: { kind: 'switch' } },
      { moduleName: GAME_ADDONS.moduleName, entry: undefined },
      { moduleName: POLY_HAVEN.moduleName, entry: locked, control: { kind: 'locked', reason: 'unaddressable' } },
    ])
  })

  it.each([
    ['the inventory fails', (b: ReturnType<typeof bench>) => { b.list.mockResolvedValue(failed()) }, 'failed'],
    ['the inventory refuses a Peer without access', (b: ReturnType<typeof bench>) => { b.list.mockResolvedValue(failed(true)) }, 'denied'],
    ['the plugin manager fails', (b: ReturnType<typeof bench>) => { b.listPlugins.mockResolvedValue(failed()) }, 'failed'],
    ['a Remote call rejects', (b: ReturnType<typeof bench>) => { b.list.mockRejectedValue(new Error('not mounted')) }, 'failed'],
  ] as const)('reports a failed read when %s, and a retry reads again', async (_case, arrange, failure) => {
    const b = bench()
    arrange(b)
    b.face.load()
    await vi.waitFor(() => { expect(b.state().failure).toBe(failure) })
    expect(b.state().snapshot).toBeNull()
    b.list.mockResolvedValue(inventory())
    b.listPlugins.mockResolvedValue(plugins())
    b.face.load()
    expect(b.state().failure).toBeNull()
    await vi.waitFor(() => { expect(b.state().snapshot?.managed).toBe(true) })
    expect(b.state().failure).toBeNull()
  })

  it('keeps the last tools when a refresh fails', async () => {
    const b = bench()
    b.face.load()
    await vi.waitFor(() => { expect(b.state().snapshot).not.toBeNull() })
    const snapshot = b.state().snapshot
    b.list.mockResolvedValueOnce(failed())
    b.controller.changed()
    await vi.waitFor(() => { expect(b.state().failure).toBe('failed') })
    expect(b.state().snapshot).toBe(snapshot)
  })

  it('drops the answer of a read that a newer read superseded', async () => {
    const b = bench()
    const slow = deferred<RemoteResult<PluginInventorySnapshot>>()
    b.list.mockReturnValueOnce(slow.promise)
    b.face.load()
    b.list.mockResolvedValueOnce(inventory([IMAGE_GENERATION], false))
    b.controller.changed()
    await vi.waitFor(() => { expect(b.state().snapshot?.managed).toBe(false) })
    slow.resolve(inventory())
    await vi.waitFor(() => { expect(b.listPlugins).toHaveBeenCalledOnce() })
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    expect(b.state().snapshot?.managed).toBe(false)
  })

  it('publishes nothing after disposal', async () => {
    const b = bench()
    const slow = deferred<RemoteResult<PluginInventorySnapshot>>()
    b.list.mockReturnValueOnce(slow.promise)
    b.face.load()
    b.controller.dispose()
    slow.resolve(inventory())
    await vi.waitFor(() => { expect(b.listPlugins).toHaveBeenCalledOnce() })
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    expect(b.state().snapshot).toBeNull()
  })
})

describe('GameToolsController switch writes', () => {
  async function ready() {
    const b = bench()
    b.face.load()
    await vi.waitFor(() => { expect(b.state().snapshot).not.toBeNull() })
    return b
  }

  it('writes the entry, holds it busy until the answer, and reads again', async () => {
    const b = await ready()
    const answer = deferred<RemoteResult<ChangeResult>>()
    b.setPluginEnabled.mockReturnValueOnce(answer.promise)
    b.face.setEnabled(BLENDER.entryId, false)
    expect(b.setPluginEnabled).toHaveBeenCalledWith(BLENDER.entryId, false)
    expect(b.state().busy).toEqual([BLENDER.entryId])
    // A second flip of the same tool waits for the first write.
    b.face.setEnabled(BLENDER.entryId, true)
    expect(b.setPluginEnabled).toHaveBeenCalledOnce()
    answer.resolve(change())
    await vi.waitFor(() => { expect(b.listPlugins).toHaveBeenCalledTimes(2) })
    expect(b.state().busy).toEqual([])
    expect(b.state().notice).toBeNull()
  })

  it('ignores a write for an entry the tab does not list, Godot included', async () => {
    const b = await ready()
    b.face.setEnabled(OTHER.entryId, false)
    b.face.setEnabled(GODOT.entryId, false)
    expect(b.setPluginEnabled).not.toHaveBeenCalled()
  })

  it('ignores a write before the first read answers', () => {
    const b = bench()
    b.face.setEnabled(BLENDER.entryId, false)
    expect(b.setPluginEnabled).not.toHaveBeenCalled()
  })

  it.each([
    ['an applied change', change(), null],
    ['a cancelled change', change({ application: 'cancelled' }), null],
    ['a restart', change({ application: 'restart-required', restartReason: 'no-hmr' }), { kind: 'restart', reason: 'no-hmr' }],
    ['a restart without a reason', change({ application: 'restart-required' }), { kind: 'restart', reason: undefined }],
    ['a higher layer', change({ application: 'overridden' }), { kind: 'overridden' }],
    ['a refusal', change({ application: 'failed', error: { code: 'unknown-plugin', diagnostic: 'gone' } }),
      { kind: 'failed', code: 'unknown-plugin', message: 'gone' }],
    ['a refusal without a diagnostic', change({ application: 'failed', error: { code: 'operation-error' } }),
      { kind: 'failed', code: 'operation-error', message: '' }],
    ['a failure without an error', change({ application: 'failed' }), { kind: 'failed', code: undefined, message: '' }],
    ['a failed Remote call', failed<ChangeResult>(), { kind: 'failed', code: undefined, message: 'the Host is gone' }],
  ] as const)('publishes what %s leaves to say', async (_case, answer, outcome) => {
    const b = await ready()
    b.setPluginEnabled.mockResolvedValueOnce(answer)
    b.face.setEnabled(IMAGE_GENERATION.entryId, true)
    await vi.waitFor(() => { expect(b.listPlugins).toHaveBeenCalledTimes(2) })
    const notice = b.state().notice
    if (outcome === null) {
      expect(notice).toBeNull()
      return
    }
    const tool = b.state().snapshot?.tools.find(({ moduleName }) => moduleName === IMAGE_GENERATION.moduleName)
    expect(notice).toEqual({ ...outcome, tool, enabled: true, seq: 1 })
    b.notices.dismissNotice()
    expect(b.state().notice).toBeNull()
  })

  it.each([
    ['an error', new Error('not mounted'), 'not mounted'],
    ['another value', 'the connection closed', 'the connection closed'],
  ])('reports a write whose Remote call rejects with %s as failed, with its message', async (_case, fault, message) => {
    const b = await ready()
    b.setPluginEnabled.mockRejectedValueOnce(fault)
    b.face.setEnabled(BLENDER.entryId, false)
    await vi.waitFor(() => { expect(b.state().notice?.kind).toBe('failed') })
    expect(b.state().notice).toMatchObject({ code: undefined, message, enabled: false, seq: 1 })
    expect(b.state().busy).toEqual([])
  })

  it('keeps the notice of a failed write when another tool\'s write applies after it', async () => {
    const b = await ready()
    const images = deferred<RemoteResult<ChangeResult>>()
    const blender = deferred<RemoteResult<ChangeResult>>()
    b.setPluginEnabled.mockReturnValueOnce(images.promise).mockReturnValueOnce(blender.promise)
    b.face.setEnabled(IMAGE_GENERATION.entryId, true)
    b.face.setEnabled(BLENDER.entryId, false)
    expect(b.state().busy).toEqual([IMAGE_GENERATION.entryId, BLENDER.entryId])
    images.resolve(change({ application: 'failed', error: { code: 'operation-error', diagnostic: 'disk full' } }))
    await vi.waitFor(() => { expect(b.state().notice?.kind).toBe('failed') })
    blender.resolve(change())
    await vi.waitFor(() => { expect(b.state().busy).toEqual([]) })
    expect(b.state().notice).toMatchObject({
      kind: 'failed', message: 'disk full', enabled: true, tool: { moduleName: IMAGE_GENERATION.moduleName }, seq: 1,
    })
  })

  it('numbers each notice and clears the last one when the next write starts', async () => {
    const b = await ready()
    b.setPluginEnabled.mockResolvedValue(change({ application: 'overridden' }))
    b.face.setEnabled(IMAGE_GENERATION.entryId, true)
    await vi.waitFor(() => { expect(b.state().notice?.seq).toBe(1) })
    const second = deferred<RemoteResult<ChangeResult>>()
    b.setPluginEnabled.mockReturnValueOnce(second.promise)
    b.face.setEnabled(IMAGE_GENERATION.entryId, true)
    expect(b.state().notice).toBeNull()
    second.resolve(change({ application: 'overridden' }))
    await vi.waitFor(() => { expect(b.state().notice?.seq).toBe(2) })
  })
})
