/**
 * The steps of `unreal_play`: each acts in the running game, waits, and takes its shot.
 * @module @deepseek-ai/dsh-unreal/src/play
 */
import type { GodotRun } from '@deepseek-ai/dsh-godot'
import type { InferValue } from '@deepseek-ai/dsh-tools'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { argumentError } from './errors.ts'
import { gameFailure, runConsole, runGamePython, type CodeReply } from './game.ts'
import { checkEvents, EVENT_SCHEMA, gameEvents, type EventArgs } from './input.ts'
import { windowCommand, windowEffect } from './launch.ts'
import { takeShot, type Shot } from './pictures.ts'
import { clip } from './report.ts'

/** Most steps of a call. */
const MAX_STEPS = 128

/** Most shots of a call, which share one image. */
const MAX_SHOTS = 16

/** Longest wait of a step, in seconds: as long as the steps of a call may take in all. */
const MAX_WAIT_SECONDS = 600

/** Most printed lines that a step's result keeps. */
const MAX_PRINTED = 10

/** Most characters of a step's value, and of each printed line. */
const VALUE_CHARS = 1500
const LINE_CHARS = 300

/** Frames that pass before a shot, so that it shows what the step did. */
const SHOT_FRAMES = 2

/** How code changes the running game, for the description of every tool that runs code there. */
export const SET_IN_GAME = 'set properties by assignment, such as pc.show_mouse_cursor = True: set_editor_property counts as an edit in the editor and resets parts of a running object.'

/** One step as a call gives it; it is open, as {@link checkSteps} takes another name for python and leaves out fields that no step has. */
export const STEP_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    label: { type: 'string', description: 'What the step tests, for the result.' },
    events: { type: 'array', items: EVENT_SCHEMA, description: 'Keys, mouse, gamepad, and text, as a player presses them.' },
    python: {
      type: 'string',
      description: 'Python code to run in the game, with unreal for the engine\'s module and world for the running world, such as to read or set up a state: '
        + `unreal.GameplayStatics.get_player_pawn(world, 0).get_actor_location(). The last expression is the step's value. In the game, ${SET_IN_GAME}`,
    },
    console: { type: 'string', description: 'A console command, such as stat unit.' },
    wait: { type: 'number', description: 'Seconds of game time to let pass after the action. Default: 0.' },
    shot: { oneOf: [{ type: 'boolean' }, { type: 'string' }], description: 'true takes a picture of the game after the wait; a string also labels the step.' },
  },
} as const

/** One step as a call gives it. */
export type StepArgs = InferValue<typeof STEP_SCHEMA>

/** The schema of what a wait did. */
export const WAITED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    seconds: { type: 'number', required: true, description: 'Game seconds that passed, or real seconds when realTime is true.' },
    realTime: { type: 'boolean', required: true, description: 'Whether the wait took real time, because the game was paused.' },
    timedOut: { type: 'boolean', required: true, description: 'Whether the wait ended at its real-time limit.' },
  },
} as const

/** What a wait did. */
export type Waited = InferValue<typeof WAITED_SCHEMA>

/** The schema of what a step did. */
export const STEP_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    label: { type: 'string' },
    value: { type: 'string', description: 'What the step\'s code returned, as JSON.' },
    printed: { type: 'array', required: true, items: { type: 'string' }, description: 'What the step and the game printed.' },
    waited: WAITED_SCHEMA,
    shot: { type: 'integer', description: 'The number of the step\'s picture.' },
    error: { type: 'string', description: 'Why the step failed, which ended the call.' },
  },
} as const

/** What a step did. */
export type StepResult = InferValue<typeof STEP_RESULT_SCHEMA>

/** One thing that a step does in the game. */
type StepAction =
  | { readonly kind: 'events'; readonly events: readonly EventArgs[] }
  | { readonly kind: 'python'; readonly code: string }
  | { readonly kind: 'console'; readonly command: string }
  | { readonly kind: 'wait'; readonly seconds: number }

/** A checked step. */
export interface PlayStep {
  readonly label?: string
  /** What the step does before its shot, in order. */
  readonly actions: readonly StepAction[]
  readonly shot: boolean
}

/** The checked steps of a call. */
export interface CheckedSteps {
  readonly steps: readonly PlayStep[]
  /** The names of the fields that no step has, which the call leaves out. */
  readonly leftOut: readonly string[]
}

/** The actions of a step by their fields; `code` is what Godot's play steps call theirs. */
const ACTIONS: ReadonlyMap<string, Exclude<StepAction['kind'], 'wait'>> = new Map([
  ['events', 'events'], ['python', 'python'], ['code', 'python'], ['console', 'console'],
])

/**
 * Check the steps of a call before anything starts.
 * @param steps - the steps as the call gives them.
 * @returns the checked steps. A step with one action does it and then waits; one with several does them in the order in
 *   which it gives them, its wait included.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for a step that cannot run, and for a field that no step has in a step without an
 *   action or a shot, since the field may say what the step was to do.
 */
export function checkSteps(steps: readonly StepArgs[]): CheckedSteps {
  if (steps.length === 0 || steps.length > MAX_STEPS) throw argumentError(`steps needs 1 to ${MAX_STEPS} steps.`)
  const leftOut = new Set<string>()
  const checked = steps.map((step, index): PlayStep => {
    try {
      const actions = stepActions(step)
      const foreign = Object.keys(step).filter(field => !ACTIONS.has(field) && !Object.hasOwn(STEP_SCHEMA.properties, field))
      const shot = typeof step.shot === 'string' ? step.shot.trim() !== '' : step.shot === true
      if (foreign.length > 0 && !shot && actions.every(action => action.kind === 'wait')) {
        throw argumentError(`a step has no field ${JSON.stringify(foreign[0])}; it takes ${Object.keys(STEP_SCHEMA.properties).join(', ')}.`)
      }
      for (const field of foreign) leftOut.add(field)
      const label = step.label ?? (typeof step.shot === 'string' && shot ? step.shot : undefined)
      return { ...label === undefined ? {} : { label }, actions, shot }
    } catch (error) {
      throw argumentError(`Step ${index + 1}: ${(error as Error).message}`)
    }
  })
  if (checked.filter(step => step.shot).length > MAX_SHOTS) throw argumentError(`A call takes at most ${MAX_SHOTS} shots.`)
  return { steps: checked, leftOut: [...leftOut] }
}

/**
 * Say which fields of a call's steps the call left out.
 * @param leftOut - the names of the fields, if there were any.
 * @returns one line, or none.
 */
export function describeLeftOut(leftOut: readonly string[] | undefined): string[] {
  return leftOut === undefined ? [] : [`Left out, since no step has such a field: ${leftOut.map(field => JSON.stringify(field)).join(', ')}.`]
}

/** The checked actions of a step, in the order in which they run. */
function stepActions(step: StepArgs): StepAction[] {
  // A step that fills in every field gives no events as an empty list.
  const fields = Object.keys(step).filter(field => ACTIONS.has(field) && step[field] !== undefined && !(field === 'events' && step.events?.length === 0))
  const ordered = fields.length > 1 ? Object.keys(step).filter(field => field === 'wait' || fields.includes(field)) : [...fields, 'wait']
  return ordered.flatMap((field): StepAction[] => {
    const kind = ACTIONS.get(field)
    if (kind === undefined) {
      const wait = step.wait ?? 0
      if (!(wait >= 0 && wait <= MAX_WAIT_SECONDS)) throw argumentError(`wait must be from 0 to ${MAX_WAIT_SECONDS} seconds.`)
      return wait === 0 ? [] : [{ kind: 'wait', seconds: wait }]
    }
    switch (kind) {
      case 'events': {
        const events = step.events as readonly EventArgs[]
        checkEvents(events)
        return [{ kind, events }]
      }
      case 'python': {
        const code = step[field]
        if (typeof code !== 'string') throw argumentError('python must be a string.')
        return [{ kind, code }]
      }
      case 'console': {
        const command = step.console as string
        const opened = windowCommand(command)
        if (opened !== undefined) throw argumentError(`the console command ${opened} ${windowEffect(opened)}, and Unreal runs without one.`)
        return [{ kind, command }]
      }
      /* v8 ignore next -- the kinds are closed; this retains compile-time exhaustiveness. */
      default: return assertNever(kind, 'unreal_play action')
    }
  })
}

/**
 * The seconds that the steps of a call take by themselves: their waits and those between their events.
 * @param steps - checked steps.
 * @returns the seconds.
 */
export function plannedSeconds(steps: readonly PlayStep[]): number {
  return steps.flatMap(step => step.actions).reduce((sum, action) => {
    if (action.kind === 'wait') return sum + action.seconds
    return sum + (action.kind === 'events' ? action.events.reduce((waits, event) => waits + (event.wait ?? 0), 0) : 0)
  }, 0)
}

/** The steps of one call in one game. */
export interface Playthrough {
  /** The running game. */
  readonly run: GodotRun
  /** Whether the caller sees pictures. */
  readonly pictures: boolean
  /** When the steps must have ended, in milliseconds since the epoch. */
  readonly deadline: number
  /** Cancellation of the call. */
  readonly cancelled: AbortSignal
}

/** What the steps of one call did. */
export interface Played {
  /** What each step did, with the failed one last. */
  readonly results: StepResult[]
  /** The shots, in order. */
  readonly shots: Shot[]
}

/**
 * Run steps in order until one fails or the time is over.
 * @param play - the game and the limits.
 * @param steps - checked steps.
 * @returns the results and the shots.
 */
export async function playSteps(play: Playthrough, steps: readonly PlayStep[]): Promise<Played> {
  const results: StepResult[] = []
  const shots: Shot[] = []
  const count = steps.filter(step => step.shot).length
  const limit = AbortSignal.timeout(Math.max(1, play.deadline - Date.now()))
  const signal = AbortSignal.any([play.cancelled, limit])
  const { run } = play
  const size = pictureSize(run)
  for (const step of steps) {
    const from = run.logs.lastSeq
    const replies: CodeReply[] = []
    let waited: Waited | undefined
    let shot: number | undefined
    let error: string | undefined
    try {
      for (const action of step.actions) {
        if (action.kind === 'wait') {
          waited = await passTime(run, action.seconds, signal)
          continue
        }
        const reply = await act(play, action, size, signal)
        if (reply !== undefined) replies.push(reply)
        error = reply?.error
        if (error !== undefined) break
      }
      if (error === undefined && step.shot) {
        await run.wait({ frames: SHOT_FRAMES }, signal)
        if (play.pictures) shot = shots.push(await takeShot(run, size, count, signal))
      }
    } catch (failure) {
      play.cancelled.throwIfAborted()
      error = limit.aborted ? 'The time for the steps is over.' : (await gameFailure(run, failure) as Error).message
    }
    // What the action printed, then what the game printed during the step: the action's output leaves out the lines that
    // the game's log holds.
    const printed = run.logs.filter(entry => entry.seq > from && entry.level === 'stdout').map(entry => entry.message)
    const lines = [...replies.flatMap(reply => reply.output), ...printed]
    const more = replies.reduce((sum, reply) => sum + (reply.droppedOutput ?? 0), Math.max(0, lines.length - MAX_PRINTED))
    const value = replies.findLast(reply => reply.value !== null)?.value
    results.push({
      ...step.label === undefined ? {} : { label: step.label },
      ...value === undefined ? {} : { value: clip(JSON.stringify(value), VALUE_CHARS) },
      printed: [...lines.slice(0, MAX_PRINTED).map(line => clip(line, LINE_CHARS)), ...more > 0 ? [`… ${more} more lines`] : []],
      ...waited === undefined ? {} : { waited },
      ...shot === undefined ? {} : { shot },
      ...error === undefined ? {} : { error: clip(error, VALUE_CHARS) },
    })
    if (error !== undefined) break
  }
  return { results, shots }
}

/**
 * Let game time pass, or real time while the game is paused, since paused game time does not pass.
 * @param run - the running game.
 * @param seconds - how long.
 * @param signal - cancellation.
 * @returns what the wait did.
 */
export async function passTime(run: GodotRun, seconds: number, signal: AbortSignal): Promise<Waited> {
  // The frame that takes a step's action may be the one that pauses the game.
  const { paused } = await run.wait({ frames: 1 }, signal)
  const reply = paused ? await run.input([{ wait: seconds }], signal) : await run.wait({ seconds }, signal)
  return { seconds: reply.seconds, realTime: paused, timedOut: reply.timedOut }
}

/**
 * Say what a wait did when it was not the game time that the call asked for.
 * @param waited - the wait, if there was one.
 * @returns one line, or none.
 */
export function describeWait(waited: Waited | undefined): string[] {
  if (waited === undefined || !(waited.realTime || waited.timedOut)) return []
  const seconds = waited.seconds.toFixed(2)
  return [waited.timedOut ? `The wait ended at its real-time limit after ${seconds} s of game time.` : `Waited ${seconds} s of real time; the game is paused.`]
}

/**
 * The size of a running game's picture.
 * @param run - the game, which told its size as it connected.
 * @returns the size in pixels.
 */
export function pictureSize(run: GodotRun): { readonly width: number; readonly height: number } {
  const { width, height } = run.view()
  return { width: width as number, height: height as number }
}

/** Do an action of a step in the game. */
async function act(
  { run, deadline }: Playthrough, action: Exclude<StepAction, { readonly kind: 'wait' }>, size: { readonly width: number; readonly height: number },
  signal: AbortSignal,
): Promise<CodeReply | undefined> {
  const left = Math.max(1, deadline - Date.now())
  if (action.kind === 'python') return await runGamePython(run, action.code, left, signal)
  if (action.kind === 'console') return await runConsole(run, action.command, left, signal)
  const events = gameEvents(action.events, size)
  const reply = await run.input(events, signal)
  if (!reply.timedOut) return undefined
  return { value: null, output: [], error: `The input reached its real-time limit after ${reply.events} of its ${events.length} events; the keys and buttons it held were released.` }
}
