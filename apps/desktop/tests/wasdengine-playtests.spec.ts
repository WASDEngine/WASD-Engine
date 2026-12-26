/** The tray stops only the current Host's agent games, with an optional short-lived Windows shortcut. */
import { Buffer } from 'node:buffer'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { installDesktopPlaytests } from '../../desktop-host/src/wasdengine-playtests.ts'
import { resolveDesktopLocale } from '../src/locale.ts'
import { playtestBadge, PlaytestTray } from '../src/wasdengine-playtests.ts'

function attach(tray: PlaytestTray) {
  const child = { connected: true, kill: vi.fn(), send: vi.fn(() => true) }
  const stopping = vi.fn(() => false)
  const message = tray.attach(child, { stopping })
  const report = (count: number) => message({ type: 'wasd-playtests', count })
  return { child, stopping, message, report }
}

function setup(available = true) {
  const keys = { register: vi.fn((_keys: string, _press: () => void) => available), unregister: vi.fn() }
  const redraw = vi.fn()
  const tray = new PlaytestTray(keys, redraw)
  const read = () => tray.presentation(resolveDesktopLocale('en'))
  const click = (index: number): void => {
    const item = read().items[index]!
    ;(item.click as () => void)()
  }
  return { ...attach(tray), keys, redraw, tray, read, click }
}

it('shows the count, sends Stop to the Host and registers the shortcut only during games after opt-in', () => {
  const { child, keys, report, read, click } = setup()
  expect(read().items[0]).toMatchObject({ checked: false, type: 'checkbox' })
  report(2)
  expect(read().tooltip).toContain('Agent playtests (2)')
  expect(read().items[1]?.label).toBe('Stop all agent playtests')
  expect(keys.register).not.toHaveBeenCalled()
  click(1)
  expect(child.send).toHaveBeenCalledWith({ type: 'wasd-stop-playtests' }, expect.any(Function))
  click(2)
  expect(keys.register).toHaveBeenCalledExactlyOnceWith('Control+Alt+Shift+F9', expect.any(Function))
  report(1)
  expect(keys.register).toHaveBeenCalledOnce()
  keys.register.mock.calls[0]![1]()
  expect(child.send).toHaveBeenCalledTimes(2)
  report(0)
  expect(read().items[0]).toMatchObject({ checked: true, type: 'checkbox' })
  expect(keys.unregister).toHaveBeenCalledExactlyOnceWith('Control+Alt+Shift+F9')
  report(1)
  expect(keys.register).toHaveBeenCalledTimes(2)
  click(2)
  expect(keys.unregister).toHaveBeenCalledTimes(2)
})

it('ignores stale, invalid and stopping Host counts and leaves other IPC messages alone', () => {
  const { child, stopping, message, report, tray, redraw, click, keys } = setup()
  expect(message({ type: 'ready' })).toBe(false)
  report(-1)
  report(NaN)
  expect(redraw).not.toHaveBeenCalled()
  report(1)
  click(2)
  stopping.mockReturnValue(true)
  report(0)
  expect(tray.active).toBe(true)
  const next = attach(tray)
  expect(keys.unregister).toHaveBeenCalledOnce()
  stopping.mockReturnValue(false)
  report(2)
  expect(tray.active).toBe(false)
  next.report(1)
  click(1)
  expect(child.send).not.toHaveBeenCalled()
  expect(next.child.send).toHaveBeenCalledOnce()
  tray.reset()
  expect(tray.active).toBe(false)
})

it('keeps Stop usable and never unregisters another program’s shortcut when registration fails', () => {
  const { child, report, read, click, keys, tray } = setup(false)
  report(1)
  click(2)
  expect(read().items[2]?.label).toContain('unavailable')
  click(1)
  expect(child.send).toHaveBeenCalledOnce()
  tray.reset()
  expect(keys.unregister).not.toHaveBeenCalled()
})

it('marks a copy of the icon and omits the shortcut where the shell does not support it', () => {
  const pixels = Buffer.alloc(32 * 32 * 4)
  const marked = playtestBadge(pixels)
  expect(marked.readUInt32LE(4 * (24 * 32 + 24))).toBe(0xffed3737)
  expect(pixels.every(byte => byte === 0)).toBe(true)
  const tray = new PlaytestTray(undefined, vi.fn())
  attach(tray).report(1)
  expect(tray.presentation(resolveDesktopLocale('zh-CN')).items.map(item => item.label)).toEqual([
    '智能体测试中 (1)', '停止所有智能体测试', undefined,
  ])
})

it('can opt in before the first game without reserving the shortcut while idle', () => {
  const { report, keys, click } = setup()
  click(0)
  expect(keys.register).not.toHaveBeenCalled()
  report(1)
  expect(keys.register).toHaveBeenCalledOnce()
})

it('publishes counts over Desktop IPC and stops following a disposed game service', async () => {
  const ctx = new Context()
  const send = vi.fn(async (_message: object) => {})
  const stop = installDesktopPlaytests(ctx, send)
  const stopAgentPlaytests = vi.fn(async () => {})
  const unwatch = vi.fn()
  const fiber = ctx.plugin((inner: Context) => {
    inner.provide('godot', {
      stopAgentPlaytests,
      watchAgentPlaytests: (read: (count: number, project?: string) => void) => {
        read(2, 'Asteroids')
        return unwatch
      },
    } as never)
  })
  try {
    await fiber
    await vi.waitFor(() => { expect(send).toHaveBeenCalledWith({ type: 'wasd-playtests', count: 2, project: 'Asteroids' }) })
    stop()
    expect(stopAgentPlaytests).toHaveBeenCalledOnce()
    await fiber.dispose()
    expect(unwatch).toHaveBeenCalledOnce()
    expect(send).toHaveBeenLastCalledWith({ type: 'wasd-playtests', count: 0 })
    stop()
    expect(stopAgentPlaytests).toHaveBeenCalledOnce()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('sends nothing until an agent playtest starts, so a parent without the tray keeps its Host', async () => {
  const ctx = new Context()
  const send = vi.fn(async (_message: object) => {})
  installDesktopPlaytests(ctx, send)
  let report: ((count: number) => void) | undefined
  const fiber = ctx.plugin((inner: Context) => {
    inner.provide('godot', {
      watchAgentPlaytests: (read: (count: number) => void) => {
        report = read
        read(0)
        return () => {}
      },
    } as never)
  })
  try {
    await fiber
    await vi.waitFor(() => { expect(report).toBeDefined() })
    expect(send).not.toHaveBeenCalled()
    report?.(1)
    report?.(0)
    await fiber.dispose()
    expect(send.mock.calls).toEqual([[{ type: 'wasd-playtests', count: 1 }], [{ type: 'wasd-playtests', count: 0 }]])
  } finally {
    await ctx.fiber.dispose()
  }
})

it('shows the single project name as plain text, drops it for multiple projects and refuses full paths', () => {
  const { read, message, report } = setup()
  message({ type: 'wasd-playtests', count: 1, project: 'Cats & Dogs' })
  expect(read().tooltip).toContain('Agent playtests (1) · Cats & Dogs')
  expect(read().items[0]?.label).toBe('Agent playtests (1) · Cats && Dogs')
  report(2)
  expect(read().items[0]?.label).toBe('Agent playtests (2)')
  message({ type: 'wasd-playtests', count: 1, project: 'C:\\Games\\Cats' })
  expect(read().items[0]?.label).toBe('Agent playtests (1)')
})
