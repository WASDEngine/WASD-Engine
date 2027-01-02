/**
 * The scripts that a `build_models` call gives as code where it names a file, as agents do at times. Each becomes a
 * file, so that the model is built, kept, and changed later as one whose script the agent wrote itself: in a game
 * project's `assets/blend/` folder, which an empty `.gdignore` keeps out of Godot's imports together with the .blend
 * files beside the scripts, and for a .glb outside any project beside the .glb. The file ends in a comment that names
 * the model and the code's SHA-256, by which the code of a later call replaces only what an earlier one saved for the
 * same model.
 * @module
 */
import { createHash } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { writeWhole } from '@deepseek-ai/dsh-game-mcp/kit'
import { BlenderScriptError } from './scripts.ts'

/**
 * The folder of a game project, under its root, for the sources of its models: the scripts that calls gave as code, and
 * a folder of copies for each folder of scripts outside the project.
 */
export const SOURCES_FOLDER = ['assets', 'blend'] as const

/** Matches the text of a saved script: its code, then the comment with the model's .glb file and the code's SHA-256. */
const SAVED = /^([\s\S]*\n)# build_models saved this script for (.+), sha256 ([0-9a-f]{64})\n$/u

/** A model of a call: its script, a file's path or the code itself, and its .glb file. */
export interface ScriptedModel {
  readonly script: string
  readonly glb: string
}

/**
 * Whether a script argument is the code itself. A path has one line, and a script of one line makes no model.
 * @param script - the argument.
 * @returns whether the argument has more than one line.
 */
export function isCode(script: string): boolean {
  return /[\r\n]/u.test(script)
}

/**
 * A path without its extension, as the paths of a model's files derive from each other.
 * @param path - the path.
 * @returns the path up to its last dot.
 */
export function stem(path: string): string {
  return path.slice(0, path.length - extname(path).length)
}

/**
 * Whether a path names an existing file.
 * @param path - the path.
 * @returns false also for a path that cannot be read.
 */
export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    // A missing or unreadable path is no file.
    return false
  }
}

/**
 * The game project that holds a file: the nearest folder above it that has a `project.godot` file.
 * @param file - an absolute path.
 * @returns the project's folder, or undefined when no folder above the file has one.
 */
export async function projectOf(file: string): Promise<string | undefined> {
  let folder = dirname(resolve(file))
  for (;;) {
    if (await isFile(join(folder, 'project.godot'))) return folder
    const parent = dirname(folder)
    if (parent === folder) return undefined
    folder = parent
  }
}

/**
 * Keep the sources of a project's models out of Godot's imports: an empty `.gdignore` in {@link SOURCES_FOLDER}, made
 * when missing. An existing one, empty or not, stays as the user made it.
 * @param sources - the folder, which exists.
 */
export async function ignoreSources(sources: string): Promise<void> {
  if (!await isFile(join(sources, '.gdignore'))) await writeFile(join(sources, '.gdignore'), '')
}

/**
 * The file of a model's script.
 * @param model - the model.
 * @returns the script's path, which for code is the file that {@link saveScripts} writes.
 */
export async function scriptFile(model: ScriptedModel): Promise<string> {
  if (!isCode(model.script)) return model.script
  const project = await projectOf(model.glb)
  return join(project === undefined ? dirname(model.glb) : join(project, ...SOURCES_FOLDER), `${basename(stem(model.glb))}.py`)
}

/** What a saved script's comment names its model by: the .glb's path from the script's folder, the same on every computer. */
function modelName(file: string, glb: string): string {
  return relative(dirname(resolve(file)), resolve(glb)).split(sep).join('/')
}

function sha256(code: string): string {
  return createHash('sha256').update(code).digest('hex')
}

/**
 * The code that goes into a file which may exist already.
 * @param file - the script's file.
 * @param model - the model, whose script is code.
 * @returns the file's new text, or undefined when the file holds the code.
 * @throws {BlenderScriptError} that says what to do when the file is not what an earlier call saved there for the model.
 */
async function savedText(file: string, { script, glb }: ScriptedModel): Promise<string | undefined> {
  const code = `${script.trimEnd()}\n`
  const name = modelName(file, glb)
  const text = `${code}# build_models saved this script for ${name}, sha256 ${sha256(code)}\n`
  if (!await isFile(file)) return text
  const found = await readFile(file, 'utf8')
  const [, earlier, owner, digest] = SAVED.exec(found) ?? []
  if (`${found.trimEnd()}\n` === code || earlier === code && owner === name) return undefined
  if (earlier !== undefined && owner === name && sha256(earlier) === digest) return text
  throw new BlenderScriptError(`The script of ${basename(glb)} is code, and ${file} exists with another script that build_models does not replace: `
    + 'put the code there yourself and pass its path as script, or give the .glb another name.')
}

/**
 * Save the scripts that a call gives as code, all of them or none.
 * @param models - the call's models.
 * @param files - the file of each model's script, in the same order, from {@link scriptFile}.
 * @returns the files of the scripts that were given as code, in the order of the models.
 * @throws {BlenderScriptError} when two models' code would go into one file, or a file there holds another script.
 */
export async function saveScripts(models: readonly ScriptedModel[], files: readonly string[]): Promise<string[]> {
  const given = models.flatMap((model, index) => isCode(model.script) ? [{ model, file: files[index] as string }] : [])
  const taken = new Set<string>()
  for (const { model, file } of given) {
    const key = resolve(file).toLowerCase()
    if (taken.has(key)) throw new BlenderScriptError(`The code of two models would be saved to ${file}: give ${model.glb} another file name.`)
    taken.add(key)
  }
  const texts = await Promise.all(given.map(async ({ model, file }) => await savedText(file, model)))
  for (const [index, { file }] of given.entries()) {
    const text = texts[index]
    if (text === undefined) continue
    await writeWhole(file, Buffer.from(text))
    // In a project the file lies in SOURCES_FOLDER.
    if (await projectOf(file) !== undefined) await ignoreSources(dirname(file))
  }
  return given.map(({ file }) => file)
}
