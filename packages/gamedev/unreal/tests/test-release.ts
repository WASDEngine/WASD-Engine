/** A small managed Unreal release, served and unpacked entirely within a test. */
import { createHash } from 'node:crypto'
import { readFile, rename } from 'node:fs/promises'
import type { DownloadHost } from '@deepseek-ai/dsh-game-mcp/kit'
import { onTestFinished, vi } from 'vitest'
import * as OwnBuild from '../src/own-build.ts'
import { CREATOR_DIGEST, CREATOR_FILES, CREATOR_PLUGINS, WINDOWS_CREATOR_FILES } from './creator-files.ts'
import { writeFiles } from './scratch.ts'

export const VERSION = '5.9.0-wasd.2'
export const SOURCE = '0123456789abcdef'
export const MANIFEST = 'https://example.test/unreal/manifest.json'
export const RUNTIME = {
  format: 1, version: VERSION, unreal: '5.9.0', build: '61469031', platform: 'darwin', arch: 'arm64',
  plugins: ['DataRegistry', 'EnhancedInput', 'Paper2D', ...CREATOR_PLUGINS],
  runtimePlugins: ['DataRegistry', 'EnhancedInput', ...CREATOR_PLUGINS], gamePlugins: ['EnhancedInput', ...CREATOR_PLUGINS], shaderPlugins: [],
}

/** An archive of the stand-in unpacking: the files it holds, as JSON. */
const archive = (files: Readonly<Record<string, string>>): string => JSON.stringify(files)

/**
 * Hash the UTF-8 contents of a download.
 * @param text - file contents.
 * @returns the digest used for the download pin.
 */
export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

const listed = (url: string, text: string): { url: string; bytes: number; sha256: string } => (
  { url, bytes: Buffer.byteLength(text), sha256: sha256(text) }
)

function archives(runtime: object, creatorFiles: Readonly<Record<string, string>>): string[] {
  return [
    archive({ 'runtime.json': JSON.stringify(runtime), 'Engine/Binaries/Mac/UnrealEditor-Cmd': 'editor' }),
    archive({ 'GameApp/Info.plist': '<plist/>', 'XcodeStandIn/Libraries.app/Contents/Developer/usr/bin/xcrun': 'answers', ...creatorFiles }),
  ]
}

export const PARTS = archives(RUNTIME, CREATOR_FILES)

/**
 * Build the WASD Engine plugin archive.
 * @param source - plugin source identifier.
 * @returns the archive of the matching plugin.
 */
export function plugin(source: string): string {
  return archive({
    'WasdEngine.uplugin': `{"source": "${source}"}`,
    'Binaries/Mac/libUnrealEditor-WasdEngine.dylib': 'plugin',
    'Binaries/Mac/libUnrealEditor-WasdEngineStart.dylib': 'start',
    'Binaries/Mac/libUnrealEditor-WasdMetaHumanSignIn.dylib': 'login',
  })
}

/** What an add-on of the release installs, by the 16 digits that name it. */
export interface TestTarget {
  readonly id: string
  /** The system that it packages games for; Windows unless given. */
  readonly system?: 'windows' | 'macos'
  /** The files besides the one that describes the add-on. */
  readonly files: Readonly<Record<string, string>>
  /** What that file says other than what fits. */
  readonly described?: object
  /** The unpacked bytes that the manifest lists. */
  readonly bytes?: number
}

/** The add-on for Windows games on a Mac, in two archives of which the first holds the file that describes it. */
export const TARGET: TestTarget = {
  id: 'aaaabbbbccccdddd',
  files: { 'Engine/Binaries/Win64/UnrealGame-Win64-Shipping.exe': 'game', 'targets/windows/WasdWindowsTarget.uplugin': '{}' },
}

/** The add-on for Mac games on a Windows PC. */
export const MAC_TARGET: TestTarget = {
  id: 'ddddccccbbbbaaaa', system: 'macos',
  files: { 'Engine/Binaries/Mac/UnrealGame-Mac-Shipping': 'mac game', 'MetalStandIn/bin/metal.exe': 'answers' },
  described: { metal: 'MetalStandIn' },
}

/**
 * Name the archives of an add-on, by their URLs.
 * @param target - the add-on.
 * @returns the archives.
 */
export function targetArchives({ id, system = 'windows', files, described = {} }: TestTarget): Map<string, string> {
  const description = { format: 1, id, build: RUNTIME.build, gamePlugins: ['EnhancedInput'], shaderPlugins: ['NFORDenoise'], files: Object.keys(files), ...described }
  return new Map([
    [`https://example.test/unreal/${system}-${id}-1.tar.xz`, archive({ [`targets/${system}.json`]: JSON.stringify(description) })],
    [`https://example.test/unreal/${system}-${id}-2.tar.xz`, archive(files)],
  ])
}

/**
 * Build a release with synthetic archives.
 * @param options - override the default plugin source, runtime descriptor, Creator files or top-level manifest fields, and
 *   give the Mac an add-on, and the Windows PC another.
 * @returns the files that a manifest lists, by URL, and the manifest.
 */
export function published(options: {
  readonly windows?: boolean
  readonly source?: string
  readonly runtime?: object
  readonly creatorFiles?: Readonly<Record<string, string>>
  readonly manifest?: object
  readonly target?: TestTarget
  readonly windowsTarget?: TestTarget
} = {}): Map<string, string> {
  const { source = SOURCE, runtime = RUNTIME, creatorFiles = CREATOR_FILES } = options
  const parts = archives(runtime, creatorFiles)
  const files = new Map(parts.map((part, index) => [`https://example.test/unreal/part-${index + 1}.tar.xz`, part]))
  files.set(`https://example.test/unreal/plugin-${source}.tar.xz`, plugin(source))
  const windows = options.windows ? [
    archive({
      'runtime.json': JSON.stringify({ ...RUNTIME, platform: 'win32', arch: 'x64' }),
      'Engine/Binaries/Win64/UnrealEditor-Cmd.exe': 'editor',
      'Engine/Binaries/Win64/UnrealGame.exe': 'game',
      'Engine/Binaries/Win64/UnrealGame-Win64-Shipping.exe': 'shipping',
    }),
    archive(WINDOWS_CREATOR_FILES),
  ] : []
  const dlls = archive({
    'WasdEngine.uplugin': `{"source": "${source}"}`,
    'Binaries/Win64/UnrealEditor-WasdEngine.dll': 'plugin',
    'Binaries/Win64/UnrealEditor-WasdEngineStart.dll': 'start',
    'Binaries/Win64/UnrealEditor-WasdMetaHumanSignIn.dll': 'login',
  })
  const windowsPlugin = `https://example.test/unreal/win-plugin-${source}.tar.gz`
  const winParts = windows.map((text, index) => listed(`https://example.test/unreal/win-${index + 1}.tar.gz`, text))
  for (const [index, part] of winParts.entries()) files.set(part.url, windows[index]!)
  if (options.windows) files.set(windowsPlugin, dlls)
  const targets = (target: TestTarget | undefined): object => {
    if (target === undefined) return {}
    const made = [...targetArchives(target)]
    for (const [url, text] of made) files.set(url, text)
    const { id, system = 'windows', bytes = 4000 } = target
    return { targets: { [system]: { id, files: 3, bytes, parts: made.map(([url, text]) => listed(url, text)) } } }
  }
  const manifest = {
    format: 1, version: VERSION, unreal: '5.9.0',
    artifacts: {
      ...options.windows ? {
        'win32-x64': {
          build: RUNTIME.build, files: 4 + Object.keys(WINDOWS_CREATOR_FILES).length, bytes: 4000, creatorDataSha256: CREATOR_DIGEST,
          parts: winParts, plugin: { source, ...listed(windowsPlugin, dlls) }, ...targets(options.windowsTarget),
        },
      } : {},
      'darwin-arm64': {
        build: '61469031', files: 4 + Object.keys(creatorFiles).length, bytes: 4000, creatorDataSha256: CREATOR_DIGEST,
        parts: [...files].filter(([url]) => url.includes('/part-')).map(([url, text]) => listed(url, text)),
        plugin: { source, ...listed(`https://example.test/unreal/plugin-${source}.tar.xz`, plugin(source)) },
        ...targets(options.target),
      },
    },
    ...options.manifest,
  }
  files.set(MANIFEST, JSON.stringify(manifest))
  return files
}

/**
 * Serve a release from memory.
 * @param files - files to serve by URL.
 * @returns a fake network that records the URLs it receives.
 */
export function network(files: ReadonlyMap<string, string>): DownloadHost & { readonly asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    fetch: (url) => {
      asked.push(url)
      const text = files.get(url)
      return Promise.resolve(text === undefined ? new Response('missing', { status: 404 }) : new Response(text))
    },
    rename,
    wait: () => Promise.resolve(),
  }
}

/**
 * Unpack a synthetic archive.
 * @param path - downloaded file.
 * @param folder - unpack destination.
 * @returns once all files have been written.
 */
export async function unpack(path: string, folder: string): Promise<void> {
  await writeFiles(folder, JSON.parse(await readFile(path, 'utf8')) as Record<string, string>)
}

/** The installer itself, also while {@link installFrom} has another one in its place. */
const Installer = OwnBuild.OwnBuildInstaller

/**
 * Let the plugins that the running test starts install WASD Engine's own build from a network of the test's own, and use no
 * build that a source checkout holds.
 * @param download - the network; one without files has no release.
 */
export function installFrom(download: DownloadHost): void {
  const installer = vi.spyOn(OwnBuild, 'OwnBuildInstaller').mockImplementation(function (options: OwnBuild.OwnBuildOptions) {
    return new Installer({ ...options, local: undefined, download, unpack, freeBytes: () => Promise.resolve(1e12) })
  })
  onTestFinished(() => { installer.mockRestore() })
}
