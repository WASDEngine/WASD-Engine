/**
 * The steps of `unreal_play`: each does one thing in the running game, waits, and takes its shot.
 * @module @deepseek-ai/dsh-unreal/src/play
 */
import type { GodotRun } from '@deepseek-ai/dsh-godot'
import type { InferValue } from '@deepseek-ai/dsh-tools'
import { argumentError } from './errors.ts'
import { gameFailure, runConsole, runGamePython, type CodeReply } from './game.ts'
import { checkEvents, EVENT_SCHEMA, gameEvents } from './input.ts'
import { windowCommand, windowEffect } from './launch.ts'
import { takeShot, type Shot } from './pictures.ts'
import { clip } from './report.ts'

/** Most steps of a call. */
const MAX_STEPS = 32

/** Most shots of a call, which share one image. */
const MAX_SHOTS = 16

/** Longest wait of a step, in seconds. */
const MAX_WAIT_SECONDS = 120

/** Most printed lines that a step's result keeps. */
const MAX_PRINTED = 10

/** Most characters of a step's value, and of each printed line. */
const VALUE_CHARS = 1500
const LINE_CHARS = 300

/** Frames that pass before a shot, so that it shows what the step did. */
const SHOT_FRAMES = 2

/** How code changes the running game, for the description of every tool that runs code there. */
export const SET_IN_GAME = 'set properties by assignment, such as pc.show_mouse_cursor = True: set_editor_property counts as an edit in the editor and resets parts of a running object.'

/** One step as a call gives it. */
export const STEP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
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
    shot: { type: 'boolean', description: 'Take a picture of the game after the wait.' },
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

/**
 * Check the steps of a call before anything starts.
 * @param steps - the steps as the call gives them.
 * @throws {UnrealError} `UNREAL_ARGUMENT` for a step that cannot run.
 */
export function checkSteps(steps: readonly StepArgs[]): void {
  if (steps.length === 0 || steps.length > MAX_STEPS) throw argumentError(`steps needs 1 to ${MAX_STEPS} steps.`)
  if (steps.filter(step => step.shot === true).length > MAX_SHOTS) throw argumentError(`A call takes at most ${MAX_SHOTS} shots.`)
  for (const [index, step] of steps.entries()) {
    const actions = [step.events, step.python, step.console].filter(action => action !== undefined).length
    if (actions > 1) throw argumentError(`Step ${index + 1} has ${actions} actions; give each step one of events, python, or console.`)
    if (step.wait !== undefined && !(step.wait >= 0 && step.wait <= MAX_WAIT_SECONDS)) {
      throw argumentError(`Step ${index + 1}: wait must be from 0 to ${MAX_WAIT_SECONDS} seconds.`)
    }
    if (step.events !== undefined) {
      try {
        checkEvents(step.events)
      } catch (error) {
        throw argumentError(`Step ${index + 1}: ${(error as Error).message}`)
      }
    }
    const opened = windowCommand(step.console ?? '')
    if (opened !== undefined) throw argumentError(`Step ${index + 1}: the console command ${opened} ${windowEffect(opened)}, and Unreal runs without one.`)
  }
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
export async function playSteps(play: Playthrough, steps: readonly StepArgs[]): Promise<Played> {
  const results: StepResult[] = []
  const shots: Shot[] = []
  const count = steps.filter(step => step.shot === true).length
  const limit = AbortSignal.timeout(Math.max(1, play.deadline - Date.now()))
  const signal = AbortSignal.any([play.cancelled, limit])
  const { run } = play
  const size = pictureSize(run)
  for (const step of steps) {
    const from = run.logs.lastSeq
    let reply: CodeReply | undefined
    let waited: Waited | undefined
    let shot: number | undefined
    let error: string | undefined
    try {
      reply = await act(play, step, size, signal)
      error = reply?.error
      if (error === undefined) {
        if (step.wait !== undefined && step.wait > 0) waited = await passTime(run, step.wait, signal)
        if (step.shot === true) {
          await run.wait({ frames: SHOT_FRAMES }, signal)
          if (play.pictures) shot = shots.push(await takeShot(run, size, count, signal))
        }
      }
    } catch (failure) {
      play.cancelled.throwIfAborted()
      error = limit.aborted ? 'The time for the steps is over.' : (await gameFailure(run, failure) as Error).message
    }
    // What the action printed, then what the game printed during the step: the action's output leaves out the lines that
    // the game's log holds.
    const printed = run.logs.filter(entry => entry.seq > from && entry.level === 'stdout').map(entry => entry.message)
    const lines = [...reply?.output ?? [], ...printed]
    const more = Math.max(0, lines.length - MAX_PRINTED) + (reply?.droppedOutput ?? 0)
    results.push({
      ...step.label === undefined ? {} : { label: step.label },
      ...reply === undefined || reply.value === null ? {} : { value: clip(JSON.stringify(reply.value), VALUE_CHARS) },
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

/** Do a step's action. */
async function act(
  { run, deadline }: Playthrough, step: StepArgs, size: { readonly width: number; readonly height: number }, signal: AbortSignal,
): Promise<CodeReply | undefined> {
  if (step.python !== undefined) return await runGamePython(run, step.python, Math.max(1, deadline - Date.now()), signal)
  if (step.console !== undefined) return await runConsole(run, step.console, signal)
  if (step.events === undefined) return undefined
  const events = gameEvents(step.events, size)
  const reply = await run.input(events, signal)
  if (!reply.timedOut) return undefined
  return { value: null, output: [], error: `The input reached its real-time limit after ${reply.events} of its ${events.length} events; the keys and buttons it held were released.` }
}
