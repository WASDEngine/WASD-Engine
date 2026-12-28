/** Apply the WASDEngine product identity, the unpacked Git runtime, Unreal Engine plugin source, and plugin assets, the game layer module, and the Web check bundle to the ordinary Desktop release configuration. */

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WASDENGINE_DESKTOP_BRAND as BRAND } from '../src/wasdengine-brand.ts'
import { createWebCheckHelper } from './wasdengine-web-check-helper.ts'
import { githubUpdateFeedUrl } from './wasdengine-update-service.mjs'

/** Start of upstream's packaged file names, which `applyWasdengineBrand` replaces with `WASDENGINE_DESKTOP_BRAND.artifactBase`. */
const UPSTREAM_ARTIFACT_PREFIX = 'deepseek-harness-'

/**
 * Resolve one brand file named relative to the Desktop application directory.
 * @param {string} path - Path relative to `apps/desktop`, as `WASDENGINE_DESKTOP_BRAND.icons` names it.
 * @returns {string} Absolute path.
 */
export function wasdengineBrandFile(path) {
  return fileURLToPath(new URL(`../${path}`, import.meta.url))
}

/**
 * Name the brand product in the Windows installer text, where upstream names DeepSeek Harness.
 * @param {import('./installer-locales.mjs').InstallerLocale[]} locales - Resources from `readInstallerLocales`.
 * @returns {import('./installer-locales.mjs').InstallerLocale[]} Copies whose installer and uninstaller text name `WASDENGINE_DESKTOP_BRAND.productName`.
 */
export function brandInstallerLocales(locales) {
  const rename = (/** @type {Record<string, string>} */ messages) => Object.fromEntries(Object.entries(messages)
    .map(([key, text]) => [key, text.replaceAll('DeepSeek Harness', BRAND.productName)]))
  return locales.map(locale => ({ ...locale, strings: rename(locale.strings), uninstaller: rename(locale.uninstaller) }))
}

/** `asarUnpack` pattern of the Git runtime that `wasdengine-git.ts` ships in the `@deepseek-ai/dsh-git-runtime` package. */
export const GIT_ASAR_UNPACK = '**/node_modules/@deepseek-ai/dsh-git-runtime/runtime/**/*'

/**
 * Keep the shipped Git runtime on disk, outside `app.asar`: Git starts as a process and starts its transports and
 * reads its templates by path, which none of them can do inside the archive.
 * @template {{ readonly asarUnpack: readonly string[] }} T
 * @param {T} config - Configuration from `createElectronBuilderConfig` or another `applyWasdengine*` function.
 * @returns {T} A new configuration whose `asarUnpack` also lists the runtime folder.
 */
export function applyWasdengineGit(config) {
  return { ...config, asarUnpack: [...config.asarUnpack, GIT_ASAR_UNPACK] }
}

/** `asarUnpack` pattern of the source of WASD Engine's plugin for Unreal Engine, which is part of the Unreal plugin package. */
export const UNREAL_PLUGIN_ASAR_UNPACK = '**/node_modules/@deepseek-ai/dsh-unreal/plugin/**/*'

/**
 * Keep the shipped source of the plugin for Unreal Engine on disk, outside `app.asar`, where the Unreal plugin reads it:
 * by its digest it finds the compiled plugin of WASD Engine's own build, and it hands the Python scripts to the editor.
 * @template {{ readonly asarUnpack: readonly string[] }} T
 * @param {T} config - Configuration from `createElectronBuilderConfig` or another `applyWasdengine*` function.
 * @returns {T} A new configuration whose `asarUnpack` also lists the plugin's folder.
 */
export function applyWasdengineUnrealPlugin(config) {
  return { ...config, asarUnpack: [...config.asarUnpack, UNREAL_PLUGIN_ASAR_UNPACK] }
}

/** `asarUnpack` pattern of the pictures, sounds, and fonts that packages publish as `./assets/*` for the app's pages. */
export const PLUGIN_ASSETS_ASAR_UNPACK = '**/node_modules/@deepseek-ai/*/lib/assets/**/*'

/**
 * Keep the assets of plugin packages on disk, outside `app.asar`: the Host streams them to the app's pages, and Electron
 * streams a file inside the archive from a temporary copy, which it makes once and uses until the app quits, although
 * macOS deletes temporary files after three days.
 * @template {{ readonly asarUnpack: readonly string[] }} T
 * @param {T} config - Configuration from `createElectronBuilderConfig` or another `applyWasdengine*` function.
 * @returns {T} A new configuration whose `asarUnpack` also lists the packages' asset folders.
 */
export function applyWasdenginePluginAssets(config) {
  return { ...config, asarUnpack: [...config.asarUnpack, PLUGIN_ASSETS_ASAR_UNPACK] }
}

/**
 * Add the Web check bundle of `src/wasdengine-web-check-helper.ts` to a packaged macOS application, after the
 * configuration's own `afterPack` hook and before electron-builder signs the application, which signs the bundle
 * with the application's other helpers. Other platforms' packages are unchanged.
 * @template {{ readonly afterPack?: unknown }} T
 * @param {T} config - Configuration from `createElectronBuilderConfig` or another `applyWasdengine*` function.
 * @returns {T} A new configuration whose `afterPack` hook also creates the bundle in a macOS application.
 * @throws {Error} When `afterPack` names a module instead of being a function.
 */
export function applyWasdengineWebCheckHelper(config) {
  const previous = config.afterPack
  if (previous !== undefined && previous !== null && typeof previous !== 'function') {
    throw new Error('WASDEngine desktop: afterPack names a module; applyWasdengineWebCheckHelper wraps a function')
  }
  return {
    ...config,
    afterPack: async context => {
      if (typeof previous === 'function') await previous(context)
      if (context.electronPlatformName !== 'darwin') return
      const { productFilename, macBundleIdentifier } = context.packager.appInfo
      createWebCheckHelper(join(context.appOutDir, `${productFilename}.app`), {
        productName: BRAND.productName,
        executable: productFilename,
        bundleId: `${macBundleIdentifier}.helper.WebCheck`,
      })
    },
  }
}

/** The game layer module that `wasdengine-game-layer.ts` builds beside the main bundle, as electron-builder names it. */
export const GAME_LAYER_FILE = 'lib/wasdengine-game-layer.node'

/**
 * Ship the game layer module beside the main bundle, outside `app.asar`, where the main process loads it as a native
 * module. The packaged files list it before the dsh trees that end the list.
 * @template {{ readonly files: readonly (string | object)[], readonly asarUnpack: readonly string[] }} T
 * @param {T} config - Configuration from `createElectronBuilderConfig` or another `applyWasdengine*` function.
 * @returns {T} A new configuration whose `files` and `asarUnpack` also list the module.
 */
export function applyWasdengineGameLayer(config) {
  const trees = config.files.findIndex(entry => typeof entry !== 'string')
  const at = trees < 0 ? config.files.length : trees
  return {
    ...config,
    files: [...config.files.slice(0, at), GAME_LAYER_FILE, ...config.files.slice(at)],
    asarUnpack: [...config.asarUnpack, GAME_LAYER_FILE],
  }
}

/**
 * Replace the product identity in one electron-builder configuration: the product and bundle
 * names, the packaged manifest `productName` and `author`, which move Electron's data directory
 * and set the Windows publisher, its `description`, which electron-builder writes as the Windows
 * installer's and uninstaller's file description that Task Manager shows, the Start menu and desktop
 * shortcuts' tooltip, and the uninstall entry's comments, the deep-link scheme, the icons, the
 * microphone prompt, and the start of the packaged file names. The application identifier stays
 * `DSH_DESKTOP_APP_ID`; unsigned local builds set the WASDEngine one.
 * @param {object} config - Configuration from `createElectronBuilderConfig`.
 * @returns {object} A new configuration that keeps every hook and packaging rule of `config`.
 * @throws {Error} When the configuration builds a Linux package, when the application identifier is
 * DeepSeek's, when the configuration embeds an update feed other than the GitHub releases feed of
 * `WASDENGINE_DESKTOP_BRAND.releaseRepository`, or when upstream no longer ships the About panel icon
 * or the file name start that this function replaces.
 */
export function applyWasdengineBrand(config) {
  // Upstream names the AppImage tools for a Linux package alone.
  if (config.toolsets?.appimage !== undefined) {
    throw new Error('WASDEngine desktop: WASD Engine has no Linux app; a Linux package would share the executable name, '
      + 'the command launcher, and the data folder of DeepSeek Harness. Package for macOS or Windows')
  }
  if (/^com\.deepseek(?:\.|$)/iu.test(config.appId)) {
    throw new Error(`WASDEngine desktop: application identifier ${config.appId} belongs to DeepSeek; set DSH_DESKTOP_APP_ID to a WASDEngine identifier such as ${BRAND.appId}`)
  }
  for (const provider of config.publish ?? []) {
    if (provider.provider === 'generic' && provider.url === githubUpdateFeedUrl()) continue
    throw new Error(`WASDEngine desktop: this build would embed the update feed ${provider.url}; WASDEngine publishes updates `
      + `only through ${githubUpdateFeedUrl()}, so set DSH_DESKTOP_AUTO_UPDATE_ENV to github or none`)
  }
  if (!config.extraResources.some(resource => resource.to === 'icon.png')) {
    throw new Error('WASDEngine desktop: the upstream configuration no longer ships icon.png; update applyWasdengineBrand')
  }
  if (!config.artifactName.startsWith(UPSTREAM_ARTIFACT_PREFIX)) {
    throw new Error(`WASDEngine desktop: the upstream artifactName ${config.artifactName} no longer starts with ${UPSTREAM_ARTIFACT_PREFIX}; update applyWasdengineBrand`)
  }
  const resourceIcons = { 'icon.png': wasdengineBrandFile(BRAND.icons.windows), 'tray.ico': wasdengineBrandFile(BRAND.icons.tray) }
  return {
    ...config,
    productName: BRAND.productName,
    artifactName: `${BRAND.artifactBase}-${config.artifactName.slice(UPSTREAM_ARTIFACT_PREFIX.length)}`,
    protocols: [{ name: BRAND.productName, schemes: [BRAND.urlScheme] }],
    extraMetadata: {
      ...config.extraMetadata,
      name: BRAND.packageName,
      productName: BRAND.productName,
      description: BRAND.productName,
      author: { name: BRAND.publisher },
    },
    extraResources: config.extraResources.map(resource => Object.hasOwn(resourceIcons, resource.to)
      ? { ...resource, from: resourceIcons[resource.to] }
      : resource),
    mac: {
      ...config.mac,
      icon: wasdengineBrandFile(BRAND.icons.macOS),
      extendInfo: { ...config.mac.extendInfo, NSMicrophoneUsageDescription: BRAND.microphoneUsage },
    },
    win: { ...config.win, icon: wasdengineBrandFile(BRAND.icons.windows) },
  }
}
