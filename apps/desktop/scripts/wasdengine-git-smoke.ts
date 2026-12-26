/**
 * Git smoke test of a packaged Desktop app (WASDEngine fork). Packaging runs it once the application is assembled and
 * signed, from `smoke-packaged-runtime.ts`: the packaged lookup of `@deepseek-ai/dsh-git-runtime`, in the application's
 * Electron as Node, must find the shipped Git, and that Git must pass `wasdengine/git/smoke.py`, which the application's
 * Python runs and which commits and clones a repository below a folder whose name has characters outside ASCII. Project
 * history prefers this Git to one on the computer, so a Git that packaging left inside `app.asar`, or that does not
 * start under the build's signature, then fails packaging instead of every user's version history.
 * @module
 */
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { readPrimaryRuntime, workspaceDependencyPaths } from '../../../packages/skill/tool-workspace-dependencies/src/index.ts'
import { desktopNodeEnvironment } from '../src/node-environment.ts'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'
import { GIT_RUNTIME } from './wasdengine-git.ts'
import { shippedRuntimeVersion, type RuntimeTarget } from './wasdengine-runtime-archive.ts'

const SMOKE = resolve(import.meta.dirname, '../../../wasdengine/git/smoke.py')
const TIMEOUT_MS = 180_000

/** The packaged application and the tree it was packaged from. */
export interface GitSmokeOptions {
  /** Prepared dsh tree. */
  readonly dsh: string
  /** The application's executable. */
  readonly executable: string
  /** The application's resources folder, which holds `app.asar` and, below `runtime/`, its Python. */
  readonly resources: string
  /** Packaged platform and architecture, which this computer runs. */
  readonly target: RuntimeTarget
}

/** What the packaged lookup reports. */
interface PackagedGit {
  readonly root: string
  readonly path?: string
}

async function run(
  program: string, args: readonly string[], env: NodeJS.ProcessEnv,
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return await promisify(execFile)(program, [...args], { env, timeout: TIMEOUT_MS, windowsHide: true })
}

/**
 * Require that the Git which a packaged application ships runs.
 * @param options - the application and the tree it was packaged from.
 * @returns the program the application runs as Git; undefined when the prepared tree holds none, as with
 *   `WASD_GIT_BUNDLE=0` or for a target without a build, which the `runtime:wasdengine-pins` step reports.
 * @throws When the application finds no shipped Git, or its Git fails `smoke.py`.
 */
export async function smokePackagedGit({ dsh, executable, resources, target }: GitSmokeOptions): Promise<string | undefined> {
  if (await shippedRuntimeVersion(dsh, GIT_RUNTIME, target) === undefined) return undefined
  const environment = { ...scrubWindowsSigningEnvironment(process.env), NODE_OPTIONS: '' }
  const lookup = join(resources, 'app.asar', 'dsh', 'node_modules', ...GIT_RUNTIME.packageName.split('/'), 'lib', 'index.js')
  const { stdout } = await run(executable, ['--input-type=module', '--eval',
    `const { resolveGit, shippedGitRuntimeRoot } = await import(${JSON.stringify(pathToFileURL(lookup).href)})
    process.stdout.write(JSON.stringify({ root: shippedGitRuntimeRoot(), path: (await resolveGit(['shipped']))?.path }))`,
  ], desktopNodeEnvironment(executable, undefined, environment))
  const { root, path } = JSON.parse(stdout) as PackagedGit
  if (path === undefined) throw new Error(`Git smoke: the packaged application finds no Git in ${root}`)
  const runtime = join(root, `${target.platform}-${target.arch}`)
  const payload = join(resources, 'runtime', 'primary-runtime')
  const { python } = workspaceDependencyPaths(payload, await readPrimaryRuntime(payload))
  const work = await mkdtemp(join(tmpdir(), 'wasd-git-smoke-'))
  try {
    const { stderr } = await run(python, ['-I', '-B', SMOKE, '--runtime', runtime, '--work', work], environment)
    process.stdout.write(stderr)
  } catch (error) {
    throw new Error(`Git smoke: the Git of the packaged application does not work: ${(error as Error).message}`, { cause: error })
  } finally {
    await rm(work, { recursive: true, force: true })
  }
  return path
}
