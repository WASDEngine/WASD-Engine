/**
 * Input validation names the first invalid event, and completes the events that a tool call leaves incomplete;
 * screenshot coordinates scale to window pixels, and a mouse event without a position gets the mouse's.
 */
import { describe, expect, it } from 'vitest'
import {
  GodotInputError, hasPointerEvents, hasPointerPositions, parseInputEvents, parseToolInputEvents, placePointer, pointerAfter,
  screenshotToWindow, separateWaits,
} from '../src/input.ts'

describe('parseInputEvents', () => {
  it('accepts every event kind', () => {
    const events = [
      { wait: 0.5 },
      { kind: 'key', key: 'W', pressed: true, hold: 0.2, shift: true },
      { kind: 'key', keycode: 69, pressed: false, echo: false, unicode: 101 },
      { kind: 'text', text: 'hi' },
      { kind: 'mouse_button', button: 'left', pressed: true, x: 1, y: 2, double: true, factor: 1 },
      { kind: 'mouse_motion', x: 3, y: 4, dx: 1, dy: -1 },
      { kind: 'action', action: 'ui_accept', pressed: true, strength: 0.5 },
      { kind: 'joy_button', device: 0, button: 1, pressed: true },
      { kind: 'joy_axis', axis: 0, value: -1 },
      { kind: 'focus', focused: false },
    ]
    expect(parseInputEvents(events, 16)).toEqual(events)
  })

  it.each([
    [[], 'at least one event'],
    [[{ wait: 1 }, { wait: 1 }], 'at most 1 events'],
  ])('bounds the number of events: %j', (events, message) => {
    expect(() => parseInputEvents(events, 1)).toThrow(message)
  })

  it.each([
    [{ kind: 'key', pressed: true }, 'events[0] is invalid: a key event needs key or keycode'],
    [{ kind: 'key', key: 'W' }, 'events[0] is invalid: pressed:'],
    [{ kind: 'mouse_button', button: 'side', pressed: true, x: 0, y: 0 }, 'button:'],
    [{ kind: 'teleport' }, 'events[0] is invalid'],
    [{ wait: -1 }, 'wait:'],
    [{ wait: 1, kind: 'key' }, 'events[0] is invalid'],
    ['W', 'events[0] is invalid'],
  ])('rejects %j', (event, message) => {
    expect(() => parseInputEvents([event], 4)).toThrow(GodotInputError)
    expect(() => parseInputEvents([event], 4)).toThrow(message)
  })
})

describe('parseToolInputEvents', () => {
  const tap = { pressed: true, hold: 0.1 }

  it.each([
    ['a key without pressed as a tap', { kind: 'key', key: 'Space' }, { kind: 'key', key: 'Space', ...tap }],
    ['a button without pressed as a press until its hold ends', { kind: 'mouse_button', button: 'left', hold: 0.5 }, { kind: 'mouse_button', button: 'left', pressed: true, hold: 0.5 }],
    ['an action without pressed as a tap', { kind: 'action', action: 'jump' }, { kind: 'action', action: 'jump', ...tap }],
    ['a joypad button without pressed as a tap', { kind: 'joy_button', button: 0 }, { kind: 'joy_button', button: 0, ...tap }],
    ['a press without hold as one that stays down', { kind: 'key', key: 'W', pressed: true }, { kind: 'key', key: 'W', pressed: true }],
    ['a release', { kind: 'joy_button', button: 1, pressed: false }, { kind: 'joy_button', button: 1, pressed: false }],
    ['type as kind', { type: 'text', text: 'hi' }, { kind: 'text', text: 'hi' }],
    ['the number of a mouse button', { kind: 'mouse_button', button_index: 2, pressed: false, x: 1, y: 2 }, { kind: 'mouse_button', button: 'right', pressed: false, x: 1, y: 2 }],
    ['the number of a joypad button', { kind: 'joy_button', button_index: 3, pressed: false }, { kind: 'joy_button', button: 3, pressed: false }],
    ['a key without kind', { key: 'W', pressed: false }, { kind: 'key', key: 'W', pressed: false }],
    ['a keycode without kind', { keycode: 32, unicode: 32, pressed: false }, { kind: 'key', keycode: 32, unicode: 32, pressed: false }],
    ['a text without kind', { text: 'hi' }, { kind: 'text', text: 'hi' }],
    ['an action without kind', { action: 'jump', pressed: false }, { kind: 'action', action: 'jump', pressed: false }],
    ['a joypad axis without kind', { axis: 0, value: -1 }, { kind: 'joy_axis', axis: 0, value: -1 }],
    ['a named button without kind', { button: 'wheel_up' }, { kind: 'mouse_button', button: 'wheel_up', ...tap }],
    ['a numbered button at a position without kind', { button: 1, x: 1, y: 2 }, { kind: 'mouse_button', button: 'left', x: 1, y: 2, ...tap }],
    ['a motion without kind', { dx: 4 }, { kind: 'mouse_motion', dx: 4 }],
    ['a wait of the kind wait', { kind: 'wait', wait: 1 }, { wait: 1 }],
    ['a wait that names its seconds otherwise', { kind: 'wait', seconds: 0.5 }, { wait: 0.5 }],
    ['seconds alone as a wait', { duration: 2 }, { wait: 2 }],
    ['a wait by another name', { type: 'sleep', time: 1 }, { wait: 1 }],
    ['a long wait whose name says the unit', { type: 'wait', duration_seconds: 60 }, { wait: 60 }],
    ['Godot\'s class of a key event', { type: 'InputEventKey', physical_keycode: 87, pressed: true }, { kind: 'key', keycode: 87, pressed: true }],
    ['Godot\'s class and fields of a mouse button', { type: 'InputEventMouseButton', button_index: 1, position: [10, 20], double_click: true, pressed: true }, { kind: 'mouse_button', button: 'left', x: 10, y: 20, double: true, pressed: true }],
    ['Godot\'s class and fields of a mouse motion', { type: 'InputEventMouseMotion', position: { x: 10, y: 20 }, relative: [1, -2] }, { kind: 'mouse_motion', x: 10, y: 20, dx: 1, dy: -2 }],
    ['Godot\'s class and fields of a joypad axis', { event: 'InputEventJoypadMotion', axis: 0, axis_value: -1 }, { kind: 'joy_axis', axis: 0, value: -1 }],
    ['Godot\'s class of a joypad button', { type: 'InputEventJoypadButton', button_index: 0 }, { kind: 'joy_button', button: 0, ...tap }],
    ['a click', { type: 'click', x: 1, y: 2 }, { kind: 'mouse_button', button: 'left', x: 1, y: 2, ...tap }],
    ['a click of a named button', { type: 'mouse_click', button: 'right', hold: 1 }, { kind: 'mouse_button', button: 'right', pressed: true, hold: 1 }],
    ['a right click', { type: 'right-click', x: 1, y: 2 }, { kind: 'mouse_button', button: 'right', x: 1, y: 2, ...tap }],
    ['a mouse button that goes up', { type: 'mouse_up', x: 1, y: 2 }, { kind: 'mouse_button', button: 'left', x: 1, y: 2, pressed: false }],
    ['a mouse move', { type: 'mouseMove', x: 1, y: 2 }, { kind: 'mouse_motion', x: 1, y: 2 }],
    ['a key press as a tap', { type: 'key_press', key: 'W' }, { kind: 'key', key: 'W', ...tap }],
    ['a key that goes down', { type: 'keydown', key: 'W' }, { kind: 'key', key: 'W', pressed: true }],
    ['a key that goes up', { type: 'key_up', key: 'W' }, { kind: 'key', key: 'W', pressed: false }],
    ['typing', { type: 'type', text: 'hi' }, { kind: 'text', text: 'hi' }],
    ['the release of an action', { type: 'action_release', action: 'jump' }, { kind: 'action', action: 'jump', pressed: false }],
    ['an event that also waits', { key: 'E', wait: 0.5 }, { kind: 'key', key: 'E', wait: 0.5, ...tap }],
  ])('reads %s', (_what, given, event) => {
    expect(parseToolInputEvents([given], 1)).toEqual([event])
  })

  const kinds = 'kind: name one of key, text, mouse_button, mouse_motion, action, joy_button, joy_axis, or give wait alone'
  it.each([
    ['no field at all', {}, kinds],
    ['an unknown kind', { kind: 'gamepad', button: 0 }, kinds],
    ['a number that may be a mouse or a joypad button', { button: 0, pressed: true }, kinds],
    ['fields of two kinds', { key: 'W', action: 'jump' }, kinds],
    ['a wait of the kind wait with other fields', { kind: 'wait', wait: 1, key: 'W' }, 'Unrecognized key: "key"'],
    ['a wait without its seconds', { kind: 'wait', frames: 10 }, 'wait: Invalid input: expected number, received undefined; Unrecognized key: "frames"'],
    ['seconds beside fields of an unknown event', { seconds: 1, target: 'Door' }, kinds],
    ['a wait that may be in milliseconds', { type: 'wait', duration: 500 }, 'duration: waits are in seconds: give wait: 0.5 for 500 ms, or wait: 500 for 500 s.'],
    ['such a wait without a kind', { time: 16 }, 'time: waits are in seconds: give wait: 0.016 for 16 ms, or wait: 16 for 16 s.'],
    ['a position of three numbers', { type: 'click', position: [1, 2, 3] }, 'Unrecognized key: "position"'],
    ['a position that is given twice', { type: 'click', position: [1, 2], x: 1, y: 2 }, 'Unrecognized key: "position"'],
    ['a field that no event has', { key: 'W', timeout: 3 }, 'Unrecognized key: "timeout"'],
    ['kind and type at once', { kind: 'key', type: 'text', key: 'W' }, 'Unrecognized key: "type"'],
    ['a mouse button beyond those of Godot', { kind: 'mouse_button', button: 9 }, 'button:'],
    ['half of a position', { kind: 'mouse_button', button: 'left', x: 1 }, 'give x and y together'],
    ['a motion to nowhere', { kind: 'mouse_motion' }, 'a mouse_motion event needs x and y, or dx or dy'],
    ['a negative wait after an event', { key: 'W', wait: -1 }, 'wait:'],
    ['what is no object', 'W', kinds.slice('kind: '.length)],
  ])('refuses %s', (_what, given, message) => {
    expect(() => parseToolInputEvents([{ wait: 0 }, given], 2)).toThrow(GodotInputError)
    expect(() => parseToolInputEvents([{ wait: 0 }, given], 2)).toThrow(`events[1] is invalid: ${message}`)
  })

  it('leaves the call\'s own events as they are', () => {
    const given = { type: 'key', key: 'W' }
    parseToolInputEvents([given], 1)
    expect(given).toEqual({ type: 'key', key: 'W' })
  })

  it('separates an event from its wait', () => {
    const events = placePointer(parseToolInputEvents([{ wait: 0.2 }, { key: 'W', pressed: true, wait: 0.5 }, { key: 'W', pressed: false }], 3), { width: 2, height: 2 })
    expect(separateWaits(events)).toEqual([
      { wait: 0.2 }, { kind: 'key', key: 'W', pressed: true }, { wait: 0.5 }, { kind: 'key', key: 'W', pressed: false },
    ])
  })
})

describe('the mouse without a position', () => {
  const window = { width: 640, height: 360 }
  const button = { kind: 'mouse_button', button: 'left', pressed: true }
  const positions = (events: readonly unknown[], start?: { readonly x: number; readonly y: number }) =>
    placePointer(parseToolInputEvents(events, 9), window, start).map(event => 'x' in event ? [event.x, event.y] : [])

  it('stays at the window\'s center until an event names a position', () => {
    expect(positions([button, { dx: 9 }, button, { wait: 1 }, { x: 10, y: 20 }, button, { dx: 5, dy: -2 }, button, { dy: 1 }]))
      .toEqual([[320, 180], [320, 180], [320, 180], [], [10, 20], [10, 20], [15, 18], [15, 18], [15, 19]])
  })

  it('starts where the events before the sequence left it', () => {
    expect(positions([button, { dx: 9 }, button], { x: 1, y: 2 })).toEqual([[1, 2], [10, 2], [10, 2]])
    const events = placePointer(parseToolInputEvents([{ x: 3, y: 4 }, { ...button, x: 5, y: 6 }, { wait: 1 }, { key: 'W' }], 4), window)
    expect(pointerAfter(events)).toEqual({ x: 5, y: 6 })
    expect(pointerAfter([{ wait: 1 }])).toBeUndefined()
  })

  it('needs no screenshot, whose scale applies to its relative motion alone', () => {
    const events = parseToolInputEvents([button, { dx: 3, dy: 4 }], 2)
    expect(hasPointerEvents(events)).toBe(true)
    expect(hasPointerPositions(events)).toBe(false)
    expect(hasPointerPositions(parseToolInputEvents([{ ...button, x: 0, y: 0 }], 1))).toBe(true)
    expect(screenshotToWindow(events, { runId: 'r', width: 320, height: 180, windowWidth: 640, windowHeight: 360 }))
      .toEqual([button, { kind: 'mouse_motion', dx: 6, dy: 8 }])
  })
})

describe('coordinates', () => {
  const frame = { runId: 'r', width: 320, height: 180, windowWidth: 640, windowHeight: 360 }

  it('scales pointer events from screenshot to window pixels', () => {
    const events = parseInputEvents([
      { wait: 1 },
      { kind: 'key', key: 'A', pressed: true },
      { kind: 'mouse_button', button: 'left', pressed: true, x: 10, y: 20 },
      { kind: 'mouse_motion', x: 1, y: 2, dx: 3, dy: 4 },
      { kind: 'mouse_motion', x: 5, y: 6 },
    ], 8)
    expect(screenshotToWindow(events, frame)).toEqual([
      { wait: 1 },
      { kind: 'key', key: 'A', pressed: true },
      { kind: 'mouse_button', button: 'left', pressed: true, x: 20, y: 40 },
      { kind: 'mouse_motion', x: 2, y: 4, dx: 6, dy: 8 },
      { kind: 'mouse_motion', x: 10, y: 12 },
    ])
    expect(hasPointerEvents(events)).toBe(true)
    expect(hasPointerEvents(parseInputEvents([{ wait: 1 }, { kind: 'text', text: 'x' }], 2))).toBe(false)
    expect(hasPointerEvents(parseInputEvents([{ kind: 'mouse_motion', x: 0, y: 0 }], 1))).toBe(true)
  })
})
