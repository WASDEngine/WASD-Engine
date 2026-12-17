/**
 * Finding the Unreal Engine that the user installed from Epic Games and the Xcode that Unreal compiles code and shaders
 * with. WASD Engine ships neither.
 * @module @deepseek-ai/dsh-unreal/src/engine
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isNodeErrno } from './files.ts'

/** An installed Unreal Engine. */
export interface UnrealEngine {
  /** The folder that holds `Engine`, such as `/Users/Shared/Epic Games/UE_5.9`. */
  readonly root: string
  /** The release, such as `5.9.0`. */
  readonly version: string
  /** Epic's id of the build, which every compiled plugin must match; an update of Unreal changes it. */
  readonly build: string
}

/** Where to look for the engine. */
export interface EngineSearch {
  /** The release to find, `major.minor`. */
  readonly version: string
  /** The folder that holds `Engine`; empty searches where Epic's launchers install it. */
  readonly root: string
  /** The user's home folder, below which Epic's launchers keep their lists. */
  readonly home: string
  /** The folder that Epic's launchers install engines into unless the user picks another. */
  readonly installFolder: string
}

/** What a search found: a usable engine, one that Epic's launcher still installs, or nothing. */
export type EngineFound = { readonly engine: UnrealEngine } | 'installing' | undefined

/** Where the current Epic Games Launcher notes installations, below the home folder: the live file and its backup. */
const LAUNCHER_LOGS = ['installations.jsonl', 'installations.jsonl.prev']
  .map(name => join('Library', 'Application Support', 'com.epicgames.eglv2', name))

/** Where the earlier Epic Games Launcher lists installations, below the home folder. */
const LAUNCHER_LIST = join('Library', 'Application Support', 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat')

/** A folder that a launcher names, and whether its installation finished. */
interface Candidate {
  readonly root: string
  readonly complete: boolean
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isNodeErrno(error, 'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM')) return undefined
    throw error
  }
}

/** Parse JSON that another program wrote; undefined for text that is no JSON object. */
function parseObject(text: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null ? value as Readonly<Record<string, unknown>> : undefined
  } catch (_invalid) {
    // Text that another program is still writing, or that is no JSON, names no installation.
    return undefined
  }
}

/** The engine installations in the current launcher's log, whose last line about an installation counts. */
function launcherLogCandidates(text: string, artifact: string): Candidate[] {
  const installations = new Map<string, Candidate | undefined>()
  for (const line of text.split('\n')) {
    const entry = parseObject(line)
    if (entry === undefined || typeof entry.installationId !== 'string') continue
    const { dir, artifactId, deleted, complete, parentInstallationId } = entry
    // An installation with a parent is a part of an engine, such as its source code.
    const engine = typeof dir === 'string' && artifactId === artifact && deleted !== true && (parentInstallationId ?? '') === ''
    installations.set(entry.installationId, engine ? { root: dir, complete: complete === true } : undefined)
  }
  return [...installations.values()].filter(candidate => candidate !== undefined)
}

/** The engine installations in the earlier launcher's list, which names finished ones alone. */
function launcherListCandidates(text: string, artifact: string): Candidate[] {
  const list = parseObject(text)?.InstallationList
  if (!Array.isArray(list)) return []
  return list.flatMap((item: unknown): Candidate[] => {
    const { AppName, InstallLocation } = item as { readonly AppName?: unknown; readonly InstallLocation?: unknown }
    return AppName === artifact && typeof InstallLocation === 'string' ? [{ root: InstallLocation, complete: true }] : []
  })
}

/**
 * Read an engine folder.
 * @param root - the folder that holds `Engine`.
 * @param version - the release it must be, `major.minor`.
 * @returns the engine, or undefined when the folder holds no engine of that release that runs on this Mac.
 */
async function readEngine(root: string, version: string): Promise<UnrealEngine | undefined> {
  // This file names the build of the editor's own modules; an installation writes it with the editor.
  const text = await readText(join(root, 'Engine', 'Binaries', 'Mac', 'UnrealEditor.version'))
  const { MajorVersion, MinorVersion, PatchVersion, BuildId } = (text === undefined ? undefined : parseObject(text)) ?? {}
  if (`${String(MajorVersion)}.${String(MinorVersion)}` !== version || typeof BuildId !== 'string') return undefined
  return { root, version: `${version}.${typeof PatchVersion === 'number' ? PatchVersion : 0}`, build: BuildId }
}

/**
 * Find the installed engine: in the configured folder alone when one is set, else where Epic's launchers say they
 * installed it, else in their usual folder.
 * @param search - the release and where to look.
 * @returns the engine, `installing` while Epic's launcher still installs it, or undefined.
 */
export async function findEngine(search: EngineSearch): Promise<EngineFound> {
  const { version, root, home } = search
  const artifact = `UE_${version}`
  if (root !== '') {
    const engine = await readEngine(root, version)
    return engine === undefined ? undefined : { engine }
  }
  const [log, previousLog, list] = await Promise.all([...LAUNCHER_LOGS, LAUNCHER_LIST].map(path => readText(join(home, path))))
  const candidates = [
    ...launcherLogCandidates(log ?? previousLog ?? '', artifact),
    ...launcherListCandidates(list ?? '', artifact),
  ]
  const usual = join(search.installFolder, artifact)
  if (!candidates.some(candidate => candidate.root === usual)) candidates.push({ root: usual, complete: true })
  for (const candidate of candidates) {
    if (!candidate.complete) continue
    const engine = await readEngine(candidate.root, version)
    if (engine !== undefined) return { engine }
  }
  return candidates.some(candidate => !candidate.complete) ? 'installing' : undefined
}
