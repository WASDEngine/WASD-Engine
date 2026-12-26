/** The Desktop app ships the pictures, sounds, and fonts of plugin packages as files on disk, which the Host streams to the app's pages. */
import type { Stats } from 'node:fs'
import { glob, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readAsar } from 'app-builder-lib/out/asar/asar.js'
import { getFileMatchers } from 'app-builder-lib/out/fileMatcher.js'
import type { ResolvedFileSet } from 'app-builder-lib/out/util/appFileCopier.js'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { localUnsignedPackageEnvironment } from '../scripts/desktop-package-environment.mjs'
import { applyWasdenginePluginAssets, PLUGIN_ASSETS_ASAR_UNPACK } from '../scripts/wasdengine-builder-config.mjs'
import { GITHUB_UPDATE_SERVICE } from '../scripts/wasdengine-update-service.mjs'

// The locked builder exports this packaging operation without declarations.
const { AsarPackager } = createRequire(import.meta.url)('app-builder-lib/out/asar/asarUtil.js') as {
  AsarPackager: new (packager: object, configuration: object) => { pack(files: ResolvedFileSet[]): Promise<void> }
}

const TARGETS = [
  { DSH_DESKTOP_TARGET_PLATFORM: 'darwin', DSH_DESKTOP_TARGET_ARCH: 'arm64' },
  { DSH_DESKTOP_TARGET_PLATFORM: 'win32', DSH_DESKTOP_TARGET_ARCH: 'x64', DSH_DESKTOP_AUTO_UPDATE_ENV: GITHUB_UPDATE_SERVICE },
] as const

afterEach(() => { vi.unstubAllEnvs() })

/** The `asarUnpack` patterns of the ordinary release entry for one target. */
async function releasePatterns(target: (typeof TARGETS)[number]): Promise<string[]> {
  for (const [name, value] of Object.entries({ ...localUnsignedPackageEnvironment({}), ...target })) vi.stubEnv(name, value)
  const { default: createReleaseConfig } = await import('../electron-builder.config.mjs')
  return [...createReleaseConfig().asarUnpack]
}

it('lists the asset folders of plugin packages beside the other unpacked files', () => {
  expect(applyWasdenginePluginAssets({ asarUnpack: ['first'] })).toEqual({ asarUnpack: ['first', PLUGIN_ASSETS_ASAR_UNPACK] })
})

it.each(TARGETS)('keeps plugin assets outside app.asar in the ordinary $DSH_DESKTOP_TARGET_PLATFORM release', async (target) => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-plugin-assets-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const appDir = join(root, 'app')
  const resources = join(root, 'resources')
  const destination = join(resources, 'app')
  const modules = 'dsh/node_modules'
  const paths = {
    [`${modules}/@deepseek-ai/dsh-pages/lib/assets/cover-0a1b2c3d4e5f.webp`]: true,
    [`${modules}/@deepseek-ai/dsh-pages/lib/assets/areas/sounds/hit-0a1b2c3d4e5f.mp3`]: true,
    [`${modules}/@deepseek-ai/dsh-pages/lib/client.js`]: false,
    [`${modules}/@deepseek-ai/dsh-pages/package.json`]: false,
    [`${modules}/other/lib/assets/logo.png`]: false,
  }
  const matcher = getFileMatchers({ asarUnpack: await releasePatterns(target) }, 'asarUnpack', destination,
    { defaultSrc: appDir, globalOutDir: root, customBuildOptions: {}, macroExpander: value => value })![0]!
  const files: string[] = []
  const metadata = new Map<string, Stats>()
  for (const path of Object.keys(paths)) {
    const file = join(appDir, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, path)
    files.push(file)
    metadata.set(file, await lstat(file))
  }
  await mkdir(resources, { recursive: true })
  const consoleLog = console.log
  try {
    await new AsarPackager({ info: { getWorkspaceRoot: async () => root } }, {
      defaultDestination: destination, resourcePath: resources, options: { smartUnpack: false }, unpackPattern: matcher.createFilter(),
    }).pack([{ src: appDir, destination, files, metadata }])
  } finally {
    // Builder temporarily intercepts console.log while writing ASAR.
    console.log = consoleLog
  }
  const archive = await readAsar(join(resources, 'app.asar'))
  expect(Object.fromEntries(Object.keys(paths).map(path => [path, archive.getFile(join(...path.split('/'))).unpacked === true]))).toEqual(paths)
  for (const [path, unpacked] of Object.entries(paths)) {
    if (unpacked) expect(await readFile(join(resources, 'app.asar.unpacked', path), 'utf8')).toBe(path)
  }
})

it('covers the folder of every package that publishes assets', async () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const published: Record<string, unknown> = {}
  for await (const file of glob('packages/*/*/package.json', { cwd: root })) {
    const { name, exports } = JSON.parse(await readFile(join(root, file), 'utf8')) as { name: string; exports?: Record<string, unknown> }
    if (exports?.['./assets/*'] !== undefined) published[name] = exports['./assets/*']
  }
  expect(Object.keys(published)).toContain('@deepseek-ai/dsh-game-addons')
  for (const [name, folder] of Object.entries(published)) {
    expect(name).toMatch(/^@deepseek-ai\/[^/]+$/u)
    expect(folder, name).toBe('./lib/assets/*')
  }
})
