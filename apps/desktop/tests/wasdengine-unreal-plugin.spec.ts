/** The Desktop app ships the source of WASD Engine's plugin for Unreal Engine as files on disk, by which it finds the compiled plugin. */
import { readFile } from 'node:fs/promises'
import { expect, it, vi } from 'vitest'
import { localUnsignedPackageEnvironment } from '../scripts/desktop-package-environment.mjs'
import { applyWasdengineUnrealPlugin, UNREAL_PLUGIN_ASAR_UNPACK } from '../scripts/wasdengine-builder-config.mjs'
import { GITHUB_UPDATE_SERVICE } from '../scripts/wasdengine-update-service.mjs'

it('keeps the source of the Unreal Engine plugin outside app.asar, in the folder of its package, in the ordinary release entry', async () => {
  expect(applyWasdengineUnrealPlugin({ asarUnpack: ['first'] })).toEqual({ asarUnpack: ['first', UNREAL_PLUGIN_ASAR_UNPACK] })
  expect(UNREAL_PLUGIN_ASAR_UNPACK).toBe('**/node_modules/@deepseek-ai/dsh-unreal/plugin/**/*')
  const unreal = JSON.parse(await readFile(new URL('../../../packages/gamedev/unreal/package.json', import.meta.url), 'utf8')) as { name: string; files: string[] }
  expect(unreal.name).toBe('@deepseek-ai/dsh-unreal')
  expect(unreal.files).toEqual(expect.arrayContaining(['plugin/*.uplugin', 'plugin/Content/Python/*.py', 'plugin/Source']))
  const { default: createReleaseConfig } = await import('../electron-builder.config.mjs')
  for (const target of [
    { DSH_DESKTOP_TARGET_PLATFORM: 'darwin', DSH_DESKTOP_TARGET_ARCH: 'arm64' },
    { DSH_DESKTOP_TARGET_PLATFORM: 'win32', DSH_DESKTOP_TARGET_ARCH: 'x64', DSH_DESKTOP_AUTO_UPDATE_ENV: GITHUB_UPDATE_SERVICE },
  ]) {
    for (const [name, value] of Object.entries({ ...localUnsignedPackageEnvironment({}), ...target })) vi.stubEnv(name, value)
    try {
      expect(createReleaseConfig().asarUnpack, target.DSH_DESKTOP_TARGET_PLATFORM).toContain(UNREAL_PLUGIN_ASAR_UNPACK)
    } finally { vi.unstubAllEnvs() }
  }
})
