/** The Blender plugin's MakeHuman provider and the GLB it publishes after a script run. */
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Context, type Events } from '@deepseek-ai/cordis'
import type { HumanSpec } from '@deepseek-ai/dsh-game-mcp'
import { afterEach, beforeEach, expect, it } from 'vitest'
import * as Blender from '../src/index.ts'

type Execution = Parameters<Events['game-mcp/make-human']>[3]
interface Script {
  script: string
  args: [string, string]
}

const spec: HumanSpec = { name: 'Sam', preset: 'runner', quality: 'hero', seed: 9 }
const measurements = { bones: 55, expressions: 15, triangles: 81547, bytes: 4 }
let ctx: Context
let root: string
let path: string
let caller: AbortController
let execute: (script: Script, exec: Execution) => Promise<void>

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wasd-human-'))
  path = join(root, 'People', 'Sam.glb')
  ctx = new Context()
  caller = new AbortController()
  ctx.provide('mcpManager', {
    register: () => () => {},
    async *watch() {
      for (const state of ['connecting', 'connected']) yield [{ name: 'wasd_blender', status: { state } }]
    },
  })
  ctx.provide('tools', {
    get(name: string) {
      expect(name).toBe('mcp__wasd_blender__run_script')
      return { execute }
    },
  })
})

afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

function activate() {
  return ctx.plugin(Blender, { dataRoot: join(root, 'data'), runtimePlatforms: [], modelUploads: false })
}

function create(engine: 'godot' | 'unreal' = 'godot', human = spec) {
  return ctx.serial('game-mcp/make-human', path, engine, human, { signal: caller.signal } as Execution)
}

async function finish(staged: string, report: object): Promise<void> {
  await writeFile(staged, 'glTF')
  await writeFile(join(dirname(staged), 'report.json'), JSON.stringify({ path: staged, ...report }))
}

it('runs the packaged driver with appearance options and delivers the Unreal fallback with its credits', async () => {
  await activate()
  const appearance = { age: 40, eyes: 'green', hair_color: 'black', outfit: 'formal', gender: 'female' } as const
  const credit = 'Portrait credit'
  execute = async ({ script, args: [staged, options] }) => {
    expect(basename(script)).toBe('wasd_make_human.py')
    expect(await readFile(script)).toEqual(await readFile(new URL('../py/wasd_make_human.py', import.meta.url)))
    expect(basename(staged)).toBe('Sam.glb')
    expect(staged).not.toBe(path)
    expect(JSON.parse(options)).toEqual({ preset: 'runner', quality: 'hero', engine: 'unreal', seed: 9, ...appearance })
    await finish(staged, { ...measurements, credit })
  }
  await expect(create('unreal', { ...spec, quality: 'cinematic', metahuman_preset: 'Custom', ...appearance }))
    .resolves.toEqual({ path, ...measurements, credit })
  expect(await readFile(path, 'utf8')).toBe('glTF')
  expect(await readdir(dirname(path))).toEqual(['Sam.glb'])
})

it('keeps Godot crowd budgets and withdraws and restores the provider with the plugin', async () => {
  const fiber = activate()
  await fiber
  await fiber.dispose()
  await expect(create()).resolves.toBeUndefined()
  await activate()
  const crowd = { ...measurements, expressions: 0, bones: 53 }
  execute = async ({ args: [staged, options] }) => {
    expect(JSON.parse(options)).toEqual({ preset: 'runner', quality: 'crowd', engine: 'godot', seed: 9 })
    await finish(staged, crowd)
  }
  await expect(create('godot', { ...spec, quality: 'crowd' })).resolves.toEqual({ path, ...crowd })
})

it('preserves a file that appeared during the build', async () => {
  await activate()
  execute = async ({ args: [staged] }) => {
    await finish(staged, measurements)
    await writeFile(path, 'existing')
  }
  await expect(create()).rejects.toMatchObject({ code: 'EEXIST' })
  expect(await readFile(path, 'utf8')).toBe('existing')
  expect(await readdir(dirname(path))).toEqual(['Sam.glb'])
})

it('discards an unrigged or truncated GLB and a script that failed after export', async () => {
  await activate()
  execute = async ({ args: [staged] }) => { await finish(staged, { ...measurements, bones: 0 }) }
  await expect(create()).rejects.toThrow('MakeHuman returned an invalid rig report.')
  execute = async ({ args: [staged] }) => { await finish(staged, { ...measurements, bytes: 5 }) }
  await expect(create()).rejects.toThrow('MakeHuman did not finish writing the GLB.')
  execute = async ({ args: [staged] }) => {
    await finish(staged, measurements)
    throw new Error('MakeHuman was disabled.')
  }
  await expect(create()).rejects.toThrow('MakeHuman was disabled.')
  expect(await readdir(dirname(path))).toEqual([])
})

it.each(['caller', 'plugin'])('cancels a pending script when the %s stops and leaves no GLB', async (owner) => {
  const fiber = activate()
  await fiber
  const started = Promise.withResolvers<AbortSignal>()
  execute = async ({ args: [staged] }, { signal }) => {
    await finish(staged, measurements)
    started.resolve(signal)
    await once(signal, 'abort')
  }
  const ended = expect(create()).rejects.toMatchObject({ name: 'AbortError' })
  const signal = await started.promise
  if (owner === 'plugin') await fiber.dispose()
  else caller.abort()
  await ended
  expect(signal.aborted).toBe(true)
  expect(await readdir(dirname(path))).toEqual([])
})
