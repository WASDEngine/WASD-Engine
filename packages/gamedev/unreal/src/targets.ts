/**
 * The systems that a game is packaged for. WASD Engine's own build of Unreal Engine packages for the computer's own system,
 * and for others with an add-on for each, which holds that system's game program, its packaging rules, and what compiles
 * its shaders; the add-on's files lie in the build's folder, and a file in `targets` lists them
 * (`wasdengine/unreal/BUILD.md`).
 * @module @deepseek-ai/dsh-unreal/src/targets
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GameExportPlatform } from '@deepseek-ai/dsh-godot'
import { z } from 'zod'
import { parseJson } from './files.ts'
import type { UnrealPlatform } from './platform.ts'

/** What packaging for one system takes and makes. */
export interface GameTarget {
  /** The system. */
  readonly platform: GameExportPlatform
  /** Unreal's name of it, which its tools and plugin files take. */
  readonly name: 'Mac' | 'Win64' | 'Wasm'
  /** The folder of the staged game. */
  readonly staged: 'Mac' | 'Windows' | 'Wasm'
  /** Its name in messages. */
  readonly title: 'macOS' | 'Windows' | 'browsers'
}

/** Every system that a game can be packaged for. */
export const GAME_TARGETS = {
  macos: { platform: 'macos', name: 'Mac', staged: 'Mac', title: 'macOS' },
  windows: { platform: 'windows', name: 'Win64', staged: 'Windows', title: 'Windows' },
  web: { platform: 'web', name: 'Wasm', staged: 'Wasm', title: 'browsers' },
} as const satisfies Readonly<Record<GameExportPlatform, GameTarget>>

/**
 * The target of a computer's own system.
 * @param platform - Unreal on the computer.
 * @returns the target.
 */
export function nativeTarget(platform: UnrealPlatform): GameTarget {
  return platform.name === 'Mac' ? GAME_TARGETS.macos : GAME_TARGETS.windows
}

/** What the add-on for browsers brings besides the game program, as forward-slash paths below the build's folder. */
export interface OwnWebTarget {
  /**
   * The folder that stands in for Emscripten's SDK, which compiles code for browsers. Unreal's packaging asks for the SDK
   * also where a game has no code to compile.
   */
  readonly sdk: string
  /** The notices of the software in the game program, which every game must carry. */
  readonly notices: string
  /** The game program's compressed copy, and the SHA-1 of the program that it is a copy of. */
  readonly program: { readonly packed: string; readonly sha1: string }
}

/** What WASD Engine's own build packages games for another system with. */
export interface OwnTarget {
  /** The 16 digits that name the add-on's content. */
  readonly id: string
  /** The plugins whose code the system's game program holds. */
  readonly gamePlugins: ReadonlySet<string>
  /** The plugins of the game program whose shaders every game must bring. */
  readonly shaderPlugins: readonly string[]
  /**
   * The `.uplugin` file of the editor plugin that cooks for the system, as a forward-slash path below the build's folder;
   * absent where the build's editor needs none.
   */
  readonly plugin?: string
  /**
   * The folder that stands in for Apple's Metal Developer Tools, as a forward-slash path below the build's folder; only the
   * add-on for Mac games on Windows has one. Unreal asks for these tools before it compiles shaders for Macs, also where
   * Apple's shader converter, which the build holds, makes every one.
   */
  readonly metal?: string
  /** What only a browser game takes; absent for the other systems. */
  readonly web?: OwnWebTarget
  /** The add-on's files, as forward-slash paths below the build's folder. */
  readonly files: readonly string[]
}

/** The version of an add-on's description, which `wasdengine/unreal/runtime.py` writes. */
const FORMAT = 1

/** A forward-slash path below a folder. */
const InnerPath = z.string().regex(/^(?!\/)(?!.*(?:^|\/)\.{0,2}(?:\/|$))[^\\:]+$/u, 'must be a path below the folder')

/** An add-on's description. */
const Target = z.object({
  format: z.literal(FORMAT),
  id: z.string().regex(/^[0-9a-f]{16}$/u),
  build: z.string(),
  gamePlugins: z.array(z.string()),
  shaderPlugins: z.array(z.string()),
  plugin: InnerPath.optional(),
  metal: InnerPath.optional(),
  web: z.object({
    sdk: InnerPath,
    notices: InnerPath,
    program: z.object({ packed: InnerPath, sha1: z.string().regex(/^[0-9a-f]{40}$/u) }),
  }).optional(),
  files: z.array(InnerPath).min(1),
})

/**
 * Name the file that describes the add-on for a system.
 * @param platform - the system.
 * @returns the forward-slash path below the folder of WASD Engine's own build.
 */
export function targetFile(platform: GameExportPlatform): string {
  return `targets/${platform}.json`
}

/**
 * Read the add-on for a system in the folder of WASD Engine's own build.
 * @param root - the absolute folder.
 * @param platform - the system.
 * @param build - Epic's id of the build that the add-on must be made for.
 * @returns the add-on, or undefined when there is none, or only one of another build.
 */
export async function readOwnTarget(root: string, platform: GameExportPlatform, build: string): Promise<OwnTarget | undefined> {
  const text = await readFile(join(root, targetFile(platform)), 'utf8').catch((_missing: unknown) => undefined)
  const parsed = Target.safeParse(text === undefined ? undefined : parseJson(text))
  if (!parsed.success || parsed.data.build !== build) return undefined
  const { id, gamePlugins, shaderPlugins, plugin, metal, web, files } = parsed.data
  return {
    id, gamePlugins: new Set(gamePlugins), shaderPlugins, files,
    ...plugin === undefined ? {} : { plugin }, ...metal === undefined ? {} : { metal }, ...web === undefined ? {} : { web },
  }
}
