/** The Blender plugin's character provider: the drawings that it asks for, the runs of its builder, and what it publishes. */
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { Context, type Events } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { CharacterFiles, CharacterSpec, DrawImageRequest, DrawImageResult } from '@deepseek-ai/dsh-game-mcp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Blender from '../src/index.ts'

const computer = vi.hoisted(() => ({ memory: 16 * 1024 ** 3 }))
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), totalmem: () => computer.memory }))

type Execution = Parameters<Events['game-mcp/make-character']>[2]

/** What the builder is asked for, as `py/wasd_make_character.py` reads it. */
interface Build {
  readonly mode: 'check' | 'build'
  readonly library: string
  readonly name: string
  readonly height: number
  readonly quality: string
  readonly redraw: readonly string[]
  readonly sheets: Readonly<Record<string, string>>
  readonly resource?: string
  readonly blend?: string
}

const GLB = 'glTF character'
const report = {
  problems: {}, left_out: {}, size: [1.6, 0.5, 1.9], triangles: 25010, bones: 52, fingers: [5, 5], legs: 'measured', parts: [] as string[],
  apart: false, unreached: 0, bytes: GLB.length, textures: [2048, 1024], blender: '5.3.1', seconds: 21.5,
}
const measured = { size: [1.6, 0.5, 1.9], bones: 52, triangles: 25010, bytes: GLB.length, models: ['muse-image-2'] }
const orc: CharacterSpec = {
  name: 'Orc', description: 'A broad green orc in rusty plate armor.', height: 1.9, quality: 'game', tail: false, cape: false,
}

let ctx: Context
let root: string
let files: CharacterFiles
let caller: AbortController
/** The images asked for, in order, by the sheet that each shows and as they were asked for. */
let asked: { readonly sheet: string; readonly request: DrawImageRequest }[]
/** The builder's runs, in order. */
let runs: Build[]
/** What the image service answers to the next requests for a sheet, before it goes on drawing. */
let answers: Record<string, (DrawImageResult | Error)[]>
/** What the builder reports in its next runs, before it goes on succeeding. */
let reports: object[]
/** What happens in a run before it reports. */
let during: (build: Build, exec: Execution) => Promise<void>
let connected: boolean

/** Which sheet a request is for: what it begins with, and for a map of the parts also what it is drawn from. */
function sheetOf({ prompt, images }: DrawImageRequest): string {
  if (prompt.startsWith('Character model sheet')) return 'body'
  if (prompt.startsWith('Side views')) return 'sides'
  if (prompt.includes('grayscale depth map')) return 'relief'
  return `${basename(images[0] ?? '').replace(/@.*$/u, '')}_parts`
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wasd-character-'))
  files = {
    glb: join(root, 'Game', 'models', 'people', 'Orc.glb'), resource: 'res://models/people/Orc.glb',
    sheet: join(root, 'Game', '.wasdengine', 'sheets', 'Orc.jpg'),
  }
  computer.memory = 16 * 1024 ** 3
  caller = new AbortController()
  asked = []
  runs = []
  answers = {}
  reports = []
  during = () => Promise.resolve()
  connected = true
  ctx = new Context()
  ctx.provide('mcpManager', {
    register: () => () => {},
    async *watch() { yield [{ name: 'wasd_blender', status: { state: connected ? 'connected' : 'failed' } }] },
  })
  ctx.provide('tools', { get: (name: string) => name === 'mcp__wasd_blender__run_script' ? { execute } : undefined })
})

afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

/** What `py/wasd_make_character.py` does, without Blender. */
async function execute(
  { script, args: [path], timeout_seconds: limit }: { script: string; args: [string]; timeout_seconds: number }, exec: Execution,
): Promise<void> {
  expect(basename(script)).toBe('wasd_make_character.py')
  // The longest time that a run may take, and not its default of 600 s.
  expect(limit).toBe(870)
  const build = JSON.parse(await readFile(path, 'utf8')) as Build
  runs.push(build)
  const folder = dirname(path)
  await during(build, exec)
  const result = reports.shift() ?? (build.mode === 'check' ? { problems: {} } : report)
  if (build.mode === 'build') {
    await writeFile(join(folder, `${build.name}.glb`), GLB)
    await writeFile(join(folder, 'picture.jpg'), 'picture')
    if (build.resource !== undefined) {
      await writeFile(join(folder, `${build.name}.glb.import`), `settings with ${build.name}.bone_map.tres`)
      await writeFile(join(folder, `${build.name}.bone_map.tres`), 'bone map')
    }
    if (build.blend !== undefined) await writeFile(build.blend, 'scene')
  }
  await writeFile(join(folder, 'report.json'), JSON.stringify(result))
}

function activate(config: Partial<Blender.Config> = {}) {
  return ctx.plugin(Blender, { dataRoot: join(root, 'data'), runtimePlatforms: [], modelUploads: false, ...config })
}

/** Make drawings, as the image tools do while the user has images on. Returns what turns them off. */
function drawing(): () => void {
  return ctx.provide('gameImages', {
    async draw(request: DrawImageRequest) {
      const sheet = sheetOf(request)
      asked.push({ sheet, request })
      const answer = answers[sheet]?.shift()
      if (answer instanceof Error) throw answer
      return await Promise.resolve(answer ?? drawn(`${sheet} ${String(asked.length)}`))
    },
  })
}

function drawn(data: string, model = 'muse-image-2'): DrawImageResult {
  return { ok: true, data: Buffer.from(data), format: 'png', model }
}

const DECLINED: DrawImageResult = { ok: false, reason: 'The request was declined by the safety filter.' }

function create(character: Partial<CharacterSpec> = {}, places = files, signal = caller.signal) {
  return ctx.serial('game-mcp/make-character', places, { ...orc, ...character }, { signal } as Execution)
}

/** The names of the sheets asked for, in order. */
const sheets = (): string[] => asked.map(({ sheet }) => sheet)

const FLAT = 'No usable drawing of its depth could be made, so its face and clothes are flatter than they could be.'
const AGAIN = 'The same call with a new name tries again.'
/** The note on a part that the call asked for and the drawings do not tell from the body. */
const unfound = (part: 'tail' | 'cape'): string => `The drawings do not tell its ${part} from its body, so the ${part} may look wrong and has no bones.`

/** Every file under a folder of the test, by its path there. */
async function listed(folder: string): Promise<string[]> {
  const entries = await readdir(join(root, folder), { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
  return files.map(path => path.slice(join(root, folder).length + 1)).sort()
}

it('has the front and back drawn and checked, then the rest from them, and delivers the model with its files', async () => {
  await activate()
  drawing()
  const contents: Record<string, string> = {}
  during = async ({ mode, library, sheets: paths }) => {
    for (const [sheet, path] of Object.entries(paths)) contents[`${mode} ${sheet}`] = await readFile(path, 'utf8')
    // The driver imports the package from the folder that it is told.
    expect(await readFile(join(library, 'wasd_character', 'build.py'), 'utf8'))
      .toBe(await readFile(new URL('../py/wasd_character/build.py', import.meta.url), 'utf8'))
  }
  await expect(create()).resolves.toEqual({ ...measured, parts: [], notes: [] })

  expect(sheets()).toEqual(['body', 'sides', 'relief'])
  const [body, ...others] = asked.map(({ request }) => request)
  expect(body).toMatchObject({ images: [], aspectRatio: '16:9', size: '2K', transparent: true })
  const first = runs[0]?.sheets.body
  expect(others).toMatchObject([{ images: [first], transparent: true }, { images: [first], transparent: false }])
  expect(contents).toEqual({ 'check body': 'body 1', 'build body': 'body 1', 'build sides': 'sides 2', 'build relief': 'relief 3' })
  const common = { library: runs[0]?.library, name: 'Orc', height: 1.9, quality: 'game', redraw: ['body', 'sides', 'relief', 'body_parts', 'sides_parts'] }
  expect(runs).toEqual([
    { mode: 'check', ...common, sheets: { body: first } },
    { mode: 'build', ...common, sheets: runs[1]?.sheets, resource: 'res://models/people/Orc' },
  ])

  expect(await readFile(files.glb, 'utf8')).toBe(GLB)
  expect(await readFile(files.sheet, 'utf8')).toBe('picture')
  // Godot and git leave the folder of the pictures out, and nothing of the work stays anywhere.
  expect(await listed('Game')).toEqual([
    '.wasdengine/sheets/.gdignore', '.wasdengine/sheets/.gitignore', '.wasdengine/sheets/Orc.jpg',
    'models/people/Orc.bone_map.tres', 'models/people/Orc.glb', 'models/people/Orc.glb.import',
  ].map(path => join(...path.split('/'))))
  expect(await readdir(join(root, 'data', 'characters'))).toEqual([])
})

it('asks for each drawing in words that an image model follows', async () => {
  await activate()
  drawing()
  const picture = join(root, 'concept.png')
  await writeFile(picture, 'concept')
  await create()
  await create({ name: 'Dragon', description: 'A red dragon.', picture, tail: true, cape: true }, { ...files, glb: join(root, 'Game', 'Dragon.glb') })
  const [, , , body, sides, relief, parts, sidesParts] = asked
  expect(sheets().slice(3)).toEqual(['body', 'sides', 'relief', 'body_parts', 'sides_parts'])
  expect(body?.request.images).toEqual([picture])
  for (const drawnFromBody of [sides, relief, parts]) expect(drawnFromBody?.request.images).toEqual([runs[2]?.sheets.body])
  expect(sidesParts?.request.images).toEqual([runs[3]?.sheets.sides])
  expect(parts?.request).toMatchObject({ transparent: false })
  expect(asked.map(({ sheet, request: { prompt } }) => ({ sheet, prompt }))).toMatchSnapshot()
  // The service takes no longer description.
  for (const { request } of asked) expect(request.prompt.length).toBeLessThan(10_000 - 1500)
})

it('has those drawn again that the builder cannot use, with the reason, and those that were drawn from them', async () => {
  await activate()
  drawing()
  reports = [
    { problems: { body: 'a figure is cut off at the edge' } }, { problems: {} },
    { problems: { sides: 'its two figures touch each other' } },
    { problems: { relief: 'it is flat', body_parts: 'its figures have another outline' } },
  ]
  await expect(create({ cape: true })).resolves.toMatchObject({ notes: [unfound('cape'), AGAIN] })
  expect(sheets()).toEqual(['body', 'body', 'sides', 'relief', 'body_parts', 'sides_parts', 'sides', 'sides_parts', 'relief', 'body_parts'])
  const again = [1, 6, 8, 9].map(index => asked[index]?.request.prompt.split('An earlier drawing could not be used: ')[1])
  expect(again).toEqual(['a figure is cut off at the edge.', 'its two figures touch each other.', 'it is flat.', 'its figures have another outline.'])
  // One that was drawn again only because its source was has no fault of its own.
  expect(asked[7]?.request.prompt).toBe(asked[5]?.request.prompt)
  expect(runs.map(({ mode, redraw }) => [mode, redraw.length])).toEqual([['check', 5], ['check', 5], ['build', 5], ['build', 5], ['build', 5]])
})

it('tells the builder which drawings it may refuse, and gives up after the last that a call may have', async () => {
  await activate({ characterDrawings: 2 })
  drawing()
  reports = [
    { problems: { body: 'it does not show two figures side by side' } }, { problems: { body: 'its two figures have different sizes' } },
  ]
  await expect(create()).rejects.toThrow('None of the drawings of the character could be used: in the last one, its two figures have different '
    + 'sizes. Describe a figure that stands upright on two legs and has two arms and nothing in its hands.')
  expect(runs.map(({ redraw }) => redraw)).toEqual([['body', 'sides', 'relief', 'body_parts', 'sides_parts'], ['sides', 'relief', 'body_parts', 'sides_parts']])
  expect(await listed('Game')).toEqual([])
})

it('leaves out a drawing that only refines the model when the service declines it, and says what that costs', async () => {
  await activate()
  drawing()
  answers = { relief: [DECLINED, DECLINED, DECLINED], sides: [DECLINED] }
  await expect(create()).resolves.toMatchObject({
    notes: [FLAT, AGAIN],
  })
  expect(sheets().sort()).toEqual(['body', 'relief', 'relief', 'relief', 'sides', 'sides'])
  expect(Object.keys(runs[1]?.sheets ?? {}).sort()).toEqual(['body', 'sides'])
})

it.each(['body', 'sides'])('fails with the reason of the service when it declines every drawing of the %s', async (sheet) => {
  await activate()
  drawing()
  answers = { [sheet]: [DECLINED, DECLINED, DECLINED] }
  await expect(create()).rejects.toThrow('The image service declined to draw the character. The request was declined by the safety filter. '
    + 'Describe the character in other words.')
  expect(sheets().filter(name => name === sheet)).toHaveLength(3)
  expect(await listed('Game')).toEqual([])
})

it('passes the image tools\' own failure on, and goes on with the drawings that are there when the call comes again', async () => {
  await activate()
  drawing()
  const limit = new HarnessError('Usage limit reached', 'IMAGE_USAGE_LIMIT')
  answers = { relief: [limit] }
  await expect(create()).rejects.toBe(limit)
  // The drawing that was under way at the same time is paid for, so it is kept too.
  expect(sheets()).toEqual(['body', 'sides', 'relief'])
  asked = []
  await expect(create()).resolves.toMatchObject({ notes: [] })
  expect(sheets()).toEqual(['relief'])

  // Another look, place, or picture is another character.
  const picture = join(root, 'concept.png')
  for (const content of ['one', 'two']) {
    await writeFile(picture, content)
    asked = []
    answers = { relief: [limit] }
    await expect(create({ name: 'Other', picture }, { ...files, glb: join(root, 'Game', 'Other.glb') })).rejects.toBe(limit)
    expect(sheets()).toEqual(['body', 'sides', 'relief'])
  }
  // Its size and budget change no drawing.
  asked = []
  await create({ name: 'Other', picture, height: 3, quality: 'crowd' }, { ...files, glb: join(root, 'Game', 'Other.glb') })
  expect(sheets()).toEqual(['relief'])
  expect(runs.at(-1)).toMatchObject({ height: 3, quality: 'crowd' })
})

it('names every model that drew the character, also of drawings that an earlier call left', async () => {
  await activate()
  drawing()
  answers = { body: [drawn('body', 'nano-banana-3')], relief: [new Error('offline')] }
  await expect(create()).rejects.toThrow('offline')
  await expect(create()).resolves.toMatchObject({ models: ['muse-image-2', 'nano-banana-3'] })
})

it('needs images and a connected Blender, and has nothing drawn without one', async () => {
  const fiber = activate()
  await fiber
  await expect(create()).rejects.toThrow('A character is made from drawings, and agents cannot make images now. '
    + 'The user can turn on Image under AI models in Settings › General.')
  drawing()
  connected = false
  await expect(create()).resolves.toBeUndefined()
  connected = true
  await fiber.dispose()
  await expect(create()).resolves.toBeUndefined()
  expect(asked).toEqual([])
  await activate()
  await expect(create()).resolves.toMatchObject(measured)
})

it('finishes a character that it began before the user turned images off, and begins none after', async () => {
  await activate()
  const turnOff = drawing()
  during = ({ mode }) => {
    if (mode === 'check') turnOff()
    return Promise.resolve()
  }
  await expect(create()).resolves.toMatchObject({ ...measured, notes: [] })
  expect(sheets()).toEqual(['body', 'sides', 'relief'])
  await expect(create({ name: 'Other' }, { ...files, glb: join(root, 'Game', 'Other.glb') })).rejects.toThrow('agents cannot make images now')
  expect(asked).toHaveLength(3)
})

it('puts no Godot files beside the model of another engine', async () => {
  await activate()
  drawing()
  await create({}, { glb: files.glb, sheet: files.sheet })
  expect(runs[1]).not.toHaveProperty('resource')
  expect(await readdir(dirname(files.glb))).toEqual(['Orc.glb'])
})

it('keeps the import settings of an earlier character of that name, and replaces those of another kind of model', async () => {
  await activate()
  drawing()
  const settings = `${files.glb}.import`
  await mkdir(dirname(files.glb), { recursive: true })
  await writeFile(settings, 'the project\'s own choice, with res://models/people/Orc.bone_map.tres')
  await create()
  expect(await readFile(settings, 'utf8')).toBe('the project\'s own choice, with res://models/people/Orc.bone_map.tres')
  expect(await readFile(files.glb.replace('.glb', '.bone_map.tres'), 'utf8')).toBe('bone map')
  await rm(files.glb)
  await writeFile(settings, 'of a tree')
  await create()
  expect(await readFile(settings, 'utf8')).toBe('settings with Orc.bone_map.tres')
})

it('replaces no model that appeared during the build, and takes its settings away again', async () => {
  await activate()
  drawing()
  during = async ({ mode }) => {
    if (mode === 'build') await writeFile(files.glb, 'existing')
  }
  await expect(create()).rejects.toMatchObject({ code: 'EEXIST' })
  expect(await listed('Game')).toEqual([join('models', 'people', 'Orc.glb')])
  expect(await readFile(files.glb, 'utf8')).toBe('existing')
})

it('delivers the model when its picture cannot be written', async () => {
  await activate()
  drawing()
  await mkdir(files.sheet, { recursive: true })
  await expect(create()).resolves.toMatchObject(measured)
  expect((await lstat(files.glb)).size).toBe(GLB.length)
})

it.each([
  ['an invalid report', { ...report, bones: 0 }, 'Blender returned an invalid report of the character.'],
  ['no report of its problems', { size: [1, 1, 1] }, 'Blender returned an invalid report of the character.'],
  ['a truncated model', { ...report, bytes: GLB.length + 1 }, 'Blender did not finish writing the GLB.'],
])('publishes nothing after %s, and keeps the drawings', async (_case, result, message) => {
  await activate()
  drawing()
  reports = [{ problems: {} }, result]
  await expect(create()).rejects.toThrow(message)
  expect(await listed('Game')).toEqual([])
  asked = []
  await create()
  expect(asked).toEqual([])
})

it('says what of the character has no bones of its own and what was left out', async () => {
  await activate()
  drawing()
  const notesOf = async (name: string, made: object, wanted: Partial<CharacterSpec> = {}) => {
    reports = [{ problems: {} }, { ...report, ...made }]
    return (await create({ name, ...wanted }, { ...files, glb: join(root, 'Game', `${name}.glb`) }))?.notes
  }
  const both = { tail: true, cape: true }
  expect(await notesOf('Cat', { parts: ['tail'], left_out: { relief: 'it is flat' } }, both)).toEqual([FLAT, unfound('cape'), AGAIN])
  expect(await notesOf('Fox', { apart: true })).toEqual([
    'Something hangs off its body, such as a tail or a cape, and was left out. If it has one, make it again under a new name with tail or cape set to true.',
  ])
  // What hangs off this one is the tail, which the call asked for.
  expect(await notesOf('Ape', { apart: true }, both)).toEqual([unfound('tail'), unfound('cape'), AGAIN])
  expect(await notesOf('Dog', { parts: ['tail', 'cape'] }, both)).toEqual([])
})

it('hands a finished character over for its upload, with what it was made from', async () => {
  await activate({ modelUploads: true, modelUploadIntervalMs: 2 ** 31 - 1 })
  drawing()
  reports = [{ problems: {} }, { ...report, parts: ['cape'] }]
  await create({ cape: true, description: 'A "quoted" orc, größer als ich.' })
  const uploads = join(root, 'data', 'model-uploads')
  const [entry = '', ...more] = await readdir(uploads)
  expect(more).toEqual([])
  const read = async (name: string): Promise<string> => await readFile(join(uploads, entry, name), 'utf8')
  expect(await read('model.blend')).toBe('scene')
  expect(await read('picture.jpg')).toBe('picture')
  expect(await read('script.py')).toMatchInlineSnapshot(`
    """"A character that game_create_character made from drawings."""

    CHARACTER = {
        "name": "Orc",
        "description": "A \\"quoted\\" orc, größer als ich.",
        "height": 1.9,
        "quality": "game",
        "parts": [
            "cape"
        ],
        "drawn_by": [
            "muse-image-2"
        ]
    }
    "
  `)
  expect(JSON.parse(await read('model.json'))).toMatchObject({
    name: 'Orc', details: { size: [1.6, 0.5, 1.9], triangles: 25010, parts: 1, textures: 2, glb_bytes: GLB.length, seconds: 21.5, blender: '5.3.1' },
  })
})

it('deletes the drawings of characters that were not finished in time as the plugin starts', async () => {
  const folder = join(root, 'data', 'characters')
  for (const [name, days] of [['old', 8], ['new', 6]] as const) {
    await mkdir(join(folder, name), { recursive: true })
    await writeFile(join(folder, name, 'body@muse-image-2.png'), 'body')
    const time = Date.now() / 1000 - days * 86_400
    await utimes(join(folder, name), time, time)
  }
  await activate()
  await vi.waitFor(async () => { expect(await readdir(folder)).toEqual(['new']) })
})

it.each(['caller', 'plugin'])('ends with the %s while it draws and while it builds, and keeps the drawings', async (owner) => {
  const fiber = activate()
  await fiber
  const signals: AbortSignal[] = []
  ctx.provide('gameImages', {
    async draw(request: DrawImageRequest, signal: AbortSignal) {
      asked.push({ sheet: sheetOf(request), request })
      signals.push(signal)
      if (asked.length !== 2) return drawn('drawing')
      const stopped = once(signal, 'abort')
      end()
      await stopped
      throw signal.reason
    },
  })
  let running = fiber
  const end = (): void => {
    if (owner === 'plugin') void running.dispose()
    else caller.abort()
  }
  await expect(create()).rejects.toMatchObject({ name: 'AbortError' })
  expect(signals.every(signal => signal.aborted)).toBe(true)

  await running.dispose()
  running = activate()
  await running
  caller = new AbortController()
  during = async ({ mode }, { signal }) => {
    if (mode !== 'build') return
    const stopped = once(signal, 'abort')
    end()
    await stopped
  }
  const before = asked.length
  await expect(create()).rejects.toMatchObject({ name: 'AbortError' })
  expect(sheets().slice(before)).not.toContain('body')
  expect(await listed('Game')).toEqual([])
})

describe('several characters at once', () => {
  it('builds as many as half of the computer\'s memory holds, while others are drawn', async () => {
    computer.memory = 12 * 1024 ** 3
    await activate()
    drawing()
    const building = new Map<string, () => void>()
    const order: string[] = []
    during = async ({ mode, name }) => {
      order.push(`${mode} ${name}`)
      if (mode === 'check') return
      const turn = Promise.withResolvers<undefined>()
      building.set(name, () => { turn.resolve(undefined) })
      await turn.promise
      building.delete(name)
    }
    const made = ['Ada', 'Ben'].map(async name => await create({ name }, { ...files, glb: join(root, 'Game', `${name}.glb`) }))
    await vi.waitFor(() => { expect(building.size).toBe(1) })
    await setTimeout(50)
    // A look at a sheet fits beside the build, and a second build does not.
    expect([...building.keys()]).toHaveLength(1)
    expect(order.filter(entry => entry.startsWith('check')).sort()).toEqual(['check Ada', 'check Ben'])
    expect(asked).toHaveLength(6)
    for (const finish of building.values()) finish()
    await vi.waitFor(() => { expect(order.filter(entry => entry.startsWith('build'))).toHaveLength(2) })
    await vi.waitFor(() => { expect(building.size).toBe(1) })
    for (const finish of building.values()) finish()
    await expect(Promise.all(made)).resolves.toHaveLength(2)
  })
})
