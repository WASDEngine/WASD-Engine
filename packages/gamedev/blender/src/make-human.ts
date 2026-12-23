/**
 * The MakeHuman provider for game_create_human. Run the packaged script through the same queue and runtime as
 * run_script, in a fresh process so the caller's current Blender scene is untouched.
 * @module
 */
import { constants } from 'node:fs'
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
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

/** Only the arguments shared with the MakeHuman creator cross into Python, always as data. */
function options(engine: 'godot' | 'unreal', spec: HumanSpec): string {
  const { preset, seed, gender, age, eyes, hair_color, outfit } = spec
  const quality = spec.quality === 'cinematic' ? 'hero' : spec.quality
  return JSON.stringify({ engine, preset, quality, seed, gender, age, eyes, hair_color, outfit })
}

/** Publish a complete GLB without replacing a file created during the build, even on volumes without hard links. */
async function publish(source: string, target: string): Promise<void> {
  try {
    await link(source, target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ''
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'].includes(code)) throw error
    await copyFile(source, target, constants.COPYFILE_EXCL)
  }
}

/**
 * Answer requests for a rigged GLB until the Blender plugin stops. Each call waits for setup and the MCP server's
 * first connection, and publishes only after checking the measurements of the file Blender wrote.
 * @param ctx - Blender plugin context with the MCP server manager.
 * @param dataRoot - Blender's data folder, where the script is copied out of the app archive.
 * @param ready - same runtime setup as the Blender tools.
 */
export function provideMakeHuman(ctx: Context, dataRoot: string, ready: AppToolsReady): void {
  const stop = new AbortController()
  const calls = new Set<Promise<MakeHumanResult | undefined>>()
  ctx.effect(() => async () => {
    stop.abort()
    await Promise.allSettled(calls)
  }, 'blender: MakeHuman')

  async function build(...args: Parameters<Events['game-mcp/make-human']>): Promise<MakeHumanResult | undefined> {
    const [path, engine, spec, exec] = args
    const signal = AbortSignal.any([stop.signal, exec.signal])
    signal.throwIfAborted()
    await ready(signal)
    for await (const servers of ctx.mcpManager.watch(signal)) {
      const server = servers.find(item => item.name === BLENDER_SERVER_NAME)
      if (server?.status.state === 'connecting') continue
      if (server?.status.state !== 'connected') return undefined
      break
    }
    signal.throwIfAborted()
    const runner = ctx.get('tools')?.get(`mcp__${BLENDER_SERVER_NAME}__run_script`)
    if (runner === undefined) return undefined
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
      return { path, ...report.data }
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  }

  ctx.on('game-mcp/make-human', async (...args) => {
    const call = build(...args)
    calls.add(call)
    try {
      return await call
    } finally {
      calls.delete(call)
    }
  })
}
