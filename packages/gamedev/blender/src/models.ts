/**
 * `build_models` of the Blender server: build a batch of 3D models from Python scripts that make each model with the
 * `wasd_model` library, and finish every model the same way. The tool checks the paths, writes one spec JSON per model
 * under `models/` in `dataRoot`, and runs `py/wasd_build_model.py` once per model in a single call of the server's
 * script runs, so the runs of every agent's calls share the server's run slots. Each run starts from an empty scene,
 * runs the model's script, and finishes the model with `wasd_model.finish`: it bakes the materials into one atlas,
 * exports the .glb, saves the .blend with the measurements as JSON beside it, and puts `report.json` and the JPEG
 * picture `picture.jpg` into the run's `files` folder, all of these files or none; a run whose script or finishing
 * fails leaves only `error.json` there. Unless the model sets `replace`, the driver keeps a .glb or .blend that the
 * measurements beside the .blend do not show a build wrote, such as one rigged in a session since, and fails that
 * model; it never replaces a .json there that holds anything else. With `sheet`, one more run renders one picture of
 * the batch from the exported .glb files within what is left of the call's time; a sheet in a game project's
 * `.wasdengine/sheets` folder first gives the folder the kit's `.gdignore` and `.gitignore`, which keep its pictures
 * out of the game and out of git. Every run ends within the call's time, `toolCallTimeoutMs` less 30 s, counted from
 * the start of the call. A built model whose script lies outside the game project of its .glb gets a copy of its
 * sources in the project, which replaces only an earlier copy that is unchanged ({@link keepSources}); calls make
 * their copies one at a time. The result lists each model's measurements and shows the pictures; a run's report or
 * error that cannot be read fails only its own model. Blender's own output stays in the runs' `output.log` files.
 * @module
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import { AGENT_IMAGE_MAX_EDGE, defineAppTool, formatBytes, materializePayload } from '@deepseek-ai/dsh-app-mcp'
import type { AppTool, AppToolDependencies, AppToolImage } from '@deepseek-ai/dsh-app-mcp'
import { markSheetsFolder, writeWhole } from '@deepseek-ai/dsh-game-mcp/kit'
import { MIN_MODEL_TIMEOUT_MS } from './environment.ts'
import { absoluteFile } from './paths.ts'
import type { BlenderScripts, ScriptRunReport } from './scripts.ts'
import type { BlenderServerOptions } from './types.ts'

/** The build driver in `py/`, which a packaged Desktop app keeps inside `app.asar`; runs use its copy under `dataRoot`. */
export const BUILD_MODEL_SCRIPT = new URL('../py/wasd_build_model.py', import.meta.url)

/** The `wasd_model` package in `py/`, a folder that `materializePayload` copies whole. */
export const MODEL_LIBRARY = new URL('../py/wasd_model/', import.meta.url)

/** Folder under `dataRoot` that holds each call's spec JSON files while its runs read them. */
export const MODELS_FOLDER = 'models'

/** Most models one call builds. */
export const MAX_MODELS = 16

/** Most arguments one model's script receives. */
export const MAX_MODEL_ARGS = 16

/** Most .glb files of earlier calls that one sheet shows besides the call's models. */
export const MAX_SHEET_WITH = 24

/** Most cells side by side on the sheet. */
export const SHEET_COLUMNS = 4

const ARG_MAX = 4096

/** The sentence that says what a model's picture shows. */
export const PICTURE_VIEWS = 'Each shows one model from the front left and from the back right above (top), from eye height in torchlight as the '
  + 'player meets it (bottom left), and close up with its outline (bottom right).'

/**
 * Copy the `wasd_model` package out of the package, which a packaged Desktop app keeps inside `app.asar`, to
 * `<dataRoot>/payload/<digest>/wasd_model`.
 * @param dataRoot - the plugin's data directory.
 * @returns the real path of the folder that holds the copy, which Python puts on `sys.path`.
 */
export async function materializeModelLibrary(dataRoot: string): Promise<string> {
  return dirname(await materializePayload(MODEL_LIBRARY, dataRoot))
}

/**
 * The server options that `build_models` reads: the time limit of a model whose call names none, the edge of each view
 * of a model's picture, and the most pixels of a sheet.
 */
export type BuildModelsOptions = Pick<BlenderServerOptions, 'modelTimeoutMs' | 'modelPictureEdge' | 'sheetMaxPixels'>

/**
 * The arguments of `build_models`.
 * @param maxTimeoutSeconds - the longest time limit a model may ask for: the call's whole budget.
 * @param defaultTimeoutSeconds - the time limit of a model whose call names none.
 * @returns the zod shape.
 */
function buildModelsInput(maxTimeoutSeconds: number, defaultTimeoutSeconds: number) {
  const minTimeoutSeconds = MIN_MODEL_TIMEOUT_MS / 1000
  return {
    models: z.array(z.object({
      script: absoluteFile('The model\'s Python script.', '.py'),
      glb: absoluteFile('The .glb file to write; its name without .glb is the model\'s name.', '.glb'),
      blend: absoluteFile('The .blend file to save; default: the script\'s path ending in .blend. The measurements go beside it as .json.', '.blend')
        .optional(),
      args: z.array(z.string().max(ARG_MAX)).max(MAX_MODEL_ARGS).optional().describe('Arguments the script reads from sys.argv after "--".'),
      replace: z.boolean().optional().describe('Replace the model\'s .glb and .blend even when this tool did not write them or they changed since, '
        + 'such as a .blend rigged in a session (default false).'),
    })).min(1).max(MAX_MODELS).describe('The models, one script each.'),
    sheet: absoluteFile('A .png file for one picture of all the models, each in its own cell; a file there is replaced.', '.png').optional(),
    sheet_with: z.array(absoluteFile('A .glb file.', '.glb')).max(MAX_SHEET_WITH).optional()
      .describe('.glb files from earlier calls to show on the sheet too.'),
    pictures: z.boolean().optional().describe('Return each model\'s picture (default true); false returns only the sheet.'),
    timeout_seconds: z.int().min(minTimeoutSeconds).max(Math.max(minTimeoutSeconds, maxTimeoutSeconds)).optional()
      .describe(`Seconds one model may take before it is stopped (default ${String(defaultTimeoutSeconds)}).`),
  }
}

/** The arguments of `build_models`. */
export type BuildModelsArgs = z.infer<z.ZodObject<ReturnType<typeof buildModelsInput>>>

/** One model of a call, with every path filled in. */
export interface PlannedModel {
  /** The .glb file's name without its extension. */
  readonly name: string
  readonly script: string
  readonly glb: string
  readonly blend: string
  /** The measurements' JSON file: the .blend file's path ending in .json, which differs whenever the .blend path does. */
  readonly report: string
  readonly args: readonly string[]
  /** Whether the run may replace a .glb or .blend that the measurements do not show a build wrote. */
  readonly replace: boolean
}

/** A path without its extension, as the paths of a model's files derive from each other. */
function stem(path: string): string {
  return path.slice(0, path.length - extname(path).length)
}

/**
 * The models of a call with every path filled in, or why the call cannot run: two models that would write the same
 * .glb or .blend file, however their paths spell it. Two models whose .blend paths differ also write different .json
 * files.
 * @param args - the tool's arguments.
 * @returns the models in the order of `models`.
 * @throws Error that names the path and the fix.
 */
export function planModels(args: Pick<BuildModelsArgs, 'models'>): PlannedModel[] {
  const models = args.models.map((model): PlannedModel => {
    const blend = model.blend ?? `${stem(model.script)}.blend`
    return {
      name: basename(stem(model.glb)), script: model.script, glb: model.glb, blend, report: `${stem(blend)}.json`, args: model.args ?? [],
      replace: model.replace ?? false,
    }
  })
  for (const field of ['glb', 'blend'] as const) {
    const seen = new Set<string>()
    for (const model of models) {
      // Letter case is compared too: a file system that ignores it would write both models into one file.
      const key = resolve(model[field]).toLowerCase()
      if (seen.has(key)) {
        throw new Error(field === 'glb'
          ? `Two models have the same .glb path ${model.glb}: give each model its own.`
          : `Two models would save the same .blend file ${model.blend}: give each model its own blend path.`)
      }
      seen.add(key)
    }
  }
  return models
}

/**
 * The `sheet_with` files that the sheet shows after the call's models: each file once, in the order given, without the
 * call's own .glb files, since a model of the call shows only when it is built and its earlier file must not stand in
 * for it.
 * @param models - the call's models.
 * @param sheetWith - the `sheet_with` files.
 * @returns the files of earlier calls.
 */
export function earlierFiles(models: readonly PlannedModel[], sheetWith: readonly string[]): string[] {
  const seen = new Set(models.map(model => resolve(model.glb).toLowerCase()))
  return sheetWith.filter((glb) => {
    const key = resolve(glb).toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Check that the scripts and the `sheet_with` files of earlier calls exist.
 * @param models - the call's models.
 * @param sheetWith - the `.glb` files of earlier calls that the sheet shows.
 * @throws Error that lists the missing files.
 */
async function checkFiles(models: readonly PlannedModel[], sheetWith: readonly string[]): Promise<void> {
  const missing = async (paths: readonly string[]): Promise<string[]> => {
    const found = await Promise.all(paths.map(isFile))
    return [...new Set(paths.filter((_path, index) => !found[index]))]
  }
  const scripts = await missing(models.map(model => model.script))
  if (scripts.length > 0) throw new Error(`These scripts do not exist: ${scripts.join(', ')}.`)
  const earlier = await missing(sheetWith)
  if (earlier.length > 0) throw new Error(`These sheet_with files do not exist: ${earlier.join(', ')}.`)
}

/** The folder of a game project, under its root, that keeps the copies of {@link keepSources}, one folder per script folder. */
export const SOURCES_FOLDER = ['assets', 'blend'] as const

/**
 * The file of a game project, under its root, in which {@link keepSources} records the copies it made: in `copies`, the
 * SHA-256 of each copy as it was written, by the copy's path in the project with `/` separators.
 */
export const COPIES_RECORD = ['.wasdengine', 'blend-copies.json'] as const

/** The JSON of {@link COPIES_RECORD}. */
const COPIES_FIELDS = z.object({ copies: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/u)) })

/** Matches an import at the start of a line: `from <module> import` or `import <modules>`, up to a comment. */
const IMPORT_LINE = /^[ \t]*(?:from[ \t]+([A-Za-z_]\w*)[\w.]*[ \t]+import\b|import[ \t]+([^#\n]+))/gmu

/**
 * The modules that a model script imports at the start of a line, by the first name of each dotted path: `import a, b.c
 * as d` names `a` and `b`, and `from e.f import g` names `e`. A module beside the script is one file of that name.
 * @param text - the script.
 * @returns the names, each once, in the order the script first names them.
 */
export function importedModules(text: string): string[] {
  const names = new Set<string>()
  for (const match of text.matchAll(IMPORT_LINE)) {
    const listed = match[1] === undefined ? (match[2] ?? '').split(',') : [match[1]]
    for (const entry of listed) {
      const name = /^\s*([A-Za-z_]\w*)/u.exec(entry)?.[1]
      if (name !== undefined) names.add(name)
    }
  }
  return [...names]
}

/** Whether a path names an existing file; a path that cannot be read names none. */
async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    // A missing or unreadable path is no file.
    return false
  }
}

/** Whether `path` lies inside `folder`, below it rather than at it. */
function within(folder: string, path: string): boolean {
  const rest = relative(folder, path)
  return rest !== '' && !rest.startsWith('..') && !isAbsolute(rest)
}

/**
 * The game project that holds a file: the nearest folder above it that has a `project.godot` file.
 * @param file - an absolute path.
 * @returns the project's folder, or undefined when no folder above the file has one.
 */
async function projectOf(file: string): Promise<string | undefined> {
  let folder = dirname(resolve(file))
  for (;;) {
    if (await isFile(join(folder, 'project.godot'))) return folder
    const parent = dirname(folder)
    if (parent === folder) return undefined
    folder = parent
  }
}

/**
 * A script and the modules beside it that it imports, and theirs: the files a copy of the script needs to run again.
 * @param script - the script's path.
 * @returns the script first, then each imported module's file once.
 */
async function scriptFiles(script: string): Promise<string[]> {
  const folder = dirname(script)
  const files = [script]
  for (let index = 0; index < files.length; index += 1) {
    const text = await readFile(files[index] as string, 'utf8')
    for (const name of importedModules(text)) {
      const path = join(folder, `${name}.py`)
      if (!files.includes(path) && await isFile(path)) files.push(path)
    }
  }
  return files
}

/** Where {@link keepSources} put copies, and the copies it could not make. */
export interface KeptSources {
  /** The folders that hold copies, each once, in the order of the models. */
  readonly folders: readonly string[]
  /** A sentence for each model whose sources were not copied, and for a record of copies that could not be written. */
  readonly notes: readonly string[]
}

/** The SHA-256 of a file, as 64 hex digits. */
async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * The copies that {@link keepSources} recorded in a game project.
 * @param project - the project's folder.
 * @returns the SHA-256 of each copy by its path in the project; none when the record is missing or holds anything else,
 * so that every file found where a copy would go stays.
 */
async function readCopies(project: string): Promise<Map<string, string>> {
  let data: unknown
  try {
    data = JSON.parse(await readFile(join(project, ...COPIES_RECORD), 'utf8'))
  } catch {
    // A record that is missing, cannot be read, or is not JSON names no copy.
    data = undefined
  }
  const parsed = COPIES_FIELDS.safeParse(data)
  return new Map(parsed.success ? Object.entries(parsed.data.copies) : [])
}

/**
 * Write a game project's record of copies whole, its paths in order.
 * @param project - the project's folder.
 * @param copies - the SHA-256 of each copy by its path in the project.
 */
async function writeCopies(project: string, copies: ReadonlyMap<string, string>): Promise<void> {
  const ordered = Object.fromEntries([...copies].sort(([a], [b]) => a < b ? -1 : 1))
  await writeWhole(join(project, ...COPIES_RECORD), Buffer.from(`${JSON.stringify({ copies: ordered }, null, 2)}\n`))
}

/** Copy a file through a temporary file beside its target, so that the target never holds part of it. */
async function copyWhole(file: string, target: string): Promise<void> {
  const temporary = `${target}.${randomUUID()}.part`
  try {
    await copyFile(file, temporary)
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

/** What {@link keepSources} does about one file of a model's sources: copy it, find the same bytes in place, or keep a file there. */
type CopyAction =
  | { readonly action: 'copy' }
  | { readonly action: 'in place'; readonly digest: string }
  | { readonly action: 'keep'; readonly why: string }

/**
 * What to do about one file of a model's sources. Its copy may replace only the file that the record shows an earlier
 * copy wrote at the same path, unchanged since; a file there with the same bytes counts as the copy.
 * @param file - the file.
 * @param target - where its copy goes.
 * @param recorded - the SHA-256 that the record holds for `target`.
 * @returns the action, with why the file in the copy's place stays.
 */
async function copyAction(file: string, target: string, recorded: string | undefined): Promise<CopyAction> {
  let found
  try {
    found = await lstat(target)
  } catch {
    // Nothing readable is in the copy's place: the copy goes there, or its failure becomes the model's note.
    return { action: 'copy' }
  }
  if (found.isFile()) {
    const digest = await sha256Of(target)
    if (digest === await sha256Of(file)) return { action: 'in place', digest }
    if (digest === recorded) return { action: 'copy' }
    if (recorded !== undefined) return { action: 'keep', why: 'it changed after build_models copied it there' }
  }
  return { action: 'keep', why: 'build_models did not copy it there' }
}

/**
 * Keep the sources of each built model whose script lies outside the game project of its .glb, which agents write where
 * they keep temporary files that can be cleared: copy the script and the modules beside it that it imports, and the
 * .blend file with its measurements unless those lie in the project, into `assets/blend/<the script's folder's name>/`
 * of the project, so that a later change to the model starts from them. A copy replaces only a file that an earlier
 * copy wrote there and that is unchanged since, as the project's {@link COPIES_RECORD} shows, and a file there with the
 * same bytes counts as the copy; while any other file is in the way, none of the model's files are copied and a note
 * names each file that stayed. An empty `.gdignore` in `assets/blend/`, made when missing, keeps the copies out of
 * Godot's imports. A copy that fails becomes a note: the models are built either way. Each call rewrites the records
 * it read, so calls must not run this at once.
 * @param models - the call's models.
 * @param outcomes - each model's outcome, in the same order.
 * @returns the folders that hold copies, and the notes.
 */
export async function keepSources(models: readonly PlannedModel[], outcomes: readonly ModelOutcome[]): Promise<KeptSources> {
  const folders: string[] = []
  const notes: string[] = []
  /** The record of copies of each project that the call copies into, and whether the call changed it. */
  const records = new Map<string, { readonly copies: Map<string, string>; changed: boolean }>()
  for (const [index, outcome] of outcomes.entries()) {
    const model = models[index]
    if (outcome.status !== 'built' || model === undefined) continue
    const project = await projectOf(model.glb)
    if (project === undefined || within(project, resolve(model.script))) continue
    const sources = join(project, ...SOURCES_FOLDER)
    const name = basename(dirname(resolve(model.script)))
    const folder = join(sources, name)
    const outside = within(project, resolve(model.blend)) ? [] : [model.blend, model.report]
    const record = records.get(project) ?? { copies: await readCopies(project), changed: false }
    records.set(project, record)
    try {
      const steps = []
      for (const file of [...await scriptFiles(model.script), ...outside]) {
        const target = join(folder, basename(file))
        const path = [...SOURCES_FOLDER, name, basename(file)].join('/')
        steps.push({ file, target, path, ...await copyAction(file, target, record.copies.get(path)) })
      }
      const kept = steps.flatMap(step => step.action === 'keep' ? [`Kept ${step.target}: ${step.why}.`] : [])
      if (kept.length > 0) {
        notes.push(`${kept.join(' ')} None of ${model.name}'s sources were copied: to keep them in the game, build ${model.name} from a `
          + 'script in the game or in a folder of another name.')
        continue
      }
      await mkdir(folder, { recursive: true })
      // An existing .gdignore, empty or not, stays as the user made it.
      if (!await isFile(join(sources, '.gdignore'))) await writeFile(join(sources, '.gdignore'), '')
      for (const step of steps) {
        if (step.action === 'copy') await copyWhole(step.file, step.target)
        const digest = step.action === 'in place' ? step.digest : await sha256Of(step.target)
        if (record.copies.get(step.path) === digest) continue
        record.copies.set(step.path, digest)
        record.changed = true
      }
      if (!folders.includes(folder)) folders.push(folder)
    } catch (error) {
      notes.push(`Could not keep a copy of ${model.name}'s sources in ${folder}: ${sentence(messageOf(error))}`)
    }
  }
  for (const [project, record] of records) {
    if (!record.changed) continue
    try {
      await writeCopies(project, record.copies)
    } catch (error) {
      notes.push(`Could not record the copies in ${join(project, ...COPIES_RECORD)}, so later builds keep them as files they did not copy: `
        + sentence(messageOf(error)))
    }
  }
  return { folders, notes }
}

/** What `py/wasd_build_model.py` reads for one model. */
export interface ModelSpec {
  readonly mode: 'model'
  readonly name: string
  readonly script: string
  readonly args: readonly string[]
  readonly glb: string
  readonly blend: string
  readonly report: string
  readonly replace: boolean
  readonly picture: { readonly edge: number }
}

/** What `py/wasd_build_model.py` reads for a sheet. */
export interface SheetSpec {
  readonly mode: 'sheet'
  /** The models in reading order; a model without `size` is measured from its .glb file. */
  readonly models: readonly { readonly name: string; readonly glb: string; readonly size?: readonly number[] }[]
  readonly png: string
  readonly max_edge: number
  readonly max_pixels: number
  readonly columns: number
}

/**
 * The spec of one model's run.
 * @param model - the model with its paths.
 * @param pictureEdge - the edge in pixels of each view of the model's picture.
 * @returns the spec.
 */
export function modelSpec(model: PlannedModel, pictureEdge: number): ModelSpec {
  return {
    mode: 'model', name: model.name, script: model.script, args: model.args, glb: model.glb, blend: model.blend,
    report: model.report, replace: model.replace, picture: { edge: pictureEdge },
  }
}

const Point = z.tuple([z.number(), z.number(), z.number()])

const ModelReport = z.object({
  name: z.string(),
  seconds: z.number(),
  blender: z.string(),
  size: Point,
  lowest: z.number(),
  triangles: z.int(),
  glb_bytes: z.int(),
  textures: z.array(z.object({
    name: z.string(), size: z.int(), maps: z.array(z.string()), pixels_per_meter: z.number().optional(), strength: z.number().optional(),
  })),
  materials: z.array(z.object({ name: z.string(), kind: z.string() })),
  colors: z.array(z.object({ material: z.string(), kind: z.string(), asked: z.array(z.string()), baked: z.string() })),
  parts: z.array(z.object({ name: z.string(), parent: z.string().nullable(), pivot: Point, triangles: z.int() })),
  empties: z.array(z.object({ name: z.string(), parent: z.string().nullable(), position: Point })),
  collisions: z.array(z.object({ name: z.string(), size: Point, position: Point })),
  tile: z.tuple([z.number(), z.number()]).nullable(),
  animations: z.array(z.string()),
  notes: z.array(z.string()),
})

/** The measurements of one finished model, as `report.json` and the JSON file beside its .blend file hold them. */
export type ModelReport = z.infer<typeof ModelReport>

const ModelError = z.object({
  type: z.string(),
  message: z.string(),
  file: z.string().nullable(),
  line: z.int().nullable(),
  code: z.string().nullable(),
})

/** Why a model's script or its finishing failed, as `error.json` holds it. */
export type ModelError = z.infer<typeof ModelError>

const SheetReport = z.object({ png: z.string(), width: z.int(), height: z.int(), columns: z.int(), models: z.array(z.string()) })

/**
 * A run stopped at its time limit, after `seconds`: the limit of each model, or with `limit` `call`, what was left of
 * the call's time when the run started.
 */
export interface RunTimeout {
  readonly status: 'timed-out'
  readonly seconds: number
  readonly limit: 'model' | 'call'
  readonly lastLine?: string | undefined
}

/** How one model's run ended. */
export type ModelOutcome = { readonly name: string } & (
  | { readonly status: 'built'; readonly report: ModelReport }
  | { readonly status: 'failed'; readonly error: ModelError }
  | RunTimeout
  /** The run ended without `report.json` or `error.json`: Blender crashed or was stopped; `end` says how, after "Blender". */
  | { readonly status: 'stopped'; readonly end: string; readonly lastLine?: string | undefined }
  | { readonly status: 'not-started'; readonly reason: string }
  | Unreadable
)

/**
 * The run left a `report.json` or `error.json` without the JSON fields that the driver writes, and `reason` says why:
 * the model's files are in place after a `report.json`, and unchanged after an `error.json`.
 */
export interface Unreadable {
  readonly status: 'unreadable'
  readonly file: 'report.json' | 'error.json'
  readonly reason: string
}

/** How the sheet came out: made at its path, or not made, with why. */
export type SheetOutcome = { readonly made: true; readonly path: string } | { readonly made: false; readonly reason: string }

/** What the result text says besides each model. */
export interface BuildSummary {
  /** Wall time of the call in milliseconds. */
  readonly durationMs: number
  /** Most models that the call's runs built at once. */
  readonly parallel: number
  /** The time that the call may take, in seconds. */
  readonly callSeconds: number
  /** The names of the models whose pictures the result shows, in order. */
  readonly pictures: readonly string[]
  /** The sheet, when the call asked for one. */
  readonly sheet?: SheetOutcome | undefined
  /** The copies of the sources of models built from scripts outside their game project. */
  readonly kept?: KeptSources | undefined
}

/**
 * A coordinate as the result prints it: up to 3 decimals, without trailing zeros or a negative zero.
 * @param value - meters.
 * @returns the text.
 */
function coordinate(value: number): string {
  const text = value.toFixed(3).replace(/\.?0+$/u, '')
  return text === '-0' ? '0' : text
}

function position(values: readonly number[]): string {
  return values.map(coordinate).join(' ')
}

function count(value: number): string {
  return value.toLocaleString('en-US')
}

function owned(name: string, parent: string | null): string {
  return parent === null ? name : `${name}<${parent}`
}

/**
 * The lines of one built model.
 * @param report - its measurements.
 * @returns the lines, the first unindented.
 */
function builtLines(report: ModelReport): string[] {
  const [width, height, depth] = report.size
  const lines = [`${report.name}  ${width.toFixed(2)} x ${height.toFixed(2)} x ${depth.toFixed(2)} m (w x h x d)  `
    + `${count(report.triangles)} triangles  .glb ${formatBytes(report.glb_bytes)}`]
  if (report.textures.length > 0) {
    lines.push(`  textures: ${report.textures.map(texture => `${texture.name} ${String(texture.size)} (${texture.maps.join(', ')}`
      + (texture.strength === undefined ? ')' : ` x${coordinate(texture.strength)})`)
      + (texture.pixels_per_meter === undefined ? '' : ` at ${String(Math.round(texture.pixels_per_meter))} px/m`)).join('; ')}`)
  }
  const kinds = new Map<string, string[]>()
  for (const material of report.materials) kinds.set(material.kind, [...kinds.get(material.kind) ?? [], material.name])
  if (report.materials.length > 1 || kinds.has('flat')) {
    lines.push(`  materials: ${[...kinds].map(([kind, names]) => `${names.join(', ')} (${kind})`).join('; ')}`)
  }
  if (report.colors.length > 0) {
    lines.push(`  baked colors: ${report.colors.map(color => `${color.kind} ${color.baked}`
      + (color.asked.length === 0 ? '' : ` (asked ${color.asked.join(', ')})`)
      + (color.material === report.name ? '' : ` in ${color.material}`)).join(' | ')}`)
  }
  const simplified = report.notes.some(note => note.startsWith('Simplified'))
  if (report.parts.length > 0) {
    lines.push(`  parts: ${report.parts.map(part => `${owned(part.name, part.parent)} ${position(part.pivot)}`
      + (simplified ? ` (${count(part.triangles)} tris)` : '')).join(' | ')}`)
  }
  if (report.empties.length > 0) {
    lines.push(`  empties: ${report.empties.map(empty => `${owned(empty.name, empty.parent)} ${position(empty.position)}`).join(' | ')}`)
  }
  if (report.collisions.length > 0) {
    lines.push(`  collisions: ${report.collisions.map(box => `${box.name} ${box.size.map(coordinate).join(' x ')} at ${position(box.position)}`)
      .join(' | ')}`)
  }
  if (report.tile !== null) {
    const along = report.tile.flatMap((period, index) => period === 0 ? [] : [`${coordinate(period)} m along ${index === 0 ? 'x' : 'z'}`])
    if (along.length > 0) lines.push(`  tile: repeats every ${along.join(' and ')}`)
  }
  if (report.animations.length > 0) lines.push(`  animations: ${report.animations.join(', ')}`)
  if (report.notes.length > 0) lines.push(`  notes: ${report.notes.join(' ')}`)
  return lines
}

/**
 * The lines of one model.
 * @param outcome - how its run ended.
 * @param callSeconds - the time that the call may take.
 * @returns the lines, the first unindented.
 */
function modelLines(outcome: ModelOutcome, callSeconds: number): string[] {
  const last = (line: string | undefined): string => line === undefined ? '' : `; last line: ${line}`
  switch (outcome.status) {
    case 'built':
      return builtLines(outcome.report)
    case 'failed': {
      const { error } = outcome
      const where = error.file === null ? '' : ` at ${basename(error.file)}${error.line === null ? '' : ` line ${String(error.line)}`}`
      return [
        `${outcome.name}  FAILED${where}: ${error.type}: ${error.message}`,
        ...error.code === null ? [] : [`    ${error.code}`],
        '  No file was written for this model.',
      ]
    }
    case 'timed-out':
      return [outcome.limit === 'model'
        ? `${outcome.name}  TIMED OUT after ${String(outcome.seconds)} s${last(outcome.lastLine)}`
        : `${outcome.name}  STOPPED after ${String(outcome.seconds)} s, when the call's ${String(callSeconds)} seconds ran out${last(outcome.lastLine)}`]
    case 'stopped':
      return [`${outcome.name}  FAILED: Blender ${outcome.end} before the model was finished${last(outcome.lastLine)}`]
    case 'not-started':
      return [`${outcome.name}  NOT BUILT: ${outcome.reason}`]
    case 'unreadable':
      return [
        `${outcome.name}  FAILED: the build's ${outcome.file} could not be read: ${outcome.reason}`,
        outcome.file === 'report.json'
          ? '  Its .glb and .blend were written; its measurements are in the .json beside the .blend.'
          : '  No file was written for this model.',
      ]
  }
}

/**
 * The result text of a `build_models` call.
 * @param outcomes - each model's outcome in the order of `models`.
 * @param summary - the call's duration, its runs at once, its time limit, the pictures shown, and the sheet.
 * @returns the text: a summary line, each model, where the files are, and what the pictures show.
 */
export function buildModelsText(outcomes: readonly ModelOutcome[], summary: BuildSummary): string {
  const built = outcomes.flatMap(outcome => outcome.status === 'built' ? [outcome.report] : [])
  const version = built[0] === undefined ? '' : ` (Blender ${built[0].blender})`
  const lines = [
    `Built ${String(built.length)} of ${String(outcomes.length)} ${outcomes.length === 1 ? 'model' : 'models'} in `
    + `${String(Math.round(summary.durationMs / 1000))} s, ${String(summary.parallel)} at a time${version}. Sizes and positions are in meters in `
    + 'Godot\'s axes (x right, y up, the model\'s front toward +z); a part\'s position is its pivot in the model.',
    '',
    ...outcomes.flatMap(outcome => modelLines(outcome, summary.callSeconds)),
    '',
  ]
  const closing: string[] = []
  if (built.length > 0) {
    closing.push('Each .glb is at its glb path; its .blend is at its blend path, by default beside the script, with a .json of these '
      + 'measurements beside it.')
  }
  const { kept } = summary
  if (kept !== undefined && kept.folders.length > 0) {
    closing.push(`The game keeps copies of the scripts outside it, with their modules and .blend files, in ${kept.folders.join(', ')}: `
      + 'start later changes to those models there.')
  }
  if (kept !== undefined) closing.push(...kept.notes)
  if (outcomes.some(outcome => outcome.status === 'timed-out' && outcome.limit === 'call')) {
    closing.push('Build the stopped models again in a call with fewer models.')
  }
  if (summary.pictures.length > 0) closing.push(`Pictures follow in this order: ${summary.pictures.join(', ')}. ${PICTURE_VIEWS}`)
  const { sheet } = summary
  if (sheet?.made === true) {
    closing.push(`${summary.pictures.length > 0 ? 'The last picture' : 'The picture'} is the sheet, saved to ${sheet.path}: pass that file to `
      + 'graphics_review once the whole batch looks right.')
  } else if (sheet !== undefined) {
    closing.push(`The sheet was not made: ${sheet.reason}`)
  }
  lines.push(closing.join(' '))
  return lines.join('\n').trimEnd()
}

/** How a run that left neither a report nor an error ended, as a clause after `Blender`. */
function exitClause(run: ScriptRunReport): string {
  if (run.exitCode !== undefined) return `exited with code ${String(run.exitCode)}`
  return `was stopped by ${run.signal ?? 'a signal'}`
}

/** A JSON file of a run: absent, its value, or why it is not JSON. */
type RunJson =
  | { readonly status: 'absent' }
  | { readonly status: 'parsed'; readonly value: unknown }
  | { readonly status: 'invalid'; readonly reason: string }

/**
 * Read a JSON file that a run wrote into its `files` folder.
 * @param files - the run's `files` folder.
 * @param name - the file's name.
 * @returns the parsed value, absent when the run did not write the file, or why its text is not JSON.
 */
async function readRunJson(files: string, name: string): Promise<RunJson> {
  let text: string
  try {
    text = await readFile(join(files, name), 'utf8')
  } catch {
    // A run writes one of report.json and error.json; the other is absent.
    return { status: 'absent' }
  }
  try {
    return { status: 'parsed', value: JSON.parse(text) }
  } catch (error) {
    // A file that is not JSON fails only the model or the sheet of its run.
    return { status: 'invalid', reason: messageOf(error) }
  }
}

/**
 * Why a run's JSON file does not have the fields of the driver's, as one line: the first problem and where it is.
 * @param error - the failed parse.
 * @returns the reason.
 */
function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0]
  if (issue === undefined) return 'its fields are not the driver\'s'
  return issue.path.length === 0 ? issue.message : `${issue.path.map(String).join('.')}: ${issue.message}`
}

/** How a driver run ended: with its report, its error, at a time limit, without either file, not at all, or unread. */
type RunEnd =
  | { readonly status: 'done'; readonly report: unknown }
  | { readonly status: 'failed'; readonly error: ModelError }
  | RunTimeout
  | { readonly status: 'stopped'; readonly end: string; readonly lastLine?: string | undefined }
  | { readonly status: 'not-started'; readonly reason: string }
  | Unreadable

/**
 * How a driver run ended, from its report and the files it left. The driver's files appear only together: a model's
 * `report.json` and picture with its other files, and a sheet's `report.json` and JPEG copy before its PNG moves into
 * place; `error.json` only on failure. So either JSON file decides the end whatever the process did afterwards.
 * @param run - the run's report.
 * @param timeoutMs - the time limit of each run of its call.
 * @returns the end, with the parsed `report.json` or `error.json`.
 */
async function runEnd(run: ScriptRunReport, timeoutMs: number): Promise<RunEnd> {
  if (run.status === 'not-started') return { status: 'not-started', reason: run.reason ?? 'no reason was given' }
  const files = join(run.folder, 'files')
  const error = await readRunJson(files, 'error.json')
  if (error.status === 'invalid') return { status: 'unreadable', file: 'error.json', reason: error.reason }
  if (error.status === 'parsed') {
    const parsed = ModelError.safeParse(error.value)
    if (!parsed.success) return { status: 'unreadable', file: 'error.json', reason: firstIssue(parsed.error) }
    return { status: 'failed', error: parsed.data }
  }
  const report = await readRunJson(files, 'report.json')
  if (report.status === 'invalid') return { status: 'unreadable', file: 'report.json', reason: report.reason }
  if (report.status === 'parsed') return { status: 'done', report: report.value }
  if (run.status === 'timed-out') {
    return { status: 'timed-out', seconds: Math.round(run.limitMs / 1000), limit: run.limitMs < timeoutMs ? 'call' : 'model', lastLine: run.lastLine }
  }
  return { status: 'stopped', end: exitClause(run), lastLine: run.lastLine }
}

/**
 * How one model's run ended.
 * @param name - the model's name.
 * @param run - the run's report.
 * @param timeoutMs - the time limit of each model.
 * @returns the outcome, with the model's measurements when it was built.
 */
async function modelOutcome(name: string, run: ScriptRunReport, timeoutMs: number): Promise<ModelOutcome> {
  const end = await runEnd(run, timeoutMs)
  if (end.status !== 'done') return { name, ...end }
  const parsed = ModelReport.safeParse(end.report)
  if (!parsed.success) return { name, status: 'unreadable', file: 'report.json', reason: firstIssue(parsed.error) }
  return { name, status: 'built', report: parsed.data }
}

/**
 * Build `build_models`.
 * @param dependencies - the data directory and the time limits.
 * @param scripts - the server's script runs, which build the models.
 * @param options - the time limit of a model whose call names none, the picture's edge, and the sheet's pixels.
 * @returns the tool.
 */
export function buildModelsTool(
  dependencies: AppToolDependencies, scripts: Pick<BlenderScripts, 'run'>, options: BuildModelsOptions,
): AppTool<z.ZodRawShape> {
  const maxTimeoutSeconds = Math.max(1, Math.floor(dependencies.maxTimeoutMs / 1000))
  const defaultTimeoutSeconds = Math.round(options.modelTimeoutMs / 1000)
  // Calls keep their models' sources one at a time, so that each reads the records of copies that the call before wrote.
  let copying: Promise<unknown> = Promise.resolve()
  return defineAppTool({
    name: 'build_models',
    title: 'Build models',
    description: 'Build 3D models from Python scripts and finish them, many at once. Each script runs in a new Blender process and only '
      + 'makes the model with the wasd_model library: shapes, materials, parts, and empties (the Blender guide lists the functions). The '
      + 'tool then finishes every model the same way: it bakes all materials into one texture atlas, keeps glowing materials with their '
      + 'strength, exports the .glb, saves the .blend, measures the model, and renders one picture of it: two views from above, one from '
      + 'eye height in torchlight, and a close-up. The result lists for each model its size, triangles, parts and empties with their '
      + 'positions, textures, and notes on what looks wrong, followed by the pictures. A script that fails reports its error and line, '
      + 'and the other models are still built. To change a model, edit its script and call this tool again with only that model. Set '
      + 'sheet to also get one picture of all the models, each in its own cell with its name and size, which is the picture to pass to '
      + 'graphics_review. This tool does not use or change the Blender session\'s scene.',
    input: buildModelsInput(maxTimeoutSeconds, defaultTimeoutSeconds),
    async run(args, signal) {
      const started = Date.now()
      const models = planModels(args)
      const listed = args.sheet_with ?? []
      if (args.sheet === undefined && listed.length > 0) throw new Error('sheet_with adds models to the sheet: set sheet too.')
      const sheetWith = earlierFiles(models, listed)
      await checkFiles(models, sheetWith)
      const timeoutMs = (args.timeout_seconds ?? defaultTimeoutSeconds) * 1000
      const driver = await materializePayload(BUILD_MODEL_SCRIPT, dependencies.dataRoot)
      const folder = join(dependencies.dataRoot, MODELS_FOLDER, randomUUID())
      await mkdir(folder, { recursive: true })
      try {
        const specs = await Promise.all(models.map(async (model, index) => {
          const path = join(folder, `${String(index + 1)}.json`)
          await writeFile(path, JSON.stringify(modelSpec(model, options.modelPictureEdge)))
          return path
        }))
        // A sheet that a failed call leaves must not pass for one of this batch.
        if (args.sheet !== undefined) await rm(args.sheet, { force: true })
        const batch = await scripts.run({
          script: driver,
          runs: models.map((model, index) => ({ args: [specs[index] as string], name: model.name })),
          timeoutMs,
          callTimeoutMs: dependencies.maxTimeoutMs,
          startedAt: started,
        }, signal)
        const outcomes = await Promise.all(models.map(async (model, index) =>
          await modelOutcome(model.name, batch.runs[index] as ScriptRunReport, timeoutMs)))
        const keeping = copying.then(async () => await keepSources(models, outcomes))
        copying = Promise.allSettled([keeping])
        const kept = await keeping
        const images: AppToolImage[] = []
        const pictures: string[] = []
        if (args.pictures !== false) {
          for (const [index, outcome] of outcomes.entries()) {
            if (outcome.status !== 'built') continue
            const run = batch.runs[index] as ScriptRunReport
            images.push({ data: await readFile(join(run.folder, 'files', 'picture.jpg')), mimeType: 'image/jpeg' })
            pictures.push(outcome.name)
          }
        }
        let sheet: SheetOutcome | undefined
        if (args.sheet !== undefined) {
          const made = await makeSheet(args.sheet, models, outcomes, sheetWith, {
            scripts, driver, folder, started, callMs: dependencies.maxTimeoutMs, maxPixels: options.sheetMaxPixels, signal,
          })
          sheet = made.outcome
          if (made.image !== undefined) images.push(made.image)
        }
        const callSeconds = Math.round(dependencies.maxTimeoutMs / 1000)
        const summary = { durationMs: Date.now() - started, parallel: batch.parallel, callSeconds, pictures, sheet, kept }
        const text = buildModelsText(outcomes, summary)
        const built = outcomes.some(outcome => outcome.status === 'built')
        return { text: [...batch.notes, text].join('\n\n'), images, ...built ? {} : { isError: true } }
      } finally {
        await rm(folder, { recursive: true, force: true })
      }
    },
  })
}

/** What the sheet's run needs from the call. */
interface SheetRun {
  readonly scripts: Pick<BlenderScripts, 'run'>
  readonly driver: string
  /** The call's folder of spec files. */
  readonly folder: string
  /** When the call began, as `Date.now()` gave it. */
  readonly started: number
  /** The time that the call may take, in milliseconds. */
  readonly callMs: number
  /** Most pixels of the sheet. */
  readonly maxPixels: number
  readonly signal: AbortSignal
}

/** What follows each reason why the sheet was not made, except that no model was built. */
const SHEET_AGAIN = ' To make it, call build_models again with one of these models, sheet, and the other .glb files in sheet_with.'

/**
 * Render the sheet of the models that were built and of the `sheet_with` files, in one more run that may take what is
 * left of the call's time. A sheet in a game project's `.wasdengine/sheets` folder first gets the folder made with the
 * files that keep its pictures, and the work file of a run that was stopped, out of the game and out of git.
 * @param path - the sheet's .png file.
 * @param models - the call's models.
 * @param outcomes - each model's outcome, in the same order.
 * @param sheetWith - the .glb files of earlier calls, from {@link earlierFiles}, shown after the call's models.
 * @param run - the driver, the spec folder, the call's time, and the sheet's pixels.
 * @returns how the sheet came out, and its JPEG copy for the result when it was made.
 */
async function makeSheet(
  path: string, models: readonly PlannedModel[], outcomes: readonly ModelOutcome[], sheetWith: readonly string[], run: SheetRun,
): Promise<{ readonly outcome: SheetOutcome; readonly image?: AppToolImage }> {
  const entries: { name: string; glb: string; size?: readonly number[] }[] = outcomes.flatMap((outcome, index) => outcome.status === 'built'
    ? [{ name: outcome.name, glb: (models[index] as PlannedModel).glb, size: outcome.report.size }] : [])
  if (entries.length === 0) return { outcome: { made: false, reason: 'no model was built.' } }
  const callSeconds = String(Math.round(run.callMs / 1000))
  const notMade = (reason: string): { readonly outcome: SheetOutcome } => ({ outcome: { made: false, reason: `${reason}${SHEET_AGAIN}` } })
  if (Date.now() >= run.started + run.callMs) return notMade(`the models used all of the call's ${callSeconds} seconds.`)
  for (const glb of sheetWith) entries.push({ name: basename(stem(glb)), glb })
  const spec: SheetSpec = {
    mode: 'sheet', models: entries, png: path, max_edge: AGENT_IMAGE_MAX_EDGE, max_pixels: run.maxPixels, columns: SHEET_COLUMNS,
  }
  const specPath = join(run.folder, 'sheet.json')
  await writeFile(specPath, JSON.stringify(spec))
  const sheets = dirname(path)
  if (basename(sheets) === 'sheets' && basename(dirname(sheets)) === '.wasdengine') {
    await mkdir(sheets, { recursive: true })
    await markSheetsFolder(sheets)
  }
  const report = await run.scripts.run({
    script: run.driver,
    runs: [{ args: [specPath], name: 'sheet' }],
    // The sheet's run may take the rest of the call's time, which ends it.
    timeoutMs: run.callMs,
    callTimeoutMs: run.callMs,
    startedAt: run.started,
  }, run.signal)
  const sheetRun = report.runs[0] as ScriptRunReport
  const end = await runEnd(sheetRun, run.callMs)
  switch (end.status) {
    case 'done': {
      const parsed = SheetReport.safeParse(end.report)
      if (!parsed.success) return notMade(`its run's report.json could not be read: ${sentence(firstIssue(parsed.error))}`)
      return { outcome: { made: true, path }, image: { data: await readFile(join(sheetRun.folder, 'files', 'sheet.jpg')), mimeType: 'image/jpeg' } }
    }
    case 'failed':
      return notMade(sentence(`${end.error.type}: ${end.error.message}`))
    case 'timed-out':
      return notMade(`its run was stopped after ${String(end.seconds)} s, when the call's ${callSeconds} seconds ran out.`)
    case 'stopped':
      return notMade(`Blender ${end.end}.`)
    case 'not-started':
      return notMade(sentence(end.reason))
    case 'unreadable':
      return notMade(`its run's ${end.file} could not be read: ${sentence(end.reason)}`)
  }
}

/** The message of an error, or the text of a thrown value that is not an Error. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A text that ends in a period, as one sentence among others. */
function sentence(text: string): string {
  return /[.!?]$/u.test(text) ? text : `${text}.`
}
