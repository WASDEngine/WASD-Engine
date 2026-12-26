/**
 * Check that a signed build of the Desktop app carries the runtimes that it ships from their pinned releases. Git is
 * the one that it ships (`wasdengine-git.ts`); the app downloads its other tools (`wasdengine-downloaded-tools.ts`).
 */

import { GIT_RUNTIME } from './wasdengine-git.ts'
import {
  replacementManifest, shippedRuntimeVersion, type PinnedRuntime, type ReplacementManifest, type RuntimeTarget,
} from './wasdengine-runtime-archive.ts'

/** The runtimes that every signed build ships, in the order of their staging steps in `prepare-dsh.ts`. */
export const WASDENGINE_PINNED_RUNTIMES: readonly PinnedRuntime[] = [GIT_RUNTIME]

/** A pinned runtime that a prepared tree lacks, holds in another version, or holds from another manifest than its pin. */
export interface WasdengineRuntimeMismatch {
  readonly runtime: PinnedRuntime
  /** Version that the tree holds; undefined when it holds none. */
  readonly shipped: string | undefined
  /** For a runtime that the tree holds in its pinned version, the manifest that staging read in place of the pinned one. */
  readonly manifest?: ReplacementManifest
}

/**
 * Compare the runtimes in a prepared tree with their pins.
 * @param root - Prepared `dsh` output root, after the runtime staging steps.
 * @param target - Packaged platform and architecture.
 * @param env - Environment that selected the sources of the staged runtimes.
 * @param runtimes - The pinned runtimes.
 * @returns Each runtime that the tree lacks, holds in another version than its pin, or holds in its pinned version from
 *   a replacement manifest without the pinned SHA-256; empty when it holds every runtime from its pinned release.
 * @throws When a runtime's record in the tree is not JSON or names no version, or a local folder's manifest cannot be
 *   read.
 */
export async function wasdengineRuntimeMismatches(
  root: string, target: RuntimeTarget, env: NodeJS.ProcessEnv, runtimes: readonly PinnedRuntime[] = WASDENGINE_PINNED_RUNTIMES,
): Promise<WasdengineRuntimeMismatch[]> {
  const mismatches: WasdengineRuntimeMismatch[] = []
  for (const runtime of runtimes) {
    const shipped = await shippedRuntimeVersion(root, runtime, target)
    if (shipped !== runtime.version) {
      mismatches.push({ runtime, shipped })
      continue
    }
    const manifest = await replacementManifest(runtime, env)
    if (manifest !== undefined && manifest.sha256 !== runtime.manifestSha256) mismatches.push({ runtime, shipped, manifest })
  }
  return mismatches
}

function mismatchText({ runtime, shipped, manifest }: WasdengineRuntimeMismatch): string {
  if (shipped === undefined) return `it ships no ${runtime.label} runtime, whose pinned version is ${runtime.version}`
  if (manifest === undefined) return `it ships ${runtime.label} ${shipped}, not the pinned ${runtime.version}`
  const digest = manifest.sha256 === undefined
    ? `which no ${runtime.environmentPrefix}_MANIFEST_SHA256 checked against the pinned ${runtime.manifestSha256}`
    : `whose SHA-256 ${manifest.sha256} is not the pinned ${runtime.manifestSha256}`
  return `it ships ${runtime.label} ${shipped} from the manifest ${manifest.source}, ${digest}`
}

/**
 * The `runtime:wasdengine-pins` step of `prepare-dsh.ts`, after the runtime staging steps and before signing. A signed
 * build stops unless the tree holds every pinned runtime in its pinned version, staged from the manifest whose SHA-256
 * the pin names, so a stale `WASD_<RUNTIME>_DIR`, `WASD_<RUNTIME>_MANIFEST_URL`, or `WASD_<RUNTIME>_BUNDLE=0` in the
 * shell cannot put another runtime, or none, into a release, a local build of the pinned version included: a local
 * folder passes only with the pinned release's `manifest.json`, and a manifest URL only with
 * `WASD_<RUNTIME>_MANIFEST_SHA256` set to the pin. An unsigned build warns and continues.
 * @param root - Prepared `dsh` output root.
 * @param target - Packaged platform and architecture.
 * @param env - Packaging environment, which selected the runtime sources; `DSH_DESKTOP_UNSIGNED=1` marks an unsigned
 *   build.
 * @param runtimes - The pinned runtimes.
 * @throws When a signed build lacks a pinned runtime, holds another version of one, or holds one from a manifest
 *   without the pinned SHA-256, or a runtime's record names no version.
 */
export async function checkWasdengineRuntimes(
  root: string, target: RuntimeTarget, env: NodeJS.ProcessEnv, runtimes: readonly PinnedRuntime[] = WASDENGINE_PINNED_RUNTIMES,
): Promise<void> {
  const mismatches = await wasdengineRuntimeMismatches(root, target, env, runtimes)
  if (mismatches.length === 0) return
  if (env.DSH_DESKTOP_UNSIGNED !== '1') {
    const variables = mismatches.flatMap(({ runtime: { environmentPrefix: prefix } }) => [`${prefix}_DIR`, `${prefix}_MANIFEST_URL`, `${prefix}_BUNDLE`])
    throw new Error(`desktop runtime: a signed build ships every runtime from its pinned release, but ${mismatches.map(mismatchText).join('; ')}. `
      + `Unset ${variables.join(', ')} to package the pinned releases.`)
  }
  for (const mismatch of mismatches) {
    console.warn(`desktop runtime: this unsigned build continues, but ${mismatchText(mismatch)}; a signed build stops here`)
  }
}
