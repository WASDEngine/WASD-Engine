/**
 * What one `model_generate` call asks for: its parameters as agents read them, and {@link resolveCall}, which turns a
 * call's arguments into a {@link ModelCall}, with the image read and every path resolved, or refuses the call before
 * anything is sent. A call starts a model from an image or goes on with one that an earlier call started, and waits for
 * it or not.
 * @module @deepseek-ai/dsh-model-generation/src/call
 */
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { checkedInteger, namedFileSize, replaceableFile } from '@deepseek-ai/dsh-game-mcp/kit'
import type { InferArgs, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { modelTaskId, type ModelRequest } from './api.ts'
import { MODEL3D_ERROR, ModelGenerationError } from './errors.ts'
import { fitImage, MAX_READ_BYTES } from './image.ts'
import type { ModelTaskId } from './types.ts'

/** The tool, as the refusals of a path that one of its calls holds name it. */
export const TOOL_NAME = 'model_generate'

/** The triangles of a model without `faces`, and the fewest and the most that the API makes. */
const FACES = { usual: 30_000, least: 1_000, most: 100_000 } as const

/** The least and the greatest height in meters that the API makes a model. */
const HEIGHT = { least: 0.01, most: 1_000 } as const

/** How the parameters that name files read to the callers of one surface. */
export interface ParameterTexts {
  readonly image: string
  readonly path: string
}

/** The JSON type of each parameter, from which a call's arguments have their types. */
interface ParameterTypes {
  readonly image: 'string'
  readonly path: 'string'
  readonly faces: 'integer'
  readonly height: 'number'
  readonly wait: 'boolean'
  readonly task_id: 'string'
  readonly replace: 'boolean'
}

/** The tool's parameters: the JSON type of each one, and how it reads. */
export type ModelParameters = {
  readonly [Name in keyof ParameterTypes]: { readonly type: ParameterTypes[Name]; readonly description: string }
}

/**
 * The tool's parameters.
 * @param texts - how the parameters that name files read.
 * @returns the parameter schema.
 */
export function modelParameters(texts: ParameterTexts): ModelParameters {
  return {
    image: {
      type: 'string',
      description: `${texts.image} It must have a transparent background and show the whole object. Starts a new model; leave it out with task_id.`,
    },
    path: {
      type: 'string',
      description: `${texts.path} Only a call with wait: false may leave it out.`,
    },
    faces: {
      type: 'integer',
      description: `Most triangles of the model, from ${FACES.least.toLocaleString('en-US')} to ${FACES.most.toLocaleString('en-US')}. `
        + `Default: ${FACES.usual.toLocaleString('en-US')}. Take fewer for something small, far away, or shown many times.`,
    },
    height: {
      type: 'number',
      description: 'Height of the model in meters, such as 1.8 for a person. Default: its longest side is 1 m.',
    },
    wait: {
      type: 'boolean',
      description: 'Whether the call waits until the model is finished, and saves it. Default: true. false starts the model, or says how far it is, '
        + 'and returns at once with its task_id, so you can do other work meanwhile.',
    },
    task_id: {
      type: 'string',
      description: 'The model that an earlier call started, by the task_id its result named: waits for it and saves it at path, without making or charging it again.',
    },
    replace: { type: 'boolean', description: 'Overwrite an existing file at path. Default: false.' },
  }
}

/** The arguments of a call. */
export type ModelArgs = InferArgs<ModelParameters>

/** Where a call saves its model. */
export interface ModelTarget {
  /** Absolute path of the file. */
  readonly path: string
  /** The path as the call named it. */
  readonly file: string
  /** Whether a file there is overwritten. */
  readonly replace: boolean
}

/** A new model to start, or the task of one that an earlier call started. */
export type ModelSource = { readonly request: ModelRequest } | { readonly taskId: ModelTaskId }

/** What a call asks for. Only a call that does not wait may leave out where the model goes. */
export type ModelCall = { readonly source: ModelSource } & (
  | { readonly wait: true; readonly target: ModelTarget }
  | { readonly wait: false; readonly target: ModelTarget | undefined }
)

/** How a call's files are found. */
export interface FileHost {
  /**
   * The file one call names.
   * @param requested - the path the call names: absolute, or relative to the calling Session's working directory.
   * @param exec - the call's execution.
   * @returns the absolute path.
   * @throws Error for a network path, or for a relative path in a call without a Session.
   */
  file(requested: string, exec: ToolRunContext): Promise<string>
}

function refuse(message: string): never {
  throw new ModelGenerationError(message, MODEL3D_ERROR.refused)
}

/** Where the call saves its model, refusing a file it may not write. */
async function targetOf(args: ModelArgs, host: FileHost, exec: ToolRunContext): Promise<ModelTarget | undefined> {
  const { path: file, replace = false } = args
  if (file === undefined) return undefined
  if (extname(file).toLowerCase() !== '.glb') refuse(`path must end in .glb, not ${JSON.stringify(file)}.`)
  const path = await host.file(file, exec)
  await replaceableFile(path, file, replace, TOOL_NAME)
  return { path, file, replace }
}

/** The model that the call starts, or the task it goes on with. */
async function sourceOf(args: ModelArgs, host: FileHost, exec: ToolRunContext): Promise<ModelSource> {
  const { image, task_id: named, height } = args
  if (named !== undefined) {
    if (image !== undefined) refuse('Pass image to start a new model, or task_id to go on with one, not both.')
    if (args.faces !== undefined || height !== undefined) refuse('faces and height are for a new model; leave them out with task_id.')
    return { taskId: modelTaskId(named) ?? refuse('task_id must be one that a result of model_generate named.') }
  }
  if (image === undefined) refuse('Pass image, a picture of the object on a transparent background, or the task_id of a model that an earlier call started.')
  const faces = checkedInteger(args.faces, FACES.usual, 'faces', FACES.least, FACES.most, refuse)
  if (height !== undefined && !(height >= HEIGHT.least && height <= HEIGHT.most)) {
    refuse(`height must be from ${String(HEIGHT.least)} to ${String(HEIGHT.most)} meters.`)
  }
  const path = await host.file(image, exec)
  if (await namedFileSize(path, image) > MAX_READ_BYTES) refuse(`${image} is larger than ${String(MAX_READ_BYTES / (1024 * 1024))} MB; pass a smaller image.`)
  return { request: { image: await fitImage(image, await readFile(path, { signal: exec.signal })), faces, height } }
}

/**
 * Turn a call's arguments into what it asks for.
 * @param args - the arguments.
 * @param host - how the call's files are found.
 * @param exec - the call's execution.
 * @returns the call.
 * @throws ModelGenerationError with code `MODEL3D_REFUSED` when the arguments do not fit together, or a file they name
 * cannot be used; the file system's or the path's own error for a file that cannot be read or written.
 */
export async function resolveCall(args: ModelArgs, host: FileHost, exec: ToolRunContext): Promise<ModelCall> {
  const target = await targetOf(args, host, exec)
  const wait = args.wait !== false
  if (wait && target === undefined) refuse('Pass path, the .glb file to save the model to, or wait: false to go on before it is finished.')
  const source = await sourceOf(args, host, exec)
  return target === undefined ? { source, wait: false, target } : { source, wait, target }
}
