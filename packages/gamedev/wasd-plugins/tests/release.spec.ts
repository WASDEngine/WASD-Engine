/**
 * Releases export the project for Windows and macOS, and for the Web when asked, create or reuse the signed-in account's
 * game on the site, upload the builds and the preview, set whether the game is public or private, and remember the game
 * per account; a copied project folder asks before it adds to the game of its original. A build that fails releases
 * nothing and says how to release the game without it. A build that the site stored although its answer was lost counts
 * as uploaded, and nothing is released twice, also when a connected agent calls again while its release still runs.
 */
import { mkdtempSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { GameProject, GodotDesktopExport, GodotDesktopPlatform, GodotWebCheck, GodotWebExport } from '@deepseek-ai/dsh-godot'
// The Godot plugin's service writes the ZIP files.
import { writeZip } from '../../godot/src/zip.ts'
import { ReleaseFolders } from '../src/folders.ts'
import { PREVIEW_DIR } from '../src/preview.ts'
import { accountKey, copyQuestion, DamagedLinkFile, LINK_FILE, linkedGame, projectRelease, rememberGame } from '../src/game-link.ts'
import {
  ConnectedReleases, newLinkNote, NO_DESCRIPTION_NOTE, releaseGame, ReleaseError, siteDescription, STATE_DIR, visibilityQuestion,
  WebCheckRefusal, type ReleaseDependencies, type ReleaseRequest,
} from '../src/release.ts'
import type { SiteAccess } from '../src/site-client.ts'
import type { WasdRelease } from '../src/types.ts'
import { UNWATCHED_WEB_BUILD } from '../src/web-check-text.ts'
import { findGodotProject } from './game-projects.ts'

vi.mock('node:timers/promises', { spy: true })

const ORIGIN = 'https://site.test'
const ACCESS: SiteAccess = { origin: ORIGIN, token: 'wasd_token', account: 'account-1' }

interface SiteGame {
  id: string
  slug: string
  title: string
  description: string
  owner: string
  versions: number
  visibility: 'public' | 'private'
  cover?: string
  gif?: string
  webp?: string
  downloads: SiteDownload[]
  /** The live versions as their uploads were answered, oldest first, with what else the site lists of them. */
  releases: {
    version: number
    url: string
    play_url: string | null
    total_bytes: number
    web: boolean
    notes: string
    engine: string
  }[]
  credits?: unknown
}

interface SiteDownload {
  platform: string
  version: number
  bytes: number
}

/** How a test's site differs from the current one. */
interface SiteOptions {
  /** Answer like a site from before private games: no visibility in game answers, and none taken from requests. */
  readonly legacy?: boolean
  /** Refuse the download uploads of these platforms. */
  readonly refuseDownloads?: readonly string[]
  /** Answer each stored download with this status of its malware scan, as a site that scans downloads does. */
  readonly scanStatus?: string
  /** Refuse preview GIFs. */
  readonly refuseGif?: boolean
}

/** An in-memory WASD Engine site: the games API as releases call it, for the accounts of `tokens`. */
function site(...tokens: string[]) {
  return siteWith({}, ...tokens)
}

function siteWith(options: SiteOptions, ...tokens: string[]) {
  const accounts = tokens.length === 0 ? ['wasd_token'] : tokens
  const games = new Map<string, SiteGame>()
  const calls: {
    method: string
    path: string
    token: string
    notes: string | null
    visibility: string | null
    platform: string | null
    engine: string | null
    files?: string[]
  }[] = []
  let next = 1
  const gameJson = (game: SiteGame) => ({
    id: game.id, slug: game.slug, title: game.title, url: `${ORIGIN}/games/${game.slug}`, latest_version: game.versions,
    cover_url: game.cover === undefined ? null : `https://files.test/${game.cover}`,
    gif_url: game.gif === undefined ? null : `https://files.test/${game.gif}`,
    ...options.legacy === true
      ? {}
      : { description: game.description, webp_url: game.webp === undefined ? null : `https://files.test/${game.webp}`, visibility: game.visibility },
  })
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const refusedDownload = () => json(413, { error: { message: 'A download may be at most 1024 MB.' } })
  const downloadJson = (target: SiteGame, { platform, version, bytes }: SiteDownload) => ({
    platform, version, url: `${ORIGIN}/games/${target.slug}/download/${platform}?v=${version}`,
    file_url: `https://files.test/${platform}.zip`, filename: `${platform}.zip`, bytes,
    uploaded_at: '2026-11-12T00:00:00Z', ...options.scanStatus === undefined ? {} : { status: options.scanStatus },
  })
  /** Store a build as the download of `platform` for a version of `target`, and describe it as the site does. */
  const storeDownload = (target: SiteGame, platform: string, version: number, bytes: number) => {
    const others = target.downloads.filter(item => item.platform !== platform || item.version !== version)
    target.downloads = [...others, { platform, version, bytes }]
    return downloadJson(target, { platform, version, bytes })
  }
  const fetchSite: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    const token = headers.get('x-dsh-auth-token') ?? ''
    calls.push({
      method, path: url.pathname, token, notes: url.searchParams.get('notes'), visibility: url.searchParams.get('visibility'),
      platform: url.searchParams.get('platform'), engine: url.searchParams.get('engine'),
    })
    expect(init?.redirect).toBe('error')
    if (!accounts.includes(token)) return json(401, { error: { message: 'Missing, invalid, or expired WASD Engine token.' } })
    const download = /^\/api\/v1\/games\/([^/]+)\/releases\/(\d+)\/downloads\/([a-z]+)$/u.exec(url.pathname)
    if (download !== null && options.legacy !== true) {
      const target = games.get(download[1] as string)
      const version = Number(download[2])
      if (method !== 'PUT' || target === undefined || target.owner !== token || version > target.versions) return json(404, { error: { message: 'No such release.' } })
      const platform = download[3] as string
      if (options.refuseDownloads?.includes(platform)) return refusedDownload()
      expect(headers.get('content-type')).toBe('application/zip')
      const bytes = (await new Response(init?.body).arrayBuffer()).byteLength
      expect(headers.get('content-length')).toBe(String(bytes))
      return json(200, { game: gameJson(target), download: storeDownload(target, platform, version, bytes) })
    }
    const match = /^\/api\/v1\/games(?:\/([^/]+))?(\/releases|\/cover|\/gif|\/webp|\/credits)?$/u.exec(url.pathname)
    const game = match?.[1] === undefined ? undefined : games.get(match[1])
    if (match?.[1] !== undefined && (game === undefined || game.owner !== token)) return json(404, { error: { message: 'No such game.' } })
    if (method === 'POST' && match?.[1] === undefined) {
      const { title, description, visibility } = JSON.parse(init?.body as string) as { title: string; description?: string; visibility?: 'public' | 'private' }
      const created: SiteGame = {
        id: `game-${next}`, slug: `${title.toLowerCase().replaceAll(' ', '-')}-${next}`, title, description: description ?? '', owner: token, versions: 0,
        visibility: options.legacy === true ? 'public' : visibility ?? 'public', downloads: [], releases: [],
      }
      next++
      games.set(created.id, created)
      return json(201, { game: gameJson(created) })
    }
    if (method === 'GET' && game !== undefined && match?.[2] === undefined) {
      const releases = game.releases.toReversed().map(release => ({
        ...release,
        downloads: game.downloads.filter(item => item.version === release.version)
          .map(item => downloadJson(game, item)),
      }))
      return json(200, { game: gameJson(game), releases })
    }
    if (method === 'PATCH' && game !== undefined) {
      const changes = JSON.parse(init?.body as string) as { title?: string; description?: string }
      game.title = changes.title ?? game.title
      game.description = changes.description ?? game.description
      return json(200, { game: gameJson(game) })
    }
    if (method === 'POST' && game !== undefined && match?.[2] === '/releases') {
      const body = new Uint8Array(await new Response(init?.body).arrayBuffer())
      expect(headers.get('content-length')).toBe(String(body.byteLength))
      // A site from before versions without a Web build reads every version as one.
      const platform = options.legacy === true ? null : url.searchParams.get('platform')
      if (platform === null) {
        try {
          calls.at(-1)!.files = Object.keys(unzipSync(body)).sort()
        } catch (error) {
          // A desktop build is no ZIP of a Web build here (see `dependencies`).
          return json(400, { error: { message: `The build is not a ZIP archive: ${(error as Error).message}` } })
        }
      } else if (options.refuseDownloads?.includes(platform)) {
        return refusedDownload()
      }
      game.versions++
      const visibility = url.searchParams.get('visibility')
      if (options.legacy !== true && (visibility === 'public' || visibility === 'private')) {
        if (visibility === 'private' && game.visibility === 'public') game.slug += '-k3v9q2x7m4p8'
        game.visibility = visibility
      }
      const release = {
        version: game.versions, url: `${ORIGIN}/games/${game.slug}?v=${game.versions}`,
        ...platform === null
          ? { play_url: `${ORIGIN}/game-files/${game.id}/${game.versions}/index.html`, total_bytes: 12 }
          : { play_url: null, total_bytes: 0 },
      }
      game.releases.push({
        ...release, web: platform === null, notes: siteDescription(url.searchParams.get('notes') ?? ''),
        engine: url.searchParams.get('engine') ?? 'godot',
      })
      return json(201, platform === null
        ? { game: gameJson(game), release }
        : { game: gameJson(game), release, download: storeDownload(game, platform, game.versions, body.byteLength) })
    }
    if (method === 'PUT' && game !== undefined && match?.[2] === '/cover') {
      if (headers.get('content-type') !== 'image/png') return json(415, { error: { message: 'The cover must be a PNG, JPEG, or WebP image.' } })
      game.cover = `cover-${calls.length}.png`
      return json(200, { game: gameJson(game) })
    }
    if (method === 'PUT' && game !== undefined && match?.[2] === '/credits') {
      expect(headers.get('content-type')).toBe('application/json')
      const body = JSON.parse(init?.body as string) as { models: { name?: string }[] }
      if (body.models.some(model => model.name === 'Refused')) return json(400, { error: { message: 'A model name is too long.' } })
      game.credits = body
      return json(200, { game: gameJson(game) })
    }
    if (method === 'PUT' && game !== undefined && match?.[2] === '/gif') {
      expect(headers.get('content-type')).toBe('image/gif')
      if (options.refuseGif === true) return json(413, { error: { message: 'A preview GIF may be at most 10 MB.' } })
      game.gif = `gif-${calls.length}.gif`
      // As the site does: a new GIF drops the animation of the recording before it.
      delete game.webp
      return json(200, { game: gameJson(game) })
    }
    if (method === 'PUT' && game !== undefined && match?.[2] === '/webp' && options.legacy !== true) {
      expect(headers.get('content-type')).toBe('image/webp')
      game.webp = `webp-${calls.length}.webp`
      return json(200, { game: gameJson(game) })
    }
    return json(404, { error: { message: 'Not found' } })
  }
  return { games, calls, fetch: fetchSite }
}

/**
 * The preview uploads among a site's calls, in order, without the desktop downloads every release uploads.
 * @param calls - the site's calls.
 * @returns the calls that uploaded a cover, a GIF, or an animation.
 */
function previewUploads<Call extends { method: string; path: string }>(calls: readonly Call[]): Call[] {
  return calls.filter(call => call.method === 'PUT' && /\/(?:cover|gif|webp)$/u.test(call.path))
}

const folders: string[] = []
afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })))
})

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-wasd-release-'))
  folders.push(dir)
  return dir
}

async function project(name = 'Defenders of the Wall', dir?: string): Promise<string> {
  const folder = dir ?? await scratch()
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'project.godot'), `config_version=5\n\n[application]\n\nconfig/name="${name}"\nrun/main_scene="res://main.tscn"\n`)
  return folder
}

/** Release folders of their own, as on a computer of their own. */
function releaseFolders(): ReleaseFolders {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-wasd-folders-'))
  folders.push(dir)
  return new ReleaseFolders(join(dir, 'release-folders'))
}

/** A Web check that found nothing that stops a release. */
const CLEAN_CHECK: GodotWebCheck = {
  seconds: 20, started: true, startSeconds: 1.6, readySeconds: 2.4, longestFreezeSeconds: 1.2, freezes: 1, fps: 60, slowestFrameMs: 40,
  drawCalls: { median: 900, max: 922 }, programs: 120, messages: [], moreMessages: 0, findings: [], problems: [],
}

/** A Web check of a Forward+ build whose FogVolume shader the browser refused, with its screenshot. */
const BROKEN_CHECK: GodotWebCheck = {
  ...CLEAN_CHECK,
  longestFreezeSeconds: 8,
  messages: [{ level: 'error', text: 'ERROR: shader type fog not supported in OpenGL renderer', count: 1 }],
  findings: ['FogVolume shaders (`shader_type fog`) do not run on the Web, so that fog is missing there.'],
  problems: ['the build printed 1 error'],
}

interface TestDependencies extends ReleaseDependencies {
  /** The folder of each export, in order. */
  readonly exports: string[]
  /** The desktop platform whose export fails, if any. */
  failDesktop?: GodotDesktopPlatform
}

function dependencies(
  fetchSite: typeof fetch, access: SiteAccess | null = ACCESS, releasedFrom = releaseFolders(), tempDir = tmpdir(),
): TestDependencies {
  const exports: string[] = []
  const deps: TestDependencies = {
    exports,
    project: (projectDir, projectSignal) => findGodotProject(projectDir, '.', projectSignal),
    async exportDesktop(projectDir, platform, outputDir): Promise<GodotDesktopExport> {
      exports.push(outputDir)
      if (deps.failDesktop === platform) throw new Error(`The Godot ${platform} export ended (exit code 1) without writing Defenders of the Wall.zip.`)
      await mkdir(outputDir, { recursive: true })
      await writeFile(join(outputDir, 'Defenders of the Wall.zip'), `${platform} build`)
      return { projectDir, platform, outputDir, entry: 'Defenders of the Wall.zip', bytes: `${platform} build`.length, warnings: [] }
    },
    access: () => Promise.resolve(access ?? undefined),
    async exportWeb(projectDir, outputDir): Promise<GodotWebExport> {
      exports.push(outputDir)
      await mkdir(outputDir, { recursive: true })
      for (const name of ['index.html', 'index.js', 'index.wasm', 'index.pck']) await writeFile(join(outputDir, name), name)
      return {
        projectDir, outputDir, entry: 'index.html', totalBytes: 12, fileName: 'Game', warnings: ['Renders with the Compatibility renderer.'],
        files: ['index.html', 'index.js', 'index.pck', 'index.wasm'].map(path => ({ path, bytes: 3 })),
      }
    },
    writeZip,
    fetch: fetchSite,
    folders: releasedFrom,
    tempDir,
  }
  return deps
}

interface Link {
  games: Record<string, { id: string; version: number; account?: string }>
  accounts?: Record<string, { id: string; version: number; account?: string }[]>
}

async function link(dir: string): Promise<Link> {
  return JSON.parse(await readFile(join(dir, STATE_DIR, LINK_FILE), 'utf8')) as Link
}

const signal = new AbortController().signal
const gameUrl = (n: number) => `${ORIGIN}/games/defenders-of-the-wall-${n}`
const game = (n: number, version: number, visibility: 'public' | 'private' = 'public') => ({ title: 'Defenders of the Wall', url: gameUrl(n), version, visibility })

describe('releaseGame', () => {
  it('creates the game on the first release, numbers later releases, and remembers the game', async () => {
    const dir = await project()
    // Its own temp folder: other specs release into the shared one at the same time.
    const scratch = await mkdtemp(join(tmpdir(), 'dsh-wasd-release-temp-'))
    folders.push(scratch)
    const server = site()
    const deps = dependencies(server.fetch, undefined, undefined, scratch)
    const first = await releaseGame({ projectDir: dir, notes: 'First playable', visibility: 'public' }, deps, signal)
    expect(first).toMatchObject({ title: 'Defenders of the Wall', version: 1, gameUrl: gameUrl(1), url: `${gameUrl(1)}?v=1`, web: true })
    expect(first.warnings).toEqual(['Renders with the Compatibility renderer.', NO_DESCRIPTION_NOTE])
    expect(deps.exports).toEqual([join(dir, STATE_DIR, 'web'), join(dir, STATE_DIR, 'desktop', 'windows'), join(dir, STATE_DIR, 'desktop', 'macos')])
    const upload = server.calls.find(call => call.path.endsWith('/releases'))
    expect(upload).toMatchObject({ notes: 'First playable', platform: null })

    const second = await releaseGame({ projectDir: dir }, deps, signal)
    expect(second.version).toBe(2)
    expect(server.games.size).toBe(1)
    expect(server.calls.filter(call => call.method === 'POST' && call.path === '/api/v1/games')).toHaveLength(1)
    const linked = await link(dir)
    expect(linked.games[ORIGIN]).toEqual({ id: 'game-1', slug: 'defenders-of-the-wall-1', title: 'Defenders of the Wall', url: gameUrl(1), version: 2 })
    expect(linked.accounts?.[ORIGIN]).toEqual([{ account: 'account-1', id: 'game-1', slug: 'defenders-of-the-wall-1', title: 'Defenders of the Wall', url: gameUrl(1), version: 2, visibility: 'public' }])
    expect(await projectRelease(dir, ORIGIN, deps.folders, 'account-1')).toEqual({ game: game(1, 2) })
    expect(await projectRelease(dir, 'https://other.test', deps.folders, 'account-1')).toEqual({})
    expect(await readdir(scratch)).toEqual([])
  })

  it('says that a public game made private has a new link and that its earlier one stopped working', async () => {
    const dir = await project()
    const deps = dependencies(site().fetch)
    const NEW_LINK = expect.stringContaining('earlier link no longer works') as string
    expect((await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)).warnings).not.toContainEqual(NEW_LINK)
    const moved = `${gameUrl(1)}-k3v9q2x7m4p8`
    const released = await releaseGame({ projectDir: dir, visibility: 'private' }, deps, signal)
    expect(released).toMatchObject({ version: 2, visibility: 'private', gameUrl: moved })
    expect(released.warnings).toContain(newLinkNote(moved))
    expect((await link(dir)).accounts?.[ORIGIN]).toEqual([expect.objectContaining({ url: moved, version: 2, visibility: 'private' })])
    // Its link stays from then on, also when a release names the visibility it has or puts it back on Explore.
    for (const visibility of [undefined, 'private', 'public'] as const) {
      const next = await releaseGame({ projectDir: dir, ...visibility === undefined ? {} : { visibility } }, deps, signal)
      expect([next.gameUrl, next.warnings.some(note => note.includes('new share link'))]).toEqual([moved, false])
    }
  })

  it('replaces the link file whole at each change, so no reader or interrupted write meets part of it', async () => {
    const dir = await project()
    const deps = dependencies(site().fetch)
    await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)
    const file = join(dir, STATE_DIR, LINK_FILE)
    const before = (await stat(file)).ino
    await releaseGame({ projectDir: dir }, deps, signal)
    // A file written in place keeps its inode; a whole new file renamed over it has its own.
    expect((await stat(file)).ino).not.toBe(before)
    expect((await readdir(join(dir, STATE_DIR))).sort()).toEqual(['desktop', 'game.json', 'web'])
    expect((await link(dir)).accounts?.[ORIGIN]).toEqual([expect.objectContaining({ id: 'game-1', version: 2 })])
  })

  it('releases a private game, keeps its visibility when a release names none, and makes it public with a release', async () => {
    const dir = await project()
    const server = site()
    const deps = dependencies(server.fetch)
    expect(await releaseGame({ projectDir: dir, visibility: 'private' }, deps, signal)).toMatchObject({ version: 1, visibility: 'private' })
    expect(server.games.get('game-1')?.visibility).toBe('private')
    const uploads = () => server.calls.filter(call => call.path.endsWith('/releases'))
    expect(uploads().map(call => call.visibility)).toEqual(['private'])
    expect(await projectRelease(dir, ORIGIN, deps.folders, 'account-1')).toEqual({ game: game(1, 1, 'private') })

    expect(await releaseGame({ projectDir: dir }, deps, signal)).toMatchObject({ version: 2, visibility: 'private' })
    expect(uploads().at(-1)?.visibility).toBeNull()
    expect(await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)).toMatchObject({ version: 3, visibility: 'public' })
    expect(server.games.get('game-1')?.visibility).toBe('public')
    expect(await projectRelease(dir, ORIGIN, deps.folders, 'account-1')).toEqual({ game: game(1, 3, 'public') })
    expect((await link(dir)).accounts?.[ORIGIN]).toEqual([expect.objectContaining({ id: 'game-1', version: 3, visibility: 'public' })])
  })

  it('releases without a Web build when told to: both desktop builds before anything reaches the site, the Windows one as the version with the macOS one added', async () => {
    const dir = await project()
    const server = site()
    const base = dependencies(server.fetch)
    // Both platforms export the same project, so they warn alike.
    const deps: ReleaseDependencies = {
      ...base,
      exportDesktop: async (...args) => ({ ...await base.exportDesktop(...args), warnings: ['The project sets no icon, so the build shows Godot\'s.'] }),
    }
    const released = await releaseGame({ projectDir: dir, web: false, visibility: 'public' }, deps, signal)
    expect(base.exports).toEqual([join(dir, STATE_DIR, 'desktop', 'windows'), join(dir, STATE_DIR, 'desktop', 'macos')])
    expect(released).toMatchObject({ version: 1, web: false, totalBytes: 0 })
    expect(released).not.toHaveProperty('playUrl')
    expect(released).not.toHaveProperty('webCheck')
    expect(released.warnings).toEqual(['The project sets no icon, so the build shows Godot\'s.', NO_DESCRIPTION_NOTE])
    // A site that names no scan status offers each download as soon as it stores it.
    expect(released.downloads).toEqual([
      { platform: 'windows', url: `${gameUrl(1)}/download/windows?v=1`, bytes: 'windows build'.length, status: 'clean' },
      { platform: 'macos', url: `${gameUrl(1)}/download/macos?v=1`, bytes: 'macos build'.length, status: 'clean' },
    ])
    expect(server.calls.filter(call => call.path.includes('/releases')).map(call => [call.method, call.path, call.platform])).toEqual([
      ['POST', '/api/v1/games/game-1/releases', 'windows'],
      ['PUT', '/api/v1/games/game-1/releases/1/downloads/macos', null],
    ])
    expect(server.games.get('game-1')?.downloads).toEqual([
      { platform: 'windows', version: 1, bytes: 'windows build'.length },
      { platform: 'macos', version: 1, bytes: 'macos build'.length },
    ])

    const other = await project()
    const quiet = site()
    const failing = dependencies(quiet.fetch)
    failing.failDesktop = 'macos'
    await expect(releaseGame({ projectDir: other, visibility: 'public' }, failing, signal)).rejects.toThrow(/macos export ended/u)
    expect(quiet.calls).toEqual([])
    expect(quiet.games.size).toBe(0)
  })

  it('builds for the desktop platform that the request names alone, with and without the Web build, and says which build the version lacks', async () => {
    const dir = await project()
    const server = site()
    const deps = dependencies(server.fetch)
    const first = await releaseGame({ projectDir: dir, platforms: ['windows'], visibility: 'public' }, deps, signal)
    expect(deps.exports).toEqual([join(dir, STATE_DIR, 'web'), join(dir, STATE_DIR, 'desktop', 'windows')])
    expect(first).toMatchObject({ version: 1, web: true, downloads: [{ platform: 'windows' }] })
    expect(first.warnings).toEqual([
      'This version has no macOS build, because the call left it out.', 'Renders with the Compatibility renderer.', NO_DESCRIPTION_NOTE,
    ])
    // Without a Web build, the one desktop build is the version.
    const later = await releaseGame({ projectDir: dir, platforms: ['macos'], web: false }, deps, signal)
    expect(later).toMatchObject({ version: 2, web: false, downloads: [{ platform: 'macos' }] })
    expect(later.warnings).toEqual(['This version has no Windows build, because the call left it out.', NO_DESCRIPTION_NOTE])
    expect(server.calls.filter(call => call.path.includes('/releases')).map(call => [call.method, call.path, call.platform])).toEqual([
      ['POST', '/api/v1/games/game-1/releases', null],
      ['PUT', '/api/v1/games/game-1/releases/1/downloads/windows', null],
      ['POST', '/api/v1/games/game-1/releases', 'macos'],
    ])
  })

  it('builds for Windows, macOS, and the Web by default, and releases the Web build as the version with both desktop builds as its downloads', async () => {
    const dir = await project()
    const server = site()
    const deps = dependencies(server.fetch)
    const released = await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)
    expect(deps.exports).toEqual([join(dir, STATE_DIR, 'web'), join(dir, STATE_DIR, 'desktop', 'windows'), join(dir, STATE_DIR, 'desktop', 'macos')])
    expect(released).toMatchObject({ version: 1, web: true, playUrl: `${ORIGIN}/game-files/game-1/1/index.html`, totalBytes: 12 })
    expect(released.warnings).toEqual(['Renders with the Compatibility renderer.', NO_DESCRIPTION_NOTE])
    expect(released.downloads.map(download => download.platform)).toEqual(['windows', 'macos'])
    expect(server.calls.filter(call => call.path.includes('/releases')).map(call => [call.method, call.path, call.platform])).toEqual([
      ['POST', '/api/v1/games/game-1/releases', null],
      ['PUT', '/api/v1/games/game-1/releases/1/downloads/windows', null],
      ['PUT', '/api/v1/games/game-1/releases/1/downloads/macos', null],
    ])
    expect(server.calls.find(call => call.path.endsWith('/releases'))?.files).toEqual(['index.html', 'index.js', 'index.pck', 'index.wasm'])
    expect((await readdir(join(dir, STATE_DIR))).sort()).toEqual(['desktop', 'game.json', 'web'])
  })

  it('checks the Web build while the desktop builds export, and releases it with the check once it found nothing that stops a release', async () => {
    const dir = await project()
    const server = site()
    const base = dependencies(server.fetch)
    const events: string[] = []
    let finish: (check: GodotWebCheck) => void = () => undefined
    const deps: ReleaseDependencies = {
      ...base,
      checkWeb: (outputDir) => {
        events.push(`check ${outputDir}`)
        return new Promise((resolve) => { finish = resolve })
      },
      exportDesktop: async (projectDir, platform, outputDir, desktopSignal) => {
        events.push(`desktop ${platform}`)
        const built = await base.exportDesktop(projectDir, platform, outputDir, desktopSignal)
        // The site has heard nothing while the check still runs.
        if (platform === 'macos') {
          setTimeout(() => {
            events.push(`site calls ${String(server.calls.length)}`)
            finish(CLEAN_CHECK)
          }, 20)
        }
        return built
      },
    }
    const released = await releaseGame({ projectDir: dir, web: true, visibility: 'public' }, deps, signal)
    expect(events).toEqual([`check ${join(dir, STATE_DIR, 'web')}`, 'desktop windows', 'desktop macos', 'site calls 0'])
    expect(released.webCheck).toEqual(CLEAN_CHECK)
    expect(server.games.get('game-1')?.versions).toBe(1)
  })

  it('releases nothing when the Web check finds that players could not play the build, and says what it found', async () => {
    const dir = await project()
    const server = site()
    const broken: GodotWebCheck = { ...BROKEN_CHECK, screenshot: { path: join(dir, STATE_DIR, 'web-check.jpg'), width: 1280, height: 720 } }
    const deps: ReleaseDependencies = { ...dependencies(server.fetch), checkWeb: () => Promise.resolve(broken) }
    const refusal = await releaseGame({ projectDir: dir, web: true, visibility: 'public' }, deps, signal).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(WebCheckRefusal)
    expect(refusal).toBeInstanceOf(ReleaseError)
    expect((refusal as WebCheckRefusal).check).toBe(broken)
    expect((refusal as Error).message).toBe([
      'Nothing was released: the Web check found problems that stop a release, so players could not play this build in a browser.',
      'Web check: a browser opened the build, Godot started the game after 1.6 s, it drew frames steadily from 2.4 s on, and the check watched it run for 20 s without input: longest freeze 8 s (1 of a second or more); 60 fps, slowest frame 40 ms; 900 draw calls per frame (median, up to 922); 120 shader programs.',
      'Errors and warnings the build printed:',
      '- ERROR: shader type fog not supported in OpenGL renderer',
      'Findings:',
      '- FogVolume shaders (`shader_type fog`) do not run on the Web, so that fog is missing there.',
      'Problems that stop a release: the build printed 1 error.',
      `Screenshot of the page as the check last saw it (1280x720): ${join(dir, STATE_DIR, 'web-check.jpg')}`,
      'Export notes:',
      '- Renders with the Compatibility renderer.',
      'Tell the user what the check found. Change the game only when they ask you to. They can also release it as it is, in one of two ways: ask which they want, then call wasd_release_game again. With web set to false, the version has the downloads for computers alone: players can install the game, but not start it in a browser. With check set to false, the version has this Web build too, and players who start it in a browser meet these problems.',
    ].join('\n'))
    // Nothing reached the site: no game, no version, and no link to one.
    expect(server.calls).toEqual([])
    expect(server.games.size).toBe(0)
    await expect(readFile(join(dir, STATE_DIR, LINK_FILE), 'utf8')).rejects.toThrow()
    // Asked to, the release goes out without the check.
    const unchecked: ReleaseDependencies = { ...deps, checkWeb: () => Promise.reject(new Error('the check must not run')) }
    const released = await releaseGame({ projectDir: dir, web: true, check: false, visibility: 'public' }, unchecked, signal)
    expect(released).toMatchObject({ version: 1, web: true })
    expect(released).not.toHaveProperty('webCheck')
    expect(released).not.toHaveProperty('webCheckError')
    // A release without the Web build has no build to check.
    const desktop = await releaseGame({ projectDir: dir, web: false }, unchecked, signal)
    expect(desktop).toMatchObject({ version: 2, web: false })
    expect(desktop).not.toHaveProperty('webCheck')
    expect(desktop).not.toHaveProperty('webCheckError')
  })

  it('names a new game after its project, and after the folder of a project without a name', async () => {
    const server = site()
    const parent = await scratch()
    const deps = dependencies(server.fetch)
    const named = await project('Neon \\"Drift\\"', join(parent, 'first'))
    expect(await releaseGame({ projectDir: named, visibility: 'public' }, deps, signal)).toMatchObject({ engine: 'godot', title: 'Neon "Drift"' })
    const blank = await project('  ', join(parent, 'second'))
    expect(await releaseGame({ projectDir: blank, visibility: 'public' }, deps, signal)).toMatchObject({ title: 'second' })
    const unnamed = join(parent, 'third')
    await mkdir(unnamed)
    await writeFile(join(unnamed, 'project.godot'), 'config_version=5\n')
    expect(await releaseGame({ projectDir: unnamed, visibility: 'public' }, deps, signal)).toMatchObject({ title: 'third' })
    // A site from before other engines knows no engine parameter, and takes a release that names none for one of Godot's.
    expect(server.calls.map(call => call.engine)).toEqual(server.calls.map(() => null))
  })

  it('releases with the reason when the Web check could not run', async () => {
    const dir = await project()
    const server = site()
    const deps: ReleaseDependencies = {
      ...dependencies(server.fetch),
      checkWeb: () => Promise.reject(new Error('The Web check runs in the WASD Engine Desktop app, which opens the build in a browser of its own; here none is available.')),
    }
    const released = await releaseGame({ projectDir: dir, web: true, visibility: 'public' }, deps, signal)
    expect(released).toMatchObject({ version: 1, webCheckError: 'The Web check runs in the WASD Engine Desktop app, which opens the build in a browser of its own; here none is available.' })
  })

  it('names where each download stands in the site\'s malware scan', async () => {
    const dir = await project()
    const scanning = siteWith({ scanStatus: 'pending' })
    const released = await releaseGame({ projectDir: dir, visibility: 'public' }, dependencies(scanning.fetch), signal)
    expect(released.downloads.map(download => [download.platform, download.status])).toEqual([['windows', 'pending'], ['macos', 'pending']])
    expect(released.warnings.some(warning => warning.includes('download'))).toBe(false)
    const flagged = await releaseGame({ projectDir: await project(), web: true, visibility: 'public' }, dependencies(siteWith({ scanStatus: 'flagged' }).fetch), signal)
    expect(flagged.downloads).toEqual([
      { platform: 'windows', url: `${gameUrl(1)}/download/windows?v=1`, bytes: 'windows build'.length, status: 'flagged' },
      { platform: 'macos', url: `${gameUrl(1)}/download/macos?v=1`, bytes: 'macos build'.length, status: 'flagged' },
    ])
  })

  it('keeps a release whose added download the site refused, and says which one, but stops when the site refuses the build that is the version', async () => {
    const dir = await project()
    const server = siteWith({ refuseDownloads: ['macos'] })
    const released = await releaseGame({ projectDir: dir, visibility: 'public' }, dependencies(server.fetch), signal)
    expect(released.version).toBe(1)
    expect(released.downloads.map(download => download.platform)).toEqual(['windows'])
    expect(released.warnings).toContain('The version is released, but its macOS download was not stored: WASD Engine could not store the macOS download: A download may be at most 1024 MB.')

    const refusing = siteWith({ refuseDownloads: ['windows'] })
    const other = await project()
    await expect(releaseGame({ projectDir: other, web: false, visibility: 'public' }, dependencies(refusing.fetch), signal)).rejects.toThrow('WASD Engine could not store the release: A download may be at most 1024 MB.')
    expect(refusing.games.get('game-1')?.versions).toBe(0)
    // With the Web build as the version, the Windows build is a download the version can do without.
    const web = await releaseGame({ projectDir: other }, dependencies(refusing.fetch), signal)
    expect(web).toMatchObject({ version: 1, web: true })
    expect(web.downloads.map(download => download.platform)).toEqual(['macos'])
    expect(web.warnings).toContain('The version is released, but its Windows download was not stored: WASD Engine could not store the Windows download: A download may be at most 1024 MB.')
  })

  it('refuses a private release before uploading to a site that keeps every game public', async () => {
    const dir = await project()
    const server = siteWith({ legacy: true })
    const deps = dependencies(server.fetch)
    await expect(releaseGame({ projectDir: dir, visibility: 'private' }, deps, signal)).rejects.toThrow(/does not keep games private yet/u)
    expect(server.calls.some(call => call.path.endsWith('/releases'))).toBe(false)
    // Such a site, from before desktop-only versions too, takes only a version with the Web build.
    await expect(releaseGame({ projectDir: dir, web: false }, deps, signal))
      .rejects.toThrow(/could not store the release: The build is not a ZIP archive/u)
    const released = await releaseGame({ projectDir: dir }, deps, signal)
    expect(released).toMatchObject({ version: 1, visibility: 'public', downloads: [] })
    expect(released.warnings).toContain('The version is released, but its Windows download was not stored: WASD Engine could not store the Windows download: Not found')
    expect(released.warnings).toContain('The version is released, but its macOS download was not stored: WASD Engine could not store the macOS download: Not found')
    const exported = deps.exports.length
    await expect(releaseGame({ projectDir: dir, visibility: 'private' }, deps, signal)).rejects.toThrow(/does not keep games private yet/u)
    expect(deps.exports).toHaveLength(exported)
    expect(server.games.get('game-1')?.versions).toBe(1)
  })

  it('cleans a description as the site does', () => {
    expect(siteDescription('  e\u0301t\u00e9 \r\n\r\n\r\nnext\tline\u202e  ')).toBe('\u00e9t\u00e9\n\nnext line')
    expect(siteDescription('\u{1F468}\u200d\u{1F469} \u{1F3F4}\u{E0067}\u{E0062}\u{E007F}')).toBe('\u{1F468}\u200d\u{1F469} \u{1F3F4}\u{E0067}\u{E0062}\u{E007F}')
    expect(siteDescription(' \n\u0000 ')).toBe('')
  })

  it('keeps unassigned code points and drops controls, format, surrogate, and private-use characters and noncharacters, as the site does', () => {
    // U+1FAE9 is an emoji of Unicode 16, which an older Unicode version, such as the site's, leaves unassigned, as
    // every version so far leaves U+0378.
    const kept = ['\u{1FAE9}', '\u0378', '\u200c', '\u200d', '\u{E0067}', '\u{E007F}', '\u{E01EF}']
    for (const char of kept) expect(siteDescription(`a${char}b`), char.codePointAt(0)?.toString(16)).toBe(`a${char}b`)
    const dropped = ['\u0007', '\u0085', '\u202e', '\u2066', '\u{E0001}', '\ufeff', '\uD800', '\ue000', '\u{F0000}', '\ufdd0', '\ufdef', '\ufffe', '\uffff', '\u{1FFFE}', '\u{10FFFF}']
    for (const char of dropped) expect(siteDescription(`a${char}b`), char.codePointAt(0)?.toString(16)).toBe('ab')
    expect(siteDescription('a\tb\nc')).toBe('a b\nc')
  })

  it('describes the game on its first release, keeps the description until a release gives a new one, and asks for one when the game has none', async () => {
    const dir = await project()
    const server = site()
    const deps = dependencies(server.fetch)
    const first = await releaseGame({ projectDir: dir, description: '  A tower defense game: hold the wall with WASD and Space.  ', visibility: 'public' }, deps, signal)
    expect(server.games.get('game-1')?.description).toBe('A tower defense game: hold the wall with WASD and Space.')
    expect(first.warnings).not.toContain(NO_DESCRIPTION_NOTE)
    const kept = await releaseGame({ projectDir: dir }, deps, signal)
    expect(kept.warnings).not.toContain(NO_DESCRIPTION_NOTE)
    await releaseGame({ projectDir: dir, description: 'A tower defense game: hold the wall with WASD and Space.' }, deps, signal)
    expect(server.calls.filter(call => call.method === 'PATCH')).toHaveLength(0)
    await releaseGame({ projectDir: dir, description: 'Hold the wall with a friend.' }, deps, signal)
    expect(server.games.get('game-1')?.description).toBe('Hold the wall with a friend.')
    expect(server.calls.filter(call => call.method === 'PATCH')).toHaveLength(1)

    // The site keeps a description cleaned, so a release that gives the same text again changes nothing there.
    const messy = 'Hold the wall  \r\nwith a friend.\t\n\n\n\nWASD moves; Space\u0007 swings. \u200d '
    await releaseGame({ projectDir: dir, description: messy }, deps, signal)
    expect(server.games.get('game-1')?.description).toBe('Hold the wall\nwith a friend.\n\nWASD moves; Space swings. \u200d')
    expect(server.calls.filter(call => call.method === 'PATCH')).toHaveLength(2)
    await releaseGame({ projectDir: dir, description: messy }, deps, signal)
    expect(server.calls.filter(call => call.method === 'PATCH')).toHaveLength(2)

    const other = await project('Other')
    const undescribed = await releaseGame({ projectDir: other, visibility: 'public' }, deps, signal)
    expect(undescribed.warnings).toContain(NO_DESCRIPTION_NOTE)
    // A site that keeps no description asks for none.
    const legacy = siteWith({ legacy: true })
    const old = await releaseGame({ projectDir: await project('Old'), web: true, visibility: 'public' }, dependencies(legacy.fetch), signal)
    expect(old.warnings).not.toContain(NO_DESCRIPTION_NOTE)
  })

  it('renames the game when a title is given, and creates a new game when the site no longer has the old one', async () => {
    const dir = await project()
    const server = site()
    const deps = dependencies(server.fetch)
    await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)
    const renamed = await releaseGame({ projectDir: dir, title: 'Defenders II' }, deps, signal)
    expect(renamed).toMatchObject({ title: 'Defenders II', version: 2 })
    server.games.clear()
    const fresh = await releaseGame({ projectDir: dir }, deps, signal)
    expect(fresh).toMatchObject({ title: 'Defenders of the Wall', version: 1 })
    expect(fresh.gameUrl).toContain('-2')
    expect((await link(dir)).accounts?.[ORIGIN]?.map(entry => entry.id)).toEqual(['game-2'])
  })

  it('keeps a private game private when the site no longer has it and the release makes a new one', async () => {
    const dir = await project()
    const server = site()
    const deps = dependencies(server.fetch)
    await releaseGame({ projectDir: dir, visibility: 'private' }, deps, signal)
    server.games.clear()
    expect(await releaseGame({ projectDir: dir }, deps, signal)).toMatchObject({ version: 1, visibility: 'private' })
    expect(server.games.get('game-2')?.visibility).toBe('private')
    expect(await releaseGame({ projectDir: dir, newGame: true }, deps, signal)).toMatchObject({ version: 1, visibility: 'private' })
    expect(await releaseGame({ projectDir: dir, newGame: true, visibility: 'public' }, deps, signal)).toMatchObject({ visibility: 'public' })
  })

  it('creates no game whose visibility nobody chose, also after another account\'s game, and asks for one before the export', async () => {
    expect(visibilityQuestion(false)).toBe('Nothing was released: this release would create a new game, since WASD Engine has no game that the signed-in account released from this project, and the call names no visibility for it. Ask the user where to share it, Explore page link or Private link, even if they asked you to leave visibility out: that keeps an existing game\'s visibility, and this game has none yet. Then call wasd_release_game again with visibility set to their choice.')
    expect(visibilityQuestion(true)).toBe('Nothing was released: new_game true creates a new game, and the call names no visibility for it. Ask the user where to share it, Explore page link or Private link, even if they asked you to leave visibility out: that keeps an existing game\'s visibility, and this game has none yet. Then call wasd_release_game again with new_game true and visibility set to their choice.')
    const dir = await project()
    const server = site('token-a', 'token-b', 'token-c')
    const asA = dependencies(server.fetch, { origin: ORIGIN, token: 'token-a', account: 'account-a' })
    await expect(releaseGame({ projectDir: dir }, asA, signal)).rejects.toThrow(new ReleaseError(visibilityQuestion(false)))
    await expect(releaseGame({ projectDir: dir, newGame: true }, asA, signal)).rejects.toThrow(new ReleaseError(visibilityQuestion(true)))
    expect(asA.exports).toEqual([])
    expect(server.calls).toEqual([])
    await expect(readFile(join(dir, STATE_DIR, LINK_FILE), 'utf8')).rejects.toThrow()
    expect(await releaseGame({ projectDir: dir, visibility: 'private' }, asA, signal)).toMatchObject({ version: 1, visibility: 'private' })

    // Another account signed in to a project that links account A's game, as one shared through Git does: a release that
    // names no visibility, as Release a new version asks for, makes no game of its own public.
    const asB = dependencies(server.fetch, { origin: ORIGIN, token: 'token-b', account: 'account-b' }, asA.folders)
    await expect(releaseGame({ projectDir: dir }, asB, signal)).rejects.toThrow(new ReleaseError(visibilityQuestion(false)))
    await expect(releaseGame({ projectDir: dir, newGame: true }, asB, signal)).rejects.toThrow(new ReleaseError(visibilityQuestion(true)))
    expect(asB.exports).toEqual([])
    expect(server.calls.filter(call => call.token === 'token-b')).toEqual([])
    expect(await releaseGame({ projectDir: dir, visibility: 'public' }, asB, signal)).toMatchObject({ version: 1, gameUrl: gameUrl(2), visibility: 'public' })
    expect(server.games.get('game-1')?.visibility).toBe('private')

    // Nor does an account the app does not know yet get the visibility of the latest release's game, B's public one.
    const asC = dependencies(server.fetch, { origin: ORIGIN, token: 'token-c' }, asA.folders)
    await expect(releaseGame({ projectDir: dir }, asC, signal)).rejects.toThrow(new ReleaseError(visibilityQuestion(false)))
    expect(asC.exports).toEqual([])
    expect(server.calls.filter(call => call.token === 'token-c' && call.method !== 'GET')).toEqual([])
    expect(server.games.size).toBe(2)
  })

  it('keeps one game per account on a site: each account adds to its own game and never reads the other\'s', async () => {
    const dir = await project()
    const server = site('token-a', 'token-b')
    const asA = dependencies(server.fetch, { origin: ORIGIN, token: 'token-a', account: 'account-a' })
    const asB = dependencies(server.fetch, { origin: ORIGIN, token: 'token-b', account: 'account-b' }, asA.folders)
    expect(await releaseGame({ projectDir: dir, visibility: 'public' }, asA, signal)).toMatchObject({ version: 1, gameUrl: gameUrl(1) })
    expect(await releaseGame({ projectDir: dir, visibility: 'public' }, asB, signal)).toMatchObject({ version: 1, gameUrl: gameUrl(2) })
    expect(await releaseGame({ projectDir: dir }, asA, signal)).toMatchObject({ version: 2, gameUrl: gameUrl(1) })
    expect(await releaseGame({ projectDir: dir }, asB, signal)).toMatchObject({ version: 2, gameUrl: gameUrl(2) })
    expect(server.games.size).toBe(2)
    expect(server.calls.filter(call => call.method === 'GET' && call.token === 'token-a').map(call => call.path)).toEqual(['/api/v1/games/game-1'])
    expect(server.calls.filter(call => call.method === 'GET' && call.token === 'token-b').map(call => call.path)).toEqual(['/api/v1/games/game-2'])
    expect(await projectRelease(dir, ORIGIN, asA.folders, 'account-a')).toEqual({ game: game(1, 2) })
    expect(await projectRelease(dir, ORIGIN, asA.folders, 'account-b')).toEqual({ game: game(2, 2) })
    // Versions before per-account links read the site's latest release.
    expect((await link(dir)).games[ORIGIN]?.id).toBe('game-2')
  })

  it('finds the account\'s game by asking the site when the app does not know the account', async () => {
    const dir = await project()
    const server = site('token-a', 'token-b')
    const asA = dependencies(server.fetch, { origin: ORIGIN, token: 'token-a' })
    const asB = dependencies(server.fetch, { origin: ORIGIN, token: 'token-b' }, asA.folders)
    await releaseGame({ projectDir: dir, visibility: 'public' }, asA, signal)
    expect(await releaseGame({ projectDir: dir, visibility: 'public' }, asB, signal)).toMatchObject({ version: 1, gameUrl: gameUrl(2) })
    expect(await releaseGame({ projectDir: dir }, asA, signal)).toMatchObject({ version: 2, gameUrl: gameUrl(1) })
    expect(server.games.size).toBe(2)
    expect((await link(dir)).accounts?.[ORIGIN]?.map(entry => entry.id)).toEqual(['game-1', 'game-2'])
  })

  it('continues a link file written before per-account links', async () => {
    const dir = await project()
    const server = site()
    const deps = dependencies(server.fetch)
    await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)
    await writeFile(join(dir, STATE_DIR, LINK_FILE), JSON.stringify({
      format: 1, games: { [ORIGIN]: { id: 'game-1', slug: 'defenders-of-the-wall-1', title: 'Defenders of the Wall', url: gameUrl(1), version: 1 } },
    }))
    expect(await projectRelease(dir, ORIGIN, deps.folders, 'account-1')).toEqual({ game: game(1, 1) })
    expect(await releaseGame({ projectDir: dir }, deps, signal)).toMatchObject({ version: 2, gameUrl: gameUrl(1) })
    expect(server.games.size).toBe(1)
    expect((await link(dir)).accounts?.[ORIGIN]).toEqual([expect.objectContaining({ account: 'account-1', id: 'game-1', version: 2 })])
  })

  it('releases nothing while the link file holds no link file, as a merge with conflicts leaves it, unless it makes a new game of a named visibility', async () => {
    const dir = await project()
    const server = site()
    const deps = dependencies(server.fetch)
    await releaseGame({ projectDir: dir, visibility: 'private' }, deps, signal)
    const file = join(dir, STATE_DIR, LINK_FILE)
    // Two branches that each released this game, merged.
    const ours = (await readFile(file, 'utf8')).split('\n')
    const theirs = ours.map(line => line.replace('"version": 1', '"version": 2'))
    const conflicted = ours.flatMap((line, index) => line === theirs[index] ? [line] : ['<<<<<<< HEAD', line, '=======', theirs[index] as string, '>>>>>>> other']).join('\n')
    await writeFile(file, conflicted)
    const exports = deps.exports.length
    const refusal = 'Nothing was released. .wasdengine/game.json, which links this project to its games on WASD Engine, can\'t be read: it is not JSON, as when a version-control merge left conflict markers in it.'
    await expect(releaseGame({ projectDir: dir }, deps, signal)).rejects.toThrow(refusal)
    await expect(releaseGame({ projectDir: dir, newGame: true }, deps, signal)).rejects.toThrow(refusal)
    await expect(releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)).rejects.toThrow(refusal)
    await expect(projectRelease(dir, ORIGIN, deps.folders, 'account-1')).rejects.toThrow(DamagedLinkFile)
    await expect(linkedGame(dir, ORIGIN, 'account-1')).rejects.toThrow(DamagedLinkFile)
    await writeFile(file, '{"format":2,"games":{}}')
    await expect(releaseGame({ projectDir: dir }, deps, signal)).rejects.toThrow('can\'t be read: its JSON is not a link file this version of WASD Engine reads.')
    expect(await readFile(file, 'utf8')).toBe('{"format":2,"games":{}}')
    expect(server.calls.filter(call => call.method === 'POST' && call.path === '/api/v1/games')).toHaveLength(1)
    expect(deps.exports).toHaveLength(exports)

    // A new game needs none of the file's links; the damaged file stays beside the new link.
    await writeFile(file, conflicted)
    expect(await releaseGame({ projectDir: dir, newGame: true, visibility: 'private' }, deps, signal)).toMatchObject({ version: 1, gameUrl: gameUrl(2), visibility: 'private' })
    expect((await link(dir)).accounts?.[ORIGIN]).toEqual([expect.objectContaining({ id: 'game-2', version: 1, visibility: 'private' })])
    const kept = (await readdir(join(dir, STATE_DIR))).filter(name => name.startsWith(`${LINK_FILE}.damaged-`))
    expect(kept).toHaveLength(1)
    expect(await readFile(join(dir, STATE_DIR, kept[0] as string), 'utf8')).toBe(conflicted)
  })

  it('asks before a copied folder adds to the game of the folder it was copied from, and new_game answers', async () => {
    const dir = await project()
    const server = site()
    const deps = dependencies(server.fetch)
    await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)
    const parent = await scratch()
    const copy = join(parent, 'copy')
    await cp(dir, copy, { recursive: true })
    const original = await realpath(dir)

    await expect(releaseGame({ projectDir: copy }, deps, signal)).rejects.toThrow(new ReleaseError(copyQuestion(original, { title: 'Defenders of the Wall', url: gameUrl(1) })))
    expect(deps.exports).toEqual([join(dir, STATE_DIR, 'web'), join(dir, STATE_DIR, 'desktop', 'windows'), join(dir, STATE_DIR, 'desktop', 'macos')])
    expect(await projectRelease(copy, ORIGIN, deps.folders, 'account-1')).toEqual({ game: game(1, 1), sharedWith: original })
    expect(await projectRelease(dir, ORIGIN, deps.folders, 'account-1')).toEqual({ game: game(1, 1) })

    expect(await releaseGame({ projectDir: copy, newGame: false }, deps, signal)).toMatchObject({ version: 2, gameUrl: gameUrl(1) })
    // Having released the game, the copy is one of its folders and asks no more.
    expect(await releaseGame({ projectDir: copy }, deps, signal)).toMatchObject({ version: 3, gameUrl: gameUrl(1) })
    expect(await projectRelease(copy, ORIGIN, deps.folders, 'account-1')).toEqual({ game: game(1, 3) })

    const second = join(parent, 'second copy')
    await cp(dir, second, { recursive: true })
    expect(await releaseGame({ projectDir: second, newGame: true }, deps, signal)).toMatchObject({ version: 1, gameUrl: gameUrl(2) })
    expect(await releaseGame({ projectDir: second }, deps, signal)).toMatchObject({ version: 2, gameUrl: gameUrl(2) })
    expect(await projectRelease(second, ORIGIN, deps.folders, 'account-1')).toEqual({ game: game(2, 2) })
    expect(await releaseGame({ projectDir: dir }, deps, signal)).toMatchObject({ version: 4, gameUrl: gameUrl(1) })
    expect(server.games.size).toBe(2)
  })

  it('continues without asking from a renamed folder, and from a copy whose original is gone or links elsewhere', async () => {
    const parent = await scratch()
    const server = site()
    const deps = dependencies(server.fetch)
    const dir = await project('Defenders of the Wall', join(parent, 'game'))
    await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)
    const renamed = join(parent, 'renamed')
    await rename(dir, renamed)
    expect(await releaseGame({ projectDir: renamed }, deps, signal)).toMatchObject({ version: 2, gameUrl: gameUrl(1) })

    const copy = join(parent, 'copy')
    await cp(renamed, copy, { recursive: true })
    await rm(renamed, { recursive: true })
    expect(await releaseGame({ projectDir: copy }, deps, signal)).toMatchObject({ version: 3, gameUrl: gameUrl(1) })

    const another = join(parent, 'another')
    await cp(copy, another, { recursive: true })
    // The original now releases another game, so the copy is the only folder of the first one.
    await releaseGame({ projectDir: copy, newGame: true }, deps, signal)
    expect(await releaseGame({ projectDir: another }, deps, signal)).toMatchObject({ version: 4, gameUrl: gameUrl(1) })
  })

  it('remembers a new game before the upload, so releases after a refused or cut-off upload add versions to it', async () => {
    const dir = await project()
    const server = site()
    let upload: 'refuse' | 'cut off' | 'store' = 'refuse'
    const cut = new AbortController()
    const deps = dependencies(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (!url.pathname.endsWith('/releases') || upload === 'store') return server.fetch(input, init)
      if (upload === 'refuse') {
        return new Response(JSON.stringify({ error: { message: 'A release may be at most 512 MB zipped.' } }), { status: 413, headers: { 'content-type': 'application/json' } })
      }
      // The site stores the build, but the call ends before the site's answer arrives.
      await server.fetch(input, init)
      cut.abort()
      throw cut.signal.reason
    })
    const game = { id: 'game-1', slug: 'defenders-of-the-wall-1', title: 'Defenders of the Wall', url: `${ORIGIN}/games/defenders-of-the-wall-1` }

    await expect(releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)).rejects.toThrow('WASD Engine could not store the release: A release may be at most 512 MB zipped.')
    expect(await linkedGame(dir, ORIGIN, 'account-1')).toEqual({ ...game, account: 'account-1', version: 0, visibility: 'public' })
    // A game without a released version is not one the Export / Share button names.
    expect(await projectRelease(dir, ORIGIN, deps.folders, 'account-1')).toEqual({})

    upload = 'cut off'
    await expect(releaseGame({ projectDir: dir }, deps, cut.signal)).rejects.toThrow()
    expect(server.games.get('game-1')?.versions).toBe(1)
    expect(await linkedGame(dir, ORIGIN, 'account-1')).toEqual({ ...game, account: 'account-1', version: 0, visibility: 'public' })

    upload = 'store'
    expect(await releaseGame({ projectDir: dir }, deps, signal)).toMatchObject({ version: 2, gameUrl: game.url })
    expect(await linkedGame(dir, ORIGIN, 'account-1')).toEqual({ ...game, account: 'account-1', version: 2, visibility: 'public' })
    expect(server.games.size).toBe(1)
    expect(server.calls.filter(call => call.method === 'POST' && call.path === '/api/v1/games')).toHaveLength(1)
  })

  it('refuses while signed out, and explains an expired sign-in', async () => {
    const dir = await project()
    await expect(releaseGame({ projectDir: dir }, dependencies(site().fetch, null), signal)).rejects.toThrow(/signed out/u)
    const expired = releaseGame({ projectDir: dir, visibility: 'public' }, dependencies(site('another-token').fetch), signal)
    await expect(expired).rejects.toBeInstanceOf(ReleaseError)
    await expect(expired).rejects.toThrow(/sign-in has expired/u)
  })

  it('checks notes, title, and preview files before exporting, and keeps a release whose picture the site refused', async () => {
    const dir = await project()
    const server = site()
    const deps = dependencies(server.fetch)
    await expect(releaseGame({ projectDir: dir, notes: 'x'.repeat(1001) }, deps, signal)).rejects.toThrow(/notes must be at most 1000/u)
    await expect(releaseGame({ projectDir: dir, title: ' ' }, deps, signal)).rejects.toThrow(/title must be 1 to 80/u)
    await expect(releaseGame({ projectDir: dir, description: ' ' }, deps, signal)).rejects.toThrow(/description must be 1 to 2000/u)
    await expect(releaseGame({ projectDir: dir, description: 'x'.repeat(2001) }, deps, signal)).rejects.toThrow(/description must be 1 to 2000/u)
    await expect(releaseGame({ projectDir: dir, previewImage: join(dir, 'cover.gif') }, deps, signal)).rejects.toThrow(/preview_image must be a PNG, JPEG, or WebP/u)
    await expect(releaseGame({ projectDir: dir, previewGif: join(dir, 'clip.mp4') }, deps, signal)).rejects.toThrow(/preview_gif must be a GIF/u)
    await expect(releaseGame({ projectDir: dir, previewGif: join(dir, 'missing.gif') }, deps, signal)).rejects.toThrow(/preview_gif .*missing\.gif is not a file/u)
    await mkdir(join(dir, 'shot.png'))
    await expect(releaseGame({ projectDir: dir, previewImage: join(dir, 'shot.png') }, deps, signal)).rejects.toThrow(/preview_image .*shot\.png is not a file/u)
    expect(deps.exports).toEqual([])
    await writeFile(join(dir, 'cover.jpg'), 'jpeg')
    const released = await releaseGame({ projectDir: dir, previewImage: join(dir, 'cover.jpg'), visibility: 'public' }, deps, signal)
    expect(released.version).toBe(1)
    expect(server.games.get('game-1')?.cover).toBeUndefined()
    expect(released.warnings.at(-1)).toMatch(/released, but its preview image was not stored: .*PNG, JPEG, or WebP/u)
  })

  it('uploads the recorded preview, the animation after the GIF, and again only once it changed or the site lost it', async () => {
    const dir = await project()
    const previews = join(dir, STATE_DIR, PREVIEW_DIR)
    await mkdir(previews, { recursive: true })
    await writeFile(join(previews, 'preview.gif'), 'GIF89a-one')
    await writeFile(join(previews, 'preview.webp'), 'RIFF-one')
    await writeFile(join(previews, 'preview.png'), 'PNG-one')
    const server = site()
    const deps = dependencies(server.fetch)
    const uploads = () => previewUploads(server.calls).map(call => call.path.split('/').at(-1))
    const first = await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)
    expect(uploads()).toEqual(['cover', 'gif', 'webp'])
    expect(server.games.get('game-1')).toMatchObject({ cover: expect.any(String) as string, gif: expect.any(String) as string, webp: expect.any(String) as string })
    const link = JSON.parse(await readFile(join(dir, STATE_DIR, LINK_FILE), 'utf8')) as { accounts: Record<string, { image?: string; gif?: string; webp?: string }[]> }
    const digest = expect.stringMatching(/^[0-9a-f]{64}$/u) as string
    expect(link.accounts[ORIGIN]?.[0]).toMatchObject({ image: digest, gif: digest, webp: digest })

    const second = await releaseGame({ projectDir: dir }, deps, signal)
    expect(uploads()).toEqual(['cover', 'gif', 'webp'])
    expect(second.gameUrl).toBe(first.gameUrl)
    await writeFile(join(previews, 'preview.gif'), 'GIF89a-two')
    await writeFile(join(previews, 'preview.webp'), 'RIFF-two')
    await releaseGame({ projectDir: dir }, deps, signal)
    expect(uploads()).toEqual(['cover', 'gif', 'webp', 'gif', 'webp'])
    delete server.games.get('game-1')!.cover
    delete server.games.get('game-1')!.webp
    await releaseGame({ projectDir: dir }, deps, signal)
    expect(uploads()).toEqual(['cover', 'gif', 'webp', 'gif', 'webp', 'cover', 'webp'])
  })

  it('plays a GIF the release names on the site in place of the saved animation, and holds the animation back when the GIF fails', async () => {
    const dir = await project()
    const previews = join(dir, STATE_DIR, PREVIEW_DIR)
    await mkdir(previews, { recursive: true })
    await writeFile(join(previews, 'preview.gif'), 'GIF89a-recorded')
    await writeFile(join(previews, 'preview.webp'), 'RIFF-recorded')
    await writeFile(join(dir, 'clip.gif'), 'GIF89a-clip')
    const server = site()
    await releaseGame({ projectDir: dir, previewGif: join(dir, 'clip.gif'), visibility: 'public' }, dependencies(server.fetch), signal)
    expect(previewUploads(server.calls).map(call => call.path.split('/').at(-1))).toEqual(['gif'])
    expect(server.games.get('game-1')?.webp).toBeUndefined()

    const refusing = siteWith({ refuseGif: true })
    const refused = await releaseGame({ projectDir: await project('Other'), visibility: 'public' }, dependencies(refusing.fetch), signal)
    expect(previewUploads(refusing.calls)).toEqual([])
    const other = await project('Third')
    await mkdir(join(other, STATE_DIR, PREVIEW_DIR), { recursive: true })
    await writeFile(join(other, STATE_DIR, PREVIEW_DIR, 'preview.gif'), 'GIF89a-third')
    await writeFile(join(other, STATE_DIR, PREVIEW_DIR, 'preview.webp'), 'RIFF-third')
    const third = await releaseGame({ projectDir: other, visibility: 'public' }, dependencies(refusing.fetch), signal)
    expect(previewUploads(refusing.calls).map(call => call.path.split('/').at(-1))).toEqual(['gif'])
    expect(third.warnings.filter(warning => warning.startsWith('The version is released, but its preview'))).toEqual([
      expect.stringMatching(/^The version is released, but its preview GIF was not stored: .*at most 10 MB/u),
    ])
    expect(refused.warnings.some(warning => warning.includes('animation'))).toBe(false)
  })

  it('uploads the files a release names instead of the recorded preview, and all of them to a new game', async () => {
    const dir = await project()
    const previews = join(dir, STATE_DIR, PREVIEW_DIR)
    await mkdir(previews, { recursive: true })
    await writeFile(join(previews, 'preview.gif'), 'GIF89a-recorded')
    await writeFile(join(dir, 'art.png'), 'PNG-art')
    await writeFile(join(dir, 'clip.gif'), 'GIF89a-clip')
    const server = site()
    const deps = dependencies(server.fetch)
    await releaseGame({ projectDir: dir, previewImage: join(dir, 'art.png'), previewGif: join(dir, 'clip.gif'), visibility: 'public' }, deps, signal)
    await releaseGame({ projectDir: dir, previewGif: join(dir, 'clip.gif') }, deps, signal)
    expect(previewUploads(server.calls).map(call => call.path.split('/').at(-1))).toEqual(['cover', 'gif'])
    server.games.clear()
    await releaseGame({ projectDir: dir, previewGif: join(dir, 'clip.gif') }, deps, signal)
    expect(previewUploads(server.calls).map(call => call.path)).toEqual([
      '/api/v1/games/game-1/cover', '/api/v1/games/game-1/gif', '/api/v1/games/game-2/gif',
    ])
  })

  it('records a preview for a game without one when the project has none, and says so', async () => {
    const dir = await project()
    const server = site()
    const recorded: string[] = []
    const deps: ReleaseDependencies = {
      ...dependencies(server.fetch),
      async recordPreview(projectDir) {
        recorded.push(projectDir)
        const folder = join(projectDir, STATE_DIR, PREVIEW_DIR)
        await mkdir(folder, { recursive: true })
        await writeFile(join(folder, 'preview.gif'), 'GIF89a-auto')
        await writeFile(join(folder, 'preview.webp'), 'RIFF-auto')
        await writeFile(join(folder, 'preview.jpg'), 'JPEG-auto')
        return { gif: join(folder, 'preview.gif'), webp: join(folder, 'preview.webp'), image: join(folder, 'preview.jpg') }
      },
    }
    const first = await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)
    expect(recorded).toEqual([dir])
    expect(server.games.get('game-1')).toMatchObject({ gif: expect.any(String) as string, webp: expect.any(String) as string })
    expect(first.warnings).toContain('The project had no preview, so the release recorded the game\'s first seconds without input. For a preview that shows gameplay, record one with wasd_record_preview before the next release.')
    await rm(join(dir, STATE_DIR, PREVIEW_DIR), { recursive: true })
    await releaseGame({ projectDir: dir }, deps, signal)
    expect(recorded).toEqual([dir])

    const other = await project('Other')
    const failing = await releaseGame({ projectDir: other, visibility: 'public' }, { ...deps, recordPreview: () => Promise.reject(new Error('The game did not keep running (crashed).')) }, signal)
    expect([...server.games.values()].find(game => game.title === 'Other')?.gif).toBeUndefined()
    expect(failing.warnings).toContain('The game has no preview GIF: recording one failed: The game did not keep running (crashed).')
  })
})

describe('releaseGame of an Unreal Engine game', () => {
  const unavailable = (platform: string) => new HarnessError(`This computer lacks what packages games for ${platform}.`, 'GAME_EXPORT_UNAVAILABLE')

  /** What {@link dependencies} gives, for a project of Unreal Engine's whose builds for the `lacks` platforms this computer cannot make. */
  function unreal(fetchSite: typeof fetch, lacks: readonly (GodotDesktopPlatform | 'web')[] = []) {
    const base = dependencies(fetchSite)
    const deps: ReleaseDependencies = {
      ...base,
      project: projectDir => Promise.resolve({ engine: 'unreal', dir: projectDir, name: 'Walker' }),
      exportDesktop: async (projectDir, platform, outputDir, exportSignal) => {
        if (lacks.includes(platform)) throw unavailable(platform === 'windows' ? 'Windows' : 'macOS')
        return await base.exportDesktop(projectDir, platform, outputDir, exportSignal)
      },
      exportWeb: async (projectDir, outputDir, exportSignal) => {
        if (lacks.includes('web')) throw unavailable('browsers')
        return await base.exportWeb(projectDir, outputDir, exportSignal)
      },
      checkWeb: () => Promise.reject(new Error('the check must not run')),
    }
    return { deps, exports: base.exports }
  }

  it('releases all three builds under the project\'s name, tells the site the engine, and says that nobody has opened the Web build yet', async () => {
    const dir = await scratch()
    const server = site()
    const released = await releaseGame({ projectDir: dir, visibility: 'public' }, unreal(server.fetch).deps, signal)
    expect(released).toMatchObject({ engine: 'unreal', title: 'Walker', version: 1, web: true, webCheckError: UNWATCHED_WEB_BUILD })
    expect(released.downloads.map(download => download.platform)).toEqual(['windows', 'macos'])
    expect(server.calls.filter(call => call.path.endsWith('/releases')).map(call => [call.engine, call.platform])).toEqual([['unreal', null]])
    // Asked not to check, the release has nothing to say of a check.
    expect(await releaseGame({ projectDir: dir, check: false }, unreal(server.fetch).deps, signal)).not.toHaveProperty('webCheckError')
  })

  it('leaves out the builds that this computer cannot make, releases the desktop build left as the version, and says why', async () => {
    const server = site()
    const released = await releaseGame({ projectDir: await scratch(), visibility: 'public' }, unreal(server.fetch, ['windows', 'web']).deps, signal)
    expect(released).toMatchObject({ version: 1, web: false, downloads: [{ platform: 'macos' }] })
    expect(released.warnings.slice(0, 2)).toEqual([
      'There is no Windows build. This computer lacks what packages games for Windows.',
      'There is no Web build. This computer lacks what packages games for browsers.',
    ])
    expect(released).not.toHaveProperty('webCheckError')
    expect(server.calls.filter(call => call.path.includes('/releases')).map(call => [call.method, call.engine, call.platform])).toEqual([['POST', 'unreal', 'macos']])
  })

  it('releases nothing when this computer can make no desktop build, with the reason of each', async () => {
    const server = site()
    const refused = releaseGame({ projectDir: await scratch(), visibility: 'public' }, unreal(server.fetch, ['windows', 'macos']).deps, signal)
    await expect(refused).rejects.toMatchObject({
      code: 'GAME_EXPORT_UNAVAILABLE',
      message: 'There is no Windows build. This computer lacks what packages games for Windows.\nThere is no macOS build. This computer lacks what packages games for macOS.',
    })
    expect(server.calls).toEqual([])
  })

  it('releases nothing when it is told to include a Web build that this computer cannot make, and says how to go on without', async () => {
    const server = site()
    const { deps, exports } = unreal(server.fetch, ['web'])
    const dir = await scratch()
    const refused = releaseGame({ projectDir: dir, web: true, visibility: 'public' }, deps, signal)
    await expect(refused).rejects.toBeInstanceOf(ReleaseError)
    await expect(refused).rejects.toThrow('Nothing was released, since this computer cannot build the game for browsers. This computer lacks what packages games for browsers. Tell the user, and if they agree, release the game with web set to false, as downloads for computers alone.')
    // It stops before the desktop builds, which take minutes.
    expect(exports).toEqual([])
    expect(server.calls).toEqual([])
    expect(await releaseGame({ projectDir: dir, web: false, visibility: 'public' }, deps, signal)).toMatchObject({ version: 1, web: false })
  })

  /** What {@link unreal} gives, with a build that fails although this computer can make it. */
  function failing(fetchSite: typeof fetch, failed: 'web' | GodotDesktopPlatform, failure: () => Promise<never>): ReleaseDependencies {
    const { deps } = unreal(fetchSite)
    return {
      ...deps,
      exportDesktop: (projectDir, platform, ...rest) => platform === failed ? failure() : deps.exportDesktop(projectDir, platform, ...rest),
      ...failed === 'web' ? { exportWeb: failure } : {},
    }
  }

  it.each<[string, 'web' | GodotDesktopPlatform, string, Partial<ReleaseRequest>, Partial<WasdRelease>]>([
    ['Web', 'web', 'web set to false: players can install that version, but not start it in a browser', { web: false }, { web: false }],
    ['Windows', 'windows', 'platforms set to ["macos"]: that version has no download for Windows', { platforms: ['macos'] }, { web: true }],
    ['macOS', 'macos', 'platforms set to ["windows"]: that version has no download for macOS', { platforms: ['windows'] }, { web: true }],
  ])('releases nothing when the %s build fails that this computer can make, and says how to release the game without it', async (name, failed, way, without, version) => {
    const dir = await scratch()
    const server = site()
    const deps = failing(server.fetch, failed, () => Promise.reject(new HarnessError('A download that the build needs broke off.\nIt had 12 MB left.', 'UNREAL_UNAVAILABLE')))
    await expect(releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)).rejects.toMatchObject({
      message: [
        `Nothing was released: the ${name} build failed.`,
        'A download that the build needs broke off.',
        'It had 12 MB left.',
        `Tell the user. If they agree to a version without it, call wasd_release_game again with ${way}.`,
      ].join('\n'),
      code: 'UNREAL_UNAVAILABLE',
    })
    expect(server.calls).toEqual([])
    // The offered release goes out, although that build would still fail.
    expect(await releaseGame({ projectDir: dir, visibility: 'public', ...without }, deps, signal)).toMatchObject({ version: 1, ...version })
  })

  it('offers no release without the only desktop build that a release could have', async () => {
    const deps = failing(site().fetch, 'macos', () => Promise.reject(new Error('The disk is full.')))
    await expect(releaseGame({ projectDir: await scratch(), platforms: ['macos'], visibility: 'public' }, deps, signal))
      .rejects.toThrow(new ReleaseError('Nothing was released: the macOS build failed.\nThe disk is full.'))
  })

  it.each(['web', 'macos'] as const)('ends as cancelled when the call is cancelled during the %s build', async (stopped) => {
    const cancel = new AbortController()
    const reason = new Error('The call was cancelled.')
    const deps = failing(site().fetch, stopped, () => {
      cancel.abort(reason)
      return Promise.reject(reason)
    })
    await expect(releaseGame({ projectDir: await scratch(), visibility: 'public' }, deps, cancel.signal)).rejects.toBe(reason)
  })
})

describe('releaseGame credits', () => {
  it('uploads what the game was made with after the build, and lists it by name', async () => {
    const dir = await project()
    const fake = site()
    const credits = {
      models: [{ builtin: true as const }, { name: 'Claude Opus 5.5' }],
      tools: ['godot' as const, 'blender' as const],
      addons: [{ id: 'mpfb', title: 'MPFB (MakeHuman)', host: 'blender' as const }],
    }
    const credited: GameProject[] = []
    const deps: ReleaseDependencies = {
      ...dependencies(fake.fetch),
      credits: (made) => {
        credited.push(made)
        return Promise.resolve(credits)
      },
    }
    const released = await releaseGame({ projectDir: dir, visibility: 'public' }, deps, new AbortController().signal)
    expect(credited).toEqual([{ engine: 'godot', dir, name: 'Defenders of the Wall' }])
    expect(released.credits).toEqual(['WASD Engine\'s built-in AI', 'Claude Opus 5.5', 'Godot', 'Blender with MPFB (MakeHuman)'])
    expect([...fake.games.values()][0]?.credits).toEqual(credits)
    const paths = fake.calls.map(call => `${call.method} ${call.path}`)
    expect(paths.indexOf('PUT /api/v1/games/game-1/credits')).toBeGreaterThan(paths.indexOf('POST /api/v1/games/game-1/releases'))
  })

  it('keeps the release when the credits cannot be collected or stored, and says so', async () => {
    const dir = await project()
    const fake = site()
    const refused = await releaseGame({ projectDir: dir, visibility: 'public' }, {
      ...dependencies(fake.fetch),
      credits: () => Promise.resolve({ models: [{ name: 'Refused' }], tools: [], addons: [] }),
    }, new AbortController().signal)
    expect(refused.version).toBe(1)
    expect(refused.credits).toBeUndefined()
    expect(refused.warnings).toContain('The version is released, but what the game was made with was not stored: WASD Engine could not store what the game was made with: A model name is too long.')
    const failed = await releaseGame({ projectDir: dir }, {
      ...dependencies(fake.fetch),
      credits: () => Promise.reject(new Error('credits.json is locked')),
    }, new AbortController().signal)
    expect(failed.version).toBe(2)
    expect(failed.warnings).toContain('The version is released, but what the game was made with was not stored: credits.json is locked')
    const without = await releaseGame({ projectDir: dir }, dependencies(fake.fetch), new AbortController().signal)
    expect(without.credits).toBeUndefined()
    expect(fake.calls.filter(call => call.path.endsWith('/credits'))).toHaveLength(1)
  })
})

/** What becomes of an upload whose answer never reaches the app, after the whole file was sent. */
interface Loss {
  /** How it ends for the app: the connection breaks, or a load balancer answers in the site's place. */
  readonly end: 'break' | 'gateway'
  /** Which of the app's looks for the file, counted from 1, is the first to find it stored; absent, none does. */
  readonly storedBy?: number
}

/** How a version that another computer released differs from the release under test. */
interface OtherRelease {
  /** Whether the release under test has a Web build; the other one has none unless `version` says so. */
  readonly web?: boolean
  /** What the site lists differently of the other version, which has the same engine and notes. */
  readonly version?: Partial<SiteGame['releases'][number]>
  /** What the site lists differently of its desktop build, which has the same platform and size. */
  readonly download?: Partial<SiteDownload>
}

/**
 * A connection to a site that loses the answers of some file uploads.
 * @param fetchSite - the site.
 * @param losses - what becomes of each time an upload is sent, in order, by its method and path; the rest are answered.
 * @returns the connection, and the method and path of each file upload the app sent on it, in order.
 */
function losing(
  fetchSite: typeof fetch, losses: Readonly<Record<string, readonly Loss[]>>,
): { readonly fetch: typeof fetch; readonly sent: string[] } {
  const sent: string[] = []
  let storing: { readonly store: () => Promise<Response>; looks: number } | undefined
  const connection: typeof fetch = async (input, init) => {
    if (init?.method === 'GET' && storing !== undefined && --storing.looks === 0) {
      await storing.store()
      storing = undefined
    }
    if (!(init?.body instanceof ReadableStream)) return await fetchSite(input, init)
    const upload = `${init.method ?? ''} ${new URL(input instanceof Request ? input.url : input).pathname}`
    const loss = losses[upload]?.[sent.filter(earlier => earlier === upload).length]
    sent.push(upload)
    if (loss === undefined) return await fetchSite(input, init)
    const body = await new Response(init.body).arrayBuffer()
    storing = loss.storedBy === undefined
      ? undefined
      : { store: () => fetchSite(input, { ...init, body }), looks: loss.storedBy }
    if (loss.end === 'gateway') return new Response('<html><h1>502 Bad Gateway</h1></html>', { status: 502 })
    const cause = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' })
    throw new TypeError('fetch failed', { cause })
  }
  return { fetch: connection, sent }
}

describe('a release whose upload loses its answer', () => {
  const RELEASE = 'POST /api/v1/games/game-1/releases'
  const download = (platform: string, version = 1) =>
    `PUT /api/v1/games/game-1/releases/${version}/downloads/${platform}`
  const MAYBE_STORED = 'The whole file was sent before the connection broke, so WASD Engine may have stored it.'

  beforeEach(() => { vi.mocked(pause).mockResolvedValue(undefined) })
  afterEach(() => { vi.mocked(pause).mockReset() })

  it('goes on with the other builds, the preview, and the credits once the site shows the version, and releases it once', async () => {
    for (const web of [false, true]) {
      for (const end of ['break', 'gateway'] as const) {
        const dir = await project()
        await mkdir(join(dir, STATE_DIR, PREVIEW_DIR), { recursive: true })
        await writeFile(join(dir, STATE_DIR, PREVIEW_DIR, 'preview.gif'), 'GIF89a')
        const server = site()
        const connection = losing(server.fetch, { [RELEASE]: [{ end, storedBy: 3 }] })
        const deps: ReleaseDependencies = {
          ...dependencies(connection.fetch),
          credits: () => Promise.resolve({ models: [{ builtin: true }], tools: ['godot'], addons: [] }),
        }
        // The site cleans notes, so it lists them differently from how the release gave them.
        const notes = 'Hold the wall.\r\n\r\n\r\nAnd\tthe gate.'
        const released = await releaseGame({ projectDir: dir, web, notes, visibility: 'public' }, deps, signal)
        expect(released).toMatchObject({ version: 1, web, url: `${gameUrl(1)}?v=1`, totalBytes: web ? 12 : 0 })
        expect(released.warnings.filter(warning => warning.includes('not stored'))).toEqual([])
        expect(released.playUrl).toBe(web ? `${ORIGIN}/game-files/game-1/1/index.html` : undefined)
        const page = `${gameUrl(1)}/download`
        expect(released.downloads).toEqual([
          { platform: 'windows', url: `${page}/windows?v=1`, bytes: 'windows build'.length, status: 'clean' },
          { platform: 'macos', url: `${page}/macos?v=1`, bytes: 'macos build'.length, status: 'clean' },
        ])
        expect(released.credits).toEqual(['WASD Engine\'s built-in AI', 'Godot'])
        expect(connection.sent).toEqual([
          RELEASE, ...web ? [download('windows')] : [], download('macos'), 'PUT /api/v1/games/game-1/gif',
        ])
        expect(server.games.get('game-1'))
          .toMatchObject({ versions: 1, gif: expect.any(String) as string, credits: { tools: ['godot'] } })
        expect((await link(dir)).accounts?.[ORIGIN]).toEqual([expect.objectContaining({ id: 'game-1', version: 1 })])
      }
    }
  })

  it('names the new link of a game that the version made private', async () => {
    const dir = await project()
    const server = site()
    const connection = losing(server.fetch, { [RELEASE]: [{ end: 'break' }, { end: 'break', storedBy: 1 }] })
    const deps = dependencies(connection.fetch)
    await expect(releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal))
      .rejects.toThrow('had still not stored it')
    const released = await releaseGame({ projectDir: dir, visibility: 'private' }, deps, signal)
    const moved = `${gameUrl(1)}-k3v9q2x7m4p8`
    expect(released).toMatchObject({ version: 1, visibility: 'private', gameUrl: moved })
    expect(released.warnings).toContain(newLinkNote(moved))
  })

  it('keeps a download that the site stored, and sends it once', async () => {
    const dir = await project()
    const connection = losing(site().fetch, { [download('macos')]: [{ end: 'break', storedBy: 2 }] })
    const deps = dependencies(connection.fetch)
    const released = await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)
    expect(released.downloads.map(build => [build.platform, build.bytes]))
      .toEqual([['windows', 'windows build'.length], ['macos', 'macos build'.length]])
    expect(released.warnings).toEqual(['Renders with the Compatibility renderer.', NO_DESCRIPTION_NOTE])
    expect(connection.sent).toEqual([RELEASE, download('windows'), download('macos')])
  })

  it('waits with the downloads that follow a broken connection until the site takes the next upload, and stores them all', async () => {
    const dir = await project()
    const server = site()
    let refusals = 2
    const sent: string[] = []
    const connection: typeof fetch = async (input, init) => {
      if (init?.body instanceof ReadableStream) {
        const { pathname } = new URL(input instanceof Request ? input.url : input)
        sent.push(pathname.slice(pathname.lastIndexOf('/') + 1))
        // The connection breaks before the first byte of the Windows build; the site notices only a minute later.
        if (sent.length === 2) throw new TypeError('fetch failed', { cause: new Error('read ECONNRESET') })
        if (sent.length > 2 && refusals-- > 0) {
          const message = 'Another upload from this account is still running. Wait for it to finish, then try again.'
          return Response.json({ type: 'error', error: { type: 'rate_limit_error', message } }, { status: 429, headers: { 'retry-after': '30' } })
        }
      }
      return await server.fetch(input, init)
    }
    const released = await releaseGame({ projectDir: dir, visibility: 'public' }, dependencies(connection), signal)
    expect(released.downloads.map(build => build.platform)).toEqual(['windows', 'macos'])
    expect(released.warnings.filter(warning => warning.includes('not stored'))).toEqual([])
    expect(sent).toEqual(['releases', 'windows', 'windows', 'windows', 'windows', 'macos'])
    expect(vi.mocked(pause).mock.calls.map(([ms]) => ms)).toEqual([2_000, 30_000, 30_000])
  })

  it('says of a download that the site never stored that it is missing, and keeps the release', async () => {
    const dir = await project()
    const server = site()
    // The version before has a macOS build of the same size.
    await releaseGame({ projectDir: dir, visibility: 'public' }, dependencies(server.fetch), signal)
    const connection = losing(server.fetch, { [download('macos', 2)]: [{ end: 'break' }] })
    const released = await releaseGame({ projectDir: dir }, dependencies(connection.fetch), signal)
    expect(released).toMatchObject({ version: 2, downloads: [{ platform: 'windows' }] })
    expect(released.warnings)
      .toContainEqual(expect.stringContaining('its macOS download was not stored: The connection to WASD Engine at'))
    expect(connection.sent).toEqual([RELEASE, download('windows', 2), download('macos', 2)])
  })

  it('fails when the version never goes live, uploads nothing further, and does not send the build again', async () => {
    const dir = await project()
    const server = site()
    // An earlier version with the same notes is none of this release's.
    await releaseGame({ projectDir: dir, visibility: 'public' }, dependencies(server.fetch), signal)
    const connection = losing(server.fetch, { [RELEASE]: [{ end: 'break' }] })
    const failed = releaseGame({ projectDir: dir }, dependencies(connection.fetch), signal)
    await expect(failed).rejects.toBeInstanceOf(ReleaseError)
    await expect(failed).rejects.toThrow(`The connection to WASD Engine at ${ORIGIN} broke after the whole file was sent: fetch failed: other side closed (UND_ERR_SOCKET). WASD Engine had still not stored it minutes later, but may do so yet: look at the game's page before you release again.`)
    expect(connection.sent).toEqual([RELEASE])
    expect(server.games.get('game-1')?.versions).toBe(1)
    expect((await link(dir)).accounts?.[ORIGIN]).toEqual([expect.objectContaining({ version: 1 })])
  })

  it('sends the build once more when a load balancer cut the upload off and the site did not store it', async () => {
    const dir = await project()
    const server = site()
    const connection = losing(server.fetch, {
      [RELEASE]: [{ end: 'gateway' }], [download('macos')]: [{ end: 'gateway' }],
    })
    const deps = dependencies(connection.fetch)
    const released = await releaseGame({ projectDir: dir, visibility: 'public' }, deps, signal)
    expect(released.version).toBe(1)
    expect(released.downloads.map(build => build.platform)).toEqual(['windows', 'macos'])
    expect(connection.sent).toEqual([RELEASE, RELEASE, download('windows'), download('macos'), download('macos')])
    expect(server.games.get('game-1')?.versions).toBe(1)
  })

  /**
   * Release a game's version 1 without a Web build, and have another computer release version 2 while the next release
   * exports its builds.
   * @param server - the site.
   * @param dir - the project's folder.
   * @param connection - the next release's connection to the site.
   * @param other - how version 2 differs from that release.
   * @returns the next release's dependencies.
   */
  async function overtaken(
    server: ReturnType<typeof site>, dir: string, connection: typeof fetch, other: OtherRelease,
  ): Promise<ReleaseDependencies> {
    await releaseGame({ projectDir: dir, notes: 'Faster', web: false, visibility: 'public' }, dependencies(server.fetch), signal)
    const deps = dependencies(connection)
    return {
      ...deps,
      exportDesktop: async (...args) => {
        const target = server.games.get('game-1')!
        const [first] = target.releases
        target.versions = 2
        target.releases = [first!, { ...first!, version: 2, ...other.version }]
        const build = { platform: 'windows', version: 2, bytes: 'windows build'.length, ...other.download }
        target.downloads = [...target.downloads.filter(item => item.version === 1), build]
        return await deps.exportDesktop(...args)
      },
    }
  }

  it.each<[string, OtherRelease]>([
    ['with other notes', { version: { notes: 'Slower' } }],
    ['made with another engine', { version: { engine: 'unreal' } }],
    ['with a Web build', { version: { web: true } }],
    ['without a Web build, for a release with one', { web: true }],
    ['with a desktop build of the same size for another platform', { download: { platform: 'macos' } }],
    ['with a desktop build of another size', { download: { bytes: 99 } }],
  ])('takes no newer version for its own that another computer released %s, and does not send its build again', async (_what, other) => {
    const dir = await project()
    const server = site()
    const connection = losing(server.fetch, { [RELEASE]: [{ end: 'gateway' }] })
    const deps = await overtaken(server, dir, connection.fetch, other)
    await expect(releaseGame({ projectDir: dir, notes: 'Faster', web: other.web ?? false }, deps, signal))
      .rejects.toThrow(`a server on the way answered HTTP 502. ${MAYBE_STORED}`)
    expect(connection.sent).toEqual([RELEASE])
    expect(server.games.get('game-1')?.versions).toBe(2)
  })

  it('finds its own version beside a newer one that another computer released', async () => {
    const dir = await project()
    const server = site()
    const connection = losing(server.fetch, { [RELEASE]: [{ end: 'break', storedBy: 3 }] })
    const deps = await overtaken(server, dir, connection.fetch, { download: { bytes: 99 } })
    expect(await releaseGame({ projectDir: dir, notes: 'Faster', web: false }, deps, signal)).toMatchObject({ version: 3 })
    expect(connection.sent).toEqual([RELEASE, download('macos', 3)])
  })
})

describe('ConnectedReleases', () => {
  const request: ReleaseRequest = { projectDir: '/games/walker', notes: 'A new level' }
  const version = (number: number, warnings: readonly string[] = []): WasdRelease => ({
    engine: 'unreal', title: 'Walker', version: number, url: `${ORIGIN}/games/walker?v=${String(number)}`, gameUrl: `${ORIGIN}/games/walker`,
    web: true, totalBytes: 12, visibility: 'public', downloads: [], warnings,
  })

  it('publishes nothing for calls with the arguments of one that still runs, and names the version which that one released', async () => {
    const releases = new ConnectedReleases()
    const first = Promise.withResolvers<WasdRelease>()
    const running = releases.run(request, signal, () => first.promise)
    const release = vi.fn(() => Promise.resolve(version(5)))
    const repeated = [releases.run({ ...request }, signal, release), releases.run({ ...request }, signal, release)]
    // Other arguments make another release, which waits for nothing here.
    expect(await releases.run({ ...request, notes: 'Another level' }, signal, () => Promise.resolve(version(3)))).toMatchObject({ version: 3 })
    first.resolve(version(4, ['The version is released, but its macOS download was not stored: The disk is full.']))
    expect(await running).toMatchObject({ version: 4 })
    for (const call of repeated) {
      await expect(call).rejects.toThrow(new ReleaseError([
        'This call released nothing, because an earlier call with the same arguments was still at work. That one has now released Walker version 4.',
        `Share link: ${ORIGIN}/games/walker`,
        'Notes:',
        '- The version is released, but its macOS download was not stored: The disk is full.',
        'Tell the user. Call again only to release what changed in the game after that earlier call began.',
      ].join('\n')))
    }
    expect(release).not.toHaveBeenCalled()
    // Once it ended, the same arguments release the game again.
    expect(await releases.run(request, signal, release)).toMatchObject({ version: 5 })
  })

  it('releases for one call at a time when the earlier one fails, and at once when it was cancelled', async () => {
    const releases = new ConnectedReleases()
    const first = Promise.withResolvers<WasdRelease>()
    const running = releases.run(request, signal, () => first.promise)
    const release = vi.fn(() => Promise.resolve(version(4)))
    const repeated = [releases.run(request, signal, release), releases.run(request, signal, release)]
    first.reject(new Error('The disk is full.'))
    await expect(running).rejects.toThrow('The disk is full.')
    expect(await repeated[0]).toMatchObject({ version: 4 })
    await expect(repeated[1]).rejects.toThrow('That one has now released Walker version 4.')
    expect(release).toHaveBeenCalledOnce()

    // The project's queue holds the next release until the cancelled one has wound down.
    const cancel = new AbortController()
    const stopping = Promise.withResolvers<WasdRelease>()
    const cancelled = releases.run(request, cancel.signal, () => stopping.promise)
    cancel.abort(new Error('The call was cancelled.'))
    const next = Promise.withResolvers<WasdRelease>()
    const taken = releases.run(request, signal, () => next.promise)
    stopping.reject(cancel.signal.reason as Error)
    await expect(cancelled).rejects.toBe(cancel.signal.reason)
    // The end of the cancelled call leaves the next one in its place.
    const late = releases.run(request, signal, release)
    next.resolve(version(5))
    expect(await taken).toMatchObject({ version: 5 })
    await expect(late).rejects.toThrow('That one has now released Walker version 5.')
    expect(release).toHaveBeenCalledOnce()
  })

  it('ends the wait of a call that is cancelled', async () => {
    const releases = new ConnectedReleases()
    const first = Promise.withResolvers<WasdRelease>()
    const running = releases.run(request, signal, () => first.promise)
    const cancel = new AbortController()
    const waiting = releases.run(request, cancel.signal, () => Promise.reject(new Error('a cancelled call must not release')))
    cancel.abort(new Error('The call was cancelled.'))
    await expect(waiting).rejects.toBe(cancel.signal.reason)
    first.resolve(version(4))
    expect(await running).toMatchObject({ version: 4 })
  })
})

describe('accountKey', () => {
  it('fingerprints an account ID without holding it', () => {
    expect(accountKey('8a6239be-127d-42f1-807e-a8ff79bd8564')).toMatch(/^[0-9a-f]{24}$/u)
    expect(accountKey('8a6239be-127d-42f1-807e-a8ff79bd8564')).toBe(accountKey('8a6239be-127d-42f1-807e-a8ff79bd8564'))
    expect(accountKey('8a6239be-127d-42f1-807e-a8ff79bd8564')).not.toBe(accountKey('4da6adc2-87b2-439a-8273-79a6abdb3b56'))
  })
})

describe('projectRelease', () => {
  it('reports nothing for a folder that released no game', async () => {
    expect(await projectRelease(await scratch(), ORIGIN, releaseFolders())).toEqual({})
  })

  it('shows the latest release\'s game when the account is unknown', async () => {
    const dir = await project()
    const server = site('token-a', 'token-b')
    const asA = dependencies(server.fetch, { origin: ORIGIN, token: 'token-a', account: 'account-a' })
    await releaseGame({ projectDir: dir, visibility: 'public' }, asA, signal)
    await releaseGame({ projectDir: dir, visibility: 'public' }, dependencies(server.fetch, { origin: ORIGIN, token: 'token-b', account: 'account-b' }, asA.folders), signal)
    expect(await projectRelease(dir, ORIGIN, asA.folders)).toEqual({ game: game(2, 1) })
    expect(await projectRelease(dir, ORIGIN, asA.folders, 'account-c')).toEqual({})
  })

  it('shows the game\'s page on the site that the link file records it for, never an address elsewhere', async () => {
    const dir = await project()
    // A link file that a project's repository brought, with a look-alike of the site's address.
    await rememberGame(dir, ORIGIN, {
      id: 'game-1', slug: 'defenders of the wall', title: 'Defenders of the Wall', url: 'https://site.test.example/games/x', version: 1, account: 'account-1',
    })
    expect(await projectRelease(dir, ORIGIN, releaseFolders(), 'account-1')).toEqual({
      game: { title: 'Defenders of the Wall', url: `${ORIGIN}/games/defenders%20of%20the%20wall`, version: 1, visibility: 'public' },
    })
  })
})
