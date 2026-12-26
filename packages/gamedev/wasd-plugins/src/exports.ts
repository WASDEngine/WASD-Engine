/**
 * Builds a project exports for the user to share or upload anywhere, beside the desktop builds of `release.ts`: the
 * Web build packed into one ZIP file for game sites such as itch.io (`.wasdengine/web-zip/`), and the mobile builds
 * (`.wasdengine/mobile/<platform>/`), an Android APK and an iOS Xcode project.
 * @module @deepseek-ai/dsh-wasd-plugins/src/exports
 */
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { GameZipRequest, GodotMobilePlatform, GodotWebExport } from '@deepseek-ai/dsh-godot'
import { STATE_DIR } from './state.ts'
import type { WasdWebZip } from './types.ts'

/** The mobile builds' folder inside {@link STATE_DIR}, which holds one folder per platform. */
export const MOBILE_BUILD_DIR = 'mobile'

/** The folder inside {@link STATE_DIR} of the Web build's ZIP file. */
export const WEB_ZIP_DIR = 'web-zip'

/** The mobile platforms an export builds for, in the order they build. */
export const MOBILE_PLATFORMS: readonly GodotMobilePlatform[] = ['android', 'ios']

/** The mobile platforms' names as results write them. */
export const MOBILE_PLATFORM_NAMES: Readonly<Record<GodotMobilePlatform, string>> = { android: 'Android', ios: 'iOS' }

/**
 * Pack files of a build into one new ZIP file, as the Godot plugin's `writeZip` does.
 * @param request - the files, and the ZIP file's path.
 * @param signal - cancellation.
 * @returns the ZIP file's size in bytes.
 */
export type WriteZip = (request: GameZipRequest, signal: AbortSignal) => Promise<number>

/**
 * Pack a Web build into one ZIP file named after the game, with `index.html` at its root, as game sites take an HTML5
 * game: `.wasdengine/web-zip/<game>.zip`, which replaces the folder's earlier archive.
 * @param exported - the Web export.
 * @param writeZip - writes the archive.
 * @param signal - cancellation; a cancelled archive is deleted.
 * @returns the archive.
 */
export async function zipWebBuild(exported: GodotWebExport, writeZip: WriteZip, signal: AbortSignal): Promise<WasdWebZip> {
  const folder = join(exported.projectDir, STATE_DIR, WEB_ZIP_DIR)
  await rm(folder, { recursive: true, force: true })
  await mkdir(folder, { recursive: true })
  const file = join(folder, `${exported.fileName}.zip`)
  try {
    const bytes = await writeZip({ folder: exported.outputDir, files: exported.files.map(entry => entry.path), destination: file }, signal)
    return { file, bytes }
  } catch (error) {
    await rm(file, { force: true })
    throw error
  }
}
