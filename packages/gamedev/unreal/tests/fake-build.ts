/**
 * A small stand-in for WASD Engine's own build of Unreal Engine: what the build holds, its files, and its add-ons for other
 * systems. `fake-unreal.ts` adds the programs that run.
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OwnBuild, UnrealEngine } from '../src/engine.ts'
import { EXPORT_NOTICE, type ReadyUnreal } from '../src/installation.ts'
import { EPIC_TERMS, pluginSourceDigits } from '../src/own-build.ts'
import { unrealPlatform, type UnrealPlatform } from '../src/platform.ts'
import type { OwnTarget } from '../src/targets.ts'
import { writeTemplates } from './fake-templates.ts'
import { entitlements, macProgram } from './mac-programs.ts'
import { writeFiles, type Files } from './scratch.ts'
import { RUNTIME } from './test-release.ts'
import { windowsProgram } from './windows-programs.ts'

/** The systems that the plugin runs Unreal on. */
export type FakeSystem = 'mac' | 'windows'

/** The computers of the two systems, as Node describes them. */
export const COMPUTERS = {
  mac: { platform: 'darwin', arch: 'arm64', cpu: 'Apple M5 Max', release: '27.2.0' },
  windows: { platform: 'win32', arch: 'x64', cpu: 'AMD Ryzen 9 9950X', release: '10.0.26100' },
} as const satisfies Record<FakeSystem, object>

/** The source of WASD Engine's plugin, whose digits name the folder of the compiled plugin. */
const PLUGIN_SOURCE = fileURLToPath(new URL('../plugin/', import.meta.url))

/**
 * What the build holds, as its `runtime.json` lists it: the plugins of the small release, and the one that the third person
 * template names.
 */
const BUILD = {
  ...RUNTIME,
  plugins: [...RUNTIME.plugins, 'StateTree'],
  runtimePlugins: [...RUNTIME.runtimePlugins, 'StateTree'],
  gamePlugins: [...RUNTIME.gamePlugins, 'StateTree'],
}

/** The folder of the Windows game programs. */
export const WINDOWS_BINARIES = 'Engine/Binaries/Win64'

/** The program that starts a packaged Windows game. */
export const BOOTSTRAP = `${WINDOWS_BINARIES}/BootstrapPackagedGame-Win64-Shipping.exe`

/** The folder of the installers that a Windows game brings. */
export const REDIST = 'Engine/Extras/Redist/en-us'

/** The compressed copy of the browsers' game program. */
const WEB_PROGRAM = 'Engine/Binaries/Wasm/UnrealGame-Wasm-Shipping.wasm.br'

/** What a Mac's build packages its games with. */
const MAC_FILES: Files = {
  'GameApp/Info.plist': '<string>@NAME@</string><string>@IDENTIFIER@</string>',
  'GameApp/Resources/AppIcon.icns': 'icon',
  'Engine/Binaries/Mac/UnrealGame': 'Development',
  'Engine/Binaries/Mac/UnrealGame-Mac-Shipping': 'Shipping',
}

/** What a Windows PC packages Mac games with, whose program has a place for a signature. */
const MAC_ADD_ON_FILES: Files = {
  'GameApp/Info.plist': '<string>@NAME@</string><string>@IDENTIFIER@</string>',
  'GameApp/Resources/AppIcon.icns': 'icon',
  'Engine/Binaries/Mac/UnrealGame-Mac-Shipping': macProgram(),
}

/** What Windows games are packaged with: programs that hold an icon and resources, as Epic's do, and their receipts. */
const WINDOWS_FILES: Files = {
  [BOOTSTRAP]: windowsProgram(),
  [`${WINDOWS_BINARIES}/UnrealGame.exe`]: windowsProgram({ icon: 1 }),
  [`${WINDOWS_BINARIES}/UnrealGame.target`]: '{}',
  [`${WINDOWS_BINARIES}/UnrealGame-Win64-Shipping.exe`]: windowsProgram({ icon: 3 }),
  [`${WINDOWS_BINARIES}/UnrealGame-Win64-Shipping.target`]: '{}',
  [`${REDIST}/vc_redist.x64.exe`]: 'x64',
  [`${REDIST}/vc_redist.arm64.exe`]: 'arm64',
}

/** What browser games are packaged with. */
const WEB_FILES: Files = { [WEB_PROGRAM]: 'packed well', 'targets/web/NOTICES.txt': '\n\nmore notices' }

/** The add-on with which a Mac packages Windows games. */
export const WINDOWS_ADD_ON: OwnTarget = {
  id: '0011223344556677',
  gamePlugins: new Set(['EnhancedInput', 'StateTree']),
  shaderPlugins: ['NFORDenoise', 'Niagara'],
  plugin: 'targets/windows/WasdWindowsTarget.uplugin',
  files: Object.keys(WINDOWS_FILES),
}

/** The add-on that packages browser games. The stand-in for Unreal's packaging stages the configuration as the game program. */
export const WEB_ADD_ON: OwnTarget = {
  id: 'ffeeddccbbaa9988',
  gamePlugins: new Set(['StateTree']),
  shaderPlugins: ['Niagara'],
  files: Object.keys(WEB_FILES),
  web: {
    sdk: 'EmscriptenStandIn',
    notices: 'targets/web/NOTICES.txt',
    program: { packed: WEB_PROGRAM, sha1: createHash('sha1').update('Shipping').digest('hex') },
  },
}

/** The add-on with which a Windows PC packages Mac games. */
export const MAC_ADD_ON: OwnTarget = {
  id: '8899aabbccddeeff',
  gamePlugins: new Set(['EnhancedInput', 'StateTree']),
  shaderPlugins: ['Niagara'],
  metal: 'MetalStandIn',
  files: Object.keys(MAC_ADD_ON_FILES),
}

/** The file that describes an add-on. */
function description(target: OwnTarget): string {
  return JSON.stringify({ format: 1, build: BUILD.build, ...target, gamePlugins: [...target.gamePlugins] })
}

/** What the build of each system holds for games: those of its own system, and those that its add-ons package. */
const GAME_FILES: Readonly<Record<FakeSystem, Files>> = {
  mac: { ...MAC_FILES, ...WINDOWS_FILES, ...WEB_FILES, 'targets/windows.json': description(WINDOWS_ADD_ON), 'targets/web.json': description(WEB_ADD_ON) },
  windows: {
    ...WINDOWS_FILES, ...WEB_FILES, ...MAC_ADD_ON_FILES, 'targets/web.json': description(WEB_ADD_ON), 'targets/macos.json': description(MAC_ADD_ON),
    // The build itself has these on every system.
    'Engine/Build/Mac/Resources/Sandbox.NoNet.entitlements': entitlements('com.apple.security.network.client'),
  },
}

/**
 * What the plugin knows of a computer.
 * @param system - the computer's system.
 * @returns the platform.
 */
export function fakePlatform(system: FakeSystem): UnrealPlatform {
  return unrealPlatform({ ...COMPUTERS[system], env: {} })!
}

/**
 * Describe the build in a folder, as the plugin does once it read the build's `runtime.json`.
 * @param system - the computer's system.
 * @param root - the absolute folder, which need not be there.
 * @param own - what the build holds in place of the stand-in's.
 * @returns the engine.
 */
export function fakeEngine(system: FakeSystem, root: string, own: Partial<OwnBuild> = {}): UnrealEngine {
  const standIn = (name: string): string => join(root, 'XcodeStandIn', `${name}.app`, 'Contents', 'Developer')
  return {
    platform: fakePlatform(system),
    root,
    version: BUILD.unreal,
    build: BUILD.build,
    own: {
      release: BUILD.version,
      plugins: new Set(BUILD.plugins),
      runtimePlugins: new Set(BUILD.runtimePlugins),
      gamePlugins: new Set(BUILD.gamePlugins),
      shaderPlugins: BUILD.shaderPlugins,
      ...system === 'mac' ? { developerDirs: { Libraries: standIn('Libraries'), Source: standIn('Source') } } : {},
      ...own,
    },
  }
}

/**
 * Write the build's files besides its programs that run.
 * @param system - the system of the computer that the build runs on.
 * @param root - the absolute folder of the build.
 * @returns the build and WASD Engine's plugin in it.
 */
export async function writeBuild(system: FakeSystem, root: string): Promise<ReadyUnreal> {
  const { platform, arch } = COMPUTERS[system]
  const plugin = join(`WasdEngine-${await pluginSourceDigits(PLUGIN_SOURCE)}`, 'WasdEngine.uplugin')
  await writeFiles(root, { 'runtime.json': JSON.stringify({ ...BUILD, platform, arch }), [plugin]: '{}', ...GAME_FILES[system] })
  await writeTemplates(root)
  return { engine: fakeEngine(system, root), plugin: join(root, plugin) }
}

/**
 * Record that the user accepted Epic's license and the notice about exported games, as the app does.
 * @param dataRoot - the plugin's data folder.
 */
export async function acceptLicense(dataRoot: string): Promise<void> {
  const record = { version: EPIC_TERMS.version, exportNotice: EXPORT_NOTICE, acceptedAt: '2026-12-26T12:00:00.000Z' }
  await writeFiles(dataRoot, { 'agreement.json': `${JSON.stringify(record)}\n` })
}
