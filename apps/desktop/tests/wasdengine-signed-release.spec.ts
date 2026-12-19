/**
 * WASDEngine fork guard for notarized macOS releases without an update service: `DSH_DESKTOP_AUTO_UPDATE_ENV=none`
 * packages a signed build with no update feed or mandatory-update policy, the macOS lanes name their files after the
 * brand, a signed build carries every runtime that it ships from its pinned release, and official client builds carry the
 * WASD Engine title. `wasdengine/FORK.md` (repository root) runs this spec after every upstream merge.
 */

import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveClientBuildEnvironment } from '../../../scripts/client-build-environment.ts'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'
import { validateDesktopPackageEnvironment } from '../scripts/desktop-package-environment.mjs'
import { writeMacOSAppUpdateConfig } from '../scripts/macos-app-update-config.mjs'
import { packageMacOSArtifacts, type DesktopPrepackagedArtifact, type MacOSArtifactOperations } from '../scripts/package-macos.ts'
import { applyWasdengineBrand } from '../scripts/wasdengine-builder-config.mjs'
import { replacementManifest, type PinnedRuntime } from '../scripts/wasdengine-runtime-archive.ts'
import { checkWasdengineRuntimes, wasdengineRuntimeMismatches } from '../scripts/wasdengine-runtime-pins.ts'
import { NO_UPDATE_SERVICE, desktopUpdatesDisabled } from '../scripts/wasdengine-update-service.mjs'
import { WASDENGINE_DESKTOP_BRAND as BRAND } from '../src/wasdengine-brand.ts'

/** Signed release settings of a WASDEngine notarized build, without the update and policy settings upstream needs. */
const SIGNED_MACOS = {
  DSH_DESKTOP_APP_ID: BRAND.appId,
  DSH_DESKTOP_TARGET_PLATFORM: 'darwin',
  DSH_DESKTOP_TARGET_ARCH: 'arm64',
  DSH_DESKTOP_MACOS_SIGNING_IDENTITY: 'Example Company (TEAMID1234)',
  DSH_DESKTOP_MACOS_TEAM_ID: 'TEAMID1234',
  APPLE_KEYCHAIN_PROFILE: 'wasdengine-test',
  DSH_DESKTOP_AUTO_UPDATE_ENV: NO_UPDATE_SERVICE,
}

/** A signed App in the artifacts folder and a builder that writes only the DMG and the ZIP. */
async function signedApp(root: string) {
  const artifactsRoot = join(root, 'artifacts')
  const appPath = join(artifactsRoot, 'mac-arm64', `${BRAND.productName}.app`)
  await mkdir(join(appPath, 'Contents', 'Resources'), { recursive: true })
  await writeFile(join(appPath, 'payload'), 'signed content')
  const version = '0.1.0-rc'
  const base = `${BRAND.artifactBase}-${version}-mac-arm64`
  const apple: MacOSArtifactOperations = {
    copyApp: async (source, destination) => { await cp(source, destination, { recursive: true }) },
    notarize: async ({ appPath: path }) => { await writeFile(join(path, 'ticket'), 'accepted') },
    verifySignature: vi.fn(),
    verifyNotarization: vi.fn((path: string) => {
      if (!existsSync(join(path, 'ticket'))) throw new Error('missing App ticket')
    }),
  }
  const build = async (artifact: DesktopPrepackagedArtifact): Promise<void> => {
    await mkdir(artifact.output, { recursive: true })
    await writeFile(join(artifact.output, `${base}.${artifact.format}`), artifact.format)
  }
  return { request: { arch: 'arm64' as const, version, artifactsRoot, environment: SIGNED_MACOS }, appPath, apple, build, base }
}

describe('WASDEngine notarized macOS releases', () => {
  it('reads the switch from DSH_DESKTOP_AUTO_UPDATE_ENV', () => {
    expect(desktopUpdatesDisabled({ DSH_DESKTOP_AUTO_UPDATE_ENV: 'none' })).toBe(true)
    expect(desktopUpdatesDisabled({ DSH_DESKTOP_AUTO_UPDATE_ENV: ' none ' })).toBe(true)
    expect(desktopUpdatesDisabled({ DSH_DESKTOP_AUTO_UPDATE_ENV: 'test' })).toBe(false)
    expect(desktopUpdatesDisabled({})).toBe(false)
  })

  it('configures a signed, notarized build with no update feed or mandatory-update policy', () => {
    const config = applyWasdengineBrand(createElectronBuilderConfig(SIGNED_MACOS, 'darwin', 'arm64'))
    expect(config.publish).toBeNull()
    expect(config.extraMetadata).not.toHaveProperty('dshMandatoryUpdatePolicy')
    expect(config.mac.identity).toBe(SIGNED_MACOS.DSH_DESKTOP_MACOS_SIGNING_IDENTITY)
    expect(config.mac.notarize).toBe(true)
    expect(config.artifactName).toBe(`${BRAND.artifactBase}-\${version}-\${os}-\${arch}.\${ext}`)
  })

  it('validates a signed configuration that names no update or policy origin', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wasdengine-signed-release-'))
    try {
      const p12 = join(root, 'developer-id.p12')
      const key = join(root, 'AuthKey_TEST.p8')
      await writeFile(p12, 'p12')
      await writeFile(key, 'key')
      const environment: NodeJS.ProcessEnv = {
        ...SIGNED_MACOS, APPLE_KEYCHAIN_PROFILE: undefined, CSC_LINK: p12, CSC_KEY_PASSWORD: '',
        APPLE_API_KEY: key, APPLE_API_KEY_ID: 'ABCDE12345', APPLE_API_ISSUER: '00000000-0000-0000-0000-000000000000',
      }
      const target = { platform: 'darwin', arch: 'arm64' } as const
      expect(() => { validateDesktopPackageEnvironment(environment, target) }).not.toThrow()
      // Upstream's deployments still require their update origins.
      expect(() => { validateDesktopPackageEnvironment({ ...environment, DSH_DESKTOP_AUTO_UPDATE_ENV: 'test' }, target) }).toThrow()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('promotes only the brand-named DMG and ZIP of a build without an update service', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wasdengine-signed-release-'))
    try {
      const f = await signedApp(root)
      await packageMacOSArtifacts(f.request, f.build, f.apple)
      expect((await readdir(f.request.artifactsRoot)).sort()).toEqual([`${f.base}.dmg`, `${f.base}.zip`, 'mac-arm64'])
      expect(existsSync(join(f.appPath, 'ticket'))).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refuses an App that carries an update feed when the build has no update service', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wasdengine-signed-release-'))
    try {
      const f = await signedApp(root)
      await writeMacOSAppUpdateConfig(join(f.appPath, 'Contents', 'Resources'), { publicUrl: 'https://updates.example.com/feeds/mac-arm64/' }, 'wasdengine-desktop-updater')
      await expect(packageMacOSArtifacts(f.request, f.build, f.apple)).rejects.toThrow('carries an update feed')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('titles official client builds WASD Engine', () => {
    const environment = resolveClientBuildEnvironment({ DSH_CLIENT_COMMIT_HASH: 'abcdef0', DSH_CLIENT_VERSION: '0.1.0-rc' }, 'official')
    expect(environment.DSH_CLIENT_TITLE).toBe('WASD Engine')
  })
})

describe('the runtimes of a signed build', () => {
  const MAC = { platform: 'darwin', arch: 'arm64' }
  /** A runtime that a build ships, as Git will once its first release is pinned. */
  const SHIPPED: PinnedRuntime = {
    label: 'Sample', environmentPrefix: 'WASD_SAMPLE', packageName: '@deepseek-ai/dsh-sample', folder: 'runtime', version: '2.1-wasd.1',
    manifestSha256: '1'.repeat(64),
  }
  const roots: string[] = []
  afterEach(async () => {
    vi.restoreAllMocks()
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  })

  /** Write a prepared dsh tree for macOS that holds each runtime in the version given. */
  async function tree(versions: ReadonlyMap<PinnedRuntime, string>) {
    const root = await mkdtemp(join(tmpdir(), 'wasdengine-runtime-pins-'))
    roots.push(root)
    for (const [runtime, version] of versions) {
      const folder = join(root, 'node_modules', ...runtime.packageName.split('/'), runtime.folder, 'darwin-arm64')
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, 'runtime.json'), JSON.stringify({ format: 1, version, ...MAC }))
    }
    return root
  }

  const pinned = () => tree(new Map([[SHIPPED, SHIPPED.version]]))

  /** Write a local runtime folder, as `build.sh --out` does, holding a `manifest.json` of the given text and its SHA-256. */
  async function localBuild(manifest: string) {
    const folder = await mkdtemp(join(tmpdir(), 'wasdengine-runtime-out-'))
    roots.push(folder)
    await writeFile(join(folder, 'manifest.json'), manifest)
    return { folder, manifest: join(folder, 'manifest.json'), sha256: createHash('sha256').update(manifest).digest('hex') }
  }

  const UNSET = 'Unset WASD_SAMPLE_DIR, WASD_SAMPLE_MANIFEST_URL, WASD_SAMPLE_BUNDLE to package the pinned releases.'

  it('accepts a tree that holds every pinned runtime', async () => {
    await expect(checkWasdengineRuntimes(await pinned(), MAC, {}, [SHIPPED])).resolves.toBeUndefined()
  })

  it.each([{}, { DSH_DESKTOP_UNSIGNED: '0' }])('stops a signed build that lacks a pinned runtime or holds another version (%j)', async (env) => {
    const other = await tree(new Map([[SHIPPED, '2.0-wasd.1']]))
    expect(await wasdengineRuntimeMismatches(other, MAC, env, [SHIPPED])).toEqual([{ runtime: SHIPPED, shipped: '2.0-wasd.1' }])
    await expect(checkWasdengineRuntimes(other, MAC, env, [SHIPPED])).rejects.toThrow(
      `desktop runtime: a signed build ships every runtime from its pinned release, but it ships Sample 2.0-wasd.1, not the pinned ${SHIPPED.version}. ${UNSET}`)
    const none = await tree(new Map())
    expect(await wasdengineRuntimeMismatches(none, MAC, env, [SHIPPED])).toEqual([{ runtime: SHIPPED, shipped: undefined }])
    await expect(checkWasdengineRuntimes(none, MAC, env, [SHIPPED])).rejects.toThrow(
      `desktop runtime: a signed build ships every runtime from its pinned release, but it ships no Sample runtime, whose pinned version is ${SHIPPED.version}. ${UNSET}`)
  })

  it('names every runtime that differs from its pin, each with the variables that chose it', async () => {
    const second: PinnedRuntime = { ...SHIPPED, label: 'Second', packageName: '@deepseek-ai/dsh-second', environmentPrefix: 'WASD_SECOND' }
    const root = await tree(new Map([[second, '1.0']]))
    expect(await wasdengineRuntimeMismatches(root, MAC, {}, [SHIPPED, second])).toEqual([
      { runtime: SHIPPED, shipped: undefined }, { runtime: second, shipped: '1.0' },
    ])
  })

  it('stops a signed build that holds a pinned version from a local folder or a manifest URL without the pinned SHA-256', async () => {
    // build.sh builds the pinned version by default, so a leftover WASD_SAMPLE_DIR stages the pinned version from another manifest.
    const local = await localBuild(JSON.stringify({ format: 1, version: SHIPPED.version, artifacts: {} }))
    const url = 'https://example.com/runtime/manifest.json'
    const other = '0'.repeat(64)
    const root = await pinned()
    const cases = [
      [{ WASD_SAMPLE_DIR: local.folder }, { source: local.manifest, sha256: local.sha256 }, `whose SHA-256 ${local.sha256} is not the pinned ${SHIPPED.manifestSha256}`],
      [{ WASD_SAMPLE_MANIFEST_URL: url }, { source: url, sha256: undefined }, `which no WASD_SAMPLE_MANIFEST_SHA256 checked against the pinned ${SHIPPED.manifestSha256}`],
      [{ WASD_SAMPLE_MANIFEST_URL: url, WASD_SAMPLE_MANIFEST_SHA256: other }, { source: url, sha256: other }, `whose SHA-256 ${other} is not the pinned ${SHIPPED.manifestSha256}`],
    ] as const
    for (const [env, manifest, digest] of cases) {
      const mismatch = { runtime: SHIPPED, shipped: SHIPPED.version, manifest }
      expect(await wasdengineRuntimeMismatches(root, MAC, env, [SHIPPED])).toEqual([mismatch])
      await expect(checkWasdengineRuntimes(root, MAC, env, [SHIPPED])).rejects.toThrow(
        `desktop runtime: a signed build ships every runtime from its pinned release, but it ships Sample ${SHIPPED.version} from the manifest `
        + `${manifest.source}, ${digest}. ${UNSET}`)
    }
  })

  it('accepts a local folder or a manifest URL with the pinned manifest, and reads no manifest of a runtime left out', async () => {
    const local = await localBuild(JSON.stringify({ format: 1, version: SHIPPED.version, artifacts: {} }))
    // A runtime pinned to the local folder's manifest, as a copy of its release's files would be.
    const copied: PinnedRuntime = { ...SHIPPED, manifestSha256: local.sha256 }
    const root = await pinned()
    expect(await wasdengineRuntimeMismatches(root, MAC, { WASD_SAMPLE_DIR: local.folder }, [copied])).toEqual([])
    const url = { WASD_SAMPLE_MANIFEST_URL: 'https://example.com/runtime/manifest.json', WASD_SAMPLE_MANIFEST_SHA256: SHIPPED.manifestSha256 }
    expect(await wasdengineRuntimeMismatches(root, MAC, url, [SHIPPED])).toEqual([])
    const missing = join(local.folder, 'missing')
    expect(await replacementManifest(SHIPPED, { WASD_SAMPLE_DIR: missing, WASD_SAMPLE_BUNDLE: '0' })).toBeUndefined()
    expect(await wasdengineRuntimeMismatches(await tree(new Map()), MAC, { WASD_SAMPLE_DIR: missing }, [SHIPPED])).toEqual([
      { runtime: SHIPPED, shipped: undefined },
    ])
  })

  it('lets an unsigned build continue with a warning for a runtime from another manifest', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const local = await localBuild(JSON.stringify({ format: 1, version: SHIPPED.version, artifacts: {} }))
    const env = { DSH_DESKTOP_UNSIGNED: '1', WASD_SAMPLE_DIR: local.folder }
    await expect(checkWasdengineRuntimes(await pinned(), MAC, env, [SHIPPED])).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledExactlyOnceWith(`desktop runtime: this unsigned build continues, but it ships Sample ${SHIPPED.version} `
      + `from the manifest ${local.manifest}, whose SHA-256 ${local.sha256} is not the pinned ${SHIPPED.manifestSha256}; a signed build stops here`)
  })

  it('lets an unsigned build continue with a warning for a runtime that differs from its pin', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(checkWasdengineRuntimes(await tree(new Map()), MAC, { DSH_DESKTOP_UNSIGNED: '1' }, [SHIPPED])).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledExactlyOnceWith('desktop runtime: this unsigned build continues, but it ships no Sample runtime, '
      + `whose pinned version is ${SHIPPED.version}; a signed build stops here`)
  })

  it('rejects a runtime record that names no version', async () => {
    const root = await pinned()
    const folder = join(root, 'node_modules', '@deepseek-ai', 'dsh-sample', 'runtime', 'darwin-arm64')
    await writeFile(join(folder, 'runtime.json'), JSON.stringify({ format: 1 }))
    await expect(checkWasdengineRuntimes(root, MAC, { DSH_DESKTOP_UNSIGNED: '1' }, [SHIPPED])).rejects.toThrow(
      `desktop runtime: the Sample runtime in ${folder} names no version`)
  })

  it('checks the pins after the last change to the copied modules and before signing', async () => {
    const prepare = await readFile(new URL('../scripts/prepare-dsh.ts', import.meta.url), 'utf8')
    const check = prepare.indexOf("'runtime:wasdengine-pins', () => checkWasdengineRuntimes(DSH_OUTPUT_ROOT, target, process.env)")
    expect(check).toBeGreaterThan(prepare.indexOf("'runtime:materialize-modules'"))
    expect(check).toBeGreaterThan(prepare.lastIndexOf('() => stage'))
    expect(check).toBeLessThan(prepare.indexOf("'sign:dsh-native'"))
  })
})
