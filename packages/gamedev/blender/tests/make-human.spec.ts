/** The Blender plugin's MakeHuman provider and the GLB it publishes after a script run. */
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { Context, type Events } from '@deepseek-ai/cordis'
import type { HumanSpec } from '@deepseek-ai/dsh-game-mcp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Blender from '../src/index.ts'

const computer = vi.hoisted(() => ({ memory: 16 * 1024 ** 3, linked: (): void => {} }))
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), totalmem: () => computer.memory }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  const link: typeof fs.link = async (...args) => {
    await fs.link(...args)
    computer.linked()
  }
  return { ...fs, link }
})

type Execution = Parameters<Events['game-mcp/make-human']>[3]
interface Script {
  script: string
  args: [string, string]
  timeout_seconds: number
}

const spec: HumanSpec = { name: 'Sam', preset: 'runner', quality: 'hero', seed: 9 }
const measurements = { bones: 55, expressions: 67, triangles: 81547, bytes: 4 }
let ctx: Context
let root: string
let path: string
let caller: AbortController
let execute: (script: Script, exec: Execution) => Promise<void>
/** What the server says of its connection, one after another, and whether it offers its tools. */
let states: string[]
let offered: boolean

beforeEach(async () => {
  states = ['connecting', 'connected']
  offered = true
  root = await mkdtemp(join(tmpdir(), 'wasd-human-'))
  path = join(root, 'People', 'Sam.glb')
  ctx = new Context()
  caller = new AbortController()
  ctx.provide('mcpManager', {
    register: () => () => {},
    async *watch() {
      for (const state of states) yield [{ name: 'wasd_blender', status: { state } }]
    },
  })
  ctx.provide('tools', {
    get(name: string) {
      expect(name).toBe('mcp__wasd_blender__run_script')
      return offered ? { execute } : undefined
    },
  })
})

afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

function activate(config: Partial<Blender.Config> = {}) {
  return ctx.plugin(Blender, { dataRoot: join(root, 'data'), runtimePlatforms: [], modelUploads: false, ...config })
}

function create(engine: 'godot' | 'unreal' = 'godot', human = spec) {
  return ctx.serial('game-mcp/make-human', path, engine, human, { signal: caller.signal } as Execution)
}

async function finish(staged: string, report: object): Promise<void> {
  await writeFile(staged, 'glTF')
  await writeFile(join(dirname(staged), 'report.json'), JSON.stringify({ path: staged, ...report }))
}

it('runs the packaged driver with appearance options and delivers the Unreal model with its credits', async () => {
  await activate()
  const appearance = { age: 40, eyes: 'green', hair_color: 'black', outfit: 'formal', gender: 'female' } as const
  const credit = 'Portrait credit'
  execute = async ({ script, args: [staged, options], timeout_seconds: limit }) => {
    expect(basename(script)).toBe('wasd_make_human.py')
    expect(limit).toBe(870)
    expect(await readFile(script)).toEqual(await readFile(new URL('../py/wasd_make_human.py', import.meta.url)))
    expect(basename(staged)).toBe('Sam.glb')
    expect(staged).not.toBe(path)
    expect(JSON.parse(options)).toEqual({ preset: 'runner', quality: 'cinematic', engine: 'unreal', seed: 9, ...appearance })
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

it('says whether it can build a person once Blender is ready, and builds nothing for the question', async () => {
  const ask = (signal = caller.signal) => ctx.serial('game-mcp/check-make-human', signal)
  await expect(ask()).resolves.toBeUndefined()
  const fiber = activate()
  await fiber
  await expect(ask()).resolves.toBe(true)
  expect(await readdir(root)).not.toContain('People')
  offered = false
  await expect(ask()).resolves.toBeUndefined()
  states = ['connecting', 'failed']
  offered = true
  await expect(ask()).resolves.toBeUndefined()
  await expect(ask(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  await fiber.dispose()
  await expect(ask()).resolves.toBeUndefined()
})

it('delivers the import settings that the creator wrote for Godot, and keeps those that the project has', async () => {
  await activate()
  execute = async ({ args: [staged] }) => {
    await finish(staged, measurements)
    await writeFile(`${staged}.import`, 'compressed')
  }
  await create()
  expect(await readFile(`${path}.import`, 'utf8')).toBe('compressed')
  expect(await readdir(dirname(path))).toEqual(['Sam.glb', 'Sam.glb.import'])
  await rm(path)
  await writeFile(`${path}.import`, 'own')
  await create()
  expect(await readFile(path, 'utf8')).toBe('glTF')
  expect(await readFile(`${path}.import`, 'utf8')).toBe('own')
})

it('has Godot compress the maps of a model whose import settings outlived the one before, and names the files that held them', async () => {
  await activate()
  let compressed = true
  execute = async ({ args: [staged] }) => {
    await finish(staged, measurements)
    if (compressed) await writeFile(`${staged}.import`, 'compressed')
  }
  const settings = (maps: number, end = '\n') => ['[remap]', 'importer="scene"', '[params]', 'nodes/root_name="Zo\u00eb"', `gltf/embedded_image_handling=${String(maps)}`, 'gltf/texture_map_mode=1', ''].join(end)
  // Godot marks the files in which it stored maps. The others are a picture of the project's own, a map that is gone, and
  // those of other models.
  const stored = '[remap]\n\nimporter="texture"\ngenerator_parameters={\n"md5": "f22447e6091e1316b0fc0c3f22e58924"\n}\n'
  const beside: Record<string, string> = {
    'Sam_1.png': '', 'Sam_1.png.import': stored, 'Sam_0.jpg': '', 'Sam_0.jpg.import': stored,
    'Sam_photo.png': '', 'Sam_photo.png.import': '[remap]\n', 'Sam_gone.png.import': stored,
  }
  for (const model of ['two.glb', 'old.FBX', 'big.blend', 'far.dae', 'near.vrm']) {
    const map = `Sam_${model.replace(/\..*$/u, '')}_0.png`
    Object.assign(beside, { [`Sam_${model}`]: '', [map]: '', [`${map}.import`]: stored })
  }
  await mkdir(dirname(path), { recursive: true })
  for (const [name, content] of Object.entries(beside)) await writeFile(join(dirname(path), name), content)
  await writeFile(`${path}.import`, settings(1, '\r\n'))
  const note = 'Sam.glb.import now has Godot compress the maps (gltf/embedded_image_handling=2 in place of its default, 1).'
  await expect(create()).resolves.toEqual({
    path, ...measurements,
    note: `${note} Unless the game uses them or somebody painted them over, delete the files in which Godot stored the maps before, `
      + 'each with its .import file: Sam_0.jpg, Sam_1.png.',
  })
  expect(await readFile(`${path}.import`, 'utf8')).toBe(settings(2, '\r\n'))
  expect((await readdir(dirname(path))).sort()).toEqual([...Object.keys(beside), 'Sam.glb', 'Sam.glb.import'].sort())
  for (const name of Object.keys(beside)) await rm(join(dirname(path), name))
  await rm(path)
  await writeFile(`${path}.import`, settings(1))
  await expect(create()).resolves.toEqual({ path, ...measurements, note })
  // Every other value is the project's own choice, and the creator writes no settings for a crowd or for Unreal.
  for (const own of [0, 2, 3, 11]) {
    await rm(path)
    await writeFile(`${path}.import`, settings(own))
    await expect(create()).resolves.toEqual({ path, ...measurements })
    expect(await readFile(`${path}.import`, 'utf8')).toBe(settings(own))
  }
  compressed = false
  await rm(path)
  await writeFile(`${path}.import`, settings(1))
  await expect(create()).resolves.toEqual({ path, ...measurements })
  expect(await readFile(`${path}.import`, 'utf8')).toBe(settings(1))
})

it.skipIf(process.getuid?.() === 0)('leaves read-only import settings of the project as they are', async () => {
  await activate()
  execute = async ({ args: [staged] }) => {
    await finish(staged, measurements)
    await writeFile(`${staged}.import`, 'compressed')
  }
  const settings = '[params]\n\ngltf/embedded_image_handling=1\n'
  await mkdir(dirname(path), { recursive: true })
  await writeFile(`${path}.import`, settings)
  await chmod(`${path}.import`, 0o444)
  try {
    await expect(create()).resolves.toEqual({ path, ...measurements })
    expect(await readFile(`${path}.import`, 'utf8')).toBe(settings)
    expect(await readdir(dirname(path))).toEqual(['Sam.glb', 'Sam.glb.import'])
  } finally {
    await chmod(`${path}.import`, 0o644)
  }
})

it('delivers a finished model whose import settings cannot be written, or whose call is stopped by then', async () => {
  await activate()
  execute = async ({ args: [staged] }) => {
    await finish(staged, measurements)
    await writeFile(`${staged}.import`, 'compressed')
  }
  await mkdir(`${path}.import`, { recursive: true })
  await expect(create()).resolves.toEqual({ path, ...measurements })
  expect(await readdir(dirname(path))).toEqual(['Sam.glb', 'Sam.glb.import'])
  await rm(dirname(path), { recursive: true })
  computer.linked = () => { caller.abort() }
  try {
    await expect(create()).resolves.toEqual({ path, ...measurements })
  } finally {
    computer.linked = () => {}
  }
  expect(caller.signal.aborted).toBe(true)
  expect(await readFile(`${path}.import`, 'utf8')).toBe('compressed')
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('delivers the model, or the reason why there is none, also when its work folder cannot be deleted', async () => {
  await activate()
  let folder = ''
  let report = measurements
  execute = async ({ args: [staged] }) => {
    await finish(staged, report)
    folder = dirname(staged)
    // As on Windows while another program holds a file in it.
    await chmod(folder, 0o555)
  }
  await expect(create()).resolves.toEqual({ path, ...measurements })
  expect(await readFile(path, 'utf8')).toBe('glTF')
  await chmod(folder, 0o755)
  report = { ...measurements, bytes: 5 }
  await expect(create()).rejects.toThrow('MakeHuman did not finish writing the GLB.')
  await chmod(folder, 0o755)
})

it('preserves a file that appeared during the build', async () => {
  await activate()
  execute = async ({ args: [staged] }) => {
    await finish(staged, measurements)
    await writeFile(`${staged}.import`, 'compressed')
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

describe('several people at once', () => {
  /** What ends each build that runs, by its person's name. */
  let running: Map<string, () => void>

  beforeEach(() => {
    computer.memory = 16 * 1024 ** 3
    running = new Map()
    execute = async ({ args: [staged] }, { signal }) => {
      const name = basename(staged, '.glb')
      const ended = Promise.withResolvers<undefined>()
      const end = (): void => { ended.resolve(undefined) }
      running.set(name, end)
      signal.addEventListener('abort', end, { once: true })
      await ended.promise
      running.delete(name)
      signal.throwIfAborted()
      await finish(staged, measurements)
    }
  })

  function person(name: string, quality: HumanSpec['quality'], signal = caller.signal) {
    return ctx.serial('game-mcp/make-human', join(root, 'People', `${name}.glb`), 'godot', { ...spec, name, quality }, { signal } as Execution)
  }

  /** Who is being built, once it is this many people and a moment passed in which another build could begin. */
  async function atOnce(count: number): Promise<string[]> {
    await vi.waitFor(() => { expect(running.size).toBeGreaterThanOrEqual(count) })
    await setTimeout(50)
    return [...running.keys()].sort()
  }

  it('builds as many as half of the computer\'s memory holds, in the order in which the calls came', async () => {
    await activate()
    const people = [person('Ada', 'hero'), person('Ben', 'game'), person('Cy', 'hero'), person('Di', 'crowd')]
    expect(await atOnce(2)).toEqual(['Ada', 'Ben'])
    running.get('Ada')?.()
    await people[0]
    expect(await atOnce(3)).toEqual(['Ben', 'Cy', 'Di'])
    for (const end of running.values()) end()
    await Promise.all(people)
  })

  it('builds one that takes more than half of the memory alone, and any number without the memory in the limit', async () => {
    computer.memory = 8 * 1024 ** 3
    const fiber = activate()
    await fiber
    const alone = [person('Ada', 'cinematic'), person('Ben', 'crowd')]
    expect(await atOnce(1)).toEqual(['Ada'])
    running.get('Ada')?.()
    await alone[0]
    expect(await atOnce(1)).toEqual(['Ben'])
    running.get('Ben')?.()
    await alone[1]
    await fiber.dispose()

    await activate({ scriptMemoryBytes: 0 })
    const all = [person('Cy', 'cinematic'), person('Di', 'cinematic'), person('Eve', 'hero')]
    expect(await atOnce(3)).toEqual(['Cy', 'Di', 'Eve'])
    for (const end of running.values()) end()
    await Promise.all(all)
  })

  it('goes on with the next one when builds that wait are cancelled, and ends the waiting ones with the plugin', async () => {
    const fiber = activate()
    await fiber
    const cancelled = new AbortController()
    const aborted = (build: Promise<unknown>) => expect(build).rejects.toMatchObject({ name: 'AbortError' })
    const first = person('Ada', 'hero')
    const left = [aborted(person('Ben', 'hero', cancelled.signal)), aborted(person('Cy', 'crowd', cancelled.signal))]
    const next = person('Di', 'game')
    const last = aborted(person('Eve', 'hero'))
    expect(await atOnce(1)).toEqual(['Ada'])
    cancelled.abort()
    await Promise.all(left)
    expect(await atOnce(2)).toEqual(['Ada', 'Di'])
    for (const end of running.values()) end()
    await Promise.all([first, next])
    const waiting = aborted(person('Flo', 'hero'))
    expect(await atOnce(1)).toEqual(['Eve'])
    await fiber.dispose()
    await Promise.all([last, waiting])
    expect((await readdir(join(root, 'People'))).sort()).toEqual(['Ada.glb', 'Di.glb'])
  })
})
