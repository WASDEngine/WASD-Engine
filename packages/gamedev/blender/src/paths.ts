/**
 * Path arguments of the Blender tools: file paths of at most {@link PATH_MAX} characters, checked before a request
 * reaches Blender. An agent may give one relative to its game project folder; the server makes the arguments that
 * {@link PATH_ARGUMENTS} names absolute before a tool gets them.
 * @module
 */
import { z } from 'zod'
import { isCode } from './model-scripts.ts'

/** Most characters of a path argument. */
export const PATH_MAX = 4096

/** Most characters of a script argument, which holds a path or the script's code. */
export const SCRIPT_MAX = 262_144

/** Names of the arguments of all tools that hold a path or a list of paths, at any depth. */
export const PATH_ARGUMENTS: readonly string[] = [
  'script', 'glb', 'blend', 'sheet', 'sheet_with', 'path', 'file', 'narration', 'output',
]

/** By the tool's name, those of {@link PATH_ARGUMENTS} whose files the tool only reads. */
export const READ_PATH_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  open_blend: ['path'],
  import_file: ['path'],
  run_script: ['script', 'blend'],
  build_models: ['script', 'sheet_with'],
  edit_video: ['file', 'narration'],
}

/** A path, never the contents of the file it names, which agents pass at times. */
function path(): z.ZodString {
  return z.string().min(1).max(PATH_MAX)
    .refine(value => !isCode(value), 'must be a file\'s path, not its contents: write the file first, then pass its path')
}

/**
 * A path argument.
 * @param description - what the path names, for the model.
 * @returns the schema.
 */
export function pathArgument(description: string): z.ZodString {
  return path().describe(description)
}

/**
 * A path argument whose name ends in `extension`, in any letter case.
 * @param description - what the path names, for the model.
 * @param extension - the ending in lower case, such as `.glb`.
 * @returns the schema.
 */
export function fileArgument(description: string, extension: string): z.ZodString {
  return path().refine(value => value.toLowerCase().endsWith(extension), `must end in ${extension}`).describe(description)
}

/**
 * The path of a model's Python script, or the script's code, which agents pass at times and the tool saves as a file.
 * @param description - what the argument holds, for the model.
 * @returns the schema.
 */
export function scriptArgument(description: string): z.ZodString {
  return z.string().min(1).max(SCRIPT_MAX)
    .refine(value => isCode(value) || value.length <= PATH_MAX && value.toLowerCase().endsWith('.py'), 'must be the path of a .py file')
    .describe(description)
}
