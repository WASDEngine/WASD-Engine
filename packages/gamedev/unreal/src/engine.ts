/**
 * What an Unreal Engine is to WASD Engine: its own build (`own-build.ts`), the only one that it runs. It neither looks for
 * nor runs an engine that the user installed from Epic Games.
 * @module @deepseek-ai/dsh-unreal/src/engine
 */
import type { UnrealPlatform } from './platform.ts'

/** What WASD Engine's own build of Unreal Engine holds, as its `runtime.json` lists it. */
export interface OwnBuild {
  /** The build's version, such as `5.9.0-wasd.2`. */
  readonly release: string
  /** Every plugin of the build, by name. */
  readonly plugins: ReadonlySet<string>
  /** The plugins of the build with code that games load. */
  readonly runtimePlugins: ReadonlySet<string>
  /** The plugins whose code a packaged game's program holds; a game can use no other plugin with code for games. */
  readonly gamePlugins: ReadonlySet<string>
  /** The plugins of the game program whose shaders every game must bring, so that packaging turns them on while it cooks. */
  readonly shaderPlugins: readonly string[]
  /**
   * The answers to Unreal's questions about Xcode, which nothing in the build needs, for each way of handing shaders
   * to the graphics processor: absolute `Developer` folders, which `DEVELOPER_DIR` names. Absent on Windows.
   */
  readonly developerDirs?: { readonly Libraries: string; readonly Source: string }
}

/** WASD Engine's own build of Unreal Engine on this computer. */
export interface UnrealEngine {
  /** The kind of computer that it runs on. */
  readonly platform: UnrealPlatform
  /** The absolute folder that holds `Engine`. */
  readonly root: string
  /** The release of Unreal Engine that it is a build of, such as `5.9.0`. */
  readonly version: string
  /** Epic's id of the build, which WASD Engine's compiled plugin and the add-ons for other systems must match. */
  readonly build: string
  /** What it holds. */
  readonly own: OwnBuild
}

/**
 * The release of an engine without its patch, by which projects name it.
 * @param engine - the engine.
 * @returns `major.minor`, such as `5.9`.
 */
export function engineRelease(engine: UnrealEngine): string {
  return releaseOf(engine.version)
}

/**
 * The release of Unreal Engine that a version names, without its patch.
 * @param version - the version of an engine or of WASD Engine's own build, such as `5.9.0-wasd.2`.
 * @returns `major.minor`, such as `5.9`.
 */
export function releaseOf(version: string): string {
  return version.split('.').slice(0, 2).join('.')
}
