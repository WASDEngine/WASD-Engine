/**
 * Types of the 3D model generation plugin: the image that a model is made of, the task that makes the model, the file
 * that the task leaves, and the metadata of a result.
 * @module @deepseek-ai/dsh-model-generation/src/types
 */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Id of the task that makes one 3D model, as the WASD Engine API names it. */
export type ModelTaskId = Branded<'ModelTaskId'>

/** The image that a model is made of: a PNG or WebP file that the WASD Engine API takes. */
export interface SentImage {
  readonly mimeType: 'image/png' | 'image/webp'
  readonly data: Buffer
}

/** The file of a finished model, as the WASD Engine API offers it. */
export interface ModelFile {
  /** A link that needs no account and works for an hour. */
  readonly url: string
  readonly bytes: number
  /** Its SHA-256 in lowercase hex. */
  readonly sha256: string
}

/** How far a task is. A failed one costs nothing. */
export type ModelTaskState =
  | { readonly status: 'queued' }
  /** `progress` is in percent. */
  | { readonly status: 'running'; readonly progress: number }
  | { readonly status: 'success'; readonly file: ModelFile }
  | { readonly status: 'failed'; readonly reason: string }

/** A task, with the id of the model that makes it, such as `kandinsky3d`. */
export type ModelTask = { readonly id: ModelTaskId; readonly model: string } & ModelTaskState

/** A task whose 3D model is finished. */
export type FinishedTask = Extract<ModelTask, { readonly status: 'success' }>

/**
 * The presentation metadata of a `model_generate` result, which the Session log keeps with the result and a game's
 * credits, from `@deepseek-ai/dsh-wasd-plugins`, read: the id of the model that made the saved 3D model, and none for a
 * call that saved nothing.
 */
export type ModelResultMeta = { readonly models: string[] }
