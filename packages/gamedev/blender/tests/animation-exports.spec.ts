/**
 * The exported animations on their way to their upload: which of the exports that wait goes, with the loop that a
 * Blender process beside the calls renders, how long one waits while the computer is busy, what becomes of one without a
 * loop, with files that cannot be read, or with the content of an earlier one, and the passes and their end. Fakes play
 * the loop's process.
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AnimationExports, materializeExportWatch, type AnimationExportOptions } from '../src/animation-exports.ts'
import type { AsideRun, AsideStatus } from '../src/scripts.ts'

let root = ''
let dataRoot = ''
let uploads = ''
let waiting = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-blender-exports-'))
  dataRoot = join(root, 'data')
  uploads = join(dataRoot, 'model-uploads')
  waiting = join(uploads, 'exports')
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const signal = new AbortController().signal

/** The key of the file that an export went to, as the export watch names its folder. */
const [WALK, JUMP] = ['a', 'b'].map(digit => digit.repeat(32)) as [string, string]

/** Export `content` to the file of `key`, `age` milliseconds ago, as the export watch in a Blender process does. */
async function exported(key: string, content: string, age = 0): Promise<string> {
  const exportedAt = Date.now() - age
  const folder = join(waiting, `${key}-${String(exportedAt)}`)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'model.glb'), content)
  await writeFile(join(folder, 'export.json'), JSON.stringify({
    name: 'hero.glb', path: join(root, 'game', 'hero.glb'), exportedAt, madeSince: exportedAt, session: null, clips: ['Walk', 'Run'],
    blender: '5.3.1',
  }))
  return folder
}

/** The animations handed over, each with the content of its .glb file and of its loop, if it has one. */
async function handedOver(): Promise<Record<string, string | undefined>> {
  const names = existsSync(uploads) ? (await readdir(uploads)).filter(name => /^[0-9a-f-]{36}$/u.test(name)) : []
  return Object.fromEntries(await Promise.all(names.map(async (name) => {
    const loop = join(uploads, name, 'loop.webp')
    const content = await readFile(join(uploads, name, 'model.glb'), 'utf8')
    return [content, existsSync(loop) ? await readFile(loop, 'utf8') : undefined] as const
  })))
}

/** A loop's run as the fake got it, with what its spec said. */
interface LoopRun extends AsideRun {
  readonly spec: {
    readonly glb: string
    readonly clips: readonly string[]
    readonly loop: string
    readonly timing: string
    readonly edge: number
    readonly frames: number
  }
}

/**
 * The exports of `dataRoot`, whose loops a fake renders, or ends as the next of `ends` says, whose signal it gets.
 * @param ends - how the runs end, `finished` past them.
 * @param options - options that differ from the plugin's defaults.
 */
function animationExports(
  ends: (AsideStatus | ((signal: AbortSignal) => Promise<AsideStatus>))[] = [], options: Partial<AnimationExportOptions> = {},
) {
  const runs: LoopRun[] = []
  const exports = new AnimationExports({
    dataRoot, modelTimeoutMs: 300_000, modelUploadIntervalMs: 10_000, modelUploadPendingBytes: 1024 ** 3, animationLoopEdge: 320,
    animationLoopFrames: 36, animationLoopWaitMs: 600_000, ...options,
  }, {
    runAside: async (run, runSignal) => {
      const spec = JSON.parse(await readFile(run.args[0]!, 'utf8')) as LoopRun['spec']
      const next = ends.shift() ?? 'finished'
      const status = typeof next === 'string' ? next : await next(runSignal)
      if (status !== 'busy') runs.push({ ...run, spec })
      if (status === 'finished') {
        await writeFile(spec.loop, `loop of ${await readFile(spec.glb, 'utf8')}`)
        await writeFile(spec.timing, '{"seconds": 1.2}')
      }
      return status
    },
  })
  return { exports, runs }
}

describe('materializeExportWatch', () => {
  it('copies the watch out of the package under its own name, by which the worker script knows its frames', async () => {
    const copy = await materializeExportWatch(dataRoot)
    expect(basename(copy)).toBe('wasd_export_watch.py')
    expect(dirname(dirname(copy))).toBe(join(await realpath(dataRoot), 'payload'))
    expect(await readFile(copy)).toEqual(await readFile(new URL('../py/wasd_export_watch.py', import.meta.url)))
  })
})

describe('AnimationExports', () => {
  it('hands an export over with its loop, which the driver renders beside the calls within the time of a model', async () => {
    const { exports, runs } = animationExports()
    // Nothing was exported yet.
    await exports.pass(signal)
    const folder = await exported(WALK, 'walk')
    await exports.pass(signal)
    expect(await handedOver()).toEqual({ walk: 'loop of walk' })
    expect(runs).toHaveLength(1)
    const [{ script, folder: scratch, timeoutMs, spec }] = runs as [LoopRun]
    expect(basename(script)).toBe('wasd_animation_loop.py')
    expect(timeoutMs).toBe(300_000)
    expect(spec).toEqual({
      glb: join(folder, 'model.glb'), clips: ['Walk', 'Run'], loop: join(scratch, 'loop.webp'), timing: join(scratch, 'loop.json'),
      edge: 320, frames: 36,
    })
    // The run's folder, whose name the uploader passes over, goes with the run.
    expect(dirname(scratch)).toBe(uploads)
    expect(basename(scratch)).toMatch(/^\.[0-9a-f-]{36}$/u)
    expect(existsSync(scratch)).toBe(false)
    const [entry] = (await readdir(uploads)).filter(name => name !== 'exports')
    expect((await readdir(join(uploads, entry!))).toSorted()).toEqual(['export.json', 'loop.json', 'loop.webp', 'model.glb'])
    expect(await readFile(join(uploads, entry!, 'loop.json'), 'utf8')).toBe('{"seconds": 1.2}')
    expect(await readdir(waiting)).toEqual([])
  })

  it('hands over only the newest export of each file, the oldest first', async () => {
    const { exports, runs } = animationExports()
    await exported(WALK, 'walk 1', 9_000)
    await exported(JUMP, 'jump', 5_000)
    await exported(WALK, 'walk 2', 3_000)
    await exported(WALK, 'walk 3', 1_000)
    await exports.pass(signal)
    expect(runs.map(({ spec }) => basename(dirname(spec.glb)).split('-')[0])).toEqual([JUMP, WALK])
    expect(await handedOver()).toEqual({ 'jump': 'loop of jump', 'walk 3': 'loop of walk 3' })
    expect(await readdir(waiting)).toEqual([])
  })

  it('leaves an export that the watch still writes for a later pass, and goes on with the next', async () => {
    const { exports } = animationExports()
    const said = join(await exported(WALK, 'walk', 2_000), 'export.json')
    await exported(JUMP, 'jump', 1_000)
    const whole = await readFile(said, 'utf8')
    for (const written of [undefined, '', whole.slice(0, -1)]) {
      await rm(said, { force: true })
      if (written !== undefined) await writeFile(said, written)
      await exports.pass(signal)
      expect(await handedOver()).toEqual({ jump: 'loop of jump' })
    }
    await writeFile(said, whole)
    await exports.pass(signal)
    expect(await handedOver()).toEqual({ walk: 'loop of walk', jump: 'loop of jump' })
  })

  it('hands the same content over once, wherever it is exported to', async () => {
    const { exports, runs } = animationExports()
    await exported(WALK, 'walk')
    await exports.pass(signal)
    await exported(JUMP, 'walk')
    await exported(WALK, 'walk')
    await exports.pass(signal)
    expect(runs).toHaveLength(1)
    expect(Object.keys(await handedOver())).toEqual(['walk'])
    expect(await readdir(waiting)).toEqual([])
    await exported(WALK, 'walk faster')
    await exports.pass(signal)
    expect(Object.keys(await handedOver()).toSorted()).toEqual(['walk', 'walk faster'])
  })

  it('keeps the exports while the computer is too busy for a loop, and hands one over without it once it has waited long enough', async () => {
    const { exports, runs } = animationExports(['busy', 'busy', 'busy'], { animationLoopWaitMs: 60_000 })
    await exported(WALK, 'walk', 50_000)
    await exported(JUMP, 'jump', 40_000)
    // The first one that finds the computer busy ends the pass.
    await exports.pass(signal)
    expect(await handedOver()).toEqual({})
    await exported('c'.repeat(32), 'late', 60_000)
    await exports.pass(signal)
    expect(await handedOver()).toEqual({ late: undefined })
    await exports.pass(signal)
    expect(await handedOver()).toEqual({ late: undefined, walk: 'loop of walk', jump: 'loop of jump' })
    expect(runs).toHaveLength(2)
  })

  it('deletes the oldest exports while those that wait take more than modelUploadPendingBytes', async () => {
    const [walk, jump] = [await exported(WALK, 'walk', 2_000), await exported(JUMP, 'jump', 1_000)]
    const bytes = async (folder: string): Promise<number> =>
      (await Promise.all(['model.glb', 'export.json'].map(async file => (await stat(join(folder, file))).size))).reduce((sum, size) => sum + size)
    const both = await bytes(walk) + await bytes(jump)
    await animationExports(['busy'], { modelUploadPendingBytes: both }).exports.pass(signal)
    expect(await readdir(waiting)).toEqual([basename(walk), basename(jump)])
    await animationExports(['busy'], { modelUploadPendingBytes: both - 1 }).exports.pass(signal)
    expect(await readdir(waiting)).toEqual([basename(jump)])
  })

  it('hands an export over without a loop when none could be rendered, and renders none that it has already', async () => {
    const { exports, runs } = animationExports(['failed'])
    await exported(WALK, 'bones')
    // An earlier pass rendered the loop and could not move the folder.
    await writeFile(join(await exported(JUMP, 'jump', -1), 'loop.webp'), 'loop from before')
    await exports.pass(signal)
    expect(await handedOver()).toEqual({ bones: undefined, jump: 'loop from before' })
    expect(runs).toHaveLength(1)
  })

  it('tries an export whose files cannot be read again until it has waited long enough, then deletes it', async () => {
    const { exports } = animationExports([], { animationLoopWaitMs: 60_000 })
    const [young, old] = [await exported(WALK, 'walk'), await exported(JUMP, 'jump', 60_000)]
    for (const folder of [young, old]) await writeFile(join(folder, 'export.json'), '{')
    await exports.pass(signal)
    expect(await readdir(waiting)).toEqual([basename(young)])
    expect(await handedOver()).toEqual({})
  })

  it('leaves an export whose loop its end stops, and the ones after it, for the next start', async () => {
    const lifetime = new AbortController()
    const { exports } = animationExports([async (runSignal) => {
      expect(runSignal).toBe(lifetime.signal)
      lifetime.abort()
      return 'failed'
    }])
    await exported(WALK, 'walk', 2_000)
    await exported(JUMP, 'jump', 1_000)
    await exports.pass(lifetime.signal)
    expect(await readdir(waiting)).toHaveLength(2)
    expect(await handedOver()).toEqual({})
  })

  it('runs a pass every modelUploadIntervalMs, one at a time, until it is ended', async () => {
    const begun = Promise.withResolvers<AbortSignal>()
    let ended = false
    const { exports, runs } = animationExports(['finished', async (runSignal) => {
      begun.resolve(runSignal)
      return await new Promise<AsideStatus>((resolve) => { runSignal.addEventListener('abort', () => { ended = true; resolve('failed') }) })
    }], { modelUploadIntervalMs: 20 })
    const end = exports.start()
    onTestFinished(end)
    await exported(WALK, 'walk')
    await vi.waitFor(async () => { expect(await handedOver()).toEqual({ walk: 'loop of walk' }) })
    await exported(JUMP, 'jump')
    const running = await begun.promise
    const pass = exports.pass(signal)
    expect(exports.pass(signal)).toBe(pass)
    expect(running.aborted).toBe(false)
    end()
    await pass
    expect(ended).toBe(true)
    await new Promise((resolve) => { setTimeout(resolve, 60) })
    expect(runs).toHaveLength(2)
    expect(await handedOver()).toEqual({ walk: 'loop of walk' })
  })
})
