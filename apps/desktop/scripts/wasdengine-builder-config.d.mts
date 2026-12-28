import type { DesktopElectronBuilderConfig } from '../electron-builder.config.mjs'
import type { InstallerLocale } from './installer-locales.mjs'

/** An ordinary release configuration with the WASDEngine product identity applied. */
export type WasdengineElectronBuilderConfig = Omit<DesktopElectronBuilderConfig, 'protocols' | 'extraMetadata' | 'mac' | 'win'> & {
  readonly productName: string
  readonly protocols: readonly [{ readonly name: string; readonly schemes: readonly [string] }]
  readonly extraMetadata: DesktopElectronBuilderConfig['extraMetadata'] & {
    readonly name: string
    readonly productName: string
    readonly description: string
    readonly author: { readonly name: string }
  }
  readonly mac: DesktopElectronBuilderConfig['mac'] & { readonly icon: string }
  readonly win: DesktopElectronBuilderConfig['win'] & { readonly icon: string }
}

/**
 * Resolve one brand file named relative to the Desktop application directory.
 * @param path - Path relative to `apps/desktop`, as `WASDENGINE_DESKTOP_BRAND.icons` names it.
 * @returns Absolute path.
 */
export function wasdengineBrandFile(path: string): string

/**
 * Name the brand product in the Windows installer text, where upstream names DeepSeek Harness.
 * @param locales - Resources from `readInstallerLocales`.
 * @returns Copies whose installer and uninstaller text name `WASDENGINE_DESKTOP_BRAND.productName`.
 */
export function brandInstallerLocales(locales: InstallerLocale[]): InstallerLocale[]

/** `asarUnpack` pattern of the Git runtime that `wasdengine-git.ts` ships in the `@deepseek-ai/dsh-git-runtime` package. */
export const GIT_ASAR_UNPACK: string

/**
 * Keep the shipped Git runtime on disk, outside `app.asar`: Git starts as a process and starts its transports and
 * reads its templates by path, which none of them can do inside the archive.
 * @param config - Configuration from `createElectronBuilderConfig` or another `applyWasdengine*` function.
 * @returns A new configuration whose `asarUnpack` also lists the runtime folder.
 */
export function applyWasdengineGit<T extends { readonly asarUnpack: readonly string[] }>(config: T): T

/** `asarUnpack` pattern of the source of WASD Engine's plugin for Unreal Engine, which is part of the Unreal plugin package. */
export const UNREAL_PLUGIN_ASAR_UNPACK: string

/**
 * Keep the shipped source of the plugin for Unreal Engine on disk, outside `app.asar`, where the Unreal plugin reads it:
 * by its digest it finds the compiled plugin of WASD Engine's own build, and it hands the Python scripts to the editor.
 * @param config - Configuration from `createElectronBuilderConfig` or another `applyWasdengine*` function.
 * @returns A new configuration whose `asarUnpack` also lists the plugin's folder.
 */
export function applyWasdengineUnrealPlugin<T extends { readonly asarUnpack: readonly string[] }>(config: T): T

/** `asarUnpack` pattern of the pictures, sounds, and fonts that packages publish as `./assets/*` for the app's pages. */
export const PLUGIN_ASSETS_ASAR_UNPACK: string

/**
 * Keep the assets of plugin packages on disk, outside `app.asar`: the Host streams them to the app's pages, and Electron
 * streams a file inside the archive from a temporary copy, which it makes once and uses until the app quits, although
 * macOS deletes temporary files after three days.
 * @param config - Configuration from `createElectronBuilderConfig` or another `applyWasdengine*` function.
 * @returns A new configuration whose `asarUnpack` also lists the packages' asset folders.
 */
export function applyWasdenginePluginAssets<T extends { readonly asarUnpack: readonly string[] }>(config: T): T

/** The game layer module that `wasdengine-game-layer.ts` builds beside the main bundle, as electron-builder names it. */
export const GAME_LAYER_FILE: string

/**
 * Add the Web check bundle of `src/wasdengine-web-check-helper.ts` to a packaged macOS application, after the
 * configuration's own `afterPack` hook and before electron-builder signs the application, which signs the bundle
 * with the application's other helpers. Other platforms' packages are unchanged.
 * @param config - Configuration from `createElectronBuilderConfig` or another `applyWasdengine*` function.
 * @returns A new configuration whose `afterPack` hook also creates the bundle in a macOS application.
 * @throws When `afterPack` names a module instead of being a function.
 */
export function applyWasdengineWebCheckHelper<T extends { readonly afterPack?: unknown }>(config: T): T

/**
 * Ship the game layer module beside the main bundle, outside `app.asar`, where the main process loads it as a native
 * module. The packaged files list it before the dsh trees that end the list.
 * @param config - Configuration from `createElectronBuilderConfig` or another `applyWasdengine*` function.
 * @returns A new configuration whose `files` and `asarUnpack` also list the module.
 */
export function applyWasdengineGameLayer<T extends { readonly files: readonly (string | object)[]; readonly asarUnpack: readonly string[] }>(config: T): T

/**
 * Replace the product identity in one electron-builder configuration: the product and bundle
 * names, the packaged manifest `name`, `productName`, `description`, and `author`, the deep-link
 * scheme, the icons, the microphone prompt, and the start of the packaged file names. The
 * description is what Windows shows as the installer's file description in Task Manager and as the
 * tooltip of the Start menu and desktop shortcuts.
 * @param config - Configuration from `createElectronBuilderConfig`.
 * @returns A new configuration that keeps every hook and packaging rule of `config`.
 * @throws When the configuration builds a Linux package, when the application identifier is
 * DeepSeek's, when the configuration embeds an update feed other than the GitHub releases feed of
 * `WASDENGINE_DESKTOP_BRAND.releaseRepository`, or when upstream no longer ships the About panel icon
 * or the file name start that this function replaces.
 */
export function applyWasdengineBrand(config: DesktopElectronBuilderConfig): WasdengineElectronBuilderConfig
