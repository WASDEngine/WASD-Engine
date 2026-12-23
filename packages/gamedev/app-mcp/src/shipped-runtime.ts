/**
 * Runtimes that an application plugin runs its server's workers with, each described by the `runtime.json` that its
 * build writes: one inside the plugin package, in a `<platform>-<arch>` folder of the package's `runtime` folder, where
 * a source checkout or an application's packaging may put one, and one that the plugin downloaded as an archive and
 * installed under its data folder. A plugin and its server read the record, and install the archive, through a
 * {@link ShippedRuntimeHost} or {@link RuntimeUnpackHost}, so both are testable without a runtime.
 *
 * @module
 */

import { randomUUID } from 'node:crypto'
import { readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { firstExecutable, nodeSetupHost, runCommand } from './setup-host.ts'
import type { CommandArgv, CommandOptions, CommandResult, SetupHost } from './setup-host.ts'

/** The setup host plus the processor architecture and the text files that a runtime lookup reads. */
export interface ShippedRuntimeHost extends SetupHost {
  /** Processor architecture in Node's names, such as `arm64`; selects the runtime. */
  readonly arch: string
  /**
   * Read a UTF-8 text file.
   * @param file - absolute path.
   * @returns the text, or undefined when the file does not exist.
   */
  readTextFile(file: string): Promise<string | undefined>
}

/**
 * The real host: the shared `nodeSetupHost`, this process's architecture, and `node:fs` reads.
 * @returns a host bound to this process.
 */
export function nodeShippedRuntimeHost(): ShippedRuntimeHost {
  return {
    ...nodeSetupHost(),
    arch: process.arch,
    async readTextFile(file) {
      try {
        return await readFile(file, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
    },
  }
}

/**
 * A folder of a plugin package that the Desktop app keeps on disk. A package inside an Electron `app.asar` archive
 * reads it from the sibling `app.asar.unpacked`, where the application keeps native files and archives.
 * @param packageRoot - folder holding the package manifest.
 * @param folder - the folder's name inside the package, such as `runtime`.
 * @returns the folder in `app.asar.unpacked` for a packaged app, and in the package itself otherwise.
 */
export function unpackedFolder(packageRoot: string, folder: string): string {
  return path.join(packageRoot.replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked'), folder)
}

/**
 * Locate the runtimes inside a plugin package ({@link unpackedFolder}).
 * @param packageRoot - folder holding the package manifest.
 * @returns the package's `runtime` folder, which holds one `<platform>-<arch>` folder per runtime.
 */
export function shippedRuntimeRoot(packageRoot: string): string {
  return unpackedFolder(packageRoot, 'runtime')
}

/** A path inside a runtime folder: relative, with `/` separators, and without `.` or `..` parts. */
export const ShippedRuntimePath = z.string().min(1).refine(
  value => !value.startsWith('/') && value.split('/').every(part => part !== '' && part !== '.' && part !== '..' && !part.includes('\\')),
  'must be a relative path inside the runtime folder',
)

/** The `runtime.json` fields of every runtime, which a runtime's record schema spreads beside its own. */
export const ShippedRuntimeFields = {
  format: z.literal(1),
  version: z.string().min(1),
  platform: z.string(),
  arch: z.string(),
}

/** A runtime on this computer: its folder and its validated `runtime.json`. */
export interface ShippedRuntime<R> {
  /** The folder that holds the runtime and its `runtime.json`. */
  readonly directory: string
  /** The validated record. */
  readonly record: R
  /**
   * Resolve a path of the record against the folder.
   * @param relative - `/`-separated path inside the folder, such as a {@link ShippedRuntimePath} field.
   * @returns the absolute path.
   */
  resolve(relative: string): string
}

/**
 * Read the runtime inside a plugin package for this Host's platform and architecture:
 * `<root>/<platform>-<arch>/runtime.json`.
 * @param root - the package's `runtime` folder, from {@link shippedRuntimeRoot}.
 * @param host - platform, architecture, and file reads.
 * @param schema - the runtime's record schema, which spreads {@link ShippedRuntimeFields}.
 * @param invalid - builds the error for a runtime that cannot run, from its folder and the reason.
 * @returns the runtime, or undefined when the package holds none for this platform.
 * @throws the error that `invalid` builds when `runtime.json` is not JSON, does not match the schema, or describes
 *   another platform or architecture.
 */
export async function readShippedRuntime<R extends { readonly platform: string; readonly arch: string }>(
  root: string, host: ShippedRuntimeHost, schema: z.ZodType<R>, invalid: (directory: string, reason: string) => Error,
): Promise<ShippedRuntime<R> | undefined> {
  const paths = pathsOf(host.platform)
  const directory = paths.join(root, `${host.platform}-${host.arch}`)
  const recordFile = paths.join(directory, 'runtime.json')
  const text = await host.readTextFile(recordFile)
  if (text === undefined) return undefined
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    // SyntaxError: the file is not JSON, which the runtime record must be.
    throw invalid(directory, `${recordFile} is not JSON`)
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) throw invalid(directory, `${recordFile} is not a format 1 runtime record: ${z.prettifyError(parsed.error)}`)
  const record = parsed.data
  if (record.platform !== host.platform || record.arch !== host.arch) {
    throw invalid(directory, `its runtime.json describes ${record.platform}-${record.arch}`)
  }
  return { directory, record, resolve: resolver(directory, host.platform) }
}

/** Resolves the `/`-separated paths of a runtime's record against its folder. */
function resolver(directory: string, platform: NodeJS.Platform): (relative: string) => string {
  return relative => pathsOf(platform).join(directory, ...relative.split('/'))
}

/** File-system and process effects of installing a runtime from its archive. */
export interface RuntimeUnpackHost extends ShippedRuntimeHost {
  /**
   * Rename a file or directory; rejects when the destination is a directory that is not empty.
   * @param from - existing path.
   * @param to - new path.
   */
  rename(from: string, to: string): Promise<void>
  /**
   * Remove a file or directory tree; succeeds when it is already absent.
   * @param target - absolute path.
   */
  remove(target: string): Promise<void>
  /**
   * Run a command to completion without a shell.
   * @param argv - absolute executable followed by its arguments.
   * @param options - working directory, environment, and cancellation.
   * @returns exit status and the bounded output tail.
   */
  run(argv: CommandArgv, options: CommandOptions): Promise<CommandResult>
}

/**
 * The real host: the shared `nodeShippedRuntimeHost`, plus `node:fs` renames and removals and `node:child_process`
 * commands on this machine.
 * @param outputLimit - bytes of command output kept for diagnostics.
 * @returns a host bound to the current process environment and architecture.
 */
export function nodeRuntimeUnpackHost(outputLimit: number): RuntimeUnpackHost {
  return {
    ...nodeShippedRuntimeHost(),
    async rename(from, to) { await rename(from, to) },
    async remove(target) { await rm(target, { recursive: true, force: true }) },
    run: async (argv, options) => await runCommand(argv, options, outputLimit),
  }
}

/**
 * The folder that a downloaded runtime is installed in: `<dataRoot>/runtime/<version>`, where even a long user name
 * leaves the deepest files of a runtime well inside Windows' path length limit.
 * @param dataRoot - the plugin's data directory.
 * @param version - the runtime version, such as `5.3.1-wasd.1`.
 * @param platform - selects the path syntax.
 * @returns the folder.
 */
export function installedRuntimeDirectory(dataRoot: string, version: string, platform: NodeJS.Platform): string {
  return pathsOf(platform).join(dataRoot, 'runtime', version)
}

/**
 * Find a program on the absolute `PATH` entries (`name.exe` on Windows).
 * @param name - program name without extension.
 * @param host - environment and file checks.
 * @returns the first match, or undefined.
 */
export async function findOnPath(name: string, host: SetupHost): Promise<string | undefined> {
  const paths = pathsOf(host.platform)
  const file = host.platform === 'win32' ? `${name}.exe` : name
  for (const directory of (host.env.PATH ?? host.env.Path ?? '').split(paths.delimiter)) {
    if (!paths.isAbsolute(directory)) continue
    const candidate = paths.join(directory, file)
    if (await host.isExecutable(candidate)) return candidate
  }
  return undefined
}

/**
 * The `tar` that unpacks a runtime's archive: on Windows the bsdtar of `%SystemRoot%\System32`, because the GNU tar that
 * Git for Windows puts on `PATH` reads `C:\...` as a remote host; elsewhere `/usr/bin/tar`, then `tar` on `PATH`.
 * @param host - environment and file checks.
 * @returns the tar program, or undefined when there is none.
 */
export async function findTar(host: SetupHost): Promise<string | undefined> {
  if (host.platform !== 'win32') return await firstExecutable(['/usr/bin/tar'], host) ?? await findOnPath('tar', host)
  const root = host.env.SystemRoot ?? host.env.windir ?? 'C:\\Windows'
  return await firstExecutable([path.win32.join(root, 'System32', 'tar.exe')], host)
}

/**
 * The error codes with which Windows refuses to rename a folder while another program, such as a malware scanner that
 * checks the files just written, holds a file inside it, and with which it refuses to rename a folder onto an existing
 * one.
 */
const HELD_FILE_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

/** Whether a rename failed with one of the {@link HELD_FILE_CODES}. */
function isHeld(error: unknown): boolean {
  return error instanceof Error && 'code' in error && HELD_FILE_CODES.has(String(error.code))
}

/**
 * Milliseconds between the attempts of a rename that {@link HELD_FILE_CODES} refused while nothing was at its
 * destination: 10 s in all, shorter at first, since a scanner usually lets a new file go within a second.
 */
const HELD_FILE_WAITS_MS = [100, 200, 400, 800, 1500, 2000, 2500, 2500] as const

/** Whether a folder or file is at `target`, from a listing of its parent; a parent that cannot be listed holds nothing. */
async function exists(host: Pick<RuntimeUnpackHost, 'platform' | 'listDirectory'>, target: string): Promise<boolean> {
  const paths = pathsOf(host.platform)
  try {
    return (await host.listDirectory(paths.dirname(target))).includes(paths.basename(target))
  } catch (error) {
    // A parent that cannot be listed, such as a missing one, has nothing at `target` that the rename could meet.
    void error
    return false
  }
}

/**
 * Rename a folder or a file, and while a program holds it or a file inside it, try again for about 10 s
 * ({@link HELD_FILE_WAITS_MS}). A refusal while something is at the destination fails at once, since Windows refuses a
 * folder over an existing one with the same codes.
 * @param host - renames and directory listings.
 * @param from - the folder or file to rename.
 * @param to - its new path.
 * @throws the error of the last attempt.
 */
export async function renameHeldFolder(
  host: Pick<RuntimeUnpackHost, 'platform' | 'rename' | 'listDirectory'>, from: string, to: string,
): Promise<void> {
  for (const wait of HELD_FILE_WAITS_MS) {
    try {
      await host.rename(from, to)
      return
    } catch (error) {
      if (!isHeld(error) || await exists(host, to)) throw error
    }
    await new Promise<void>((resolve) => { setTimeout(resolve, wait) })
  }
  await host.rename(from, to)
}

/**
 * Delete a `.partial-` or `.stale-` folder that a build, an unpack, or a move left beside its final folder, as far as
 * it can be: one with a file that a program, such as a malware scanner, holds on Windows stays, and the caller goes on
 * as if it were gone.
 * @param host - removals.
 * @param folder - the folder to delete.
 */
export async function removeLeftover(host: RuntimeUnpackHost, folder: string): Promise<void> {
  try {
    await host.remove(folder)
  } catch (error) {
    // EBUSY or EPERM from a held file: the caller's outcome, or its own error, does not depend on this folder.
    void error
  }
}

/**
 * Move the entries of a folder into another one, and what is there under the same names aside. A folder there that
 * Windows does not let move, since a program holds a file inside it, gets the new entries one by one in turn.
 * @param host - renames and directory listings.
 * @param from - the folder whose entries move.
 * @param to - the folder that gets them.
 * @param aside - an existing folder for what they replace.
 * @throws the rename's error for a file there that its program does not let move.
 */
async function replaceEntries(host: RuntimeUnpackHost, from: string, to: string, aside: string): Promise<void> {
  const paths = pathsOf(host.platform)
  const present = new Set(await host.listDirectory(to))
  for (const entry of await host.listDirectory(from)) {
    const source = paths.join(from, entry)
    const destination = paths.join(to, entry)
    if (present.has(entry)) {
      try {
        await host.rename(destination, paths.join(aside, randomUUID()))
      } catch (error) {
        if ((await host.listDirectory(source)).length === 0) throw error
        await replaceEntries(host, source, destination, aside)
        continue
      }
    }
    await renameHeldFolder(host, source, destination)
  }
}

/**
 * Replace a folder that Windows does not let move aside, since a program runs from it or holds a file inside it.
 * Windows still moves the files themselves, also the ones of a running program, so its entries are replaced where they
 * are ({@link replaceEntries}). The program there goes first and the new one comes last, so that the folder does not
 * count as a working one before it is whole.
 * @param host - renames, directory listings, and file checks.
 * @param built - the new folder.
 * @param target - the final folder and the program inside it.
 * @param aside - a new folder for what is replaced.
 * @throws the rename's error for a file that its program does not let move.
 */
async function replaceHeldFolder(
  host: RuntimeUnpackHost, built: string, target: { readonly directory: string; readonly program: string }, aside: string,
): Promise<void> {
  const paths = pathsOf(host.platform)
  await host.makeDirectory(aside)
  if (await host.isExecutable(target.program)) await renameHeldFolder(host, target.program, paths.join(aside, randomUUID()))
  const program = paths.join(aside, randomUUID())
  await renameHeldFolder(host, paths.join(built, paths.relative(target.directory, target.program)), program)
  await replaceEntries(host, built, target.directory, aside)
  await renameHeldFolder(host, program, target.program)
}

/**
 * Move a built or unpacked folder to its final path. A folder already there is kept only when it works, as one that a
 * concurrent server moved there first does. Any other, such as one whose files were partly deleted or that a power cut
 * left with an empty record, is moved aside and deleted as far as it can be ({@link removeLeftover}), so a file held in
 * it never fails the move; one that Windows does not let move is replaced where it is ({@link replaceHeldFolder}). A
 * rename that Windows refuses because a program, such as a malware scanner, holds a file inside the folder is tried
 * again for about 10 s.
 * @param host - renames, removals, and file checks.
 * @param built - the folder to move.
 * @param target - the final folder, the program inside it, and `works`, which tells whether that folder works, by the
 *   check with which the caller found that it needs a new one.
 * @param failure - builds the error for a folder that cannot be moved into place, from the rename's error.
 * @throws the error that `failure` builds.
 */
export async function moveIntoPlace(
  host: RuntimeUnpackHost, built: string,
  target: { readonly directory: string; readonly program: string; readonly works: () => Promise<boolean> },
  failure: (cause: unknown) => Error,
): Promise<void> {
  try {
    await renameHeldFolder(host, built, target.directory)
    return
  } catch (error) {
    if (await target.works()) return
    const stale = `${target.directory}.stale-${randomUUID()}`
    let held = false
    try {
      await renameHeldFolder(host, target.directory, stale)
    } catch (asideError) {
      // Without a folder there, or with one that no program holds, the failure of the first rename is the cause.
      if (!isHeld(asideError)) throw failure(error)
      held = true
    }
    try {
      if (held) await replaceHeldFolder(host, built, target, stale)
      else await renameHeldFolder(host, built, target.directory)
    } catch (retryError) {
      if (!await target.works()) throw failure(retryError)
    } finally {
      await removeLeftover(host, stale)
    }
  }
}

/** One version of a runtime that a plugin downloads, and how its `runtime.json` is read. */
export interface RuntimeKind<R> {
  /** The runtime version, such as `5.3.1-wasd.1`, which its `runtime.json` must name. */
  readonly version: string
  /** The runtime's record schema, which spreads {@link ShippedRuntimeFields}. */
  readonly schema: z.ZodType<R>
  /**
   * Name the program that a working runtime holds.
   * @param record - the runtime's record.
   * @returns its `/`-separated path inside the runtime folder.
   */
  program(record: R): string
}

/** The record fields that tell whether a runtime is the wanted one for this computer. */
type RuntimeIdentity = { readonly version: string; readonly platform: string; readonly arch: string }

/** The runtime that a folder holds when its record is of the kind and this computer and its program is there, else undefined. */
async function workingRuntime<R extends RuntimeIdentity>(
  directory: string, kind: RuntimeKind<R>, host: ShippedRuntimeHost,
): Promise<ShippedRuntime<R> | undefined> {
  const text = await host.readTextFile(pathsOf(host.platform).join(directory, 'runtime.json'))
  if (text === undefined) return undefined
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    // SyntaxError: a runtime.json that is not JSON describes no runtime, so the archive is installed again.
    return undefined
  }
  const parsed = kind.schema.safeParse(json)
  if (!parsed.success) return undefined
  const record = parsed.data
  if (record.version !== kind.version || record.platform !== host.platform || record.arch !== host.arch) return undefined
  const resolve = resolver(directory, host.platform)
  return await host.isExecutable(resolve(kind.program(record))) ? { directory, record, resolve } : undefined
}

/**
 * Find the runtime that {@link installRuntimeArchive} installed.
 * @param kind - the runtime's version and record.
 * @param dataRoot - the plugin's data directory.
 * @param host - environment and file checks.
 * @returns the runtime, or undefined when {@link installedRuntimeDirectory} holds no working one of this version for
 *   this computer.
 */
export async function readInstalledRuntime<R extends RuntimeIdentity>(
  kind: RuntimeKind<R>, dataRoot: string, host: ShippedRuntimeHost,
): Promise<ShippedRuntime<R> | undefined> {
  return await workingRuntime(installedRuntimeDirectory(dataRoot, kind.version, host.platform), kind, host)
}

/** How {@link installRuntimeArchive} reports a runtime that it cannot unpack or move into place. */
export interface RuntimeInstallFailures {
  /**
   * Build the error for an archive that cannot be installed: no tar, a failing tar, or another runtime inside.
   * @param archive - the archive.
   * @param reason - what is wrong.
   * @returns the error to throw.
   */
  invalid(archive: string, reason: string): Error
  /**
   * Build the error for an unpacked runtime that cannot be moved to its final folder.
   * @param directory - the final folder.
   * @param cause - the rename's error.
   * @returns the error to throw.
   */
  moveFailed(directory: string, cause: unknown): Error
}

/**
 * Install a runtime from its archive into {@link installedRuntimeDirectory}. The archive unpacks into a uniquely named
 * sibling folder that is renamed into place, so an interrupted unpack never leaves a half-unpacked runtime at the final
 * path; a folder there in which {@link readInstalledRuntime} finds no runtime is replaced, and a runtime that another
 * process installed first is accepted ({@link moveIntoPlace}). The sibling folder is then deleted as far as it can be,
 * so a file held in it neither fails the call nor replaces the call's error.
 * @param archive - absolute path of the gzip-compressed tar archive, whose bytes the caller checked.
 * @param kind - the version and record of the runtime that the archive must hold.
 * @param dataRoot - the plugin's data directory.
 * @param host - file-system and process effects.
 * @param signal - cancels the running tar.
 * @param failures - builds the plugin's errors.
 * @returns the installed runtime.
 * @throws the errors that `failures` builds when tar is missing or fails, the archive holds another runtime, or the
 *   runtime cannot be moved into place.
 */
export async function installRuntimeArchive<R extends RuntimeIdentity>(
  archive: string, kind: RuntimeKind<R>, dataRoot: string, host: RuntimeUnpackHost, signal: AbortSignal, failures: RuntimeInstallFailures,
): Promise<ShippedRuntime<R>> {
  const paths = pathsOf(host.platform)
  const directory = installedRuntimeDirectory(dataRoot, kind.version, host.platform)
  const resolve = resolver(directory, host.platform)
  const tar = await findTar(host)
  if (tar === undefined) throw failures.invalid(archive, 'no tar program was found to unpack it; Windows 10 and later have one in System32')
  await host.makeDirectory(paths.dirname(directory))
  // A short suffix keeps the folder's deepest paths inside Windows' path length limit while the archive unpacks.
  const partial = `${directory}.partial-${randomUUID().slice(0, 8)}`
  await host.makeDirectory(partial)
  try {
    // Windows' tar reads its arguments in the ANSI code page, which cannot hold every character of a profile folder, so
    // tar gets no path: it unpacks the archive from its standard input into its working folder.
    const result = await host.run([tar, '-xzf', '-'], { cwd: partial, env: host.env, signal, stdinFile: archive })
    if (result.exitCode !== 0) {
      const ended = result.exitCode === null ? `signal ${String(result.signal)}` : `exit code ${String(result.exitCode)}`
      throw failures.invalid(archive, `tar could not unpack it (${ended}): ${result.output.trim()}`)
    }
    const unpacked = await workingRuntime(partial, kind, host)
    if (unpacked === undefined) throw failures.invalid(archive, `it does not hold the runtime ${kind.version} for ${host.platform}-${host.arch}`)
    const { record } = unpacked
    const target = {
      directory, program: resolve(kind.program(record)),
      works: async () => await workingRuntime(directory, kind, host) !== undefined,
    }
    await moveIntoPlace(host, partial, target, cause => failures.moveFailed(directory, cause))
    return { directory, record, resolve }
  } finally {
    await removeLeftover(host, partial)
  }
}

function pathsOf(platform: NodeJS.Platform): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix
}
