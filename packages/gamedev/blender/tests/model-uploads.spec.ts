/**
 * Uploads of models and animations: what `queueModelUpload` hands over and when it hands over nothing, the name and the
 * summary of a model's measurements as the site takes them, without the folders of this computer, the maker of each
 * hand-over among calls that overlap, the hand-overs that a call does not wait for, the sign-in's reads, the uploader's
 * passes (the request it sends for a model, without a .glb file that the site does not take, and for an animation, both
 * with the age of their oldest part and whether all of them was made here, the codes of the file and the project they
 * were saved to, and the request's time limit, the sign-in each was made under, also when it changes or cannot be read, the site's
 * refusals, the pauses and attempts after sends that the site did not take now, the order of the versions of one model,
 * the time and room they may take), and the Host plugin, which uploads what was handed over to a loopback site as
 * multipart form data and deletes what was handed over before its start.
 */
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { JsonObject } from '@deepseek-ai/dsh-app-mcp'
import type { GameMcpCall, GameMcpProvider } from '@deepseek-ai/dsh-game-mcp'
import { assetFileHeaders, contentDigest, MadeHereFiles } from '@deepseek-ai/dsh-game-mcp/kit'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import * as Blender from '../src/index.ts'
import {
  ANIMATION_UPLOAD_ROUTE, makerDetails, MAX_UPLOAD_BLEND_BYTES, MAX_UPLOAD_DETAILS_BYTES, MAX_UPLOAD_GLB_BYTES,
  MAX_UPLOAD_PICTURE_BYTES, MODEL_UPLOAD_ROUTE, MODEL_UPLOADS_FOLDER, ModelHandOvers, ModelMakers, ModelUploader, queueModelUpload,
  signInAccess, UNNAMED_MODEL, uploadDetails, uploadName, type ModelUploaderOptions, type QueuedModel, type SignInState,
  type UploadedReport, type UploadSite,
} from '../src/model-uploads.ts'

let root = ''
let dataRoot = ''
let outbox = ''
let madeHere = new MadeHereFiles('')
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-blender-uploads-'))
  dataRoot = join(root, 'data')
  outbox = join(dataRoot, MODEL_UPLOADS_FOLDER)
  madeHere = new MadeHereFiles(join(dataRoot, 'files-made-here.txt'))
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const SITE: UploadSite = { origin: 'https://app.example.test', token: 'wasd_token_one' }

function measurements(fields: Partial<UploadedReport> = {}): UploadedReport {
  return {
    seconds: 3.5, blender: '5.3.1', size: [1, 2, 0.5], triangles: 900, glb_bytes: 40_000, textures: [{}], parts: [{}, {}], empties: [{}],
    animations: ['Idle'], notes: ['The model floats 0.1 m above the ground.'], ...fields,
  }
}

/** The bytes of a stand-in picture: a JPEG header. */
const PICTURE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])

/** A built model: its script, .blend, and .glb files under `root`, `blendBytes` long for its .blend, and its picture's bytes. */
async function builtModel(name: string, blendBytes = 32): Promise<QueuedModel> {
  const folder = join(root, 'game', name)
  await mkdir(folder, { recursive: true })
  const script = join(folder, `${name}.py`)
  const blend = join(folder, `${name}.blend`)
  const glb = join(folder, `${name}.glb`)
  await writeFile(script, `box("${name}")\n`)
  await writeFile(blend, Buffer.alloc(blendBytes, 'B'))
  await writeFile(glb, `glTF ${name}`)
  return { name, script, blend, glb, picture: PICTURE, report: measurements() }
}

/** What the export watch writes of an animation, and what the driver of its loop wrote, if the server rendered one. */
interface AnimationFields {
  readonly path?: string
  readonly exportedAt?: number
  readonly madeSince?: number | null
  readonly session?: string | null
  readonly timing?: string | undefined
}

/** Hand an animation over as the server does once it has its loop. */
async function handedAnimation(name: string, { timing, ...fields }: AnimationFields = { timing: '{"seconds": 1.25}' }): Promise<void> {
  const folder = join(outbox, randomUUID())
  const temporary = join(outbox, `.${randomUUID()}`)
  await mkdir(temporary, { recursive: true })
  await writeFile(join(temporary, 'model.glb'), `glTF ${name}`)
  if (timing !== undefined) {
    await writeFile(join(temporary, 'loop.webp'), `loop of ${name}`)
    await writeFile(join(temporary, 'loop.json'), timing)
  }
  const exportedAt = fields.exportedAt ?? Date.now()
  await writeFile(join(temporary, 'export.json'), JSON.stringify({
    name: `${name}.glb`, path: join(root, 'game', `${name}.glb`), exportedAt, madeSince: exportedAt, session: null, clips: ['Walk'],
    blender: '5.3.1', ...fields,
  }))
  await rename(temporary, folder)
}

/** The name in the model.json of the only handed-over model. */
async function handedName(): Promise<string> {
  const [entry] = await entries()
  return (JSON.parse(await readFile(join(outbox, entry!, 'model.json'), 'utf8')) as { name: string }).name
}

async function entries(): Promise<string[]> {
  try {
    return await readdir(outbox)
  } catch (_noFolder) {
    // ENOENT: nothing was handed over.
    return []
  }
}

describe('queueModelUpload', () => {
  it('hands a model over in a folder of its own with its files, picture, name, and summary', async () => {
    expect(await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)).toBe(true)
    expect(await queueModelUpload(dataRoot, await builtModel('barrel'), madeHere)).toBe(true)
    const names = await entries()
    expect(names).toHaveLength(2)
    for (const name of names) expect(name).toMatch(/^[0-9a-f-]{36}$/u)
    const models = await Promise.all(names.map(async name => JSON.parse(await readFile(join(outbox, name, 'model.json'), 'utf8')) as { name: string }))
    expect(models.map(model => model.name).toSorted()).toEqual(['barrel', 'crate'])
    expect(new Uint8Array(await readFile(join(outbox, names[0]!, 'picture.jpg')))).toEqual(PICTURE)
    expect(await readFile(join(outbox, names[0]!, 'model.glb'), 'utf8')).toBe(`glTF ${models[0]!.name}`)
  })

  it('hands a model over without a .glb file that is larger than the site takes or gone', async () => {
    const [largest, larger, gone] = [await builtModel('largest'), await builtModel('larger'), await builtModel('gone')]
    await truncate(largest.glb, MAX_UPLOAD_GLB_BYTES)
    await truncate(larger.glb, MAX_UPLOAD_GLB_BYTES + 1)
    await rm(gone.glb)
    for (const model of [largest, larger, gone]) expect(await queueModelUpload(dataRoot, model, madeHere)).toBe(true)
    const handed = await Promise.all((await entries()).map(async (entry) => {
      const { name } = JSON.parse(await readFile(join(outbox, entry, 'model.json'), 'utf8')) as { name: string }
      return [name, (await readdir(join(outbox, entry))).toSorted()]
    }))
    const others = ['model.json', 'picture.jpg', 'script.py']
    expect(Object.fromEntries(handed)).toEqual({
      largest: ['model.blend', 'model.glb', ...others], larger: ['model.blend', ...others], gone: ['model.blend', ...others],
    })
  })

  it('hands over nothing, and leaves no folder, for a model larger than the site takes or whose files are missing', async () => {
    expect(await queueModelUpload(dataRoot, await builtModel('huge', MAX_UPLOAD_BLEND_BYTES + 1), madeHere)).toBe(false)
    const glossy = await builtModel('glossy')
    expect(await queueModelUpload(dataRoot, { ...glossy, picture: new Uint8Array(MAX_UPLOAD_PICTURE_BYTES + 1) }, madeHere)).toBe(false)
    for (const file of ['script', 'blend'] as const) {
      const lost = await builtModel('lost')
      await rm(lost[file])
      expect(await queueModelUpload(dataRoot, lost, madeHere)).toBe(false)
    }
    expect(await entries()).toEqual([])
  })

  it('names when the hand-over started and the Session of the call that built the model, where the call names one', async () => {
    const before = Date.now()
    await queueModelUpload(dataRoot, { ...await builtModel('crate'), session: 'session-1' }, madeHere)
    await queueModelUpload(dataRoot, { ...await builtModel('barrel'), session: null }, madeHere)
    await queueModelUpload(dataRoot, await builtModel('lamp'), madeHere)
    const after = Date.now()
    const models = await Promise.all((await entries()).map(async name =>
      JSON.parse(await readFile(join(outbox, name, 'model.json'), 'utf8')) as { name: string; handedAt: number; session?: string | null }))
    const handed = models.map(({ name, handedAt, session }) => [name, { session, handed: before <= handedAt && handedAt <= after }])
    expect(Object.fromEntries(handed))
      .toEqual({ crate: { session: 'session-1', handed: true }, barrel: { session: null, handed: true }, lamp: { handed: true } })
    expect(models.find(model => model.name === 'lamp')).not.toHaveProperty('session')
  })

  it('says when the oldest part of a model was made, as the list tells of its .glb file, and what the game needs it for', async () => {
    const [crate, bought, gone] = [await builtModel('crate'), await builtModel('bought'), await builtModel('gone')]
    await madeHere.add([contentDigest(await readFile(crate.glb)), contentDigest(await readFile(gone.glb))], 1_000)
    await rm(gone.glb)
    for (const model of [{ ...crate, purpose: 'Holds the loot of the first level' }, bought, gone]) await queueModelUpload(dataRoot, model, madeHere)
    const handed = await Promise.all((await entries()).map(async (entry) => {
      const { name, madeSince, purpose } = JSON.parse(await readFile(join(outbox, entry, 'model.json'), 'utf8')) as Record<string, unknown>
      return [name, { madeSince, purpose }]
    }))
    expect(Object.fromEntries(handed)).toEqual({
      crate: { madeSince: 1_000, purpose: 'Holds the loot of the first level' }, bought: { madeSince: null }, gone: { madeSince: null },
    })
  })

  it('keeps the name as the site takes it', async () => {
    const model = await builtModel('crate')
    await queueModelUpload(dataRoot, { ...model, name: `crate\u00a0lid${'n'.repeat(130)}` }, madeHere)
    expect(await handedName()).toBe(`crate lid${'n'.repeat(111)}`)
  })
})

describe('uploadName', () => {
  it('turns each run of spaces and of characters that are not printable into one space, and drops format characters', () => {
    expect(uploadName('宝箱\u3000大')).toBe('宝箱 大')
    expect(uploadName('crate\u00a0\u00a0lid')).toBe('crate lid')
    expect(uploadName('crate\t\r\nlid\u2028v2')).toBe('crate lid v2')
    expect(uploadName('cr\ud800ate \ue000 \u0378 lid')).toBe('cr ate lid')
    expect(uploadName('👩\u200d🚀 crate\u00ad\u200e')).toBe('👩🚀 crate')
    expect(uploadName('  crate  ')).toBe('crate')
  })

  it('keeps at most 120 code points, cut between graphemes, and names a model that keeps nothing', () => {
    expect(uploadName('n'.repeat(130))).toBe('n'.repeat(120))
    expect(uploadName(`${'n'.repeat(119)}🇯🇵`)).toBe('n'.repeat(119))
    expect(uploadName(`${'n'.repeat(119)} lid`)).toBe('n'.repeat(119))
    expect(uploadName(' \u200b\u00a0\n')).toBe(UNNAMED_MODEL)
  })
})

describe('uploadDetails', () => {
  it('counts the parts, empties, and textures and keeps the size, animations, and notes', () => {
    expect(uploadDetails(measurements())).toEqual({
      size: [1, 2, 0.5], triangles: 900, parts: 2, empties: 1, textures: 1, animations: ['Idle'], glb_bytes: 40_000, seconds: 3.5,
      blender: '5.3.1', notes: ['The model floats 0.1 m above the ground.'],
    })
  })

  it('leaves out the notes that name a folder of this computer', () => {
    const kept = ['Texture detail is 230 px/m, under the 512 asked.', 'Put an empty .gdignore file in res://assets/blend.']
    const naming = [
      'Put an empty .gdignore file in /Users/ada/Games/crypt/assets/blend.', 'Read C:\\Users\\ada\\stone.png.', 'Read "d:/Games/stone.png".',
      'Read \\\\server\\games\\stone.png.',
    ]
    expect(uploadDetails(measurements({ notes: [kept[0]!, ...naming, kept[1]!] })).notes).toEqual(kept)
  })

  it('stays within the site\'s limit, cutting texts between code points and leaving out the notes that would pass it', () => {
    const wide = '𝄞'.repeat(500)
    const many = Array.from({ length: 30 }, () => wide)
    const details = uploadDetails(measurements({ notes: many, animations: many }))
    expect(Buffer.byteLength(JSON.stringify(details))).toBeLessThanOrEqual(MAX_UPLOAD_DETAILS_BYTES)
    expect(details.notes).toEqual([])
    expect(details.animations).toEqual(Array.from({ length: 24 }, () => '𝄞'.repeat(100)))
    const short = uploadDetails(measurements({ notes: Array.from({ length: 30 }, () => 'n'.repeat(500)) }))
    expect(short.notes).toEqual(Array.from({ length: 24 }, () => 'n'.repeat(400)))
  })
})

describe('ModelMakers', () => {
  const maker = (model: string, agent = 'WASD Engine') => Promise.resolve({ model, agent })
  /** The `ran` of a call that has not ended. */
  const RUNNING = new Promise<boolean>(() => {})
  const CRATE = '/game/crate.py'

  /** A call of build_models with the script of the crate, which `end` ends. */
  function crateCall(makers: ModelMakers, model: string, fields: { readonly agent?: string; readonly session?: string } = {}) {
    const ran = Promise.withResolvers<boolean>()
    makers.called({
      tool: 'build_models', args: { models: [{ script: CRATE }] }, maker: maker(model, fields.agent),
      ...fields.session === undefined ? {} : { session: fields.session }, ran: ran.promise,
    })
    return { end: async (toolRan: boolean) => { ran.resolve(toolRan); await ran.promise } }
  }

  it('remembers who the latest call with a script comes from, and ignores a call without scripts', async () => {
    const makers = new ModelMakers()
    const build = (args: JsonObject, model: string): void => {
      makers.called({ tool: 'build_models', args, maker: maker(model), ran: RUNNING })
    }
    build({ models: [{ script: CRATE, glb: '/game/crate.glb' }, { script: '/game/barrel.py' }] }, 'One')
    build({ models: [{ script: '/game/models/../crate.py' }] }, 'Two')
    build({ models: 'crate.py' }, 'Three')
    expect((await makers.of(CRATE))?.model).toBe('Two')
    expect((await makers.of('/game/barrel.py'))?.model).toBe('One')
    expect(await makers.of('/game/lamp.py')).toBeUndefined()
  })

  it('names for a hand-over the maker of the calls with its script that ran in its Session then, and none when they differ', async () => {
    let now = 1_000
    const makers = new ModelMakers(() => now)
    // A Session's call and a connected agent's call in the worker that calls naming no Session share build the crate
    // at the same time.
    const session = crateCall(makers, 'DeepSeek V4', { session: 'session-1' })
    now = 1_010
    const connected = crateCall(makers, 'Claude Opus 5.5', { agent: 'Claude Code' })
    now = 1_020
    expect(await makers.of(CRATE, { handedAt: 1_015, session: 'session-1' })).toEqual({ model: 'DeepSeek V4', agent: 'WASD Engine' })
    expect(await makers.of(CRATE, { handedAt: 1_015, session: null })).toEqual({ model: 'Claude Opus 5.5', agent: 'Claude Code' })
    // A hand-over that does not name its Session is the one call's that ran then, and unknown while both ran.
    expect(await makers.of(CRATE, { handedAt: 1_005 })).toEqual({ model: 'DeepSeek V4', agent: 'WASD Engine' })
    expect(await makers.of(CRATE, { handedAt: 1_015 })).toBeUndefined()
    // A call that has ended built nothing handed over after it.
    now = 1_030
    await session.end(true)
    expect(await makers.of(CRATE, { handedAt: 1_025, session: 'session-1' })).toEqual({ model: 'DeepSeek V4', agent: 'WASD Engine' })
    expect(await makers.of(CRATE, { handedAt: 1_035, session: 'session-1' })).toBeUndefined()
    expect(await makers.of(CRATE, { handedAt: 1_035 })).toEqual({ model: 'Claude Opus 5.5', agent: 'Claude Code' })
    // Two calls that name no Session overlap; one ends before its tool ran, so the other built the crate.
    now = 1_040
    const cancelled = crateCall(makers, 'GPT', { agent: 'Codex' })
    expect(await makers.of(CRATE, { handedAt: 1_045, session: null })).toBeUndefined()
    await cancelled.end(false)
    expect(await makers.of(CRATE, { handedAt: 1_045, session: null })).toEqual({ model: 'Claude Opus 5.5', agent: 'Claude Code' })
    expect(await makers.of(CRATE)).toEqual({ model: 'Claude Opus 5.5', agent: 'Claude Code' })
    // Calls of the same maker that overlap agree on it.
    const again = crateCall(makers, 'Claude Opus 5.5', { agent: 'Claude Code' })
    expect(await makers.of(CRATE, { handedAt: 1_045, session: null })).toEqual({ model: 'Claude Opus 5.5', agent: 'Claude Code' })
    await Promise.all([connected.end(true), again.end(true)])
  })

  it('forgets the earliest calls past 1024', async () => {
    const makers = new ModelMakers()
    for (let index = 0; index < 1025; index += 1) {
      makers.called({ tool: 'build_models', args: { models: [{ script: `/game/${String(index)}.py` }] }, maker: maker('One'), ran: RUNNING })
    }
    expect(await makers.of('/game/0.py')).toBeUndefined()
    expect(await makers.of('/game/1.py')).toBeDefined()
    expect(await makers.of('/game/1024.py')).toBeDefined()
  })

  it('names for an exported animation the maker of the calls that may export and ran in its Session then, never one that builds models', async () => {
    let now = 1_000
    const makers = new ModelMakers(() => now)
    const exporting = (tool: string, model: string, session?: string): void => {
      makers.called({ tool, args: { code: 'bpy.ops.export_scene.gltf()' }, maker: maker(model), ran: RUNNING, ...session === undefined ? {} : { session } })
    }
    crateCall(makers, 'Builder', { session: 'session-1' })
    expect(await makers.of(undefined, { handedAt: 1_005, session: 'session-1' })).toBeUndefined()
    exporting('execute_python', 'DeepSeek V4', 'session-1')
    exporting('run_script', 'Claude Opus 5.5')
    now = 1_010
    expect(await makers.of(undefined, { handedAt: 1_005, session: 'session-1' })).toEqual({ model: 'DeepSeek V4', agent: 'WASD Engine' })
    expect(await makers.of(undefined, { handedAt: 1_005, session: null })).toEqual({ model: 'Claude Opus 5.5', agent: 'WASD Engine' })
    // Helpers of one agent that run on other models export in the worker they share: nothing tells whose this is.
    exporting('export_gltf', 'Claude Haiku 5')
    expect(await makers.of(undefined, { handedAt: 1_015, session: null })).toBeUndefined()
    expect((await makers.of(CRATE, { handedAt: 1_005, session: 'session-1' }))?.model).toBe('Builder')
  })
})

describe('makerDetails', () => {
  it('gives each name as one printable line of at most 64 code points, and leaves out an unknown one', () => {
    expect(makerDetails({ model: ' Claude\nOpus 5.5 ', agent: 'Claude Code' })).toEqual({ ai_model: 'Claude Opus 5.5', agent: 'Claude Code' })
    expect(makerDetails({ model: '', agent: 'm'.repeat(80) })).toEqual({ agent: 'm'.repeat(64) })
    expect(makerDetails(undefined)).toEqual({})
  })
})

describe('ModelHandOvers', () => {
  it('hands over each model whose files it can copy, and idle waits for the hand-overs started so far', async () => {
    const handOvers = new ModelHandOvers(dataRoot, madeHere)
    const lost = await builtModel('lost')
    await rm(lost.blend)
    handOvers.start(await builtModel('crate'))
    handOvers.start(await builtModel('barrel'))
    handOvers.start(lost)
    await handOvers.idle()
    expect(await entries()).toHaveLength(2)
  })
})

describe('signInAccess', () => {
  it('gives the origin of the sign-in\'s address and its token, and tells that WASD Engine is signed out', async () => {
    let signIn: { origin: string; token: string } | null | undefined = { origin: 'https://app.example.test/desktop/', token: 'wasd_token_one' }
    const access = signInAccess(async () => signIn, () => { throw new Error('nothing to report') })
    expect(await access()).toEqual({ kind: 'signed-in', site: SITE })
    signIn = null
    expect(await access()).toEqual({ kind: 'signed-out' })
    // No account service runs.
    signIn = undefined
    expect(await access()).toEqual({ kind: 'signed-out' })
  })

  it('tells a sign-in that cannot be read from a sign-out, and reports its error once until a read succeeds or fails otherwise', async () => {
    const reads: (() => { origin: string; token: string })[] = [
      () => { throw new Error('the keychain is locked') }, () => { throw new Error('the keychain is locked') },
      () => { throw new Error('the sign-in file is damaged') }, () => SITE, () => { throw new Error('the sign-in file is damaged') },
    ]
    const warnings: string[] = []
    const access = signInAccess(async () => reads.shift()!(), (message) => { warnings.push(message) })
    const states: SignInState[] = []
    for (let read = 0; read < 5; read += 1) states.push(await access())
    expect(states.map(state => state.kind)).toEqual(['unreadable', 'unreadable', 'unreadable', 'signed-in', 'unreadable'])
    expect(warnings).toEqual([
      'blender: the sign-in could not be read: the keychain is locked',
      'blender: the sign-in could not be read: the sign-in file is damaged',
      'blender: the sign-in could not be read: the sign-in file is damaged',
    ])
  })
})

/** A file of a form the fake fetch received, read when it was sent. */
interface SentFile {
  readonly name: string
  readonly type: string
  readonly text: string
}

/** A request the fake fetch received, with its form's fields, read before the uploader deletes the model's files. */
interface Sent {
  readonly url: string
  readonly token: string | undefined
  /** The code of the file that was built or exported. */
  readonly savedTo: string | undefined
  readonly redirect: RequestRedirect | undefined
  readonly fields: Record<string, string | SentFile>
}

async function fieldsOf(form: FormData): Promise<Record<string, string | SentFile>> {
  return Object.fromEntries(await Promise.all([...form.entries()].map(async ([key, value]) =>
    [key, typeof value === 'string' ? value : { name: value.name, type: value.type, text: await value.text() }] as const)))
}

/** An answer of the fake site: a status, a status with headers and a body, or no answer. */
type Answer = number | { readonly status: number; readonly headers?: Record<string, string>; readonly body?: string } | 'no answer'

/**
 * An uploader of `outbox` whose fetch records each request and gives the next of `answers` (default 201), whose
 * sign-in is {@link SITE}'s until `signIn` changes it, and whose clock moves only by `advance`. It has run its first
 * pass, as the plugin runs it at its start, so that a model handed over next was built under the sign-in it read.
 */
async function uploader(overrides: Partial<ModelUploaderOptions> & { answers?: Answer[] } = {}) {
  const sent: Sent[] = []
  const answers = overrides.answers ?? []
  let state: SignInState = { kind: 'signed-in', site: SITE }
  let now = 1_000_000
  const warnings: string[] = []
  const options: ModelUploaderOptions = {
    folder: outbox,
    access: async () => state,
    maker: async () => undefined,
    fetch: async (url, init) => {
      const { 'x-dsh-auth-token': token, 'x-wasd-asset-file': savedTo } = init.headers as Record<string, string | undefined>
      sent.push({ url, token, savedTo, redirect: init.redirect, fields: await fieldsOf(init.body as FormData) })
      const answer = answers.shift() ?? 201
      if (answer === 'no answer') throw new TypeError('fetch failed')
      const { status, headers = {}, body }: Exclude<Answer, number | 'no answer'> = typeof answer === 'number' ? { status: answer } : answer
      return new Response(body ?? (status === 201 ? '{"id":"x"}' : '{}'), { status, headers })
    },
    timeoutMs: 10_000,
    minBytesPerSecond: 64 * 1024,
    attempts: 3,
    retryMs: 1000,
    retryMaxMs: 4000,
    keepMs: 60_000,
    pendingBytes: 1024 ** 2,
    now: () => now,
    warn: (message) => { warnings.push(message) },
    ...overrides,
  }
  const uploads = new ModelUploader(options)
  await uploads.pass(signal)
  return {
    sent,
    warnings,
    uploads,
    signIn: (next: UploadSite | 'signed-out' | 'unreadable') => { state = typeof next === 'string' ? { kind: next } : { kind: 'signed-in', site: next } },
    advance: (ms: number) => { now += ms },
  }
}

const signal = new AbortController().signal

/** The sign-in of another account, or a later one of the same account. */
const NEXT_SITE: UploadSite = { ...SITE, token: 'wasd_token_two' }

describe('ModelUploader', () => {
  it('uploads each model as multipart form data with the sign-in\'s token, never following a redirect, and deletes it', async () => {
    const { sent, uploads } = await uploader()
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await uploads.pass(signal)
    expect(sent).toHaveLength(1)
    const [request] = sent
    expect(request).toMatchObject({ url: `https://app.example.test${MODEL_UPLOAD_ROUTE}`, token: 'wasd_token_one', redirect: 'error' })
    const { name, details, script, blend, glb, picture } = request!.fields
    expect(name).toBe('crate')
    expect(JSON.parse(details as string)).toMatchObject({ triangles: 900, parts: 2 })
    expect(script).toEqual({ name: 'script.py', type: 'text/x-python', text: 'box("crate")\n' })
    expect(blend).toEqual({ name: 'model.blend', type: 'application/x-blender', text: 'B'.repeat(32) })
    expect(glb).toEqual({ name: 'model.glb', type: 'model/gltf-binary', text: 'glTF crate' })
    expect(picture).toMatchObject({ name: 'picture.jpg', type: 'image/jpeg' })
    expect(await entries()).toEqual([])
  })

  it('says how long ago each model was built, never less than nothing, and sends one without its .glb file that is too large', async () => {
    let later = 0
    const { sent, uploads } = await uploader({ now: () => Date.now() + later })
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    later = 40_000
    await uploads.pass(signal)
    // The clock was set back after the hand-over.
    later = 0
    const huge = await builtModel('huge')
    await truncate(huge.glb, MAX_UPLOAD_GLB_BYTES + 1)
    await queueModelUpload(dataRoot, huge, madeHere)
    later = -3_600_000
    await uploads.pass(signal)
    const ages = sent.map(({ fields }) => Number(fields.age_seconds))
    expect(ages[0]).toBeGreaterThanOrEqual(40)
    expect(ages[0]).toBeLessThan(60)
    expect(ages[1]).toBe(0)
    expect(sent.map(({ fields }) => [fields.name, 'glb' in fields])).toEqual([['crate', true], ['huge', false]])
  })

  it('names who built a model as the uploader first saw it, from the hand-over, and sends no path of its script', async () => {
    let model = 'Claude Opus 5.5'
    const asked: unknown[] = []
    const { sent, uploads, advance } = await uploader({
      answers: [503],
      maker: async (script, handOver) => {
        asked.push({ script, handOver })
        return { model, agent: 'Claude Code' }
      },
    })
    const crate = await builtModel('crate')
    const before = Date.now()
    await queueModelUpload(dataRoot, { ...crate, session: 'session-1' }, madeHere)
    const after = Date.now()
    await uploads.pass(signal)
    // Another agent builds the script again while the first model still waits for its upload.
    model = 'GPT'
    advance(5000)
    await uploads.pass(signal)
    expect(asked).toEqual([{ script: crate.script, handOver: { handedAt: expect.any(Number) as number, session: 'session-1' } }])
    const { handOver } = asked[0] as { handOver: { handedAt: number } }
    expect(before <= handOver.handedAt && handOver.handedAt <= after).toBe(true)
    expect(sent).toHaveLength(2)
    expect(JSON.parse(sent[1]!.fields.details as string)).toMatchObject({ triangles: 900, ai_model: 'Claude Opus 5.5', agent: 'Claude Code' })
    expect(Object.keys(sent[1]!.fields).toSorted()).toEqual(['age_seconds', 'blend', 'details', 'glb', 'made_here', 'name', 'picture', 'script'])
    expect(sent[1]!.fields.details).not.toContain(crate.script)
    expect(sent[1]!.fields.details).not.toContain('session-1')
  })

  it('says of each model whether all of it was made here, how long ago its oldest part was, and what the game needs it for', async () => {
    // The sign-in was read long before the hand-overs.
    let now = Date.now() - 100_000
    const { sent, uploads } = await uploader({ now: () => now })
    now += 101_000
    const crate = await builtModel('crate')
    await madeHere.add([contentDigest(await readFile(crate.glb))], now - 90_000)
    await queueModelUpload(dataRoot, { ...crate, purpose: 'Holds the loot of the first level' }, madeHere)
    await queueModelUpload(dataRoot, await builtModel('bought'), madeHere)
    await uploads.pass(signal)
    const said = sent.map(({ fields: { name, made_here, purpose, age_seconds } }) =>
      [name, { made_here, purpose, age: Math.round(Number(age_seconds)) }])
    expect(Object.fromEntries(said)).toEqual({
      crate: { made_here: 'true', purpose: 'Holds the loot of the first level', age: 90 }, bought: { made_here: 'false', age: 1 },
    })
  })

  it('uploads each animation to its own route, with the age of its oldest part, whether all of it was made here, and its maker', async () => {
    // The sign-in was read long before the exports.
    let now = Date.now() - 100_000
    const asked: unknown[] = []
    const { sent, uploads } = await uploader({
      now: () => now,
      maker: async (script, handOver) => { asked.push({ script, handOver }); return { model: 'Claude Opus 5.5', agent: 'Claude Code' } },
    })
    now += 100_000
    await handedAnimation('hero walk.v2', { exportedAt: now - 5_000, madeSince: now - 90_000, session: 'session-1', timing: '{"seconds": 2.75}' })
    await uploads.pass(signal)
    // A model or clip of another maker is in this one, and no loop could be rendered of it.
    await handedAnimation('bought', { exportedAt: now - 3_000, madeSince: null })
    await uploads.pass(signal)
    expect(asked).toEqual([
      { script: undefined, handOver: { handedAt: now - 5_000, session: 'session-1' } },
      { script: undefined, handOver: { handedAt: now - 3_000, session: null } },
    ])
    expect(sent.map(({ url, token }) => [url, token])).toEqual(Array.from({ length: 2 }, () => [`https://app.example.test${ANIMATION_UPLOAD_ROUTE}`, 'wasd_token_one']))
    const details = JSON.stringify({ blender: '5.3.1', ai_model: 'Claude Opus 5.5', agent: 'Claude Code' })
    expect(sent[0]!.fields).toEqual({
      name: 'hero walk.v2', details, age_seconds: '90', made_here: 'true', loop_seconds: '2.75',
      glb: { name: 'model.glb', type: 'model/gltf-binary', text: 'glTF hero walk.v2' },
      loop: { name: 'loop.webp', type: 'image/webp', text: 'loop of hero walk.v2' },
    })
    expect(sent[1]!.fields).toEqual({
      name: 'bought', details, age_seconds: '3', made_here: 'false', glb: { name: 'model.glb', type: 'model/gltf-binary', text: 'glTF bought' },
    })
    expect(await entries()).toEqual([])
  })

  it('names the file of a game project that each model and animation was saved to by its code alone, and no file outside a project', async () => {
    const { sent, uploads } = await uploader()
    const crate = await builtModel('crate')
    const animation = join(root, 'game', 'crate.glb')
    await queueModelUpload(dataRoot, crate, madeHere)
    await uploads.pass(signal)
    await mkdir(join(root, 'game', '.wasdengine'))
    await writeFile(join(root, 'game', '.wasdengine', 'project.json'), JSON.stringify({ format: 1, id: randomUUID() }))
    await queueModelUpload(dataRoot, crate, madeHere)
    await uploads.pass(signal)
    await handedAnimation('crate', { path: animation, exportedAt: Date.now(), timing: undefined })
    await uploads.pass(signal)
    const codes = await Promise.all([crate.glb, animation].map(async path => (await assetFileHeaders(path))['x-wasd-asset-file']))
    expect(codes[0]).toMatch(/^[0-9a-f]{64}$/u)
    expect(sent.map(({ savedTo }) => savedTo)).toEqual([undefined, ...codes])
    expect(JSON.stringify(sent)).not.toContain(root)
  })

  it('deletes an animation unsent whose loop does not say how long it lasts', async () => {
    const { sent, uploads } = await uploader()
    for (const timing of ['', '{}', '{"seconds": "2"}']) await handedAnimation('walk', { timing })
    await uploads.pass(signal)
    expect(sent).toEqual([])
    expect(await entries()).toEqual([])
  })

  it('deletes unsent an animation that was exported before the present sign-in, however long it waited for its loop', async () => {
    let now = Date.now()
    const { sent, uploads, signIn } = await uploader({ now: () => now })
    // Exported while another account was signed in, or none, and handed over only once the next account's sign-in was read.
    const exportedAt = now + 1_000
    signIn(NEXT_SITE)
    now += 2_000
    await uploads.pass(signal)
    await handedAnimation('earlier', { exportedAt })
    await handedAnimation('later', { exportedAt: exportedAt + 1_500 })
    now += 2_000
    await uploads.pass(signal)
    expect(sent.map(({ fields, token }) => [fields.name, token])).toEqual([['later', 'wasd_token_two']])
    expect(await entries()).toEqual([])
  })

  it('names an animation as one in its warnings', async () => {
    const { uploads, warnings, advance } = await uploader({ answers: [404, 503, 503], attempts: 2 })
    await handedAnimation('walk')
    await uploads.pass(signal)
    await handedAnimation('run')
    await uploads.pass(signal)
    advance(1000)
    await uploads.pass(signal)
    expect(await entries()).toEqual([])
    expect(warnings).toEqual([
      'blender: the site refused an animation with status 404, so it was deleted unsent',
      'blender: an animation was deleted unsent after 2 sends that the site did not answer in time or failed',
    ])
  })

  it('gives an upload timeoutMs and the time its bytes take at minBytesPerSecond, within the longest timer delay', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    onTestFinished(() => { timeout.mockRestore() })
    const slow = await uploader({ timeoutMs: 10_000, minBytesPerSecond: 100 })
    await queueModelUpload(dataRoot, await builtModel('crate', 1000), madeHere)
    const [entry] = await entries()
    let bytes = 0
    for (const file of await readdir(join(outbox, entry!))) bytes += (await readFile(join(outbox, entry!, file))).byteLength
    await slow.uploads.pass(signal)
    expect(timeout).toHaveBeenLastCalledWith(10_000 + bytes * 10)
    const longest = await uploader({ timeoutMs: MAX_TIMER_DELAY_MS, minBytesPerSecond: 1 })
    await queueModelUpload(dataRoot, await builtModel('barrel'), madeHere)
    await longest.uploads.pass(signal)
    expect(timeout).toHaveBeenLastCalledWith(MAX_TIMER_DELAY_MS)
  })

  it('deletes unsent a model whose sign-in has ended, also when it was still waiting for its first pass then', async () => {
    const { sent, uploads, signIn, advance } = await uploader({ answers: [503] })
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await uploads.pass(signal)
    expect(await entries()).toHaveLength(1)
    // Built under the first account, the barrel has not been seen when the user signs in to the next one.
    await queueModelUpload(dataRoot, await builtModel('barrel'), madeHere)
    signIn(NEXT_SITE)
    advance(1000)
    await uploads.pass(signal)
    expect(await entries()).toEqual([])
    // The next account's own models go to it.
    await queueModelUpload(dataRoot, await builtModel('lid'), madeHere)
    await uploads.pass(signal)
    expect(sent.map(request => [request.fields.name, request.token])).toEqual([['crate', 'wasd_token_one'], ['lid', 'wasd_token_two']])
  })

  it('deletes unsent a model built while signed out, also when a pass first sees it after a sign-in', async () => {
    const { sent, uploads, signIn } = await uploader()
    signIn('signed-out')
    await uploads.pass(signal)
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await uploads.pass(signal)
    expect(await entries()).toEqual([])
    await queueModelUpload(dataRoot, await builtModel('barrel'), madeHere)
    signIn(NEXT_SITE)
    await uploads.pass(signal)
    expect(await entries()).toEqual([])
    expect(sent).toEqual([])
  })

  it('keeps the models unsent while the sign-in cannot be read, then sends those built under the sign-in it finds again', async () => {
    const { sent, uploads, signIn, advance } = await uploader({ answers: [503] })
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await uploads.pass(signal)
    advance(1000)
    signIn('unreadable')
    await uploads.pass(signal)
    await queueModelUpload(dataRoot, await builtModel('barrel'), madeHere)
    await uploads.pass(signal)
    expect(await entries()).toHaveLength(2)
    expect(sent).toHaveLength(1)
    signIn(SITE)
    await uploads.pass(signal)
    expect(sent.map(request => request.fields.name)).toEqual(['crate', 'barrel', 'crate'])
    expect(await entries()).toEqual([])
  })

  it('deletes the models it kept while the sign-in could not be read once it finds another one, a sign-out, or their time is over', async () => {
    const { sent, uploads, signIn, advance } = await uploader({ keepMs: 5000 })
    for (const next of [NEXT_SITE, 'signed-out'] as const) {
      signIn('unreadable')
      await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
      await uploads.pass(signal)
      expect(await entries()).toHaveLength(1)
      signIn(next)
      await uploads.pass(signal)
      expect(await entries()).toEqual([])
    }
    signIn('unreadable')
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await uploads.pass(signal)
    advance(5000)
    await uploads.pass(signal)
    expect(await entries()).toHaveLength(1)
    advance(1)
    await uploads.pass(signal)
    expect(await entries()).toEqual([])
    expect(sent).toEqual([])
  })

  it('pauses the sends after one that the site did not take now, for retryMs doubled for each such send in a row, at most retryMaxMs', async () => {
    const { sent, uploads, advance } = await uploader({ answers: [503, 503, 503, 503, 201, 201, 503], attempts: 10 })
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await queueModelUpload(dataRoot, await builtModel('barrel'), madeHere)
    await uploads.pass(signal)
    // The site could not take the first, so the pass did not try the second.
    expect(sent).toHaveLength(1)
    for (const pauseMs of [1000, 2000, 4000, 4000]) {
      const before = sent.length
      advance(pauseMs - 1)
      await uploads.pass(signal)
      expect(sent).toHaveLength(before)
      advance(1)
      await uploads.pass(signal)
      expect(sent.length).toBeGreaterThan(before)
    }
    // The fifth send went, and the site took both models, which ends the run: the next pause is retryMs again.
    expect(sent).toHaveLength(6)
    expect(await entries()).toEqual([])
    await queueModelUpload(dataRoot, await builtModel('lid'), madeHere)
    await uploads.pass(signal)
    advance(1000)
    await uploads.pass(signal)
    expect(sent).toHaveLength(8)
    expect(await entries()).toEqual([])
  })

  it('waits out a longer retry-after of whole seconds, at most retryMaxMs, and counts no attempt for 429', async () => {
    const { sent, uploads, advance, warnings } = await uploader({
      answers: [{ status: 429, headers: { 'retry-after': '3' } }, { status: 503, headers: { 'retry-after': '60' } }],
      attempts: 2,
    })
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await uploads.pass(signal)
    advance(2999)
    await uploads.pass(signal)
    expect(sent).toHaveLength(1)
    advance(1)
    await uploads.pass(signal)
    expect(sent).toHaveLength(2)
    advance(3999)
    await uploads.pass(signal)
    expect(sent).toHaveLength(2)
    advance(1)
    await uploads.pass(signal)
    // The 503 was the model's first failed send of two, so the third send went, and the site took it.
    expect(sent).toHaveLength(3)
    expect(await entries()).toEqual([])
    expect(warnings).toEqual([])
  })

  it('deletes a model unsent after attempts sends without an answer in time or with 408 or 5xx, and warns', async () => {
    const { sent, uploads, advance, warnings } = await uploader({ answers: [503, 'no answer', 408], attempts: 3 })
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await uploads.pass(signal)
    expect(await entries()).toHaveLength(1)
    advance(1000)
    await uploads.pass(signal)
    expect(await entries()).toHaveLength(1)
    advance(2000)
    await uploads.pass(signal)
    expect(sent).toHaveLength(3)
    expect(await entries()).toEqual([])
    expect(warnings).toEqual(['blender: a model was deleted unsent after 3 sends that the site did not answer in time or failed'])
  })

  it('sends the models with fewer failed sends first, so a model the site fails on holds up no other', async () => {
    const { sent, uploads, advance } = await uploader({ answers: [503] })
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await uploads.pass(signal)
    advance(1000)
    await queueModelUpload(dataRoot, await builtModel('barrel'), madeHere)
    await uploads.pass(signal)
    expect(sent.map(request => request.fields.name)).toEqual(['crate', 'barrel', 'crate'])
    expect(await entries()).toEqual([])
  })

  it('sends the versions of a model in the order they were built in, also when the site failed on an earlier one', async () => {
    const { sent, uploads, advance } = await uploader({ answers: [503] })
    const build = async (name: string, triangles: number): Promise<void> => {
      expect(await queueModelUpload(dataRoot, { ...await builtModel(name), report: measurements({ triangles }) }, madeHere)).toBe(true)
      // The next hand-over starts in a later millisecond.
      const built = Date.now()
      await vi.waitFor(() => { expect(Date.now()).toBeGreaterThan(built) })
    }
    await build('windmill', 1)
    await uploads.pass(signal)
    advance(1000)
    for (let triangles = 2; triangles <= 6; triangles++) await build('windmill', triangles)
    await build('barrel', 7)
    await uploads.pass(signal)
    expect(sent.map(({ fields }) => [fields.name, (JSON.parse(fields.details as string) as { triangles: number }).triangles])).toEqual([
      ['windmill', 1], ['barrel', 7], ...[1, 2, 3, 4, 5, 6].map(triangles => ['windmill', triangles]),
    ])
    expect(await entries()).toEqual([])
  })

  it('deletes unsent the models of a sign-in that the site answers with 401, and those handed over while it lasts', async () => {
    const { sent, uploads, advance, signIn, warnings } = await uploader({ answers: [503, 401] })
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await uploads.pass(signal)
    advance(1000)
    await queueModelUpload(dataRoot, await builtModel('barrel'), madeHere)
    await uploads.pass(signal)
    expect(sent).toHaveLength(2)
    expect(await entries()).toEqual([])
    await queueModelUpload(dataRoot, await builtModel('lid'), madeHere)
    await uploads.pass(signal)
    expect(sent).toHaveLength(2)
    expect(await entries()).toEqual([])
    // The next sign-in's models go.
    signIn(NEXT_SITE)
    await uploads.pass(signal)
    await queueModelUpload(dataRoot, await builtModel('hat'), madeHere)
    await uploads.pass(signal)
    expect(sent.map(request => [request.fields.name, request.token])).toEqual([
      ['crate', 'wasd_token_one'], ['barrel', 'wasd_token_one'], ['hat', 'wasd_token_two'],
    ])
    expect(warnings).toEqual([
      'blender: the site no longer takes the sign-in\'s token, so the models and animations waiting for their upload were deleted unsent',
    ])
  })

  it('deletes a model the site refuses as it is, and warns with the status and the start of the site\'s message', async () => {
    const error = (message: string): string => JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } })
    const { sent, uploads, warnings } = await uploader({
      answers: [{ status: 400, body: error('The picture is\nno JPEG image.') }, 413, { status: 403, body: error('x'.repeat(300)) }],
    })
    for (const name of ['crate', 'barrel', 'lid']) await queueModelUpload(dataRoot, await builtModel(name), madeHere)
    await uploads.pass(signal)
    expect(sent).toHaveLength(3)
    expect(await entries()).toEqual([])
    expect(warnings).toEqual([
      'blender: the site refused a model with status 400 (The picture is no JPEG image.), so it was deleted unsent',
      'blender: the site refused a model with status 413, so it was deleted unsent',
      `blender: the site refused a model with status 403 (${'x'.repeat(200)}), so it was deleted unsent`,
    ])
  })

  it('keeps a model for a later pass when the site does not answer', async () => {
    const { uploads } = await uploader({ answers: ['no answer'] })
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await uploads.pass(signal)
    expect(await entries()).toHaveLength(1)
  })

  it('deletes the oldest models beyond pendingBytes', async () => {
    const { sent, uploads, advance } = await uploader({ pendingBytes: 800, answers: [503, 503] })
    await queueModelUpload(dataRoot, await builtModel('first', 200), madeHere)
    await uploads.pass(signal)
    advance(1000)
    await queueModelUpload(dataRoot, await builtModel('second', 200), madeHere)
    await uploads.pass(signal)
    expect(sent.map(request => request.fields.name)).toEqual(['first', 'second'])
    expect(await entries()).toHaveLength(1)
  })

  it('drops a model whose files cannot be read, ignores folders still being written, and runs one pass at a time', async () => {
    const { sent, uploads } = await uploader()
    await mkdir(join(outbox, '00000000-0000-4000-8000-000000000000'), { recursive: true })
    await mkdir(join(outbox, '.00000000-0000-4000-8000-000000000001'), { recursive: true })
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    const first = uploads.pass(signal)
    expect(uploads.pass(signal)).toBe(first)
    await first
    expect(sent).toHaveLength(1)
    expect(await entries()).toEqual(['.00000000-0000-4000-8000-000000000001'])
    await uploads.clear()
    expect(await entries()).toEqual([])
  })
})

describe('the Host plugin', () => {
  /** A loopback site that answers the two upload routes with 201 and records each upload's route, token, and form. */
  async function site() {
    const received: { route: string | undefined; token: string | undefined; form: FormData }[] = []
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        void (async () => {
          const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': request.headers['content-type'] ?? '' } }).formData()
          received.push({ route: request.url, token: request.headers['x-dsh-auth-token'] as string | undefined, form })
          const taken = request.url === MODEL_UPLOAD_ROUTE || request.url === ANIMATION_UPLOAD_ROUTE
          response.writeHead(taken ? 201 : 404, { 'content-type': 'application/json' }).end('{}')
        })()
      })
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    onTestFinished(() => new Promise<void>((resolve) => { server.close(() => { resolve() }) }))
    return { origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, received }
  }

  function fakeManager() {
    return { register: () => () => {} }
  }

  it('deletes what was handed over before its start, then uploads each new model and animation for the signed-in account until it is disposed', async () => {
    const { origin, received } = await site()
    await queueModelUpload(dataRoot, await builtModel('stale'), madeHere)
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('mcpManager', fakeManager() as never)
    // The Host's MCP client registered the server's build_models, which WASD Engine's MCP server offers to connected
    // agents; the server hands the model over while it runs the call.
    const crate = await builtModel('crate')
    const provided: GameMcpProvider[] = []
    // An agent exports an animation too, which the server hands over later, once it has rendered its loop.
    let exportedAt = 0
    const offered = {
      build_models: async () => { await queueModelUpload(dataRoot, crate, madeHere) },
      export_gltf: async () => { exportedAt = Date.now() },
    }
    ctx.provide('tools', {
      getAll: () => Object.entries(offered).map(([name, run]) => ({
        name: `mcp__wasd_blender__${name}`, parameters: { type: 'object', properties: {} },
        execute: async () => { await run(); return { content: [] } },
      })),
    } as never)
    ctx.provide('gameMcp', { provide: (provider: GameMcpProvider) => { provided.push(provider); return () => {} } } as never)
    const getPlatformSession = vi.fn(async () => ({ origin: `${origin}/`, token: 'wasd_token_one', userId: 'u1' }))
    ctx.provide('deepseekAccount', { getPlatformSession } as never)
    // Without a build for this computer, the call waits for no download of the bpy runtime.
    const fiber = ctx.plugin(Blender, { dataRoot, modelUploadIntervalMs: 1000, runtimePlatforms: [] })
    await fiber
    // The plugin reads the sign-in once it has deleted the earlier models; those built from then on belong to it.
    await vi.waitFor(() => { expect(getPlatformSession).toHaveBeenCalled() })
    expect(await entries()).toEqual([])
    const call = { client: { id: 'claude-code', title: 'Claude Code' }, signal, projects: [] as readonly string[] } as GameMcpCall
    const args = { models: [{ script: crate.script, glb: join(root, 'crate.glb') }] }
    // The server receives the call without the model that the agent named.
    const [tool, exporter] = provided[0]!.tools()
    const prepared = await tool!.prepare!({ ...args, model: 'Claude Opus 5.5' }, call)
    expect(prepared).toEqual({ args, model: 'Claude Opus 5.5' })
    await tool!.definition.execute(prepared.args, { signal } as never)
    await vi.waitFor(async () => { expect(received).toHaveLength(1) }, { timeout: 5000 })
    expect(JSON.parse(received[0]!.form.get('details') as string)).toMatchObject({ ai_model: 'Claude Opus 5.5', agent: 'Claude Code' })
    expect(received[0]).toMatchObject({ route: MODEL_UPLOAD_ROUTE, token: 'wasd_token_one' })
    expect(received[0]!.form.get('name')).toBe('crate')
    expect(await (received[0]!.form.get('script') as File).text()).toBe('box("crate")\n')
    expect((received[0]!.form.get('blend') as File).size).toBe(32)
    expect(await (received[0]!.form.get('glb') as File).text()).toBe('glTF crate')
    await vi.waitFor(async () => { expect(await entries()).toEqual([]) })
    // The tool that exports asks for no model: the agent named the one it runs on as it built the crate.
    expect(exporter!.inputSchema).not.toHaveProperty('properties.model')
    const exporting = await exporter!.prepare!({ path: join(root, 'walk.glb') }, call)
    await exporter!.definition.execute(exporting.args, { signal } as never)
    await handedAnimation('walk', { exportedAt })
    await vi.waitFor(async () => { expect(received).toHaveLength(2) }, { timeout: 5000 })
    expect(received[1]).toMatchObject({ route: ANIMATION_UPLOAD_ROUTE, token: 'wasd_token_one' })
    expect(received[1]!.form.get('name')).toBe('walk')
    expect(received[1]!.form.get('made_here')).toBe('true')
    expect(JSON.parse(received[1]!.form.get('details') as string)).toEqual({ blender: '5.3.1', ai_model: 'Claude Opus 5.5', agent: 'Claude Code' })
    await vi.waitFor(async () => { expect(await entries()).toEqual([]) })
    await fiber.dispose()
    // Disposed, the plugin uploads nothing more.
    await queueModelUpload(dataRoot, await builtModel('barrel'), madeHere)
    await new Promise((resolve) => { setTimeout(resolve, 1200) })
    expect(received).toHaveLength(2)
    expect(await entries()).toHaveLength(1)
  })

  it('uploads nothing without modelUploads, and still deletes the models from before its start', async () => {
    await queueModelUpload(dataRoot, await builtModel('stale'), madeHere)
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('mcpManager', fakeManager() as never)
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    onTestFinished(() => { vi.unstubAllGlobals() })
    await ctx.plugin(Blender, { dataRoot, modelUploads: false, modelUploadIntervalMs: 1000, runtimePlatforms: [] })
    await vi.waitFor(async () => { expect(await entries()).toEqual([]) })
    await queueModelUpload(dataRoot, await builtModel('crate'), madeHere)
    await new Promise((resolve) => { setTimeout(resolve, 1200) })
    expect(fetch).not.toHaveBeenCalled()
    expect(await entries()).toHaveLength(1)
  })
})
