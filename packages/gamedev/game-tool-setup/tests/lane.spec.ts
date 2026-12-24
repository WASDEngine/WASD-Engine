/** A lane of the set-up: the order of its installations, what it skips, and when it tries a failed tool again. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SetupLane } from '../src/lane.ts'
import { SetupTool } from '../src/tool.ts'
import { fakeInstallation, type FakeInstallation } from './fixtures.ts'

const RETRIES = { initialMs: 1_000, maxMs: 3_000 }
const FAILED = { state: 'failed', message: 'The connection broke.', receivedBytes: 4 } as const
const WRONG_FILE = { state: 'failed', message: 'The file has 5 bytes instead of 10.', wrongFile: true, receivedBytes: 5 } as const

/** A lane of tools by name, whose watchers wake it as the service's do. */
function lane(installations: Readonly<Record<string, FakeInstallation>>) {
  const ended = new AbortController()
  const tools = Object.values(installations).map(installation => new SetupTool('blender', () => [{ prefix: 'a_' }], installation))
  const value = new SetupLane(() => tools, RETRIES, ended.signal)
  for (const tool of tools) tool.watch(() => { value.changed() })
  return { lane: value, tools, stop: () => { ended.abort(new Error('stopped')) } }
}

/** Let the running promises settle under fake timers. */
const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0) }

afterEach(() => { vi.useRealTimers() })

describe('one pass', () => {
  it('installs each missing or failed tool in order, one after another, and passes over the others', async () => {
    vi.useFakeTimers()
    const first = fakeInstallation()
    const second = fakeInstallation(FAILED)
    const ready = fakeInstallation({ state: 'ready' })
    const unsupported = fakeInstallation({ state: 'unsupported' })
    const { lane: value } = lane({ ready, first, unsupported, second })
    const passed = value.pass(true)
    await settle()
    expect([first, second].map(({ install }) => install.mock.calls.length)).toEqual([1, 0])
    first.show({ state: 'downloading', receivedBytes: 1 })
    await settle()
    expect(second.install).not.toHaveBeenCalled()
    void first.end({ state: 'ready' })
    await settle()
    expect(second.install).toHaveBeenCalledOnce()
    void second.end({ state: 'ready' })
    expect(await passed).toBe(false)
    expect([ready, unsupported].flatMap(({ install }) => install.mock.calls)).toEqual([])
  })

  it('tries a tool that fails once and goes on with the next one', async () => {
    vi.useFakeTimers()
    const first = fakeInstallation()
    const second = fakeInstallation()
    const { lane: value } = lane({ first, second })
    const passed = value.pass(true)
    await settle()
    void first.end(FAILED)
    await settle()
    expect(second.install).toHaveBeenCalledOnce()
    void second.end({ state: 'ready' })
    expect(await passed).toBe(true)
    expect(first.install).toHaveBeenCalledOnce()
  })

  it('leaves a failed tool alone while its wait lasts, and tells that it is failed', async () => {
    const failed = fakeInstallation(FAILED)
    const { lane: value } = lane({ failed })
    expect(await value.pass(false)).toBe(true)
    expect(failed.install).not.toHaveBeenCalled()
  })

  it('goes on after a tool whose server has a wrong file, and tells of no failure that a later pass may mend', async () => {
    vi.useFakeTimers()
    const wrong = fakeInstallation(WRONG_FILE)
    const missing = fakeInstallation()
    const { lane: value } = lane({ wrong, missing })
    const passed = value.pass(true)
    await settle()
    expect(missing.install).toHaveBeenCalledOnce()
    void missing.end({ state: 'ready' })
    expect(await passed).toBe(false)
    expect(wrong.install).not.toHaveBeenCalled()
  })

  it('joins an installation that runs, such as one that an agent\'s call started', async () => {
    vi.useFakeTimers()
    const running = fakeInstallation({ state: 'downloading', receivedBytes: 1 })
    const { lane: value } = lane({ running })
    const passed = value.pass(true)
    await settle()
    expect(running.install).toHaveBeenCalledOnce()
    void running.end({ state: 'ready' })
    expect(await passed).toBe(false)
  })
})

describe('a running lane', () => {
  it('tries a failed tool again after a wait that doubles up to the longest one, and starts over after a success', async () => {
    vi.useFakeTimers()
    const tool = fakeInstallation()
    const { lane: value, stop } = lane({ tool })
    const run = value.run()
    run.catch(() => undefined)
    let attempts = 0
    for (const wait of [1_000, 2_000, 3_000, 3_000]) {
      await settle()
      attempts += 1
      expect(tool.install).toHaveBeenCalledTimes(attempts)
      void tool.end(FAILED)
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(tool.install).toHaveBeenCalledTimes(attempts)
      await vi.advanceTimersByTimeAsync(1)
    }
    expect(tool.install).toHaveBeenCalledTimes(5)
    void tool.end({ state: 'ready' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tool.install).toHaveBeenCalledTimes(5)
    // It went missing: the lane installs it at once, and waits the first wait again after a failure.
    tool.show({ state: 'missing' })
    await settle()
    expect(tool.install).toHaveBeenCalledTimes(6)
    void tool.end(FAILED)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(tool.install).toHaveBeenCalledTimes(7)
    stop()
    await expect(run).rejects.toThrow('stopped')
  })

  it('downloads a wrong file once, and the tool again once something changed what it needs', async () => {
    vi.useFakeTimers()
    const tool = fakeInstallation()
    const { lane: value, stop } = lane({ tool })
    const run = value.run()
    run.catch(() => undefined)
    await settle()
    expect(tool.install).toHaveBeenCalledOnce()
    void tool.end(WRONG_FILE)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(tool.install).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    tool.show({ state: 'missing' })
    await settle()
    expect(tool.install).toHaveBeenCalledTimes(2)
    stop()
    await expect(run).rejects.toThrow('stopped')
  })

  it('keeps the wait after a failure although the tool tells of it again, and installs another one meanwhile', async () => {
    vi.useFakeTimers()
    const tool = fakeInstallation()
    const other = fakeInstallation({ state: 'ready' })
    const { lane: value, stop } = lane({ tool, other })
    const run = value.run()
    run.catch(() => undefined)
    await settle()
    void tool.end(FAILED)
    await vi.advanceTimersByTimeAsync(400)
    tool.show(FAILED)
    await settle()
    expect(tool.install).toHaveBeenCalledOnce()
    other.show({ state: 'missing' })
    await settle()
    expect(other.install).toHaveBeenCalledOnce()
    void other.end({ state: 'ready' })
    await vi.advanceTimersByTimeAsync(599)
    expect(tool.install).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(tool.install).toHaveBeenCalledTimes(2)
    stop()
    await expect(run).rejects.toThrow('stopped')
  })

  it('installs a tool that came while another one installed, and one that came while it waited', async () => {
    vi.useFakeTimers()
    const ended = new AbortController()
    const tools: SetupTool[] = []
    const value = new SetupLane(() => tools, RETRIES, ended.signal)
    const add = (): FakeInstallation => {
      const installation = fakeInstallation()
      const tool = new SetupTool('blender', () => [{ prefix: 'a_' }], installation)
      tool.watch(() => { value.changed() })
      tools.push(tool)
      value.changed()
      return installation
    }
    const run = value.run()
    run.catch(() => undefined)
    await settle()
    const first = add()
    await settle()
    expect(first.install).toHaveBeenCalledOnce()
    const second = add()
    await settle()
    expect(second.install).not.toHaveBeenCalled()
    void first.end({ state: 'ready' })
    await settle()
    expect(second.install).toHaveBeenCalledOnce()
    void second.end({ state: 'ready' })
    await settle()
    const third = add()
    await settle()
    expect(third.install).toHaveBeenCalledOnce()
    ended.abort(new Error('stopped'))
    await expect(run).rejects.toThrow('stopped')
  })

  it('goes on at once when a tool changed while it looked at them', async () => {
    vi.useFakeTimers()
    const tool = fakeInstallation({ state: 'ready' })
    const looked = Promise.withResolvers<{ state: 'ready' }>()
    const { lane: value, stop } = lane({ tool })
    tool.view.mockImplementationOnce(async () => await looked.promise)
    const run = value.run()
    run.catch(() => undefined)
    await settle()
    tool.show({ state: 'missing' })
    looked.resolve({ state: 'ready' })
    await settle()
    expect(tool.install).toHaveBeenCalledOnce()
    stop()
    await expect(run).rejects.toThrow('stopped')
  })

  it('ends with the signal\'s reason, also while an installation runs, which goes on, and before it waits', async () => {
    vi.useFakeTimers()
    const tool = fakeInstallation()
    const installing = lane({ tool })
    const run = installing.lane.run()
    run.catch(() => undefined)
    await settle()
    installing.stop()
    await expect(run).rejects.toThrow('stopped')
    const idle = lane({})
    idle.stop()
    await expect(idle.lane.run()).rejects.toThrow('stopped')
  })
})
