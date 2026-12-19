/**
 * The Blender release that the Blender plugin downloads is the one that the end-to-end suites stage and that the Windows
 * packaging workflow checks before a Desktop release, and both read it against its manifest.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BLENDER_MANIFEST_URL, BLENDER_RUNTIME, blenderReleaseProblems, stageBlenderRuntime } from '../scripts/wasdengine-blender.ts'

const posix = process.platform === 'win32' ? describe.skip : describe
const TARGET = { platform: 'darwin', arch: 'arm64' }
const EXECUTABLE = 'python/bin/python3.13'
/** A runtime in miniature; the program is archived without execute permission, which staging restores. */
const FILES: Readonly<Record<string, string>> = {
  [EXECUTABLE]: '#!/bin/sh\n',
  'python/lib/python3.13/site-packages/bpy/__init__.so': 'bpy bytes',
  'python/lib/python3.13/site-packages/bpy/5.2/scripts/presets/camera/Arri_Alexa_Mini_&_SXT.py': 'preset',
  'python/lib/python3.13/site-packages/numpy/.dylibs/libscipy_openblas64_.dylib': 'openblas',
  'COPYING': 'GPL',
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wasd-blender-'))
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function archiveName(key: string): string {
  return `blender-9.9-test-${key}.tar.gz`
}

/** Write a release folder as `wasdengine/blender/build.sh --out` does, with an archive for each `<platform>-<arch>`. */
async function release(change: {
  readonly record?: object
  readonly artifact?: object
  readonly files?: Readonly<Record<string, string>>
} = {}, keys: readonly string[] = ['darwin-arm64']): Promise<string> {
  const out = join(root, 'out')
  const stage = join(root, 'stage')
  await mkdir(out, { recursive: true })
  const files = change.files ?? FILES
  for (const [name, data] of Object.entries(files)) {
    await mkdir(dirname(join(stage, name)), { recursive: true })
    await writeFile(join(stage, name), data)
    await chmod(join(stage, name), 0o644)
  }
  const artifacts: Record<string, object> = {}
  for (const key of keys) {
    const [platform, arch] = key.split('-')
    await writeFile(join(stage, 'runtime.json'), JSON.stringify({
      format: 1, version: '9.9-test', bpy: '5.2.3', python: '3.13.18', platform, arch, executable: EXECUTABLE,
      sha256: Object.fromEntries(Object.entries(FILES).map(([name, data]) => [name, sha256(data)])), ...change.record,
    }))
    execFileSync('tar', ['-czf', join(out, archiveName(key)), '-C', stage, ...Object.keys(files), 'runtime.json'])
    const archive = await readFile(join(out, archiveName(key)))
    artifacts[key] = {
      url: `https://github.com/WASDEngine/WASD-Engine/releases/download/blender-9.9-test/${archiveName(key)}`,
      bytes: archive.length, sha256: sha256(archive), ...change.artifact,
    }
  }
  await writeFile(join(out, 'manifest.json'), JSON.stringify({ format: 1, version: '9.9-test', bpy: '5.2.3', artifacts }))
  return out
}

/** Write a tree that holds the Blender plugin package. */
async function dshTree(): Promise<string> {
  const plugin = join(root, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-blender')
  await mkdir(plugin, { recursive: true })
  await writeFile(join(plugin, 'package.json'), '{"name":"@deepseek-ai/dsh-blender"}')
  return join(root, 'dsh')
}

function staged(dsh: string): string {
  return join(dsh, 'node_modules', '@deepseek-ai', 'dsh-blender', 'runtime')
}

posix('Blender staging', () => {
  it('puts a local build into the Blender plugin package, with an executable Python and nothing else left behind', async () => {
    const dsh = await dshTree()
    const directory = join(staged(dsh), 'darwin-arm64')
    expect(await stageBlenderRuntime(dsh, TARGET, { WASD_BLENDER_DIR: await release() })).toEqual({ version: '9.9-test', directory })
    expect(await readdir(staged(dsh))).toEqual(['darwin-arm64'])
    expect((await readdir(directory)).sort()).toEqual(['COPYING', 'python', 'runtime.json'])
    expect(await readFile(join(directory, 'python', 'lib', 'python3.13', 'site-packages', 'numpy', '.dylibs', 'libscipy_openblas64_.dylib'), 'utf8')).toBe('openblas')
    expect((await stat(join(directory, ...EXECUTABLE.split('/')))).mode & 0o111).not.toBe(0)
  })

  it('leaves the package as it is for a platform the manifest has no build for', async () => {
    const dsh = await dshTree()
    expect(await stageBlenderRuntime(dsh, { platform: 'win32', arch: 'x64' }, { WASD_BLENDER_DIR: await release() })).toBeUndefined()
    await expect(stat(staged(dsh))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects an archive or runtime that does not match its manifest or its runtime.json, and leaves no runtime behind', async () => {
    const cases: readonly (readonly [Parameters<typeof release>[0], RegExp])[] = [
      [{ artifact: { sha256: '0'.repeat(64) } }, /does not match the SHA-256 its manifest lists/u],
      [{ record: { version: '9.8-test' } }, /does not describe 9\.9-test for darwin-arm64/u],
      [{ record: { bpy: '5.2.2' } }, /does not describe 9\.9-test for darwin-arm64/u],
      [{ record: { arch: 'x64' } }, /does not describe 9\.9-test for darwin-arm64/u],
      [{ record: { python: 3.13 } }, /does not describe 9\.9-test for darwin-arm64/u],
      [{ files: { ...FILES, 'python/lib/extra.dylib': 'extra' } }, /does not hold exactly the files its runtime\.json lists \(unlisted: python\/lib\/extra\.dylib; missing: none\)/u],
      [{ files: { ...FILES, 'COPYING': 'changed' } }, /Blender COPYING does not match the SHA-256 its runtime\.json lists/u],
      [{ record: { executable: 'python/bin/python3.14' } }, /names python\/bin\/python3\.14, which it does not hold/u],
    ]
    for (const [change, message] of cases) {
      const dsh = await dshTree()
      await expect(stageBlenderRuntime(dsh, TARGET, { WASD_BLENDER_DIR: await release(change) })).rejects.toThrow(message)
      expect(await readdir(staged(dsh))).toEqual([])
      await rm(root, { recursive: true, force: true })
      await mkdir(root)
    }
  })

  it('rejects an unreadable or invalid manifest and a tree without the Blender plugin', async () => {
    const out = await release()
    await expect(stageBlenderRuntime(join(root, 'empty'), TARGET, { WASD_BLENDER_DIR: out })).rejects.toThrow('has no @deepseek-ai/dsh-blender package')
    await expect(stageBlenderRuntime(await dshTree(), TARGET, { WASD_BLENDER_DIR: join(root, 'none') })).rejects.toThrow('cannot read the Blender manifest')
    await writeFile(join(out, 'manifest.json'), JSON.stringify({ format: 1, version: '9.9-test', git: '2.52.0', artifacts: {} }))
    await expect(stageBlenderRuntime(await dshTree(), TARGET, { WASD_BLENDER_DIR: out })).rejects.toThrow('is not a format 1 runtime manifest')
  })
})

posix('the check of the Blender release', () => {
  const KEYS = ['darwin-arm64', 'win32-x64']

  /** Run the check with its temporary files in a folder of the test, which it must leave empty. */
  async function problems(env?: NodeJS.ProcessEnv): Promise<string[]> {
    const temporary = join(root, 'temporary')
    await mkdir(temporary, { recursive: true })
    vi.stubEnv('TMPDIR', temporary)
    const found = await blenderReleaseProblems(env)
    expect(await readdir(temporary)).toEqual([])
    return found
  }

  it('finds no problem in a release that installs on macOS arm64 and Windows x64', async () => {
    expect(await problems({ WASD_BLENDER_DIR: await release({}, KEYS) })).toEqual([])
  })

  it('names each of those platforms without a build or with a runtime that does not match its runtime.json', async () => {
    expect(await problems({ WASD_BLENDER_DIR: await release({}, ['darwin-arm64']) }))
      .toEqual(['desktop runtime: the Blender release has no win32-x64 build'])
    expect(await problems({ WASD_BLENDER_DIR: await release({ artifact: { sha256: '0'.repeat(64) } }, KEYS) }))
      .toEqual(KEYS.map(key => expect.stringContaining(`${archiveName(key)} does not match the SHA-256 its manifest lists`) as string))
  })

  it('reads the pinned release whatever the environment names', async () => {
    vi.stubEnv('WASD_BLENDER_DIR', await release({}, KEYS))
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response('{}')))
    expect(await problems()).toEqual([
      expect.stringContaining(`${BLENDER_MANIFEST_URL} has SHA-256 ${sha256('{}')}, not the pinned ${BLENDER_RUNTIME.manifestSha256}`),
    ])
  })
})

describe('the pinned Blender release', () => {
  it('is the one that the Blender plugin downloads and that build.sh builds by default, with the bpy version the plugin runs', async () => {
    const plugin = await readFile(new URL('../../../packages/gamedev/blender/src/index.ts', import.meta.url), 'utf8')
    const defaults = ['runtimeVersion', 'runtimeManifestUrl', 'runtimeManifestSha256', 'bpyVersion']
      .map(field => new RegExp(String.raw`^ +${field}: z\.string\(\).*\.default\('([^']+)'\),$`, 'mu').exec(plugin)?.[1])
    const build = await readFile(new URL('../../../wasdengine/blender/build.sh', import.meta.url), 'utf8')
    const version = /^version=(\S+)$/mu.exec(build)?.[1]
    const bpy = /^bpy_version=(\S+)$/mu.exec(build)?.[1]
    expect(BLENDER_RUNTIME.version).toBe(version)
    expect(defaults).toEqual([BLENDER_RUNTIME.version, BLENDER_MANIFEST_URL, BLENDER_RUNTIME.manifestSha256, bpy])
    expect(String(version).startsWith(`${String(bpy)}-`)).toBe(true)
  })

  it('lands in the folder of the package where the Blender plugin looks before it downloads', async () => {
    const plugin = await readFile(new URL('../../../packages/gamedev/blender/src/worker.ts', import.meta.url), 'utf8')
    expect(plugin).toContain("bundledRoot: shippedRuntimeRoot(fileURLToPath(new URL('..', import.meta.url)))")
    const lookup = await readFile(new URL('../../../packages/gamedev/app-mcp/src/shipped-runtime.ts', import.meta.url), 'utf8')
    expect(lookup).toMatch(/export function shippedRuntimeRoot\([^)]*\): string \{\n\s*return unpackedFolder\(packageRoot, 'runtime'\)/u)
    expect(BLENDER_RUNTIME.folder).toBe('runtime')
  })
})
