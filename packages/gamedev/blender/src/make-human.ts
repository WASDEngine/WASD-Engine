/**
 * The MakeHuman provider for game_create_human. Run the packaged script through the same queue and runtime as
 * run_script, in a fresh process so the caller's current Blender scene is untouched.
 * @module
 */
import { constants } from 'node:fs'
import { access, copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, parse } from 'node:path'
import type { Context, Events } from '@deepseek-ai/cordis'
import { WorkerReplyError, materializePayload, type AppToolsReady } from '@deepseek-ai/dsh-app-mcp'
import type { HumanSpec, MakeHumanResult } from '@deepseek-ai/dsh-game-mcp'
import { z } from 'zod'
import { BLENDER_SERVER_NAME } from './instructions.ts'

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

/** Lets builds begin in the order in which they came, as long as those that run fit into the memory; one always does. */
class BuildQueue {
  private held = 0
  private readonly waiting: { readonly bytes: number; readonly begin: () => void }[] = []

  /** @param limit - the memory in bytes for all builds that run. */
  constructor(private readonly limit: number) {}

  /**
   * Build once the memory is free.
   * @param bytes - the memory that the build takes.
   * @param signal - ends the wait.
   * @param build - the build.
   * @returns what the build returns.
   */
  async run<T>(bytes: number, signal: AbortSignal, build: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    const turn = Promise.withResolvers<void>()
    const waiter = { bytes, begin: turn.resolve }
    const leave = (): void => {
      const place = this.waiting.indexOf(waiter)
      if (place === -1) return
      this.waiting.splice(place, 1)
      turn.reject(signal.reason)
      this.next()
    }
    signal.addEventListener('abort', leave, { once: true })
    this.waiting.push(waiter)
    this.next()
    try {
      await turn.promise
    } finally {
      signal.removeEventListener('abort', leave)
    }
    try {
      return await build()
    } finally {
      this.held -= bytes
      this.next()
    }
  }

  private next(): void {
    for (let first = this.waiting[0]; first !== undefined; first = this.waiting[0]) {
      if (this.held > 0 && this.held + first.bytes > this.limit) return
      this.waiting.shift()
      this.held += first.bytes
      first.begin()
    }
  }
}

/** Only the arguments shared with the MakeHuman creator cross into Python, always as data. */
function options(engine: 'godot' | 'unreal', spec: HumanSpec): string {
  const { preset, quality, seed, gender, age, eyes, hair_color, outfit } = spec
  return JSON.stringify({ engine, preset, quality, seed, gender, age, eyes, hair_color, outfit })
}

/** Publish a complete file without replacing one created during the build, even on volumes without hard links. */
async function publish(source: string, target: string): Promise<void> {
  try {
    await link(source, target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ''
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'].includes(code)) throw error
    await copyFile(source, target, constants.COPYFILE_EXCL)
  }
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
 * @param ctx - Blender plugin context with the MCP server manager.
 * @param dataRoot - Blender's data folder, where the script is copied out of the app archive.
 * @param ready - same runtime setup as the Blender tools.
 * @param memoryBytes - the memory for all builds that run at once; one that takes more runs alone.
 */
export function provideMakeHuman(ctx: Context, dataRoot: string, ready: AppToolsReady, memoryBytes: number): void {
  const stop = new AbortController()
  const calls = new Set<Promise<unknown>>()
  const queue = new BuildQueue(memoryBytes)
  ctx.effect(() => async () => {
    stop.abort()
    await Promise.allSettled(calls)
  }, 'blender: MakeHuman')

  /** The tool that runs a script in Blender, once its server is connected; undefined when that is off or failed. */
  async function scriptTool(signal: AbortSignal) {
    signal.throwIfAborted()
    await ready(signal)
    for await (const servers of ctx.mcpManager.watch(signal)) {
      const server = servers.find(item => item.name === BLENDER_SERVER_NAME)
      if (server?.status.state === 'connecting') continue
      if (server?.status.state !== 'connected') return undefined
      break
    }
    signal.throwIfAborted()
    return ctx.get('tools')?.get(`mcp__${BLENDER_SERVER_NAME}__run_script`)
  }

  async function make(...args: Parameters<Events['game-mcp/make-human']>): Promise<MakeHumanResult | undefined> {
    const [, , { quality }, exec] = args
    const signal = AbortSignal.any([stop.signal, exec.signal])
    const runner = await scriptTool(signal)
    if (runner === undefined) return undefined
    return await queue.run(PEAK_BYTES[quality], signal, async () => await build(runner, signal, ...args))
  }

  async function build(
    runner: NonNullable<Awaited<ReturnType<typeof scriptTool>>>, signal: AbortSignal, ...args: Parameters<Events['game-mcp/make-human']>
  ): Promise<MakeHumanResult> {
    const [path, engine, spec, exec] = args
    const script = await materializePayload(new URL('../py/wasd_make_human.py', import.meta.url), dataRoot)
    await mkdir(dirname(path), { recursive: true })
    const stage = await mkdtemp(join(dirname(path), '.wasd-human-'))
    try {
      // The Unreal export uses its filename to name the skeletal mesh.
      const staged = join(stage, basename(path))
      signal.throwIfAborted()
      await runner.execute({ script, args: [staged, options(engine, spec)] }, { ...exec, signal })
      signal.throwIfAborted()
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

  async function counted<T>(call: Promise<T>): Promise<T> {
    calls.add(call)
    try {
      return await call
    } finally {
      calls.delete(call)
    }
  }

  ctx.on('game-mcp/check-make-human', async (signal) => {
    const runner = await counted(scriptTool(AbortSignal.any([stop.signal, signal])))
    return runner === undefined ? undefined : true
  })
  ctx.on('game-mcp/make-human', async (...args) => await counted(make(...args)))
}
