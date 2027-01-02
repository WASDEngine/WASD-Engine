/**
 * Validation of input events at the tool and Remote boundaries, completion of the events that tool calls leave
 * incomplete, and mapping of agent coordinates from screenshot pixels to game window pixels.
 * @module @deepseek-ai/dsh-godot/src/input
 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import { GODOT_ERROR } from './errors.ts'
import type { ScreenshotFrame } from './runs.ts'
import type { GodotInputEvent } from './types.ts'

// Zod 4 numbers exclude NaN and the infinities.
const coordinate = z.number()
const hold = z.number().min(0).optional()
const device = z.number().int().min(0).optional()
const modifiers = {
  shift: z.boolean().optional(),
  ctrl: z.boolean().optional(),
  alt: z.boolean().optional(),
  meta: z.boolean().optional(),
}

const seconds = z.number().min(0)
/** The wait after an event, which only a tool call may give beside the event's own fields; see {@link parseInputEvents}. */
const wait = seconds.optional()

const WaitEvent = z.strictObject({ wait: seconds })

/** The mouse buttons in the order of Godot's `MouseButton` numbers, which start at 1. */
const MOUSE_BUTTONS = ['left', 'right', 'middle', 'wheel_up', 'wheel_down', 'wheel_left', 'wheel_right'] as const

/** The event kinds without a mouse position, which tool calls and the Game tab give alike. */
const OTHER_KINDS = [
  z.strictObject({
    kind: z.literal('key'), key: z.string().min(1).optional(), keycode: z.number().int().positive().optional(), pressed: z.boolean(),
    echo: z.boolean().optional(), unicode: z.number().int().min(0).optional(), hold, wait, ...modifiers,
  }).refine(event => event.key !== undefined || event.keycode !== undefined, 'a key event needs key or keycode'),
  z.strictObject({ kind: z.literal('text'), text: z.string().min(1), wait }),
  z.strictObject({ kind: z.literal('action'), action: z.string().min(1), pressed: z.boolean(), strength: z.number().min(0).max(1).optional(), hold, wait }),
  z.strictObject({ kind: z.literal('joy_button'), device, button: z.number().int().min(0), pressed: z.boolean(), hold, wait }),
  z.strictObject({ kind: z.literal('joy_axis'), device, axis: z.number().int().min(0), value: z.number().min(-1).max(1), wait }),
  z.strictObject({ kind: z.literal('focus'), focused: z.boolean() }),
] as const

const MouseButton = z.strictObject({
  kind: z.literal('mouse_button'), button: z.enum(MOUSE_BUTTONS), pressed: z.boolean(), x: coordinate, y: coordinate, double: z.boolean().optional(),
  factor: z.number().optional(), hold, wait, ...modifiers,
})
const MouseMotion = z.strictObject({
  kind: z.literal('mouse_motion'), x: coordinate, y: coordinate, dx: coordinate.optional(), dy: coordinate.optional(), wait, ...modifiers,
})

const KindEvent = z.discriminatedUnion('kind', [...OTHER_KINDS, MouseButton, MouseMotion])

const maybePlaced = { x: coordinate.optional(), y: coordinate.optional() }
const placedWhole = (event: { readonly x?: number | undefined; readonly y?: number | undefined }): boolean =>
  (event.x === undefined) === (event.y === undefined)

/** The events of a tool call once {@link completed}, whose mouse events may give no position. */
const ToolKindEvent = z.discriminatedUnion('kind', [
  ...OTHER_KINDS,
  MouseButton.extend(maybePlaced).refine(placedWhole, 'give x and y together'),
  MouseMotion.extend(maybePlaced)
    .refine(placedWhole, 'give x and y together')
    .refine(event => event.x !== undefined || event.dx !== undefined || event.dy !== undefined, 'a mouse_motion event needs x and y, or dx or dy'),
], { error: 'name one of key, text, mouse_button, mouse_motion, action, joy_button, joy_axis, or give wait alone' })

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
type PointerEvent = Extract<GodotInputEvent, { readonly kind: 'mouse_button' | 'mouse_motion' }>

/** A mouse button or motion that a tool call gives without a position; {@link placePointer} gives it one. */
export type UnplacedPointerEvent = DistributiveOmit<PointerEvent, 'x' | 'y'> & { readonly x?: number; readonly y?: number }

/** An event of a sequence for the running game; one that also gives `wait` holds back the event after it for that many seconds. */
export type SequenceEvent = GodotInputEvent & { readonly wait?: number }

/** An input event as a tool call gives it: an event of a sequence, or a mouse event without a position. */
export type ToolInputEvent = SequenceEvent | (UnplacedPointerEvent & { readonly wait?: number })

/** Seconds that a key or button stays down when a tool call presses it without saying until when: a tap. */
const TAP_SECONDS = 0.1

/** The kinds of events that press or release a key, a button, or an action. */
const PRESS_KINDS: ReadonlySet<unknown> = new Set(['key', 'mouse_button', 'action', 'joy_button'])

/** The kind of an event that gives none, by a field that only this kind has. */
const KIND_BY_FIELD = { key: 'key', keycode: 'key', text: 'text', action: 'action', axis: 'joy_axis' } as const

/** What calls name the seconds of a wait besides `wait`. */
const WAIT_NAMES = ['seconds', 'duration', 'duration_seconds', 'time'] as const

/** The names among them that leave the unit open, which other tools read as milliseconds. */
const UNITLESS_NAMES: ReadonlySet<string> = new Set(['duration', 'time'])

/** The longest wait by such a name that counts as seconds: a longer one, such as 16 or 500, more likely gives milliseconds. */
const UNITLESS_SECONDS = 10

/**
 * What another name of a kind says: the kind, and fields that the event may then leave out.
 */
type NamedKind = readonly [kind: string, fields?: { readonly button?: string; readonly pressed?: boolean }]

/**
 * The kinds of events by their other names, without what sets words apart: Godot's input event classes, and the actions
 * of browser tools, some of which also say whether a key or button goes down or up.
 */
const KIND_NAMES: ReadonlyMap<string, NamedKind> = new Map<string, NamedKind>([
  ['mousebutton', ['mouse_button']],
  ['mousemotion', ['mouse_motion']],
  ['mousemove', ['mouse_motion']],
  ['click', ['mouse_button', { button: 'left' }]],
  ['mouseclick', ['mouse_button', { button: 'left' }]],
  ['leftclick', ['mouse_button', { button: 'left' }]],
  ['rightclick', ['mouse_button', { button: 'right' }]],
  ['mousedown', ['mouse_button', { button: 'left', pressed: true }]],
  ['mouseup', ['mouse_button', { button: 'left', pressed: false }]],
  ['keypress', ['key']],
  ['keydown', ['key', { pressed: true }]],
  ['keyup', ['key', { pressed: false }]],
  ['type', ['text']],
  ['actionpress', ['action', { pressed: true }]],
  ['actionrelease', ['action', { pressed: false }]],
  ['joybutton', ['joy_button']],
  ['joypadbutton', ['joy_button']],
  ['gamepadbutton', ['joy_button']],
  ['joyaxis', ['joy_axis']],
  ['joypadmotion', ['joy_axis']],
  ['gamepadaxis', ['joy_axis']],
  ['sleep', ['wait']],
])

/**
 * The kind that a name means.
 * @param name - the kind as the call names it, such as `InputEventMouseButton` or `key_down`.
 * @returns the kind, and what its name says of the event's fields; an unknown name as it is, for the validation to refuse.
 */
function namedKind(name: string): NamedKind {
  const words = name.toLowerCase().replaceAll(/[\s_-]+/gu, '').replace(/^inputevent/u, '')
  return KIND_NAMES.get(words) ?? [words]
}

/**
 * The kind that the fields of an event without `kind` name.
 * @param event - the event.
 * @returns the kind, `wait` for a number of seconds alone, or undefined when the fields name none or belong to several kinds.
 */
function kindOf(event: Readonly<Record<string, unknown>>): string | undefined {
  const kinds = new Set<string>(Object.entries(KIND_BY_FIELD).flatMap(([field, kind]) => event[field] === undefined ? [] : [kind]))
  const moved = ['x', 'y', 'dx', 'dy'].some(field => event[field] !== undefined)
  // A button's number without a position may be the mouse's or a joypad's.
  if (typeof event.button === 'string' || (event.button !== undefined && moved)) kinds.add('mouse_button')
  if (kinds.size === 0 && moved) return 'mouse_motion'
  if (kinds.size === 0 && Object.keys(event).length === 1 && WAIT_NAMES.some(name => event[name] !== undefined)) return 'wait'
  return kinds.size === 1 ? [...kinds][0] : undefined
}

/** The fields of an event by what other tools and Godot call them. */
const OTHER_FIELDS: ReadonlyMap<string, string> = new Map([
  ['type', 'kind'], ['event', 'kind'], ['button_index', 'button'], ['physical_keycode', 'keycode'], ['double_click', 'double'],
  ['axis_value', 'value'],
])

/** Godot's fields for what an event has in two: the position and the relative motion of the mouse. */
const PAIRS: ReadonlyMap<string, readonly [string, string]> = new Map([['position', ['x', 'y']], ['relative', ['dx', 'dy']]])

const Pair = z.union([
  z.tuple([coordinate, coordinate]), z.strictObject({ x: coordinate, y: coordinate }).transform(({ x, y }): [number, number] => [x, y]),
])

/**
 * A wait in the schema's words: without a kind, and with its seconds as `wait`, also when the call gives none.
 * @param event - the event as the call gives it.
 * @param index - the event's place in the call, for the refusal.
 * @returns the wait.
 * @throws {GodotInputError} for a length that may be meant in milliseconds.
 */
function waitOf({ kind: _kind, ...event }: Readonly<Record<string, unknown>>, index: number): Record<string, unknown> {
  const name = event.wait === undefined ? WAIT_NAMES.find(other => event[other] !== undefined) : undefined
  if (name === undefined) return { wait: undefined, ...event }
  const { [name]: length, ...others } = event
  if (UNITLESS_NAMES.has(name) && typeof length === 'number' && length > UNITLESS_SECONDS) {
    throw new GodotInputError(`events[${index}] is invalid: ${name}: waits are in seconds: give wait: ${length / 1000} for ${length} ms, or wait: ${length} for ${length} s.`)
  }
  return { ...others, wait: length }
}

/**
 * A tool call's event with what the call left out, and in the schema's words where the call used others: `type` for
 * `kind`, {@link KIND_NAMES} for the kinds, Godot's names of some fields, and Godot's number of a mouse button for its
 * name. An event without a kind gets the one that its fields name, and a key, button, or action without `pressed` is
 * pressed and released after `hold` or {@link TAP_SECONDS}.
 * @param given - the event as the call gives it.
 * @param index - the event's place in the call, for a refusal.
 * @returns the completed event, or `given` itself when it is no object. What is wrong with it stays, for the validation to name.
 * @throws {GodotInputError} for a wait that may be meant in milliseconds.
 */
function completed(given: unknown, index: number): unknown {
  if (typeof given !== 'object' || given === null || Array.isArray(given)) return given
  const names = new Set(Object.keys(given))
  const event: Record<string, unknown> = Object.fromEntries(Object.entries(given).flatMap(([name, value]): [string, unknown][] => {
    const [first, second] = PAIRS.get(name) ?? []
    const pair = Pair.safeParse(value)
    if (first !== undefined && second !== undefined && pair.success && !names.has(first) && !names.has(second)) {
      return [[first, pair.data[0]], [second, pair.data[1]]]
    }
    const field = OTHER_FIELDS.get(name)
    return [[field === undefined || names.has(field) ? name : field, value]]
  }))
  const [kind, fields] = typeof event.kind === 'string' ? namedKind(event.kind) : [event.kind ?? kindOf(event)]
  if (kind === 'wait') return waitOf(event, index)
  if (kind === undefined) return event
  event.kind = kind
  for (const [name, value] of Object.entries(fields ?? {})) event[name] ??= value
  if (kind === 'mouse_button' && typeof event.button === 'number') event.button = MOUSE_BUTTONS[event.button - 1] ?? event.button
  if (PRESS_KINDS.has(kind) && event.pressed === undefined) {
    event.pressed = true
    event.hold ??= TAP_SECONDS
  }
  return event
}

/** An input event, or another argument of a call, that fails validation. Its code is `GODOT_ARGUMENT`. */
export class GodotInputError extends HarnessError {
  override name = 'GodotInputError'

  /**
   * @param message - why, for the model.
   * @param options - the failure that caused it.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, GODOT_ERROR.argument, options)
  }
}

/**
 * Validate events from the Game tab, which gives a wait only as an event of its own.
 * @param events - candidate events.
 * @param limit - most events accepted.
 * @returns the events.
 * @throws {GodotInputError} naming the first invalid event and field.
 */
export function parseInputEvents(events: readonly unknown[], limit: number): GodotInputEvent[] {
  // Zod types absent optional fields as `| undefined`; parsed objects omit them, as GodotInputEvent requires.
  return parseEvents(events, limit, event => 'wait' in event ? WaitEvent : KindEvent).map(event => event as GodotInputEvent)
}

/**
 * Complete and validate the events of a tool call ({@link completed}). A mouse button or motion may give no `x` and `y`
 * ({@link placePointer} places it), and an event may also give `wait`, which holds back the event after it.
 * @param events - candidate events.
 * @param limit - most events accepted.
 * @returns the events.
 * @throws {GodotInputError} naming the first invalid event and field.
 */
export function parseToolInputEvents(events: readonly unknown[], limit: number): ToolInputEvent[] {
  // Zod types absent optional fields as `| undefined`; parsed objects omit them, as ToolInputEvent requires.
  return parseEvents(events.map(completed), limit, event => 'wait' in event && !('kind' in event) ? WaitEvent : ToolKindEvent)
    .map(event => event as ToolInputEvent)
}

/**
 * Validate events, each with the schema that its fields call for.
 * @param events - candidate events.
 * @param limit - most events accepted.
 * @param schemaOf - the schema of an event.
 * @returns the events.
 * @throws {GodotInputError} naming the first invalid event and field.
 */
function parseEvents<S extends z.ZodType>(events: readonly unknown[], limit: number, schemaOf: (event: object) => S): Array<z.infer<S>> {
  if (events.length === 0) throw new GodotInputError('events must contain at least one event.')
  if (events.length > limit) throw new GodotInputError(`events may contain at most ${limit} events; split the sequence into several calls.`)
  return events.map((event, index) => {
    const parsed = schemaOf(typeof event === 'object' && event !== null ? event : {}).safeParse(event)
    if (!parsed.success) {
      const problems = parsed.error.issues.map(issue => issue.path.length === 0 ? issue.message : `${issue.path.join('.')}: ${issue.message}`)
      throw new GodotInputError(`events[${index}] is invalid: ${problems.join('; ')}`)
    }
    return parsed.data
  })
}

/** A game window size in pixels. */
export interface WindowSize {
  /** Width in pixels. */
  readonly width: number
  /** Height in pixels. */
  readonly height: number
}

/** Largest window side Godot renders: its maximum texture size. */
const MAX_WINDOW_SIDE = 16_384

/**
 * Validate the window size of a run request.
 * @param width - requested width in pixels, or undefined.
 * @param height - requested height in pixels, or undefined.
 * @returns the size, or undefined when neither is given.
 * @throws {GodotInputError} when only one is given or either is not an integer from 1 to 16384.
 */
export function parseWindowSize(width: number | undefined, height: number | undefined): WindowSize | undefined {
  if (width === undefined && height === undefined) return undefined
  if (width === undefined || height === undefined) throw new GodotInputError('Give width and height together.')
  for (const side of [width, height]) {
    if (!Number.isInteger(side) || side < 1 || side > MAX_WINDOW_SIDE) {
      throw new GodotInputError(`width and height must be integers from 1 to ${MAX_WINDOW_SIDE}.`)
    }
  }
  return { width, height }
}

/**
 * Whether any event carries a pointer position or motion.
 * @param events - validated events.
 * @returns true when a mouse button or motion event is present.
 */
export function hasPointerEvents(events: readonly ToolInputEvent[]): boolean {
  return events.some(event => 'kind' in event && (event.kind === 'mouse_button' || event.kind === 'mouse_motion'))
}

/**
 * Whether any event names a pointer position.
 * @param events - validated events.
 * @returns true when a mouse button or motion event with `x` and `y` is present.
 */
export function hasPointerPositions(events: readonly ToolInputEvent[]): boolean {
  return events.some(event => 'kind' in event && (event.kind === 'mouse_button' || event.kind === 'mouse_motion') && event.x !== undefined)
}

/**
 * Map pointer coordinates from a screenshot's pixels to game window pixels; a screenshot of a region of the window
 * maps into that region. Relative motion scales without the region's offset.
 * @param events - validated events in screenshot pixels.
 * @param frame - the screenshot they refer to.
 * @returns the events in window pixels.
 */
export function screenshotToWindow(events: readonly GodotInputEvent[], frame: ScreenshotFrame): GodotInputEvent[]

/**
 * Map the pointer coordinates of a tool call's events from a screenshot's pixels to game window pixels.
 * @param events - validated events in screenshot pixels, mouse events possibly without a position.
 * @param frame - the screenshot they refer to.
 * @returns the events in window pixels; a mouse event without a position keeps none.
 */
export function screenshotToWindow(events: readonly ToolInputEvent[], frame: ScreenshotFrame): ToolInputEvent[]

export function screenshotToWindow(events: readonly ToolInputEvent[], frame: ScreenshotFrame): ToolInputEvent[] {
  const scaleX = (frame.regionWidth ?? frame.windowWidth) / frame.width
  const scaleY = (frame.regionHeight ?? frame.windowHeight) / frame.height
  const left = frame.x ?? 0
  const top = frame.y ?? 0
  return events.map((event) => {
    if (!('kind' in event) || (event.kind !== 'mouse_button' && event.kind !== 'mouse_motion')) return event
    const position = event.x === undefined || event.y === undefined ? {} : { x: left + event.x * scaleX, y: top + event.y * scaleY }
    if (event.kind === 'mouse_button') return { ...event, ...position }
    return {
      ...event,
      ...position,
      ...event.dx === undefined ? {} : { dx: event.dx * scaleX },
      ...event.dy === undefined ? {} : { dy: event.dy * scaleY },
    }
  })
}

/** Where the mouse is in the game window, in window pixels. */
export interface PointerPosition {
  /** Pixels from the left edge. */
  readonly x: number
  /** Pixels from the top edge. */
  readonly y: number
}

/**
 * Give each mouse event without a position the one where the mouse is then: where the events before it left it, moved by
 * the event's own relative motion.
 * @param events - events in window pixels.
 * @param window - the game window's size.
 * @param start - where the mouse is before the first event. Without it the mouse is at the window's center, and stays
 *   there until an event names a position, as in a game that captures the mouse.
 * @returns the events, each mouse event with a position.
 */
export function placePointer(events: readonly ToolInputEvent[], window: WindowSize, start?: PointerPosition): SequenceEvent[] {
  let pointer = start
  return events.map((event): SequenceEvent => {
    if (!('kind' in event) || (event.kind !== 'mouse_button' && event.kind !== 'mouse_motion')) return event
    const { x, y } = event
    if (x !== undefined && y !== undefined) {
      pointer = { x, y }
    } else if (pointer !== undefined && event.kind === 'mouse_motion') {
      pointer = { x: pointer.x + (event.dx ?? 0), y: pointer.y + (event.dy ?? 0) }
    }
    return { ...event, ...pointer ?? { x: window.width / 2, y: window.height / 2 } }
  })
}

/**
 * Where a sequence of events leaves the mouse.
 * @param events - events in window pixels.
 * @param delivered - how many events the game received before the sequence ended.
 * @returns the position of the last delivered mouse event, or undefined without one.
 */
export function pointerAfter(events: readonly GodotInputEvent[], delivered = events.length): PointerPosition | undefined {
  for (let i = Math.min(delivered, events.length) - 1; i >= 0; i--) {
    const event = events[i]
    if (event !== undefined && 'kind' in event && (event.kind === 'mouse_button' || event.kind === 'mouse_motion')) {
      return { x: event.x, y: event.y }
    }
  }
  return undefined
}

/**
 * Split each event that also gives `wait` into the event and the wait after it, for a game whose harness takes them apart.
 * @param events - the events of a sequence.
 * @returns the same sequence without events that also wait.
 */
export function separateWaits(events: readonly SequenceEvent[]): GodotInputEvent[] {
  return events.flatMap((event): GodotInputEvent[] => {
    if (!('kind' in event) || event.wait === undefined) return [event]
    const { wait, ...rest } = event
    return [rest, { wait }]
  })
}
