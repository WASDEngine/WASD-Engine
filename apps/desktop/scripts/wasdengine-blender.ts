/**
 * The Blender runtime that the Blender plugin downloads, a Python with Blender's bpy module (fork-owned;
 * `wasdengine/FORK.md` lists the fork changes). The Desktop app ships without it (`wasdengine-downloaded-tools.ts`):
 * after the app's first start, the plugin installs the release that its `runtimeVersion`, `runtimeManifestUrl`, and
 * `runtimeManifestSha256` defaults pin, and {@link BLENDER_RUNTIME} names the same one. `stageBlenderRuntime` puts it
 * into a source checkout's `packages/gamedev/blender/runtime/<platform>-<arch>/` folder for the end-to-end suites
 * (`wasdengine-e2e-runtimes.ts`), and `blenderReleaseProblems` checks before a Desktop release that it installs.
 *
 * The runtime comes from a release manifest that `.github/workflows/wasd-blender.yml` publishes, by default the one the
 * Blender plugin's `runtimeManifestUrl` names, or from a `wasdengine/blender/build.sh --out` folder. The archive must
 * match the manifest's size and SHA-256, and its `runtime.json` must name the manifest's runtime and bpy versions and
 * the target's platform and architecture, name a Python program that the archive holds, and list every unpacked file,
 * and only those, with its SHA-256.
 *
 * Environment: `WASD_BLENDER_DIR` names a local folder holding `manifest.json` and its archives;
 * `WASD_BLENDER_MANIFEST_URL` replaces the default manifest.
 *
 * `.github/workflows/wasd-desktop-windows.yml` imports this module with plain Node before it installs dependencies, so
 * the module and those it imports use only Node's built-in modules.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isRecord, parseRuntimeArchive, placeRuntimeArchive, runtimeReleaseProblems, verifyListedFiles, type PinnedRuntime, type PlacedRuntime,
  type RuntimeArchive, type RuntimeKind, type RuntimeTarget,
} from './wasdengine-runtime-archive.ts'

/**
 * The Blender runtime that the app downloads, at the version that `wasdengine/blender/build.sh` builds by default;
 * `wasdengine-blender.spec.ts` keeps it equal to the Blender plugin's defaults.
 */
export const BLENDER_RUNTIME: PinnedRuntime = {
  label: 'Blender', environmentPrefix: 'WASD_BLENDER', packageName: '@deepseek-ai/dsh-blender', folder: 'runtime', version: '5.3.1-wasd.1',
  manifestSha256: '217e91216fe01908fda4f6b359b7a3f5c48ce73b412f6e60cb1b300137bc37b7',
}

/** The Blender plugin's default `runtimeManifestUrl`; `wasdengine-blender.spec.ts` keeps the two equal. */
export const BLENDER_MANIFEST_URL = `https://github.com/WASDEngine/WASD-Engine/releases/download/blender-${BLENDER_RUNTIME.version}/manifest.json`

/** A format 1 Blender runtime manifest, as `wasdengine/blender/runtime.py` writes it. */
interface Manifest {
  readonly version: string
  readonly bpy: string
  readonly artifacts: Readonly<Record<string, RuntimeArchive>>
}

const BLENDER: RuntimeKind<RuntimeArchive, Manifest> = {
  ...BLENDER_RUNTIME,
  manifestUrl: BLENDER_MANIFEST_URL,
  remedy: 'Publish the runtime with .github/workflows/wasd-blender.yml, or set WASD_BLENDER_DIR to a '
    + 'wasdengine/blender/build.sh --out folder.',
  parseManifest(value, source) {
    if (!isRecord(value) || value.format !== 1 || typeof value.version !== 'string' || typeof value.bpy !== 'string' || !isRecord(value.artifacts)) {
      throw new Error(`desktop runtime: the Blender manifest ${source} is not a format 1 runtime manifest`)
    }
    const artifacts: Record<string, RuntimeArchive> = {}
    for (const [key, entry] of Object.entries(value.artifacts)) {
      const artifact = parseRuntimeArchive(entry)
      if (artifact === undefined) throw new Error(`desktop runtime: the Blender manifest ${source} lists an invalid ${key} archive`)
      artifacts[key] = artifact
    }
    return { version: value.version, bpy: value.bpy, artifacts }
  },
  async verify(directory, manifest, _artifact, target) {
    let record: unknown
    try {
      record = JSON.parse(await readFile(join(directory, 'runtime.json'), 'utf8'))
    } catch (error) {
      throw new Error('desktop runtime: the Blender archive has no readable runtime.json', { cause: error })
    }
    const key = `${target.platform}-${target.arch}`
    if (!isRecord(record) || record.format !== 1 || record.version !== manifest.version || record.bpy !== manifest.bpy
      || record.platform !== target.platform || record.arch !== target.arch || !isRecord(record.sha256)
      || typeof record.python !== 'string' || typeof record.executable !== 'string') {
      throw new Error(`desktop runtime: the Blender archive's runtime.json does not describe ${manifest.version} for ${key}`)
    }
    const files = await verifyListedFiles(directory, record.sha256, 'Blender')
    if (!files.includes(record.executable)) {
      throw new Error(`desktop runtime: the Blender archive's runtime.json names ${record.executable}, which it does not hold`)
    }
    return [record.executable]
  },
  describe: manifest => `Blender runtime ${manifest.version} (bpy ${manifest.bpy})`,
}

/**
 * Put the Blender runtime of a platform into a tree's Blender plugin package.
 * @param root - Tree whose `node_modules` holds the Blender plugin package.
 * @param target - Platform and architecture of the runtime.
 * @param env - Environment that selects the runtime source.
 * @returns The runtime in the package, or undefined when the manifest has no build for the target.
 * @throws When the manifest cannot be read, the tree has no Blender plugin package, or the archive or its files fail
 * verification.
 */
export async function stageBlenderRuntime(
  root: string, target: RuntimeTarget, env: NodeJS.ProcessEnv = process.env,
): Promise<PlacedRuntime | undefined> {
  return await placeRuntimeArchive(BLENDER, root, target, env)
}

/**
 * List what keeps the pinned Blender release from installing on the platforms that the Desktop app is released for.
 * @param env - Environment that selects another runtime source than the pinned release, as for {@link stageBlenderRuntime}.
 * @returns Problems, empty when the runtime downloads and unpacks as pinned for every one of those platforms.
 */
export async function blenderReleaseProblems(env: NodeJS.ProcessEnv = {}): Promise<string[]> {
  return await runtimeReleaseProblems(BLENDER, env)
}
