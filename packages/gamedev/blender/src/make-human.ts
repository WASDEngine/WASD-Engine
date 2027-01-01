/**
 * The MakeHuman provider for game_create_human, which runs the packaged script in a Blender process of its own.
 * @module
 */
import { constants } from 'node:fs'
import { access, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, parse } from 'node:path'
import type { Context, Events } from '@deepseek-ai/cordis'
import { WorkerReplyError, materializePayload } from '@deepseek-ai/dsh-app-mcp'
import type { HumanSpec, MakeHumanResult } from '@deepseek-ai/dsh-game-mcp'
import { z } from 'zod'
import { publish, type RunScript, type ScriptRuns } from './script-runs.ts'

const Report = z.object({
  bones: z.int().positive(),
  expressions: z.int().nonnegative(),
  triangles: z.int().positive(),
  bytes: z.int().positive(),
  credit: z.string().exactOptional(),
})

/**
 * The memory in bytes that Blender takes at the peak of a build: the most that a preset took for either engine, measured
 * with bpy 5.3.1 on a Mac and rounded up.
 */
const PEAK_BYTES: Readonly<Record<HumanSpec['quality'], number>> = { crowd: 1.2e9, game: 1.7e9, hero: 5.4e9, cinematic: 8.5e9 }

/** Only the arguments shared with the MakeHuman creator cross into Python, always as data. */
function options(engine: 'godot' | 'unreal', spec: HumanSpec): string {
  const { preset, quality, seed, gender, age, eyes, hair_color, outfit } = spec
  return JSON.stringify({ engine, preset, quality, seed, gender, age, eyes, hair_color, outfit })
}

/** The files beside a GLB in which Godot stored its maps, as an import with Godot's own settings does. */
async function storedMaps(path: string): Promise<string[]> {
  const { dir, name } = parse(path)
  const beside = (await readdir(dir)).filter(file => file.startsWith(`${name}_`)).sort()
  // Another model's name can start with this one's.
  const others = beside.filter(file => /\.(?:glb|gltf|vrm|fbx|blend|dae)$/iu.test(file)).map(file => `${parse(file).name}_`)
  const maps: string[] = []
  for (const file of beside) {
    if (others.some(other => file.startsWith(other)) || !beside.includes(`${file}.import`)) continue
    // Godot's mark on such a file.
    if (/generator_parameters=\{\s*"md5"/u.test(await readFile(join(dir, `${file}.import`), 'latin1'))) maps.push(file)
  }
  return maps
}

/**
 * Publish the import settings that the creator wrote for Godot, which keep the maps compressed in the graphics memory. Of
 * settings that the project has already, as a deleted model leaves them, only Godot's default for the maps changes, since
 * every other value is the project's own choice. The MPFB add-on's `delivery.py` does the same for a script that writes a
 * model into a project itself.
 * @param staged - the finished GLB beside which the creator wrote its settings.
 * @param path - the published GLB.
 * @returns what to tell about changed settings.
 * @throws when the project's settings cannot be read or written. They stay as they are then.
 */
async function publishSettings(staged: string, path: string): Promise<string | undefined> {
  const settings = `${path}.import`
  try {
    await publish(`${staged}.import`, settings)
    return undefined
  } catch (error) {
    // ENOENT: the creator writes settings for Godot only. Without them the model takes more graphics memory.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return undefined
  }
  // Latin-1 gives each byte a character, so nothing else of the file changes.
  const before = await readFile(settings, 'latin1')
  const after = before.replace(/(?<=^gltf\/embedded_image_handling=)1$/mu, '2')
  if (after === before) return undefined
  const maps = await storedMaps(path)
  // The rename would replace a read-only file, as version control keeps one that nobody checked out.
  await access(settings, constants.W_OK)
  await writeFile(`${staged}.import`, after, 'latin1')
  await rename(`${staged}.import`, settings)
  const note = `${basename(settings)} now has Godot compress the maps (gltf/embedded_image_handling=2 in place of its default, 1).`
  if (maps.length === 0) return note
  // Nothing here tells a map that somebody painted over, since the model that it came from is gone.
  return `${note} Unless the game uses them or somebody painted them over, delete the files in which Godot stored the maps before, `
    + `each with its .import file: ${maps.join(', ')}.`
}

/**
 * Answer requests for a rigged GLB, and whether one can be built, until the Blender plugin stops. Each call waits for setup
 * and the MCP server's first connection, then for the memory that builds which came earlier hold, and publishes only after
 * checking the measurements of the file Blender wrote.
 * @param ctx - Blender plugin context.
 * @param dataRoot - Blender's data folder, where the script is copied out of the app archive.
 * @param scripts - the plugin's script runs for other tools.
 */
export function provideMakeHuman(ctx: Context, dataRoot: string, scripts: ScriptRuns): void {
  async function build(
    run: RunScript, signal: AbortSignal, ...args: Parameters<Events['game-mcp/make-human']>
  ): Promise<MakeHumanResult> {
    const [path, engine, spec] = args
    const script = await materializePayload(new URL('../py/wasd_make_human.py', import.meta.url), dataRoot)
    await mkdir(dirname(path), { recursive: true })
    const stage = await mkdtemp(join(dirname(path), '.wasd-human-'))
    try {
      // The Unreal export uses its filename to name the skeletal mesh.
      const staged = join(stage, basename(path))
      await run(script, [staged, options(engine, spec)])
      const report = Report.safeParse(JSON.parse(await readFile(join(stage, 'report.json'), 'utf8')))
      if (!report.success) throw new WorkerReplyError('MakeHuman returned an invalid rig report.', { cause: report.error })
      const file = await lstat(staged)
      if (!file.isFile() || file.size !== report.data.bytes) throw new WorkerReplyError('MakeHuman did not finish writing the GLB.')
      signal.throwIfAborted()
      await publish(staged, path)
      // The model is finished, also when its settings stay as they are.
      const note = await publishSettings(staged, path).catch(() => undefined)
      return { path, ...report.data, ...note === undefined ? {} : { note } }
    } finally {
      // A folder that stays, as while a virus scanner holds a file in it, takes neither the model nor the failure's reason away.
      await rm(stage, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    }
  }

  ctx.on('game-mcp/check-make-human', async call => await scripts.call(call, async signal => await scripts.ready(signal) ? true : undefined))
  ctx.on('game-mcp/make-human', async (...args) => {
    const [, , { quality }, exec] = args
    return await scripts.call(exec.signal, async (signal) => {
      const run = await scripts.runner(exec, signal)
      if (run === undefined) return undefined
      return await scripts.build(PEAK_BYTES[quality], signal, async () => await build(run, signal, ...args))
    })
  })
}
