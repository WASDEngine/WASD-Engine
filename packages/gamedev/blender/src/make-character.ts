/**
 * The provider for game_create_character: it has the character drawn from all sides, builds the model from the drawings
 * in a Blender process of its own, has those drawn again that the builder cannot use, and publishes the finished GLB.
 * @module
 */
import type { Buffer } from 'node:buffer'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Context, Events } from '@deepseek-ai/cordis'
import { WorkerReplyError, materializePayload } from '@deepseek-ai/dsh-app-mcp'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { CharacterSpec, GameImages, MakeCharacterResult } from '@deepseek-ai/dsh-game-mcp'
import { markSheetsFolder, writeWhole } from '@deepseek-ai/dsh-game-mcp/kit'
import { z } from 'zod'
import { CREATOR_FAILED, CharacterDrawings, SHEETS, sweepDrawings, type Draw } from './character-drawings.ts'
import { queueModelUpload } from './model-uploads.ts'
import { publish, type RunScript, type ScriptRuns } from './script-runs.ts'

/** Why no character can be drawn while the user has images off, which a call may meet that got the tool before. */
const NO_IMAGES = 'A character is made from drawings, and agents cannot make images now. The user can turn on Image under AI models in Settings › General.'

/** What gets bones of its own besides the body. */
const PARTS = ['tail', 'cape'] as const

const Reasons = z.partialRecord(z.enum(SHEETS), z.string())

/** What every run reports: why sheets have to be drawn again, by their names. */
const Problems = z.object({ problems: Reasons })

/** What a build reports that could use its sheets. */
const Report = z.object({
  left_out: Reasons,
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]),
  triangles: z.int().positive(),
  bones: z.int().positive(),
  parts: z.array(z.enum(PARTS)),
  apart: z.boolean(),
  bytes: z.int().positive(),
  textures: z.array(z.int().positive()),
  blender: z.string(),
  seconds: z.number().nonnegative(),
})

/**
 * The memory in bytes that Blender takes at the peak of a run, for a look at the first sheet and for a build: the most
 * that one took, measured with bpy 5.3.1 on a Mac and rounded up.
 */
const PEAK_BYTES = { check: 1e9, build: 3.4e9 } as const

/** What the plugin's configuration sets for characters. */
export interface CharacterLimits {
  /** Most drawings of one sheet in a call. */
  readonly drawings: number
  /** Milliseconds for which the drawings of an unfinished character are kept. */
  readonly keepMs: number
  /** Whether finished models are handed over for their upload. */
  readonly uploads: boolean
}

/** A run's report as its kind has it. */
function parsed<T>(kind: z.ZodType<T>, report: unknown): T {
  const { data, error } = kind.safeParse(report)
  if (data === undefined) throw new WorkerReplyError('Blender returned an invalid report of the character.', { cause: error })
  return data
}

/** What the caller has to know about a finished model, as sentences for the agent. */
function notesOn(spec: CharacterSpec, { parts, apart }: z.infer<typeof Report>, flat: boolean): string[] {
  const unfound = PARTS.filter(part => spec[part] && !parts.includes(part))
  return [
    ...flat ? ['No usable drawing of its depth could be made, so its face and clothes are flatter than they could be.'] : [],
    ...unfound.map(part => `The drawings do not tell its ${part} from its body, so the ${part} may look wrong and has no bones.`),
    ...flat || unfound.length > 0 ? ['The same call with a new name tries again.'] : [],
    // What hangs there is the part that was asked for, if that was not found.
    ...apart && unfound.length === 0
      ? ['Something hangs off its body, such as a tail or a cape, and was left out. If it has one, make it again under a new name with tail or cape set to true.']
      : [],
  ]
}

/**
 * Put a finished GLB into its project, with the settings that a Godot project imports it with. They come first, since
 * Godot writes its own beside a GLB that it finds without any.
 * @param folder - the folder of the build.
 * @param path - the GLB's place in the project.
 * @param godot - whether the build wrote settings.
 * @throws the file system's error, such as `EEXIST` for a GLB that is there by now, after taking the settings away again.
 */
async function deliver(folder: string, path: string, godot: boolean): Promise<void> {
  const settings = `${path}.import`
  const boneMap = path.replace(/\.glb$/u, '.bone_map.tres')
  const placed: string[] = []
  try {
    if (godot) {
      // Those of an earlier character of that name, which was deleted, name the map and may hold choices of the project.
      const old = await readFile(settings, 'utf8').catch(() => '')
      for (const file of old.includes(basename(boneMap)) ? [boneMap] : [boneMap, settings]) {
        await rename(join(folder, basename(file)), file)
        placed.push(file)
      }
    }
    await publish(join(folder, basename(path)), path)
  } catch (error) {
    await Promise.all(placed.map(async (file) => { await rm(file, { force: true }) }))
    throw error
  }
}

/** Put the picture of a character among those that the game tools draw of the project's assets. */
async function keepPicture(path: string, picture: Buffer): Promise<void> {
  const folder = dirname(path)
  await mkdir(folder, { recursive: true })
  await markSheetsFolder(folder)
  await writeWhole(path, picture)
}

/** What a finished character was made from, as the Python script that goes along with the upload of a model. */
function record(spec: CharacterSpec, models: readonly string[]): string {
  const { name, description, height, quality } = spec
  // Of numbers, strings, and lists of them, JSON reads the same in Python.
  const values = { name, description, height, quality, parts: PARTS.filter(part => spec[part]), drawn_by: models }
  return `"""A character that game_create_character made from drawings."""\n\nCHARACTER = ${JSON.stringify(values, undefined, 4)}\n`
}

/**
 * Answer requests for a character until the Blender plugin stops. Each waits for the setup and the MCP server's first
 * connection before anything is drawn, and publishes only after checking the file that Blender wrote.
 * @param ctx - Blender plugin context.
 * @param dataRoot - Blender's data folder, which keeps the scripts and the drawings.
 * @param scripts - the plugin's script runs for other tools.
 * @param limits - what the configuration sets.
 */
export function provideMakeCharacter(ctx: Context, dataRoot: string, scripts: ScriptRuns, limits: CharacterLimits): void {
  ctx.effect(() => {
    const swept = sweepDrawings(dataRoot, limits.keepMs)
    return async () => { await swept }
  }, 'blender: old drawings of characters')

  async function make(
    run: RunScript, images: GameImages, signal: AbortSignal, ...args: Parameters<Events['game-mcp/make-character']>
  ): Promise<MakeCharacterResult> {
    const [{ glb, resource, sheet }, spec] = args
    const { name, height, quality, tail, cape } = spec
    const [driver, library] = await Promise.all([
      materializePayload(new URL('../py/wasd_make_character.py', import.meta.url), dataRoot),
      materializePayload(new URL('../py/wasd_character', import.meta.url), dataRoot),
    ])
    const draw: Draw = async request => await images.draw(request, signal)
    const drawings = await CharacterDrawings.open(dataRoot, glb, spec, limits.drawings, draw)
    await mkdir(dirname(glb), { recursive: true })
    const stage = await mkdtemp(join(dirname(glb), '.wasd-character-'))

    /** Run the builder over the drawings that are there. Returns its folder and its report. */
    async function build(mode: 'check' | 'build', wanted: object): Promise<{ readonly folder: string; readonly report: unknown }> {
      const folder = await mkdtemp(join(stage, `${mode}-`))
      const request = {
        mode, library: dirname(library), name, height, quality, redraw: drawings.redrawable(), sheets: drawings.files(), ...wanted,
      }
      await writeFile(join(folder, 'spec.json'), JSON.stringify(request))
      await scripts.build(PEAK_BYTES[mode], signal, async () => { await run(driver, [join(folder, 'spec.json')]) })
      return { folder, report: JSON.parse(await readFile(join(folder, 'report.json'), 'utf8')) }
    }

    /** Give up the drawings that a report names. Returns whether it names any. */
    async function rejected(report: unknown): Promise<boolean> {
      const { problems } = parsed(Problems, report)
      if (Object.keys(problems).length === 0) return false
      await drawings.reject(problems)
      return true
    }

    try {
      // Every other sheet is drawn from the first, so that one has to be good before they are.
      do await drawings.draw(['body'])
      while (await rejected((await build('check', {})).report))
      const blend = join(stage, 'model.blend')
      const wanted = {
        ...resource === undefined ? {} : { resource: resource.replace(/\.glb$/u, '') },
        ...limits.uploads ? { blend } : {},
      }
      let built: Awaited<ReturnType<typeof build>>
      do {
        await drawings.draw(['sides', 'relief', ...tail || cape ? ['body_parts', 'sides_parts'] as const : []])
        built = await build('build', wanted)
      } while (await rejected(built.report))

      const { folder } = built
      const report = parsed(Report, built.report)
      const { size, bones, triangles, bytes, parts, textures, seconds, blender } = report
      const file = await lstat(join(folder, basename(glb)))
      if (!file.isFile() || file.size !== bytes) throw new WorkerReplyError('Blender did not finish writing the GLB.')
      const picture = await readFile(join(folder, 'picture.jpg'))
      signal.throwIfAborted()
      await deliver(folder, glb, resource !== undefined)
      // The character is finished, also when its picture cannot be kept.
      await keepPicture(sheet, picture).catch(() => {})
      const flat = drawings.files().relief === undefined || report.left_out.relief !== undefined
      const models = drawings.models()
      if (limits.uploads) {
        const script = join(stage, 'character.py')
        await writeFile(script, record(spec, models))
        await queueModelUpload(dataRoot, {
          name, script, blend, picture,
          report: { size, triangles, parts, textures, seconds, blender, empties: [], animations: [], notes: [], glb_bytes: bytes },
        })
      }
      await drawings.finish()
      return { size, bones, triangles, bytes, parts, models, notes: notesOn(spec, report, flat) }
    } finally {
      // A folder that stays, as while a virus scanner holds a file in it, takes neither the model nor the failure's reason away.
      await rm(stage, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    }
  }

  ctx.on('game-mcp/make-character', async (...args) => {
    const exec = args[2]
    // Taken once, so that a character which was begun is finished when the user turns images off meanwhile.
    const images = ctx.get('gameImages')
    if (images === undefined) throw new HarnessError(NO_IMAGES, CREATOR_FAILED)
    return await scripts.call(exec.signal, async (signal) => {
      const run = await scripts.runner(exec, signal)
      return run === undefined ? undefined : await make(run, images, signal, ...args)
    })
  })
}
