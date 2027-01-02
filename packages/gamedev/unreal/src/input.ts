/**
 * The input events of a play step: their schema, and the events that the game receives.
 * @module @deepseek-ai/dsh-unreal/src/input
 */
import type { GodotInputEvent } from '@deepseek-ai/dsh-godot'
import type { InferValue } from '@deepseek-ai/dsh-tools'
import { argumentError } from './errors.ts'

/** Most events that the game receives for one step. */
const MAX_EVENTS = 256

/** Longest wait or hold of one event, in seconds. */
const MAX_SECONDS = 60

/** How long a key or a button stays down when the event names no time, in seconds. */
const TAP_SECONDS = 0.1

/** One input event as a call gives it. It is open, because {@link gameEvents} names a field that no event has, and takes a kind. */
export const EVENT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    key: { type: 'string', description: 'A key by its Unreal name, such as W, SpaceBar, LeftShift, Left, Enter, Escape, or Gamepad_FaceButton_Bottom. The mouse\'s buttons and wheel are button\'s.' },
    button: { type: 'string', enum: ['left', 'right', 'middle', 'wheel_up', 'wheel_down'], description: 'A mouse button or wheel step, at x and y.' },
    hold: { type: 'number', description: 'key, button: seconds to hold it down. Default: 0.1. The next event does not wait for the release.' },
    pressed: { type: 'boolean', description: 'key, button: true presses it until a later event with false releases it, instead of hold.' },
    x: { type: 'number', description: 'Mouse position in pixels of the game\'s picture, from the left. Default: the middle.' },
    y: { type: 'number', description: 'Mouse position from the top.' },
    dx: { type: 'number', description: 'Mouse movement to the right in pixels, such as to turn the camera.' },
    dy: { type: 'number', description: 'Mouse movement down in pixels.' },
    stick: { type: 'string', enum: ['left_x', 'left_y', 'right_x', 'right_y'], description: 'A gamepad stick\'s axis, moved to value.' },
    value: { type: 'number', description: 'stick: -1 to 1; 0 lets go.' },
    text: { type: 'string', description: 'Characters to type into a focused text field.' },
    wait: { type: 'number', description: 'Seconds until the next event, on its own or after what the event does.' },
  },
} as const

/** One input event as a call gives it. */
export type EventArgs = InferValue<typeof EVENT_SCHEMA>

/**
 * The kinds of Godot's events, which some calls name in `kind` or `type`, with the fields of which one says the same
 * here. Such a name changes nothing.
 */
const KIND_FIELDS: ReadonlyMap<unknown, readonly (keyof typeof EVENT_SCHEMA.properties)[]> = new Map([
  ['key', ['key']], ['mouse_button', ['button', 'key']], ['mouse_motion', ['x', 'y', 'dx', 'dy']], ['joy_axis', ['stick']], ['text', ['text']], ['wait', ['wait']],
])

/** The mouse buttons and wheel steps by Unreal's names for them, which are keys there too, in lower case. */
const MOUSE_BUTTON_KEYS: ReadonlyMap<string, NonNullable<EventArgs['button']>> = new Map([
  ['leftmousebutton', 'left'], ['rightmousebutton', 'right'], ['middlemousebutton', 'middle'], ['mousescrollup', 'wheel_up'], ['mousescrolldown', 'wheel_down'],
])

/** Unreal's names of the mouse's other buttons and its axes, which no event presses. */
const MOUSE_KEY = /^(?:thumbmousebutton2?|mouse(?:wheelaxis|x|y|2d))$/iu

/** The gamepad axes of the harness protocol, by the names of the schema. */
const STICKS = { left_x: 0, left_y: 1, right_x: 2, right_y: 3 } as const

function seconds(value: number, name: string): number {
  if (!(value > 0 && value <= MAX_SECONDS)) throw argumentError(`${name} must be more than 0 and at most ${MAX_SECONDS} seconds.`)
  return value
}

/** Refuse an event with a field that no event has, or with a kind that its fields do not say. */
function checkFields({ kind, type, ...event }: EventArgs): void {
  const takes = `it takes ${Object.keys(EVENT_SCHEMA.properties).join(', ')}.`
  const foreign = Object.keys(event).find(field => !Object.hasOwn(EVENT_SCHEMA.properties, field))
  if (foreign !== undefined) throw argumentError(`An event has no field ${JSON.stringify(foreign)}; ${takes}`)
  const named = kind ?? type
  if (named !== undefined && KIND_FIELDS.get(named)?.some(field => event[field] !== undefined) !== true) {
    throw argumentError(`An event needs no kind, and the fields of this one do not say ${JSON.stringify(named)}; ${takes}`)
  }
}

/** The events that the game receives for one event of a call: all that the event does at once, then its wait. */
function gameEvent(event: EventArgs, size: { readonly width: number; readonly height: number }): GodotInputEvent[] {
  checkFields(event)
  const { stick, text, wait, dx, dy } = event
  const mouseKey = MOUSE_BUTTON_KEYS.get(event.key?.toLowerCase() ?? '')
  const key = mouseKey === undefined ? event.key : undefined
  const button = event.button ?? mouseKey
  // A press with a hold ends by itself, whether or not the event also says that it is pressed.
  const press = event.pressed === undefined || (event.pressed && event.hold !== undefined)
    ? { pressed: true, hold: seconds(event.hold ?? TAP_SECONDS, 'hold') }
    : { pressed: event.pressed }
  const events: GodotInputEvent[] = []
  if (button !== undefined || event.x !== undefined || event.y !== undefined || dx !== undefined || dy !== undefined) {
    const x = event.x ?? size.width / 2
    const y = event.y ?? size.height / 2
    if (!(x >= 0 && x <= size.width && y >= 0 && y <= size.height)) {
      throw argumentError(`x and y must lie in the game's picture, ${size.width}x${size.height}.`)
    }
    if (button === undefined) events.push({ kind: 'mouse_motion', x, y, ...dx === undefined ? {} : { dx }, ...dy === undefined ? {} : { dy } })
    else events.push({ kind: 'mouse_button', button, x, y, ...button.startsWith('wheel') ? { pressed: true } : press })
  }
  if (key !== undefined) {
    if (MOUSE_KEY.test(key)) throw argumentError(`${key} is the mouse's: press a mouse button or turn the wheel with button at x and y, and move the mouse with x and y or dx and dy.`)
    events.push({ kind: 'key', key, ...press })
  }
  if (stick !== undefined) {
    const { value } = event
    if (value === undefined || !(value >= -1 && value <= 1)) throw argumentError('stick needs a value from -1 to 1.')
    events.push({ kind: 'joy_axis', axis: STICKS[stick], value })
  }
  if (text !== undefined) events.push({ kind: 'text', text })
  if (events.length === 0 && wait === undefined) {
    throw argumentError('Each event needs one of key, button, stick, text, wait, or a mouse movement with x and y or dx and dy.')
  }
  return wait === undefined || wait === 0 ? events : [...events, { wait: seconds(wait, 'wait') }]
}

/**
 * Check a step's events.
 * @param events - the events as the call gives them.
 * @param size - the size of the game's picture.
 * @returns the events that the game receives.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for an event that the game could not take.
 */
export function gameEvents(events: readonly EventArgs[], size: { readonly width: number; readonly height: number }): GodotInputEvent[] {
  const received = events.flatMap(event => gameEvent(event, size))
  if (received.length === 0 || received.length > MAX_EVENTS) {
    throw argumentError(`events needs 1 to ${MAX_EVENTS} events, where a wait beside what an event does counts as one more.`)
  }
  return received
}

/** A picture of no bounds, in which every position that is no less than 0 lies. */
const ANY_SIZE = { width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY } as const

/**
 * Check a step's events before the game runs, as far as that needs no size of its picture: all but whether their
 * positions lie in it, which {@link gameEvents} checks as the step runs.
 * @param events - the events as the call gives them.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for an event that the game could not take.
 */
export function checkEvents(events: readonly EventArgs[]): void {
  gameEvents(events, ANY_SIZE)
}
