/**
 * Project history's core on this computer: which folders are game projects, their ids and version stores, the work
 * on each store in order, the versions saved around agent turns, and restores and undos. A store lives under
 * `<dataRoot>/stores/<project id>/` and records the folder it serves; a second folder with the same id while the
 * first still holds it is a copy, which gets an id of its own, and a folder whose first holder is gone moved. A
 * restore of another computer's version writes `applying.json` first, so one that a crash cut short finishes when
 * the store opens again.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rename, rm, unlink } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import {
  isGameProject, isReadOnlyCopy, newProjectId, readProjectFile, writeProjectFile,
} from './project-file.ts'
import { VersionStore, writeAtomic, type RetentionPolicy, type StoreExcludes, type StoredVersion, type VersionMeta } from './store.ts'
import type { GitLimits } from './git.ts'
import type { ChangedFileView, HistoryState, ProjectId, VersionId } from './types.ts'

/** The mark of a downloaded project in its store, until its first conversation is told where its work came from. */
const HANDOFF_FILE = 'handoff.json'

/** This computer as versions and the account name it. */
export interface Device {
  /** A random id, made once per computer and kept in `<dataRoot>/device.json`. */
  readonly id: string
  /** The computer's name. */
  readonly name: string
}

/** What a history needs. */
export interface HistoryOptions {
  /** The folder of the stores, `device.json`, and temporary pack files. */
  readonly dataRoot: string
  /** Find the Git program, or undefined when none runs. */
  readonly git: () => Promise<string | undefined>
  /** What stays out of versions. */
  readonly excludes: StoreExcludes
  /** Bounds of every Git command. */
  readonly limits: GitLimits
  /** The most files a project may hold when its first version is saved. */
  readonly maxProjectFiles: number
  /** The most bytes a project may hold when its first version is saved. */
  readonly maxProjectBytes: number
  /** How long versions are kept. */
  readonly retention: RetentionPolicy
  /** The fingerprint of the signed-in account, which a new identity file records, or undefined when signed out. */
  readonly account: () => Promise<string | undefined>
  /** Report a failure that nothing waits for. */
  readonly warn: (message: string) => void
  /** The work of the plugin's lifetime, which counts each store's work and each opening of a project. */
  readonly work: Work
}

/**
 * The work that project history started and that writes to the stores, the projects, or the sync records: the
 * plugin's disposal waits until none runs, so nothing writes once it settles.
 */
export class Work {
  private readonly running = new Set<Promise<void>>()

  /**
   * Count work until it settles.
   * @param work - the work.
   * @returns the same work.
   */
  track<T>(work: Promise<T>): Promise<T> {
    const settled = work.then(() => undefined, () => undefined)
    this.running.add(settled)
    void settled.then(() => { this.running.delete(settled) })
    return work
  }

  /**
   * Wait until no counted work runs, including work that the work running now starts.
   * @returns a promise that settles once none runs.
   */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all(this.running)
  }
}

/** A Session's open turn in a project. */
interface OpenTurn {
  readonly turn: number
  /** The version saved when it started, once saved. */
  start: StoredVersion | undefined
  /** The first line of its prompt, once logged. */
  label: string
}

/** A game project whose versions this computer keeps. */
export class Project {
  private queue: Promise<unknown> = Promise.resolve()
  /** Open turns by Session id. */
  readonly turns = new Map<string, OpenTurn>()
  /** When a turn or a version last happened in it, in milliseconds since the epoch. */
  lastActivity = 0
  /** When the app last showed its history or status. */
  lastViewed = 0
  /** When its old versions were last pruned. */
  lastPrune = 0

  /**
   * @param directory - the project folder, with links resolved.
   * @param id - the project's id.
   * @param store - its version store.
   * @param work - the work of the plugin's lifetime, which counts the store's work.
   */
  constructor(readonly directory: string, readonly id: ProjectId, readonly store: VersionStore, private readonly work: Work) {}

  /** Whether an agent turn is running in it. */
  get busy(): boolean {
    return this.turns.size > 0
  }

  /**
   * Run work on the project's store after the work queued before it.
   * @param operation - the work.
   * @returns its result.
   */
  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.work.track(this.queue.then(operation))
    this.queue = result.catch(() => undefined)
    return result
  }
}

/** A folder whose versions this computer does not keep, and why. */
export interface Unavailable {
  readonly state: Exclude<HistoryState, 'on'>
}

const DeviceFile = z.object({ format: z.literal(1), id: z.uuid(), name: z.string().min(1) })
const FolderFile = z.object({ format: z.literal(1), path: z.string().min(1) })
const ApplyingFile = z.object({ format: z.literal(1), version: z.string().regex(/^[0-9a-f]{40}$/u) })

/** The game projects this computer keeps versions of. */
export class ProjectHistory {
  private readonly projects = new Map<string, Promise<Project | Unavailable>>()
  private devicePromise: Promise<Device> | undefined

  /** @param options - what the history needs. */
  constructor(readonly options: HistoryOptions) {}

  /**
   * This computer's id and name, made on first use.
   * @returns the device.
   */
  device(): Promise<Device> {
    this.devicePromise ??= this.loadDevice()
    return this.devicePromise
  }

  /**
   * Open a folder's project: give it an id when it has none, open its store, and finish a restore a crash cut short.
   * @param directory - an absolute folder.
   * @returns the project, or why the folder has no history.
   */
  async open(directory: string): Promise<Project | Unavailable> {
    let real: string
    try {
      real = await realpath(directory)
    } catch {
      // The folder is gone: it has no history to open.
      return { state: 'not-a-project' }
    }
    let opened = this.projects.get(real)
    if (opened === undefined) {
      opened = this.options.work.track(this.load(real))
      this.projects.set(real, opened)
      // A folder that is not a project now may become one, and a failed open may succeed later.
      void opened.then((result) => {
        if (!(result instanceof Project)) this.projects.delete(real)
      }, () => this.projects.delete(real))
    }
    return await opened
  }

  /**
   * The projects opened so far.
   * @returns them.
   */
  async opened(): Promise<Project[]> {
    const results = await Promise.allSettled([...this.projects.values()])
    return results.flatMap(result => result.status === 'fulfilled' && result.value instanceof Project ? [result.value] : [])
  }

  /**
   * Save a version of a project's files now, unless they equal its newest version's.
   * @param project - the project.
   * @param meta - what the version records besides the computer.
   * @param options - `force` saves a version even when the files are unchanged.
   * @returns the newest version afterwards and whether this call saved it, or undefined when it failed.
   */
  async snapshot(project: Project, meta: Omit<VersionMeta, 'deviceId' | 'deviceName' | 'head'>, options: { readonly force?: boolean } = {}): Promise<{ readonly version: StoredVersion; readonly created: boolean }> {
    const device = await this.device()
    const head = await project.store.projectHead()
    const fields = { ...meta, deviceId: device.id, deviceName: device.name, ...(head === undefined ? {} : { head }) }
    const result = await project.store.snapshot(fields, options)
    if (result.created) project.lastActivity = Date.now()
    return result
  }

  /**
   * Record that a Session's turn started in a project and queue its starting version.
   * @param project - the project.
   * @param sessionId - the Session.
   * @param turn - the turn's number.
   * @returns a promise that settles once the version is saved or failed.
   */
  turnStarted(project: Project, sessionId: string, turn: number): Promise<void> {
    const open: OpenTurn = { turn, start: undefined, label: '' }
    project.turns.set(sessionId, open)
    project.lastActivity = Date.now()
    return project.run(async () => {
      open.start = (await this.snapshot(project, { kind: 'turn-start', label: '', sessionId, turn })).version
    }).catch((error: unknown) => {
      this.options.warn(`project-history: the version at the start of turn ${String(turn)} in ${project.directory} was not saved: ${messageOf(error)}`)
    })
  }

  /**
   * Record the first line of a turn's prompt as its label.
   * @param project - the project.
   * @param sessionId - the Session.
   * @param text - the prompt's text.
   */
  prompted(project: Project, sessionId: string, text: string): void {
    const open = project.turns.get(sessionId)
    if (open !== undefined && open.label === '') open.label = firstLine(text)
  }

  /**
   * Record that a Session's turn ended and queue its ending version.
   * @param project - the project.
   * @param sessionId - the Session.
   * @param turn - the turn's number.
   * @returns the version saved, or undefined when the turn was unknown or saving failed.
   */
  async turnEnded(project: Project, sessionId: string, turn: number): Promise<StoredVersion | undefined> {
    const open = project.turns.get(sessionId)
    if (open === undefined || open.turn !== turn) return undefined
    project.lastActivity = Date.now()
    try {
      return await project.run(async () => {
        project.turns.delete(sessionId)
        const start = open.start
        return (await this.snapshot(project, {
          kind: 'turn', label: open.label, sessionId, turn, ...(start === undefined ? {} : { turnStart: start.id }),
        })).version
      })
    } catch (error) {
      project.turns.delete(sessionId)
      this.options.warn(`project-history: the version at the end of turn ${String(turn)} in ${project.directory} was not saved: ${messageOf(error)}`)
      return undefined
    }
  }

  /**
   * Put a version's files, or some of them, into the project folder, after saving the current files as a version.
   * @param project - the project.
   * @param id - the version to restore.
   * @param paths - the files to restore; all when omitted.
   * @returns the restored version, the version saved after the restore, and the files that changed.
   * @throws Error `busy` while a turn runs in the project; `unknown-version` when the store lacks the version.
   */
  async restore(
    project: Project, id: string, paths?: readonly string[],
  ): Promise<{ readonly target: StoredVersion; readonly version: StoredVersion; readonly changed: readonly ChangedFileView[] }> {
    return await project.run(async () => {
      if (project.busy) throw new HistoryError('busy')
      const target = await project.store.get(id)
      if (target === undefined) throw new HistoryError('unknown-version')
      await this.snapshot(project, { kind: 'timer', label: '' })
      const changed = await project.store.restore(target, paths)
      const { version } = await this.snapshot(project, { kind: 'restore', label: target.label }, { force: changed.length > 0 })
      return { target, version, changed }
    })
  }

  /**
   * Undo the changes of the turn a version ended, after saving the current files as a version.
   * @param project - the project.
   * @param id - the version that ended the turn.
   * @returns the turn's version, the version saved after the undo, and the files that changed.
   * @throws Error `busy` while a turn runs in the project; `unknown-version` when the store lacks the turn's
   * versions; {@link UndoConflictError} when files changed after the turn in ways the undo cannot combine.
   */
  async undoTurn(
    project: Project, id: string,
  ): Promise<{ readonly target: StoredVersion; readonly version: StoredVersion; readonly changed: readonly ChangedFileView[] }> {
    return await project.run(async () => {
      if (project.busy) throw new HistoryError('busy')
      const end = await project.store.get(id)
      const start = end?.turnStart === undefined ? undefined : await project.store.get(end.turnStart)
      if (end === undefined || start === undefined) throw new HistoryError('unknown-version')
      await this.snapshot(project, { kind: 'timer', label: '' })
      const changed = await project.store.applyChange(end, start)
      const { version } = changed.length === 0
        ? { version: await project.store.latest() ?? end }
        : await this.snapshot(project, { kind: 'undo', label: end.label })
      return { target: end, version, changed }
    })
  }

  /**
   * Put another computer's version into the project folder and make it the store's newest, finishing after a crash.
   * The caller saves the current files as a version first, inside the same queued work.
   * @param project - the project.
   * @param version - the version, whose objects the store holds.
   * @returns the files that changed.
   */
  async apply(project: Project, version: StoredVersion): Promise<readonly ChangedFileView[]> {
    const marker = join(project.store.git.gitDir, 'applying.json')
    await writeAtomic(marker, `${JSON.stringify({ format: 1, version: version.id })}\n`)
    const changed = await project.store.restore(version)
    await project.store.setLatest(version)
    await rm(marker, { force: true })
    project.lastActivity = Date.now()
    return changed
  }

  /**
   * Prune and compact a project's store once a day.
   * @param project - the project.
   * @param keep - versions to keep regardless, such as the one this computer last synced.
   * @param now - the current time.
   */
  async maintain(project: Project, keep: ReadonlySet<string>, now: number): Promise<void> {
    if (now - project.lastPrune < 24 * 60 * 60 * 1000) return
    project.lastPrune = now
    await project.run(async () => {
      const removed = await project.store.prune(this.options.retention, keep, now)
      if (removed.length > 0) await project.store.compact()
    })
  }

  /**
   * Bind a project folder that a download made to its store.
   * @param directory - the folder.
   * @param id - the project's id.
   * @returns the project.
   */
  async adoptFolder(directory: string, id: ProjectId): Promise<Project> {
    const real = await realpath(directory)
    await this.writeFolder(id, real)
    this.projects.delete(real)
    const opened = await this.open(real)
    if (!(opened instanceof Project)) throw new Error(`${directory} did not open as a game project: ${opened.state}`)
    return opened
  }

  /**
   * The projects whose stores this computer holds, with the folders they last served.
   * @returns each project's id and folder.
   */
  async known(): Promise<{ readonly id: ProjectId; readonly directory: string }[]> {
    let entries: string[]
    try {
      entries = await readdir(join(this.options.dataRoot, 'stores'))
    } catch {
      // No stores folder yet: no project has a store.
      return []
    }
    const known: { id: ProjectId; directory: string }[] = []
    for (const entry of entries) {
      if (!/^[0-9a-f-]{36}$/u.test(entry)) continue
      const id = brandString<ProjectId>(entry)
      const directory = await this.folderOf(id)
      if (directory !== undefined) known.push({ id, directory })
    }
    return known
  }

  /**
   * Give a project a new id and another account's fingerprint, keeping its versions: the store moves to the new id,
   * and its sync record, which belongs to the old id, is deleted.
   * @param project - the project; no turn may run in it.
   * @param account - the fingerprint of the account it now belongs to.
   * @returns the project under its new id.
   * @throws {@link HistoryError} `busy` while a turn runs in the project.
   */
  async rekey(project: Project, account: string): Promise<Project> {
    const id = newProjectId()
    await project.run(async () => {
      if (project.busy) throw new HistoryError('busy')
      await writeProjectFile(project.directory, { id, account })
      await rm(join(this.storeDir(project.id), 'sync.json'), { force: true })
      await mkdir(join(this.options.dataRoot, 'stores'), { recursive: true })
      await rename(this.storeDir(project.id), this.storeDir(id))
    })
    this.projects.delete(project.directory)
    const opened = await this.open(project.directory)
    if (!(opened instanceof Project)) throw new Error(`${project.directory} did not open as a game project: ${opened.state}`)
    return opened
  }

  /**
   * The folder of a project's store.
   * @param id - the project's id.
   * @returns the folder.
   */
  /**
   * Mark a downloaded project, whose first conversation gets the hand-off note.
   * @param project - the project.
   */
  async markHandoff(project: Project): Promise<void> {
    await writeAtomic(join(this.storeDir(project.id), HANDOFF_FILE), `${JSON.stringify({ format: 1, at: Date.now() })}\n`)
  }

  /**
   * Take a downloaded project's hand-off mark: true for exactly one caller, which then tells its conversation.
   * @param project - the project.
   * @returns whether the project held the mark.
   */
  async takeHandoff(project: Project): Promise<boolean> {
    try {
      await unlink(join(this.storeDir(project.id), HANDOFF_FILE))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  /**
   * The folder of a project's version store and sync record.
   * @param id - the project's id.
   * @returns the folder under the data root, which need not exist.
   */
  storeDir(id: ProjectId): string {
    return join(this.options.dataRoot, 'stores', id)
  }

  /**
   * Open a project's store over another folder, as a download fills a temporary folder.
   * @param id - the project's id.
   * @param workTree - the folder.
   * @returns the store.
   */
  async openStore(id: ProjectId, workTree: string): Promise<VersionStore> {
    return await this.openStoreIn(this.storeDir(id), workTree)
  }

  /**
   * Open a store in a folder of the caller's over another folder, as a read-only copy of a game fills a temporary
   * folder from a store that is deleted afterwards.
   * @param storeDir - the store's Git folder.
   * @param workTree - the folder.
   * @returns the store.
   */
  async openStoreIn(storeDir: string, workTree: string): Promise<VersionStore> {
    const git = await this.options.git()
    if (git === undefined) throw new HistoryError('git-missing')
    return await VersionStore.open(git, storeDir, workTree, this.options.excludes, this.options.limits)
  }

  private async load(directory: string): Promise<Project | Unavailable> {
    if (await isReadOnlyCopy(directory)) return { state: 'read-only-copy' }
    if (!await isGameProject(directory)) return { state: 'not-a-project' }
    const git = await this.options.git()
    if (git === undefined) return { state: 'git-missing' }
    let file = await readProjectFile(directory)
    // A folder whose identity file is gone, as the user's own Git or a cleanup leaves it, keeps the id its store records.
    let id = file?.id ?? await this.storeFor(directory) ?? newProjectId()
    const holder = file === undefined ? undefined : await this.folderOf(id)
    if (file !== undefined && holder !== undefined && holder !== directory && await this.holds(holder, id)) {
      // A copy of a project folder that is still here: the copy becomes a project of its own.
      id = newProjectId()
      file = undefined
    }
    if (file?.id !== id) {
      const account = await this.options.account().catch(() => undefined)
      await writeProjectFile(directory, { id, ...(account === undefined ? {} : { account }) })
    }
    const storeDir = this.storeDir(id)
    const store = await VersionStore.open(git, storeDir, directory, this.options.excludes, this.options.limits)
    if (await store.latest() === undefined) {
      const pending = await store.pendingFiles(this.options.maxProjectFiles, this.options.maxProjectBytes)
      if (pending.count > this.options.maxProjectFiles || pending.bytes > this.options.maxProjectBytes) return { state: 'too-large' }
    }
    await this.writeFolder(id, directory)
    const project = new Project(directory, id, store, this.options.work)
    await this.finishApplying(project)
    return project
  }

  /** Finish a restore of another computer's version that a crash cut short. */
  private async finishApplying(project: Project): Promise<void> {
    const marker = join(project.store.git.gitDir, 'applying.json')
    const text = await readFile(marker, 'utf8').catch(() => undefined)
    if (text === undefined) return
    const parsed = ApplyingFile.safeParse(safeJson(text))
    const version = parsed.success ? await project.store.get(parsed.data.version) : undefined
    if (version !== undefined) await this.apply(project, version)
    else await rm(marker, { force: true })
  }

  /** The id of the store that last served a folder. */
  private async storeFor(directory: string): Promise<ProjectId | undefined> {
    return (await this.known()).find(entry => entry.directory === directory)?.id
  }

  private async folderOf(id: ProjectId): Promise<string | undefined> {
    const text = await readFile(join(this.storeDir(id), 'folder.json'), 'utf8').catch(() => undefined)
    if (text === undefined) return undefined
    const parsed = FolderFile.safeParse(safeJson(text))
    return parsed.success ? parsed.data.path : undefined
  }

  private async writeFolder(id: ProjectId, directory: string): Promise<void> {
    await mkdir(this.storeDir(id), { recursive: true })
    if (await this.folderOf(id) === directory) return
    await writeAtomic(join(this.storeDir(id), 'folder.json'), `${JSON.stringify({ format: 1, path: directory })}\n`)
  }

  /** Whether a folder still holds the project with this id. */
  private async holds(directory: string, id: ProjectId): Promise<boolean> {
    try {
      return (await readProjectFile(directory))?.id === id
    } catch {
      // A damaged identity file in the other folder: it no longer holds the project.
      return false
    }
  }

  private async loadDevice(): Promise<Device> {
    const file = join(this.options.dataRoot, 'device.json')
    const text = await readFile(file, 'utf8').catch(() => undefined)
    const parsed = text === undefined ? undefined : DeviceFile.safeParse(safeJson(text))
    if (parsed?.success === true) return { id: parsed.data.id, name: parsed.data.name }
    const device = { id: randomUUID(), name: await computerName() }
    await mkdir(this.options.dataRoot, { recursive: true })
    await writeAtomic(file, `${JSON.stringify({ format: 1, ...device })}\n`)
    return device
  }
}

/** The message of each {@link HistoryError} code. */
const HISTORY_ERROR_MESSAGES = {
  'busy': 'An agent turn is running in this project; try again when it ends.',
  'unknown-version': 'This project has no such version.',
  'git-missing': 'No Git runs on this computer.',
} as const

/** A failure of a history operation that the Remote reports with its own code. */
export class HistoryError extends Error {
  override name = 'HistoryError'

  /** @param code - what failed. */
  constructor(readonly code: keyof typeof HISTORY_ERROR_MESSAGES) {
    super(HISTORY_ERROR_MESSAGES[code])
  }
}

/**
 * The version id type from a string the store checked.
 * @param id - a 40-character hexadecimal commit id.
 * @returns the branded id.
 */
export function versionId(id: string): VersionId {
  return brandString<VersionId>(id)
}

/** The computer's name: macOS's Computer Name, else the host name without its `.local` suffix. */
async function computerName(): Promise<string> {
  if (process.platform === 'darwin') {
    const name = await new Promise<string>((settle) => {
      execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 2_000, encoding: 'utf8' }, (error, stdout) => {
        settle(error === null ? stdout.trim() : '')
      })
    })
    if (name !== '') return name
  }
  return hostname().replace(/\.local$/u, '') || 'This computer'
}

function firstLine(text: string): string {
  return text.trim().split('\n', 1)[0]?.trim() ?? ''
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // Invalid JSON reads as a value no schema accepts.
    return undefined
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
