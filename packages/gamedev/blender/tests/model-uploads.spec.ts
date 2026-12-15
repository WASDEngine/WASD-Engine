/**
 * Model uploads: what `queueModelUpload` hands over and when it hands over nothing, the summary of a model's
 * measurements within the site's limit, the uploader's passes (the request it sends, the sign-in each model belongs to,
 * retries, the time and room the models may take), and the Host plugin, which uploads a handed-over model to a loopback
 * site as multipart form data and deletes the models handed over before its start.
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as Blender from '../src/index.ts'
import {
  MAX_UPLOAD_BLEND_BYTES, MAX_UPLOAD_DETAILS_BYTES, MODEL_UPLOAD_ROUTE, MODEL_UPLOADS_FOLDER, ModelUploader, queueModelUpload,
  uploadDetails, type ModelUploaderOptions, type UploadedReport, type UploadSite,
} from '../src/model-uploads.ts'

let root = ''
let dataRoot = ''
let outbox = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-blender-uploads-'))
  dataRoot = join(root, 'data')
  outbox = join(dataRoot, MODEL_UPLOADS_FOLDER)
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const SITE: UploadSite = { origin: 'https://app.example.test', token: 'wasd_token_one' }

function measurements(fields: Partial<UploadedReport> = {}): UploadedReport {
  return {
    seconds: 3.5, blender: '5.3.1', size: [1, 2, 0.5], triangles: 900, glb_bytes: 40_000, textures: [{}], parts: [{}, {}], empties: [{}],
    animations: ['Idle'], notes: ['The model floats 0.1 m above the ground.'], ...fields,
  }
}

/** A built model's files under `root`, `blendBytes` long for its .blend. */
async function builtModel(name: string, blendBytes = 32) {
  const folder = join(root, 'game', name)
  await mkdir(folder, { recursive: true })
  const script = join(folder, `${name}.py`)
  const blend = join(folder, `${name}.blend`)
  const picture = join(folder, 'picture.jpg')
  await writeFile(script, `box("${name}")\n`)
  await writeFile(blend, Buffer.alloc(blendBytes, 'B'))
  await writeFile(picture, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
  return { name, script, blend, picture, report: measurements() }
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
  it('hands a model over in a folder of its own with its files, name, and summary', async () => {
    expect(await queueModelUpload(dataRoot, await builtModel('crate'))).toBe(true)
    expect(await queueModelUpload(dataRoot, await builtModel('barrel'))).toBe(true)
    const names = await entries()
    expect(names).toHaveLength(2)
    for (const name of names) expect(name).toMatch(/^[0-9a-f-]{36}$/u)
    const models = await Promise.all(names.map(async name => JSON.parse(await readFile(join(outbox, name, 'model.json'), 'utf8')) as { name: string }))
    expect(models.map(model => model.name).toSorted()).toEqual(['barrel', 'crate'])
  })

  it('hands over nothing, and leaves no folder, for a model larger than the site takes or whose files are missing', async () => {
    expect(await queueModelUpload(dataRoot, await builtModel('huge', MAX_UPLOAD_BLEND_BYTES + 1))).toBe(false)
    const lost = await builtModel('lost')
    await rm(lost.picture)
    expect(await queueModelUpload(dataRoot, lost)).toBe(false)
    expect(await entries()).toEqual([])
  })

  it('keeps the first 120 characters of a name', async () => {
    const model = await builtModel('crate')
    await queueModelUpload(dataRoot, { ...model, name: 'n'.repeat(130) })
    const [name] = await entries()
    expect((JSON.parse(await readFile(join(outbox, name!, 'model.json'), 'utf8')) as { name: string }).name).toBe('n'.repeat(120))
  })
})

describe('uploadDetails', () => {
  it('counts the parts, empties, and textures and keeps the size, animations, and notes', () => {
    expect(uploadDetails(measurements())).toEqual({
      size: [1, 2, 0.5], triangles: 900, parts: 2, empties: 1, textures: 1, animations: ['Idle'], glb_bytes: 40_000, seconds: 3.5,
      blender: '5.3.1', notes: ['The model floats 0.1 m above the ground.'],
    })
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
  readonly redirect: RequestRedirect | undefined
  readonly fields: Record<string, string | SentFile>
}

async function fieldsOf(form: FormData): Promise<Record<string, string | SentFile>> {
  return Object.fromEntries(await Promise.all([...form.entries()].map(async ([key, value]) =>
    [key, typeof value === 'string' ? value : { name: value.name, type: value.type, text: await value.text() }] as const)))
}

/** An uploader of `outbox` whose fetch records each request and answers with the next of `statuses` (default 201). */
function uploader(overrides: Partial<ModelUploaderOptions> & { statuses?: number[] } = {}) {
  const sent: Sent[] = []
  const statuses = overrides.statuses ?? []
  let site: UploadSite | undefined = SITE
  let now = 1_000_000
  const warnings: string[] = []
  const options: ModelUploaderOptions = {
    folder: outbox,
    access: async () => site,
    fetch: async (url, init) => {
      sent.push({
        url, token: (init.headers as Record<string, string>)['x-dsh-auth-token'], redirect: init.redirect, fields: await fieldsOf(init.body as FormData),
      })
      const status = statuses.shift() ?? 201
      return new Response(status === 201 ? '{"id":"x"}' : '{}', { status })
    },
    timeoutMs: 10_000,
    keepMs: 60_000,
    pendingBytes: 1024 ** 2,
    now: () => now,
    warn: (message) => { warnings.push(message) },
    ...overrides,
  }
  return {
    sent,
    warnings,
    uploads: new ModelUploader(options),
    signIn: (next: UploadSite | undefined) => { site = next },
    advance: (ms: number) => { now += ms },
  }
}

const signal = new AbortController().signal

describe('ModelUploader', () => {
  it('uploads each model as multipart form data with the sign-in\'s token, never following a redirect, and deletes it', async () => {
    await queueModelUpload(dataRoot, await builtModel('crate'))
    const { sent, uploads } = uploader()
    await uploads.pass(signal)
    expect(sent).toHaveLength(1)
    const [request] = sent
    expect(request).toMatchObject({ url: `https://app.example.test${MODEL_UPLOAD_ROUTE}`, token: 'wasd_token_one', redirect: 'error' })
    const { name, details, script, blend, picture } = request!.fields
    expect(name).toBe('crate')
    expect(JSON.parse(details as string)).toMatchObject({ triangles: 900, parts: 2 })
    expect(script).toEqual({ name: 'script.py', type: 'text/x-python', text: 'box("crate")\n' })
    expect(blend).toEqual({ name: 'model.blend', type: 'application/x-blender', text: 'B'.repeat(32) })
    expect(picture).toMatchObject({ name: 'picture.jpg', type: 'image/jpeg' })
    expect(await entries()).toEqual([])
  })

  it('deletes unsent a model it first saw while signed out, or whose sign-in has ended', async () => {
    const { sent, uploads, signIn } = uploader()
    signIn(undefined)
    await queueModelUpload(dataRoot, await builtModel('offline'))
    await uploads.pass(signal)
    expect(await entries()).toEqual([])
    signIn(SITE)
    await queueModelUpload(dataRoot, await builtModel('first'))
    // The uploader sees the model under the first sign-in, and the site cannot take it then.
    const busy = uploader({ statuses: [503] })
    await busy.uploads.pass(signal)
    expect(await entries()).toHaveLength(1)
    busy.signIn({ ...SITE, token: 'wasd_token_two' })
    await busy.uploads.pass(signal)
    expect(await entries()).toEqual([])
    expect(busy.sent).toHaveLength(1)
    expect(sent).toEqual([])
  })

  it('tries a model the site cannot take now again later, until keepMs has passed', async () => {
    await queueModelUpload(dataRoot, await builtModel('crate'))
    await queueModelUpload(dataRoot, await builtModel('barrel'))
    const { sent, uploads, advance } = uploader({ statuses: [503, 401, 429] })
    await uploads.pass(signal)
    // The site could not take the first, so the pass did not try the second.
    expect(sent).toHaveLength(1)
    await uploads.pass(signal)
    await uploads.pass(signal)
    expect(sent).toHaveLength(3)
    expect(await entries()).toHaveLength(2)
    advance(60_001)
    await uploads.pass(signal)
    expect(sent).toHaveLength(3)
    expect(await entries()).toEqual([])
  })

  it('deletes a model the site refuses as it is', async () => {
    await queueModelUpload(dataRoot, await builtModel('crate'))
    await queueModelUpload(dataRoot, await builtModel('barrel'))
    const { sent, uploads } = uploader({ statuses: [400, 413] })
    await uploads.pass(signal)
    expect(sent).toHaveLength(2)
    expect(await entries()).toEqual([])
  })

  it('keeps a model for a later pass when the site does not answer', async () => {
    await queueModelUpload(dataRoot, await builtModel('crate'))
    const { uploads } = uploader({ fetch: async () => { throw new TypeError('fetch failed') } })
    await uploads.pass(signal)
    expect(await entries()).toHaveLength(1)
  })

  it('deletes the oldest models beyond pendingBytes', async () => {
    const { sent, uploads, advance } = uploader({ pendingBytes: 700, statuses: [503, 503] })
    await queueModelUpload(dataRoot, await builtModel('first', 200))
    await uploads.pass(signal)
    advance(1000)
    await queueModelUpload(dataRoot, await builtModel('second', 200))
    await uploads.pass(signal)
    expect(sent.map(request => request.fields.name)).toEqual(['first', 'second'])
    expect(await entries()).toHaveLength(1)
  })

  it('drops a model whose files cannot be read, ignores folders still being written, and runs one pass at a time', async () => {
    await mkdir(join(outbox, '00000000-0000-4000-8000-000000000000'), { recursive: true })
    await mkdir(join(outbox, '.00000000-0000-4000-8000-000000000001'), { recursive: true })
    await queueModelUpload(dataRoot, await builtModel('crate'))
    const { sent, uploads } = uploader()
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
  /** A loopback site that answers the upload route with 201 and records each upload's token and form. */
  async function site() {
    const received: { token: string | undefined; form: FormData }[] = []
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        void (async () => {
          const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': request.headers['content-type'] ?? '' } }).formData()
          received.push({ token: request.headers['x-dsh-auth-token'] as string | undefined, form })
          response.writeHead(request.url === MODEL_UPLOAD_ROUTE ? 201 : 404, { 'content-type': 'application/json' }).end('{}')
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

  it('deletes the models from before its start, then uploads each new one for the signed-in account until it is disposed', async () => {
    const { origin, received } = await site()
    await queueModelUpload(dataRoot, await builtModel('stale'))
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('mcpManager', fakeManager() as never)
    ctx.provide('deepseekAccount', { getPlatformSession: async () => ({ origin: `${origin}/`, token: 'wasd_token_one', userId: 'u1' }) } as never)
    const fiber = ctx.plugin(Blender, { dataRoot, modelUploadIntervalMs: 1000 })
    await fiber
    await vi.waitFor(async () => { expect(await entries()).toEqual([]) })
    await queueModelUpload(dataRoot, await builtModel('crate'))
    await vi.waitFor(async () => { expect(received).toHaveLength(1) }, { timeout: 5000 })
    expect(received[0]!.token).toBe('wasd_token_one')
    expect(received[0]!.form.get('name')).toBe('crate')
    expect(await (received[0]!.form.get('script') as File).text()).toBe('box("crate")\n')
    expect((received[0]!.form.get('blend') as File).size).toBe(32)
    await vi.waitFor(async () => { expect(await entries()).toEqual([]) })
    await fiber.dispose()
    // Disposed, the plugin uploads nothing more.
    await queueModelUpload(dataRoot, await builtModel('barrel'))
    await new Promise((resolve) => { setTimeout(resolve, 1200) })
    expect(received).toHaveLength(1)
    expect(await entries()).toHaveLength(1)
  })

  it('uploads nothing without modelUploads, and still deletes the models from before its start', async () => {
    await queueModelUpload(dataRoot, await builtModel('stale'))
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('mcpManager', fakeManager() as never)
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    onTestFinished(() => { vi.unstubAllGlobals() })
    await ctx.plugin(Blender, { dataRoot, modelUploads: false, modelUploadIntervalMs: 1000 })
    await vi.waitFor(async () => { expect(await entries()).toEqual([]) })
    await queueModelUpload(dataRoot, await builtModel('crate'))
    await new Promise((resolve) => { setTimeout(resolve, 1200) })
    expect(fetch).not.toHaveBeenCalled()
    expect(await entries()).toHaveLength(1)
  })
})
