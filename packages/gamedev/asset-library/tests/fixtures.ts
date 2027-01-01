/**
 * A fake WASD Engine site on loopback HTTP for the Asset Library specs: `/api/v1/library` with five assets, one of each
 * kind, in the site's own JSON, and the files and pictures that its links lead to. It records each JSON request with its
 * token and body.
 */
import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import sharp from 'sharp'

/** The token that the fake takes. */
export const TOKEN = 'wasd-account-token'

/** Ids of the fake's assets, in the order that a search lists them. */
export const IDS = {
  barrel: '00000000-0000-4000-8000-000000000001',
  coin: '00000000-0000-4000-8000-000000000002',
  chime: '00000000-0000-4000-8000-000000000003',
  theme: '00000000-0000-4000-8000-000000000004',
  fox: '00000000-0000-4000-8000-000000000005',
} as const

/** An id that the fake has no asset for. */
export const MISSING = '00000000-0000-4000-8000-0000000000ff'

/** One request to the library's routes. */
export interface FakeRequest {
  readonly method: string
  /** Path below `/api/v1/library`. */
  readonly path: string
  readonly token: string | undefined
  readonly body: unknown
}

/** One of the fake's assets, as `GET /assets/<id>` answers it, beside what only a download tells of its file. */
export interface FakeAsset {
  json: Record<string, unknown> & { readonly id: string; readonly kind: string }
  readonly saved: { readonly name: string; readonly sha256: string }
}

/** A running fake site. */
export interface FakeLibrary {
  readonly origin: string
  readonly requests: FakeRequest[]
  /** The paths of the files and pictures that were fetched. */
  readonly fetched: string[]
  readonly assets: Map<string, FakeAsset>
  /** What each file path sends. */
  readonly files: Map<string, { readonly type: string; readonly data: Buffer }>
  /** Whether the library is open to the account. */
  open: boolean
  /** An answer for every JSON request instead of the library's own. */
  answer: { readonly status: number; readonly body: string } | undefined
  /** Calls to wait for before each JSON answer. */
  hold: Promise<void> | undefined
  /** The JSON requests to one route. */
  to(path: string): FakeRequest[]
  close(): Promise<void>
}

/** A small picture of one color, as the library keeps them. */
async function picture(color: string): Promise<Buffer> {
  return await sharp({ create: { width: 256, height: 256, channels: 3, background: color } }).webp({ lossless: true }).toBuffer()
}

/** A coin on nothing: 64 × 64 pixels, a disk on a transparent ground. */
async function coin(): Promise<Buffer> {
  return await sharp(Buffer.from('<svg width="64" height="64"><circle cx="32" cy="32" r="24" fill="#e0b020"/></svg>')).png().toBuffer()
}

/** An asset as a search and a download have it, without what only its own page has. */
function asListed(json: FakeAsset['json']): object {
  const { uses: _uses, words: _words, large_picture: _large, file: _file, set: _set, ...listed } = json
  return listed
}

function error(status: number, type: string, message: string, code?: string): { status: number; body: unknown } {
  return { status, body: { type: 'error', error: { type, message, ...code === undefined ? {} : { code } } } }
}

/**
 * Start the fake.
 * @returns the running fake; close it in teardown.
 */
export async function startFakeLibrary(): Promise<FakeLibrary> {
  const requests: FakeRequest[] = []
  const fetched: string[] = []
  const files: FakeLibrary['files'] = new Map()
  const assets: FakeLibrary['assets'] = new Map()
  let origin = ''

  const answerTo = (method: string, path: string, body: Record<string, unknown>): { status: number; body: unknown } => {
    if (path === '' && method === 'GET') {
      return {
        status: 200,
        body: {
          available: fake.open,
          kinds: { model: '3D models', animation: 'Animations', image: 'Images', sound_effect: 'Sound effects', music: 'Music' },
          categories: [
            { name: 'Things', kinds: ['model', 'image'], categories: ['container', 'food'] },
            { name: 'Living', kinds: ['model', 'hologram'], categories: ['creature'] },
          ],
          styles: { all: ['flat', 'low-poly'], image: ['flat'], model: ['low-poly'] },
          themes: { all: ['fantasy', 'pirates'], model: ['fantasy', 'pirates'] },
          colors: ['yellow', 'brown', 'gray'],
          levels: { high: 'High end', middle: 'Middle', splendid: 'Splendid' },
          reasons: { faulty: 'It is broken or faulty', other: 'Something else' },
          limits: { searches: 1000, downloads: 200, reports: 20 },
        },
      }
    }
    if (path === '/kept' && method === 'POST') return { status: 200, body: { kept: (body.assets as unknown[]).length } }
    if (!fake.open) return error(403, 'permission_error', 'The Asset Library is not open to your account yet.', 'library_closed')
    if (path === '/search' && method === 'POST') {
      const kinds = body.kinds as string[]
      const words = String(body.query).toLowerCase().split(/\s+/u).filter(word => word !== '')
      const found = [...fake.assets.values()].map(({ json }) => json).filter(json => (kinds.length === 0 || kinds.includes(json.kind))
        && (words.length === 0 || words.some(word => JSON.stringify([json.title, json.summary]).toLowerCase().includes(word))))
      const from = body.offset as number
      const listed = found.slice(from, from + (body.limit as number)).map(asListed)
      return {
        status: 200,
        body: { assets: listed, total: found.length, words: body.add_words === true ? ['keg', 'cask'] : body.words, search_id: words.length === 0 ? null : `search-${String(requests.length)}` },
      }
    }
    const [, id = '', action] = /^\/assets\/([^/]+)(?:\/(download|report))?$/u.exec(path) ?? []
    const asset = fake.assets.get(id)
    if (asset === undefined) return error(404, 'not_found_error', 'This asset is not in the Asset Library any more.')
    if (action === 'report') return { status: 200, body: { reported: true } }
    if (action === undefined) return { status: 200, body: asset.json }
    return { status: 200, body: { ...asListed(asset.json), file: { ...asset.json.file as object, ...asset.saved } } }
  }

  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const { pathname } = new URL(request.url ?? '/', origin)
    if (!pathname.startsWith('/api/v1/library')) {
      fetched.push(pathname)
      const file = files.get(pathname)
      if (file === undefined) response.writeHead(404).end()
      else response.writeHead(200, { 'content-type': file.type, 'content-length': file.data.byteLength }).end(file.data)
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const text = Buffer.concat(chunks).toString('utf8')
    const token = request.headers['x-dsh-auth-token']
    const path = pathname.slice('/api/v1/library'.length)
    const body = text === '' ? undefined : JSON.parse(text) as Record<string, unknown>
    requests.push({ method: request.method ?? '', path, token: typeof token === 'string' ? token : undefined, body })
    await fake.hold
    if (fake.answer !== undefined) {
      response.writeHead(fake.answer.status, { 'content-type': 'application/json' }).end(fake.answer.body)
      return
    }
    const answer = token === TOKEN ? answerTo(request.method ?? '', path, body ?? {}) : error(401, 'authentication_error', 'Invalid token.')
    response.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body))
  }

  const server = createServer((request, response) => { void serve(request, response) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  const fake: FakeLibrary = {
    origin, requests, fetched, assets, files, open: true, answer: undefined, hold: undefined,
    to: path => requests.filter(request => request.path === path),
    close: () => new Promise((resolve, reject) => {
      server.closeAllConnections()
      server.close((failure) => { if (failure === undefined) resolve(); else reject(failure) })
    }),
  }

  const link = (name: string, type: string, data: Buffer): string => {
    files.set(`/files/${name}`, { type, data })
    return `${origin}/files/${name}?signature=for-an-hour`
  }
  const put = (id: string, kind: string, name: string, type: string, data: Buffer, facts: Record<string, unknown>): void => {
    const extension = name.slice(name.lastIndexOf('.') + 1)
    assets.set(id, {
      json: {
        id, kind, category: 'other thing', styles: [], themes: [], colors: [], shelf: 'good', faults: [], level: 'unknown', measured: {},
        downloads: 0, picture: null, loop: null, credit: null, uses: [], words: [], large_picture: null, set: [], ...facts,
        file: { url: link(name, type, data), type: extension, bytes: data.byteLength },
      },
      saved: { name, sha256: createHash('sha256').update(data).digest('hex') },
    })
  }

  put(IDS.barrel, 'model', 'wooden-barrel.glb', 'model/gltf-binary', Buffer.from('glTF barrel '.repeat(300)), {
    title: 'Wooden Barrel', summary: 'An old oak barrel with iron hoops.', category: 'container', styles: ['low-poly'], themes: ['fantasy', 'pirates'],
    colors: ['brown', 'gray'], shelf: 'featured', level: 'high', measured: { triangles: 1240, parts: 3, size: [0.6, 0.912, 0.6] }, downloads: 12,
    picture: link('barrel.webp', 'image/webp', await picture('#c02020')), uses: ['storage in a tavern', 'cover in a fight'], words: ['cask', 'keg'],
    large_picture: link('barrel-large.jpg', 'image/jpeg', await sharp({ create: { width: 640, height: 640, channels: 3, background: '#c02020' } }).jpeg().toBuffer()),
  })
  put(IDS.coin, 'image', 'gold-coin.png', 'image/png', await coin(), {
    title: 'Gold Coin', summary: 'A round gold coin, cut out.', category: 'icon', styles: ['flat'], colors: ['yellow'], level: 'middle',
    measured: { width: 64, height: 64, transparent: true }, downloads: 1,
    picture: link('coin.webp', 'image/webp', await picture('#20c020')), uses: ['a pickup'],
  })
  put(IDS.chime, 'sound_effect', 'soft-chime.wav', 'audio/wav', Buffer.from('RIFF chime '.repeat(100)), {
    title: 'Soft Chime', summary: 'A soft wind chime that goes on.', category: 'sound: ambience', measured: { seconds: 4.26, channels: 2, loudness: -18.3, looping: true },
    picture: link('chime.webp', 'image/webp', await picture('#20c0c0')),
    shelf: 'rough', faults: [{ fault: 'loop_click', says: 'Clicks where it repeats' }],
  })
  put(IDS.theme, 'music', 'harbor-theme.mp3', 'audio/mpeg', Buffer.from('ID3 theme '.repeat(200)), {
    title: 'Harbor Theme', summary: 'A slow accordion waltz for a harbor.', category: 'music', measured: { seconds: 61.4, channels: 2 },
    picture: link('theme.webp', 'image/webp', await picture('#c020c0')),
    credit: { name: 'ACE Music', url: 'https://acemusic.ai', model: 'ace-music-v1-flash' },
  })
  put(IDS.fox, 'animation', 'red-fox.glb', 'model/gltf-binary', Buffer.from('glTF fox '.repeat(400)), {
    title: 'Red Fox', summary: 'A red fox that trots and sits.', category: 'creature', measured: { triangles: 3100, parts: 1, size: [0.3, 0.7, 1.1], bones: 24, clips: [1, 2.5], seconds: 1, looping: true },
    picture: link('fox.webp', 'image/webp', await picture('#2020c0')), loop: link('fox.avif', 'image/avif', Buffer.from('avif')),
    large_picture: link('fox-large.jpg', 'image/jpeg', await sharp({ create: { width: 640, height: 640, channels: 3, background: '#2020c0' } }).jpeg().toBuffer()),
  })
  const barrel = assets.get(IDS.barrel)
  // What was made for the barrel's game; this version knows nothing of a hologram.
  const others = [IDS.fox, IDS.coin].map(id => asListed(assets.get(id)?.json as FakeAsset['json']))
  if (barrel !== undefined) barrel.json = { ...barrel.json, set: [...others, { ...others[0], kind: 'hologram' }] }
  return fake
}
