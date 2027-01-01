/**
 * The value of a `model_generate` call and its text for the agent: the model that was saved, with its triangles and
 * size, or how far a model is that the call did not wait for, with how to save it later.
 * @module @deepseek-ai/dsh-model-generation/src/result
 */
import type { InferValue } from '@deepseek-ai/dsh-tools'
import { kilobytes } from '@deepseek-ai/dsh-game-mcp/kit'
import type { ModelTaskId } from './types.ts'

/** The name of each model that makes 3D models, as results name it, by the id the WASD Engine API names it by. */
const MODEL_NAMES: ReadonlyMap<string, string> = new Map([['kandinsky3d', 'Kandinsky3D']])

const STRING = { type: 'string', required: true } as const
const INTEGER = { type: 'integer', required: true } as const
const METERS = { type: 'number', required: true } as const

const SAVED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', const: 'saved', required: true },
    path: { ...STRING, description: 'Absolute path of the file.' },
    file: { ...STRING, description: 'The path as the call named it.' },
    bytes: INTEGER,
    replaced: { type: 'boolean', required: true },
    model: { ...STRING, description: 'Id of the model that made it, such as "kandinsky3d".' },
    facts: {
      type: 'object',
      additionalProperties: false,
      description: 'What the file says of its mesh; the size is in meters.',
      properties: { triangles: INTEGER, width: METERS, height: METERS, depth: METERS },
    },
  },
} as const

const UNSAVED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['queued', 'running', 'finished'], required: true },
    taskId: { ...STRING, description: 'What a later call passes as task_id.' },
    started: { type: 'boolean', required: true, description: 'Whether this call started the model.' },
    progress: { type: 'integer', description: 'How much of the model is done, in percent.' },
    file: { type: 'string', description: 'The path the call named for the model.' },
  },
} as const

/** The schema of a `model_generate` value. */
export const MODEL_VALUE_SCHEMA = { oneOf: [SAVED_SCHEMA, UNSAVED_SCHEMA] } as const

/** A model that a call saved. */
export type SavedValue = InferValue<typeof SAVED_SCHEMA>

/** A model that a call did not wait for. */
export type UnsavedValue = InferValue<typeof UNSAVED_SCHEMA>

/**
 * How a later call saves a model that is paid for once, for every text that leaves one unsaved.
 * @param taskId - the model's task.
 * @param file - the path the call named, if any.
 * @returns the instruction, without a final period.
 */
export function resumeAdvice(taskId: ModelTaskId | string, file: string | undefined): string {
  return `call model_generate with task_id ${JSON.stringify(taskId)} and path${file === undefined ? '' : ` ${JSON.stringify(file)}`}`
}

/** A length in meters to three significant digits, such as `1.8` or `0.045`. */
function meters(length: number): string {
  return String(Number(length.toPrecision(3)))
}

function savedText({ file, bytes, replaced, model, facts }: SavedValue): string {
  const made = `Saved ${file} (${kilobytes(bytes)}${replaced ? ', in place of the earlier file' : ''}), a textured 3D model made by ${MODEL_NAMES.get(model) ?? model}`
  const measured = facts === undefined
    ? '.'
    : `: ${facts.triangles.toLocaleString('en-US')} triangles, ${meters(facts.width)} m wide, ${meters(facts.height)} m high, and ${meters(facts.depth)} m deep.`
  return `${made}${measured} It stands on the ground at its origin, faces +Z, and is one mesh without a skeleton. `
    + 'Look at it with asset_view before you use it.'
}

function unsavedText({ status, taskId, started, progress, file }: UnsavedValue): string {
  const advice = resumeAdvice(taskId, file)
  switch (status) {
    case 'finished':
      return `The model is finished. To save it, ${advice}.`
    case 'queued':
    case 'running': {
      const waiting = status === 'queued' ? 'It waits for its turn.' : `It is ${String(progress ?? 0)}% done.`
      return `${started ? 'The model was started. It takes about 10 minutes, longer while others wait before it.' : waiting} `
        + `Go on with other work, then ${advice}: that call waits until the model is finished and saves it, without making or charging it again.`
    }
  }
}

/**
 * The text of a call's value for the agent.
 * @param value - the value.
 * @returns the text.
 */
export function renderModelValue(value: SavedValue | UnsavedValue): string {
  return value.status === 'saved' ? savedText(value) : unsavedText(value)
}
