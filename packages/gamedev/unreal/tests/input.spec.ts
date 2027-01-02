import { describe, expect, it } from 'vitest'
import { gameEvents, type EventArgs } from '../src/input.ts'

const SIZE = { width: 1280, height: 720 }

describe('gameEvents', () => {
  it('turns the events of a step into those of the game', () => {
    expect(gameEvents([
      { key: 'W' }, { key: 'LeftShift', hold: 2 }, { key: 'E', pressed: true }, { key: 'E', pressed: false },
      { button: 'left' }, { button: 'right', x: 10, y: 20, pressed: true }, { button: 'wheel_up', x: 0, y: 720 },
      { dx: 40 }, { x: 5, dy: -3 }, { stick: 'left_y', value: -1 }, { text: 'héllo' }, { wait: 0.5 },
    ], SIZE)).toEqual([
      { kind: 'key', key: 'W', pressed: true, hold: 0.1 },
      { kind: 'key', key: 'LeftShift', pressed: true, hold: 2 },
      { kind: 'key', key: 'E', pressed: true },
      { kind: 'key', key: 'E', pressed: false },
      { kind: 'mouse_button', button: 'left', x: 640, y: 360, pressed: true, hold: 0.1 },
      { kind: 'mouse_button', button: 'right', x: 10, y: 20, pressed: true },
      { kind: 'mouse_button', button: 'wheel_up', x: 0, y: 720, pressed: true },
      { kind: 'mouse_motion', x: 640, y: 360, dx: 40 },
      { kind: 'mouse_motion', x: 5, y: 360, dy: -3 },
      { kind: 'joy_axis', axis: 1, value: -1 },
      { kind: 'text', text: 'héllo' },
      { wait: 0.5 },
    ])
  })

  it('sends all that one event does at once, then its wait, and reads the kinds of Godot\'s events and the mouse\'s keys', () => {
    expect(gameEvents([
      { key: 'W', hold: 1, wait: 0.5 }, { key: 'LeftShift', pressed: true, button: 'left', x: 1, y: 2, wait: 0 }, { stick: 'left_x', value: 1, text: 'a' },
      { kind: 'key', key: 'E', pressed: true, hold: 2 }, { type: 'mouse_motion', dx: 4 }, { kind: 'wait', wait: 3 }, { wait: 0 },
      { key: 'LeftMouseButton' }, { kind: 'mouse_button', key: 'mousescrollup', pressed: true },
    ], SIZE)).toEqual([
      { kind: 'key', key: 'W', pressed: true, hold: 1 }, { wait: 0.5 },
      { kind: 'mouse_button', button: 'left', x: 1, y: 2, pressed: true }, { kind: 'key', key: 'LeftShift', pressed: true },
      { kind: 'joy_axis', axis: 0, value: 1 }, { kind: 'text', text: 'a' },
      { kind: 'key', key: 'E', pressed: true, hold: 2 }, { kind: 'mouse_motion', x: 640, y: 360, dx: 4 }, { wait: 3 },
      { kind: 'mouse_button', button: 'left', x: 640, y: 360, pressed: true, hold: 0.1 },
      { kind: 'mouse_button', button: 'wheel_up', x: 640, y: 360, pressed: true },
    ])
  })

  it('refuses what the game could not take', () => {
    const refused: readonly (readonly EventArgs[])[] = [
      [], Array.from({ length: 257 }, () => ({ wait: 1 })), Array.from({ length: 129 }, () => ({ key: 'W', wait: 1 })), [{}], [{ key: 'W', hold: 0 }],
      [{ button: 'left', hold: 61 }], [{ wait: 0 }], [{ wait: Number.NaN }], [{ stick: 'left_x' }], [{ stick: 'left_x', value: 1.5 }], [{ button: 'left', x: 1281 }],
      [{ y: -1 }], [{ x: -1 }], [{ button: 'left', y: 721 }], [{ key: 'MouseX' }], [{ key: 'ThumbMouseButton' }], [{ key: 'W', down: true }],
      [{ kind: 'mouse_button', x: 1, y: 2 }], [{ type: 'press', key: 'W' }],
    ]
    for (const events of refused) expect(() => gameEvents(events, SIZE), JSON.stringify(events)).toThrow(expect.objectContaining({ code: 'UNREAL_ARGUMENT' }))
  })
})
