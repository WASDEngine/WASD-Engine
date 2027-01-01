/**
 * A fake WASD Engine API on loopback HTTP for the 3D model specs: its 3D routes start tasks, report them at each look as
 * a spec sets, and cancel them, and it serves the finished files at links that need no token. A spec can have it answer
 * the next requests of a kind with errors, hold its answers to starts, or damage the files it serves. It records each
 * request. Beside it, what the specs send and save: images of an object with and without a transparent background, and
 * a model file with the chunks of one that the API makes.
 */
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import sharp, { type Sharp } from 'sharp'

/** One request the fake received. */
export interface FakeRequest {
  /** Method and path, such as `POST /v1/3d/generate`. */
  readonly line: string
  /** The `x-dsh-auth-token` header. */
  readonly token: string | undefined
  /** The parsed JSON body; undefined for a request without one. */
  readonly body: unknown
}

/** What a task reports at one look. */
export type TaskReport =
  | { readonly status: 'queued' }
  | { readonly status: 'running'; readonly progress: number }
  | { readonly status: 'success' }
  | { readonly status: 'failed'; readonly error: string }

/** The kinds of request that a spec can have fail. */
export type RequestKind = 'start' | 'look' | 'cancel' | 'file'

/** An error answer: with a message, the API's own JSON; without one, the text page of a server on the way. */
export interface FakeFailure {
  readonly status: number
  readonly message?: string
}

/** A task of the fake. */
interface FakeTask {
  readonly id: string
  /** What it reports at its looks, one after the other; the last repeats. */
  readonly reports: TaskReport[]
  readonly file: Buffer
}

/** A running fake API. */
export interface FakeModelApi {
  /** Origin of the fake, such as `http://127.0.0.1:1234`. */
  readonly origin: string
  /** Every request, in order. */
  readonly requests: FakeRequest[]
  /** Errors for the next requests of each kind, each given once, in order. */
  readonly failures: Record<RequestKind, FakeFailure[]>
  /** What each task started from now on reports at its looks. */
  reports: readonly TaskReport[]
  /** The file of each task started from now on. */
  file: Buffer
  /** While set, a start is answered only after this promise. */
  hold: Promise<undefined> | undefined
  /** How many of the next downloads bring a damaged file. */
  damaged: number
  /**
   * Finish a task, whatever it was to report.
   * @param id - the task's id.
   */
  finish(id: string): void
  /** Stop listening. */
  close(): Promise<void>
}

/** The id of the fake's task of a number, from 1. */
export function taskId(number: number): string {
  return `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
}

/**
 * A model file with the JSON chunk of one that the API makes: one node with one mesh of one primitive, whose first
 * accessor holds the positions with their bounds and whose last one the triangles' corners.
 * @param options - the triangles, and the least and the greatest corner in meters.
 * @returns the file's bytes.
 */
export function modelFile(
  options: { readonly triangles?: number; readonly min?: readonly number[]; readonly max?: readonly number[] } = {},
): Buffer {
  const { triangles = 29_998, min = [-0.4, 0, -0.25], max = [0.4, 1.8, 0.2] } = options
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Model', mesh: 0 }],
    meshes: [{ name: 'Model', primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name: 'Model' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 20_000, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: 20_000, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 20_000, type: 'VEC2' },
      { bufferView: 3, componentType: 5125, count: triangles * 3, type: 'SCALAR' },
    ],
  })
  return glb(json)
}

/**
 * A GLB file with one chunk of JSON.
 * @param json - the chunk's text.
 * @returns the file's bytes.
 */
export function glb(json: string): Buffer {
  const text = Buffer.from(json)
  const content = Buffer.concat([text, Buffer.alloc((4 - text.byteLength % 4) % 4, 0x20)])
  const head = Buffer.alloc(20)
  head.write('glTF', 0, 'latin1')
  head.writeUInt32LE(2, 4)
  head.writeUInt32LE(20 + content.byteLength, 8)
  head.writeUInt32LE(content.byteLength, 12)
  head.write('JSON', 16, 'latin1')
  return Buffer.concat([head, content])
}

/** A picture of an object: a red disc on a transparent background, or on a gray one. */
function disc(width: number, height: number, background: string): Sharp {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}"><rect width="100%" height="100%" fill="${background}"/>`
    + `<circle cx="${String(width / 2)}" cy="${String(height / 2)}" r="${String(Math.min(width, height) * 0.4)}" fill="#c81e28"/></svg>`
  return sharp(Buffer.from(svg))
}

/**
 * An image of an object on a transparent background, in memory and not yet saved in a format.
 * @param width - its width.
 * @param height - its height.
 * @returns the image.
 */
export function cutout(width = 512, height = 512): Sharp {
  return disc(width, height, 'none')
}

/**
 * A PNG file of an object on a gray background, without an alpha channel.
 * @returns the file's bytes.
 */
export async function photo(): Promise<Buffer> {
  return await disc(512, 512, '#888888').removeAlpha().png().toBuffer()
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString('utf8')
  if (text === '') return undefined
  const value: unknown = JSON.parse(text)
  return value
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

function sendFailure(response: ServerResponse, { status, message }: FakeFailure): void {
  if (message !== undefined) {
    sendJson(response, status, { type: 'error', error: { type: 'api_error', message } })
    return
  }
  response.writeHead(status, { 'content-type': 'text/html' })
  response.end('<h1>oops</h1>')
}

/** What a request asks for, by its line. */
function kindOf(line: string): RequestKind | undefined {
  if (line === 'POST /v1/3d/generate') return 'start'
  if (line.startsWith('GET /v1/3d/tasks/')) return 'look'
  if (line.startsWith('DELETE /v1/3d/tasks/')) return 'cancel'
  return line.startsWith('GET /files/') ? 'file' : undefined
}

/** The answer about a task, as its report has it. */
function described(fake: FakeModelApi, task: FakeTask, report: TaskReport): unknown {
  const progress = { queued: 0, running: 0, success: 100, failed: 0 }[report.status]
  const file = {
    url: `${fake.origin}/files/${task.id}.glb?signature=secret-${String(fake.requests.length)}`,
    bytes: task.file.byteLength,
    sha256: createHash('sha256').update(task.file).digest('hex'),
    expires_in: 3600,
  }
  return { task_id: task.id, model: 'kandinsky3d', progress, ...report, ...report.status === 'success' ? { file } : {} }
}

/**
 * Start a fake API on a free loopback port.
 * @returns the running fake; close it in teardown.
 */
export async function startFakeModelApi(): Promise<FakeModelApi> {
  const tasks = new Map<string, FakeTask>()
  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const { pathname } = new URL(request.url ?? '/', 'http://fake')
    const token = request.headers['x-dsh-auth-token']
    const line = `${request.method ?? ''} ${pathname}`
    fake.requests.push({ line, token: typeof token === 'string' ? token : undefined, body: await readJson(request) })
    const kind = kindOf(line)
    const failure = kind === undefined ? undefined : fake.failures[kind].shift()
    if (failure !== undefined) {
      sendFailure(response, failure)
      return
    }
    if (kind === 'start') {
      const task: FakeTask = { id: taskId(tasks.size + 1), reports: [...fake.reports], file: fake.file }
      tasks.set(task.id, task)
      await fake.hold
      sendJson(response, 202, described(fake, task, { status: 'queued' }))
      return
    }
    const task = tasks.get(pathname.split('/').at(-1)?.replace(/\.glb$/u, '') ?? '')
    if (task === undefined) {
      sendFailure(response, { status: 404, message: `There is no 3D task ${pathname.split('/').at(-1) ?? ''} on this account. Tasks are deleted after a week.` })
      return
    }
    if (kind === 'cancel') task.reports.splice(0, Number.POSITIVE_INFINITY, { status: 'failed', error: 'Cancelled.' })
    if (kind !== 'file') {
      const report = task.reports.length > 1 ? task.reports.shift() : task.reports[0]
      sendJson(response, 200, described(fake, task, report ?? { status: 'queued' }))
      return
    }
    const damage = fake.damaged > 0
    if (damage) fake.damaged -= 1
    response.writeHead(200, { 'content-type': 'model/gltf-binary' })
    response.end(damage ? Buffer.alloc(task.file.byteLength) : task.file)
  }
  const server = createServer((request, response) => { void answer(request, response) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const fake: FakeModelApi = {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    requests: [],
    failures: { start: [], look: [], cancel: [], file: [] },
    reports: [{ status: 'success' }],
    file: modelFile(),
    hold: undefined,
    damaged: 0,
    finish: (id) => { tasks.get(id)?.reports.splice(0, Number.POSITIVE_INFINITY, { status: 'success' }) },
    close: () => new Promise((resolve, reject) => {
      server.close((error) => {
        if (error === undefined) resolve()
        else reject(error)
      })
      server.closeAllConnections()
    }),
  }
  return fake
}
