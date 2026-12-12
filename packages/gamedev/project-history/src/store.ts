/**
 * The version store of one game project: a Git folder in the app's data folder, never in the project, whose work tree
 * is the project folder and whose index is its own. Each version is a commit with no parent that holds the whole
 * project, so pruning a version frees exactly the files no other version holds; `refs/wasd/versions/<id>` lists the
 * versions and `refs/wasd/latest` names the newest, and each commit's message carries its label and metadata as
 * `WASD-*` trailers. The store holds its own copy of every file and borrows nothing from the project's own `.git`, so
 * the user's own Git commands never break a version. Callers serialize all calls on one store.
 */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChangedFileView, VersionId, VersionKind } from './types.ts'
import { GitCommandError, StoreGit, type GitLimits } from './git.ts'

/** What a new version records besides the project's files. */
export interface VersionMeta {
  /** What saves it. */
  readonly kind: VersionKind
  /** The label shown in History, such as the first line of the turn's prompt; cut to {@link LABEL_MAX_CHARS}. */
  readonly label: string
  /** This computer's id. */
  readonly deviceId: string
  /** This computer's name. */
  readonly deviceName: string
  /** The Session of the turn that saves it. */
  readonly sessionId?: string
  /** The turn's number. */
  readonly turn?: number
  /** For the version that ends a turn, the version saved when it started. */
  readonly turnStart?: VersionId
  /** The commit the project's own Git repository had checked out, when it has one. */
  readonly head?: string
}

/** A saved version with its metadata. */
export interface StoredVersion {
  /** The version's id: its commit's id. */
  readonly id: VersionId
  /** The id of the Git tree that holds its files. */
  readonly tree: string
  /** When it was saved, in milliseconds since the epoch. */
  readonly createdAt: number
  /** What saved it. */
  readonly kind: VersionKind
  /** Its label. */
  readonly label: string
  /** The id of the computer that saved it. */
  readonly deviceId: string
  /** The name of the computer that saved it. */
  readonly deviceName: string
  /** The version it was based on: the newest version of the store that saved it, before it. */
  readonly basedOn?: VersionId
  /** The Session of its turn. */
  readonly sessionId?: string
  /** Its turn's number. */
  readonly turn?: number
  /** For the version that ended a turn, the version saved when it started. */
  readonly turnStart?: VersionId
  /** The commit the project's own Git repository had checked out. */
  readonly head?: string
  /** Files changed since the version it was based on. */
  readonly filesChanged: number
}

/** Paths and sizes that keep files out of every version. */
export interface StoreExcludes {
  /** Git exclude patterns, as `info/exclude` reads them, besides the project's own `.gitignore` files. */
  readonly patterns: readonly string[]
  /** Bytes a file not yet in a version may hold; a larger one stays out until it shrinks. */
  readonly maxFileBytes: number
}

/** How long versions are kept: all of them, then the newest of each hour, then the newest of each day. */
export interface RetentionPolicy {
  /** Milliseconds during which every version is kept. */
  readonly keepAllMs: number
  /** Milliseconds during which the newest version of each hour is kept; older versions keep the newest of each day. */
  readonly keepHourlyMs: number
}

/** The longest label a version keeps, in characters. */
export const LABEL_MAX_CHARS = 200

/** The first line of every version's commit message. */
const VERSION_SUBJECT = 'WASD Engine version'

/** The ref that names a store's newest version. */
const LATEST_REF = 'refs/wasd/latest'

/** The prefix of the refs that list a store's versions. */
const VERSIONS_REF = 'refs/wasd/versions/'

/** The id Git gives a missing file in a comparison. */
const ZERO_ID = /^0+$/u

const COMMIT_ID = /^[0-9a-f]{40}$/u

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** One side of a file's change between two trees. */
interface TreeEntry {
  readonly mode: string
  readonly blob: string
}

/** A file's change between two trees: what it was and what it became; absent sides are undefined. */
interface TreeChange {
  readonly path: string
  readonly before: TreeEntry | undefined
  readonly after: TreeEntry | undefined
}

/**
 * Why {@link VersionStore.applyChange} changed nothing: the files whose current text differs from where the change
 * starts in a way that cannot be combined with it.
 */
export class UndoConflictError extends Error {
  override name = 'UndoConflictError'

  /** @param paths - the files, with `/` separators. */
  constructor(readonly paths: readonly string[]) {
    super(`These files cannot be combined: ${paths.join(', ')}`)
  }
}

/** One game project's version store. */
export class VersionStore {
  private latestCache: StoredVersion | null | undefined
  private changeCount = 0

  private constructor(readonly git: StoreGit, private readonly excludes: StoreExcludes) {}

  /** Counts the changes to this store's versions and its newest version since it was opened. */
  get revision(): number {
    return this.changeCount
  }

  /**
   * Open a store, making it on first use, and write its exclude patterns.
   * @param executable - absolute path of the Git program.
   * @param storeDir - the store's Git folder.
   * @param projectDir - the project folder, the store's work tree.
   * @param excludes - what stays out of versions.
   * @param limits - bounds of every Git command.
   * @returns the store.
   * @throws {@link GitCommandError} when Git cannot make or configure the store.
   */
  static async open(
    executable: string, storeDir: string, projectDir: string, excludes: StoreExcludes, limits: GitLimits,
  ): Promise<VersionStore> {
    await mkdir(storeDir, { recursive: true })
    const git = new StoreGit(executable, storeDir, projectDir, limits)
    if (!await exists(join(storeDir, 'HEAD'))) {
      // An empty template copies no hooks; a bare store keeps the project path out of its configuration.
      await git.run({ args: ['init', '--bare', '--quiet', '--template=', storeDir], outsideStore: true })
      for (const [key, value] of STORE_CONFIG) await git.run({ args: ['config', key, value] })
      await mkdir(join(storeDir, 'info'), { recursive: true })
      // Above the project's .gitattributes: no line-ending conversion, clean filter, or keyword expansion.
      await writeFile(join(storeDir, 'info', 'attributes'), '* -text -filter -ident\n')
    }
    const store = new VersionStore(git, excludes)
    await store.writeExcludes()
    return store
  }

  /**
   * The newest version.
   * @returns it, or undefined when the store has none.
   */
  async latest(): Promise<StoredVersion | undefined> {
    if (this.latestCache === undefined) {
      const id = await this.ref(LATEST_REF)
      this.latestCache = id === undefined ? null : await this.get(id) ?? null
    }
    return this.latestCache ?? undefined
  }

  /**
   * Save the project's files as a new version, unless they equal the newest version's.
   * @param meta - what the version records.
   * @param options - `force` saves a version even when the files are unchanged, as a restore does to mark itself.
   * @returns the newest version afterwards and whether this call saved it.
   * @throws {@link GitCommandError} when Git fails.
   */
  async snapshot(
    meta: VersionMeta, options: { readonly force?: boolean; readonly signal?: AbortSignal } = {},
  ): Promise<{ readonly version: StoredVersion; readonly created: boolean }> {
    await this.excludeLargeFiles()
    // No other Git writes this store, so a lock file is left from a Git that was stopped.
    await rm(join(this.git.gitDir, 'index.lock'), { force: true })
    // Exit status 1: some files could not be read, such as a file another program holds open; the rest are saved.
    await this.git.run({ args: ['add', '--all', '--ignore-errors', '--', '.'], allowExit: [1], ...signalOf(options.signal) })
    const tree = (await this.git.text(['write-tree'], signalOf(options.signal))).trim()
    const latest = await this.latest()
    if (latest !== undefined && latest.tree === tree && options.force !== true) return { version: latest, created: false }
    const filesChanged = latest === undefined ? await this.countFiles(tree) : (await this.treeChanges(latest.tree, tree)).length
    const createdAt = Math.max(Date.now(), (latest?.createdAt ?? 0) + 1)
    const message = versionMessage({ ...meta, basedOn: latest?.id, filesChanged, createdAt })
    const date = `@${String(Math.floor(createdAt / 1000))} +0000`
    const id = (await this.git.text(['commit-tree', tree, '-F', '-'], {
      input: message, env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, ...signalOf(options.signal),
    })).trim()
    await this.git.run({ args: ['update-ref', `${VERSIONS_REF}${id}`, id] })
    await this.git.run({ args: ['update-ref', LATEST_REF, id] })
    const version = parseVersion(id, tree, message)
    this.latestCache = version
    this.changeCount++
    return { version, created: true }
  }

  /**
   * Every version, newest first.
   * @returns the versions.
   */
  async list(): Promise<StoredVersion[]> {
    const output = await this.git.text(['for-each-ref', '--format=%(objectname)%00%(tree)%00%(contents)%00', VERSIONS_REF])
    const fields = output.split('\0')
    const versions: StoredVersion[] = []
    for (let index = 0; index + 2 < fields.length; index += 3) {
      const id = (fields[index] ?? '').trim()
      const tree = fields[index + 1] ?? ''
      if (!COMMIT_ID.test(id)) continue
      versions.push(parseVersion(id, tree, fields[index + 2] ?? ''))
    }
    return versions.sort((a, b) => b.createdAt - a.createdAt)
  }

  /**
   * One version.
   * @param id - the version's id.
   * @returns it, or undefined when the store does not list it.
   */
  async get(id: string): Promise<StoredVersion | undefined> {
    if (!COMMIT_ID.test(id)) return undefined
    const result = await this.git.run({
      args: ['for-each-ref', '--format=%(objectname)%00%(tree)%00%(contents)%00', `${VERSIONS_REF}${id}`],
    })
    const [found, tree, contents] = result.stdout.toString('utf8').split('\0')
    return found?.trim() === id ? parseVersion(id, tree ?? '', contents ?? '') : undefined
  }

  /**
   * The files a version changed since the version it was based on, or since an empty project.
   * @param version - the version.
   * @param since - the version to compare with; defaults to the one it was based on.
   * @returns the changed files, sorted by path.
   */
  async changes(version: StoredVersion, since?: StoredVersion): Promise<ChangedFileView[]> {
    const base = since ?? (version.basedOn === undefined ? undefined : await this.get(version.basedOn))
    const changes = base === undefined
      ? (await this.treeFiles(version.tree)).map(path => ({ path, before: undefined, after: { mode: '', blob: '' } }))
      : await this.treeChanges(base.tree, version.tree)
    return changes.map(changeView).sort((a, b) => a.path.localeCompare(b.path))
  }

  /**
   * Put a version's files into the project folder: every file, or only the named ones. A file the version lacks is
   * deleted; files that stay out of versions are left alone. The caller saves a version first, so nothing is lost.
   * @param version - the version to restore.
   * @param paths - the files to restore, with `/` separators; all when omitted.
   * @returns the files that changed.
   */
  async restore(version: StoredVersion, paths?: readonly string[]): Promise<ChangedFileView[]> {
    const before = await this.latest()
    if (paths === undefined) {
      await this.git.run({ args: ['restore', `--source=${version.id}`, '--staged', '--worktree', '--no-overlay', '--', '.'] })
    } else if (paths.length > 0) {
      await this.git.run({
        args: ['restore', `--source=${version.id}`, '--staged', '--worktree', '--no-overlay', '--pathspec-from-file=-', '--pathspec-file-nul'],
        input: paths.join('\0'),
      })
    }
    if (before === undefined) return await this.changes(version)
    const changes = await this.treeChanges(before.tree, version.tree)
    const selected = paths === undefined ? changes : changes.filter(change => paths.includes(change.path))
    return selected.map(changeView).sort((a, b) => a.path.localeCompare(b.path))
  }

  /**
   * Apply the change from one version to another onto the project folder's current files: each file the change
   * touches becomes what it is in `to`. A file that also differs from `from` in the current files keeps those
   * differences when its text combines with the change; otherwise nothing changes and the files are reported. Undoing
   * a turn applies the change from the version that ended it to the version that started it; combining another
   * computer's version applies the change from the last version both had to it. The caller saves a version first.
   * @param from - the version the change starts from.
   * @param to - the version the change leads to.
   * @returns the files that changed.
   * @throws {@link UndoConflictError} when a file differs in a way that cannot be combined with the change.
   */
  async applyChange(from: StoredVersion, to: StoredVersion): Promise<ChangedFileView[]> {
    const current = await this.latest()
    if (current === undefined) return []
    const change = await this.treeChanges(from.tree, to.tree)
    const differences = new Map((await this.treeChanges(from.tree, current.tree)).map(entry => [entry.path, entry]))
    const updates: { readonly path: string; readonly entry: TreeEntry | undefined }[] = []
    const conflicts: string[] = []
    for (const file of change) {
      const difference = differences.get(file.path)
      const now = difference === undefined ? file.before : difference.after
      if (sameEntry(now, file.after)) continue
      if (sameEntry(now, file.before)) {
        updates.push({ path: file.path, entry: file.after })
        continue
      }
      const merged = await this.mergeText(now, file.before, file.after)
      if (merged === undefined) conflicts.push(file.path)
      else updates.push({ path: file.path, entry: merged })
    }
    if (conflicts.length > 0) throw new UndoConflictError(conflicts.sort())
    if (updates.length === 0) return []
    const target = await this.treeWith(current.tree, updates)
    await this.git.run({
      args: ['restore', `--source=${target}`, '--staged', '--worktree', '--no-overlay', '--pathspec-from-file=-', '--pathspec-file-nul'],
      input: updates.map(update => update.path).join('\0'),
    })
    return (await this.treeChanges(current.tree, target)).map(changeView).sort((a, b) => a.path.localeCompare(b.path))
  }

  /**
   * Remove versions the retention policy no longer keeps, and free the files only they held.
   * @param policy - how long versions are kept.
   * @param keep - versions kept regardless, such as the one this computer last synced.
   * @param now - the current time, in milliseconds since the epoch.
   * @returns the ids of the removed versions.
   */
  async prune(policy: RetentionPolicy, keep: ReadonlySet<string>, now: number): Promise<string[]> {
    const versions = await this.list()
    const latest = await this.latest()
    const kept = new Set<string>(keep)
    if (latest !== undefined) kept.add(latest.id)
    const buckets = new Set<string>()
    for (const version of versions) {
      const age = now - version.createdAt
      if (age <= policy.keepAllMs) {
        kept.add(version.id)
        continue
      }
      const bucket = age <= policy.keepHourlyMs ? `h${String(Math.floor(version.createdAt / HOUR_MS))}` : `d${String(Math.floor(version.createdAt / DAY_MS))}`
      // Newest first, so the first version of each bucket is its newest.
      if (!buckets.has(bucket)) {
        buckets.add(bucket)
        kept.add(version.id)
      }
    }
    const removed = versions.filter(version => !kept.has(version.id)).map(version => version.id)
    if (removed.length > 0) {
      await this.git.run({ args: ['update-ref', '--stdin'], input: removed.map(id => `delete ${VERSIONS_REF}${id}\n`).join('') })
      this.changeCount++
    }
    return removed
  }

  /**
   * Repack the store and delete files that no version holds anymore.
   * @param signal - ends the work.
   */
  async compact(signal?: AbortSignal): Promise<void> {
    await this.git.run({ args: ['pack-refs', '--all', '--prune'], ...signalOf(signal) })
    await this.git.run({ args: ['gc', '--quiet', '--prune=now'], ...signalOf(signal) })
  }

  /**
   * Bytes the store's Git folder takes on disk.
   * @returns the total size of its object files.
   */
  async size(): Promise<number> {
    const output = await this.git.text(['count-objects', '-v'])
    const kib = (field: string): number => Number(/^(\S+): (\d+)$/mu.exec(output.split('\n').find(line => line.startsWith(`${field}:`)) ?? '')?.[2] ?? 0)
    return (kib('size') + kib('size-pack')) * 1024
  }

  /**
   * Write the objects of some versions that others lack into one self-contained pack file.
   * @param include - versions whose files the pack holds.
   * @param exclude - versions whose files the receiver already holds.
   * @param file - the pack file to write; it must not exist.
   * @returns the pack's SHA-256 and size.
   */
  async writePack(
    include: readonly string[], exclude: readonly string[], file: string,
  ): Promise<{ readonly sha256: string; readonly bytes: number }> {
    const input = [...include, ...exclude.map(id => `^${id}`)].join('\n') + '\n'
    return await this.git.toFile({ args: ['pack-objects', '--stdout', '--revs', '--delta-base-offset', '--quiet'], input }, file)
  }

  /**
   * Add the objects of a pack file to the store after Git checks every object in it.
   * @param file - the pack file.
   */
  async readPack(file: string): Promise<void> {
    await this.git.run({ args: ['index-pack', '--stdin'], inputFile: file })
  }

  /**
   * List versions whose objects the store holds, such as versions another computer uploaded.
   * @param ids - the versions' ids.
   * @returns the ids the store now lists.
   */
  async adopt(ids: readonly string[]): Promise<string[]> {
    const adopted: string[] = []
    for (const id of ids) {
      if (!COMMIT_ID.test(id)) continue
      const result = await this.git.run({ args: ['cat-file', '-e', `${id}^{commit}`], allowExit: [1, 128] })
      if (result.exitCode !== 0) continue
      await this.git.run({ args: ['update-ref', `${VERSIONS_REF}${id}`, id] })
      adopted.push(id)
    }
    if (adopted.length > 0) this.changeCount++
    return adopted
  }

  /**
   * Make a version the store's newest, as after {@link restore} put another computer's version into the project
   * folder and the store's index.
   * @param version - the version.
   */
  async setLatest(version: StoredVersion): Promise<void> {
    await this.git.run({ args: ['update-ref', LATEST_REF, version.id] })
    this.latestCache = version
    this.changeCount++
  }

  /**
   * The file of a version, as bytes.
   * @param version - the version.
   * @param path - the file's path with `/` separators.
   * @returns its bytes, or undefined when the version lacks it.
   */
  async readFile(version: StoredVersion, path: string): Promise<Buffer | undefined> {
    const result = await this.git.run({ args: ['cat-file', 'blob', `${version.id}:${path}`], allowExit: [128] })
    return result.exitCode === 0 ? result.stdout : undefined
  }

  /**
   * The files a first version would hold: their number and bytes, files kept out for their size excluded. Counting
   * stops past the limits, so a folder far over them costs no more than one over them.
   * @param maxFiles - the most files the caller allows.
   * @param maxBytes - the most bytes the caller allows.
   * @returns the files counted and their bytes.
   */
  async pendingFiles(maxFiles: number, maxBytes: number): Promise<{ readonly count: number; readonly bytes: number }> {
    await this.excludeLargeFiles()
    let output: string
    try {
      output = await this.git.text(['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
    } catch (error) {
      // A listing longer than the output limit names more files than any limit allows.
      if (error instanceof GitCommandError && error.exitCode === null) {
        return { count: Number.MAX_SAFE_INTEGER, bytes: Number.MAX_SAFE_INTEGER }
      }
      throw error
    }
    let count = 0
    let bytes = 0
    for (const path of output.split('\0')) {
      if (path === '') continue
      count++
      bytes += await fileSize(join(this.git.workTree, path)) ?? 0
      if (count > maxFiles || bytes > maxBytes) break
    }
    return { count, bytes }
  }

  /**
   * The bytes of a version's files, before compression.
   * @param version - the version.
   * @returns their total size.
   */
  async treeBytes(version: StoredVersion): Promise<number> {
    const output = await this.git.text(['ls-tree', '-r', '-l', '-z', version.tree])
    let bytes = 0
    for (const line of output.split('\0')) {
      const size = /^\d+ blob [0-9a-f]+ +(\d+)\t/u.exec(line)?.[1]
      if (size !== undefined) bytes += Number(size)
    }
    return bytes
  }

  /**
   * Read the commit the project's own Git repository has checked out.
   * @returns the commit, or undefined when the project has no repository or Git cannot tell.
   */
  async projectHead(): Promise<string | undefined> {
    const projectGit = join(this.git.workTree, '.git')
    if (!await exists(projectGit)) return undefined
    const result = await this.git.run({
      args: ['--git-dir', projectGit, 'rev-parse', '--verify', '--quiet', 'HEAD'],
      env: { GIT_INDEX_FILE: join(projectGit, 'index') }, allowExit: [1, 128],
    })
    const head = result.stdout.toString('utf8').trim()
    return result.exitCode === 0 && COMMIT_ID.test(head) ? head : undefined
  }

  private async ref(name: string): Promise<string | undefined> {
    const result = await this.git.run({ args: ['rev-parse', '--verify', '--quiet', name], allowExit: [1, 128] })
    const id = result.stdout.toString('utf8').trim()
    return result.exitCode === 0 && COMMIT_ID.test(id) ? id : undefined
  }

  private async countFiles(tree: string): Promise<number> {
    return (await this.treeFiles(tree)).length
  }

  private async treeFiles(tree: string): Promise<string[]> {
    const output = await this.git.text(['ls-tree', '-r', '-z', '--name-only', tree])
    return output.split('\0').filter(path => path !== '')
  }

  private async treeChanges(from: string, to: string): Promise<TreeChange[]> {
    if (from === to) return []
    const output = await this.git.text(['diff-tree', '-r', '-z', '--no-renames', '--no-commit-id', from, to])
    const fields = output.split('\0')
    const changes: TreeChange[] = []
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const header = fields[index] ?? ''
      const path = fields[index + 1] ?? ''
      const match = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) [A-Z]/u.exec(header)
      if (match === null) continue
      const [, beforeMode = '', afterMode = '', beforeBlob = '', afterBlob = ''] = match
      changes.push({
        path,
        before: ZERO_ID.test(beforeBlob) ? undefined : { mode: beforeMode, blob: beforeBlob },
        after: ZERO_ID.test(afterBlob) ? undefined : { mode: afterMode, blob: afterBlob },
      })
    }
    return changes
  }

  /** A tree that is `base` with each update's file set or, without an entry, removed. */
  private async treeWith(
    base: string, updates: readonly { readonly path: string; readonly entry: TreeEntry | undefined }[],
  ): Promise<string> {
    const index = join(this.git.gitDir, `undo-${randomUUID()}.index`)
    try {
      await this.git.run({ args: ['read-tree', base], env: { GIT_INDEX_FILE: index } })
      const lines = updates.map(update => update.entry === undefined
        ? `0 ${'0'.repeat(40)}\t${update.path}`
        : `${update.entry.mode} ${update.entry.blob}\t${update.path}`)
      await this.git.run({ args: ['update-index', '-z', '--index-info'], input: lines.join('\0') + '\0', env: { GIT_INDEX_FILE: index } })
      return (await this.git.text(['write-tree'], { env: { GIT_INDEX_FILE: index } })).trim()
    } finally {
      await rm(index, { force: true })
    }
  }

  /**
   * Apply the change from `from` to `to` onto `ours` when all three are text files that combine without conflict.
   * @param ours - the current file.
   * @param from - the file where the change starts.
   * @param to - the file the change leads to.
   * @returns the combined file, or undefined when they do not combine.
   */
  private async mergeText(
    ours: TreeEntry | undefined, from: TreeEntry | undefined, to: TreeEntry | undefined,
  ): Promise<TreeEntry | undefined> {
    if (ours === undefined || from === undefined || to === undefined || ours.mode !== '100644' && ours.mode !== '100755') return undefined
    const folder = await mkdtemp(join(this.git.gitDir, 'merge-'))
    try {
      const files: string[] = []
      for (const [name, entry] of [['ours', ours], ['base', from], ['theirs', to]] as const) {
        const bytes = (await this.git.run({ args: ['cat-file', 'blob', entry.blob] })).stdout
        if (bytes.subarray(0, 8000).includes(0)) return undefined
        const file = join(folder, name)
        await writeFile(file, bytes)
        files.push(file)
      }
      const merged = await this.git.run({ args: ['merge-file', '-p', ...files], allowExit: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 255] })
      if (merged.exitCode !== 0) return undefined
      const blob = (await this.git.text(['hash-object', '-w', '--stdin'], { input: merged.stdout })).trim()
      return { mode: ours.mode, blob }
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  private async writeExcludes(): Promise<void> {
    await mkdir(join(this.git.gitDir, 'info'), { recursive: true })
    const large = await this.largeFiles()
    const text = [
      '# Written by WASD Engine: what stays out of the project\'s versions.',
      ...this.excludes.patterns,
      ...large.map(path => `/${escapePattern(path)}`),
    ].join('\n') + '\n'
    const file = join(this.git.gitDir, 'info', 'exclude')
    const current = await readFile(file, 'utf8').catch(() => undefined)
    if (current !== text) await writeAtomic(file, text)
  }

  /** Keep files over the size limit that no version holds yet out of versions, and let them in once they shrink. */
  private async excludeLargeFiles(): Promise<void> {
    const listed = new Set(await this.largeFiles())
    let changed = false
    for (const path of listed) {
      const size = await fileSize(join(this.git.workTree, path))
      if (size === undefined || size <= this.excludes.maxFileBytes) {
        listed.delete(path)
        changed = true
      }
    }
    const output = await this.git.text(['ls-files', '--others', '--exclude-standard', '-z'])
    for (const path of output.split('\0')) {
      if (path === '' || listed.has(path)) continue
      const size = await fileSize(join(this.git.workTree, path))
      if (size !== undefined && size > this.excludes.maxFileBytes) {
        listed.add(path)
        changed = true
      }
    }
    if (!changed) return
    await writeAtomic(join(this.git.gitDir, 'large-files.json'), JSON.stringify([...listed].sort()) + '\n')
    await this.writeExcludes()
  }

  /** The files kept out for their size, as `large-files.json` lists them. */
  private async largeFiles(): Promise<string[]> {
    try {
      const value: unknown = JSON.parse(await readFile(join(this.git.gitDir, 'large-files.json'), 'utf8'))
      return Array.isArray(value) ? value.filter((path): path is string => typeof path === 'string' && path !== '') : []
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
}

/** The store's own configuration: no line-ending conversion, file monitor, or automatic collection. */
const STORE_CONFIG: readonly (readonly [string, string])[] = [
  ['core.autocrlf', 'false'],
  ['core.safecrlf', 'false'],
  ['core.fsmonitor', 'false'],
  ['core.untrackedCache', 'true'],
  ['core.quotePath', 'false'],
  ['core.longpaths', 'true'],
  ['gc.auto', '0'],
  ['gc.pruneExpire', 'now'],
  ['gc.reflogExpire', 'now'],
  ['core.logAllRefUpdates', 'false'],
]

/** The commit message of a version: a fixed subject, then its label and metadata as `WASD-*` trailers. */
function versionMessage(
  fields: VersionMeta & { readonly basedOn: VersionId | undefined; readonly filesChanged: number; readonly createdAt: number },
): string {
  const trailers: [string, string | number | undefined][] = [
    ['Label', cutLabel(fields.label)],
    ['Kind', fields.kind],
    ['Time', fields.createdAt],
    ['Device', fields.deviceId],
    ['Device-Name', oneLine(fields.deviceName)],
    ['Based-On', fields.basedOn],
    ['Session', fields.sessionId],
    ['Turn', fields.turn],
    ['Turn-Start', fields.turnStart],
    ['Head', fields.head],
    ['Files', fields.filesChanged],
  ]
  return `${VERSION_SUBJECT}\n\n${trailers.filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `WASD-${key}: ${String(value)}`).join('\n')}\n`
}

/** Parse a version's commit message. */
function parseVersion(id: string, tree: string, message: string): StoredVersion {
  const trailers = new Map<string, string>()
  for (const line of message.split('\n')) {
    const match = /^WASD-([A-Za-z-]+): (.*)$/u.exec(line)
    if (match !== null) trailers.set(match[1] ?? '', match[2] ?? '')
  }
  const versionId = (key: string): VersionId | undefined => {
    const value = trailers.get(key)
    return value !== undefined && COMMIT_ID.test(value) ? brandString<VersionId>(value) : undefined
  }
  const number = (key: string): number | undefined => {
    const value = Number(trailers.get(key))
    return Number.isSafeInteger(value) ? value : undefined
  }
  const kind = trailers.get('Kind')
  return {
    id: brandString<VersionId>(id),
    tree: tree.trim(),
    createdAt: number('Time') ?? 0,
    kind: isKind(kind) ? kind : 'timer',
    label: trailers.get('Label') ?? '',
    deviceId: trailers.get('Device') ?? '',
    deviceName: trailers.get('Device-Name') ?? '',
    ...optional('basedOn', versionId('Based-On')),
    ...optional('sessionId', trailers.get('Session')),
    ...optional('turn', number('Turn')),
    ...optional('turnStart', versionId('Turn-Start')),
    ...optional('head', trailers.get('Head')),
    filesChanged: number('Files') ?? 0,
  }
}

const KINDS: ReadonlySet<string> = new Set<VersionKind>(['turn-start', 'turn', 'timer', 'restore', 'undo', 'sync'])

function isKind(value: string | undefined): value is VersionKind {
  return value !== undefined && KINDS.has(value)
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V }
}

/**
 * Cut a label to one line of at most {@link LABEL_MAX_CHARS} code points, as the site counts them, between graphemes.
 * @param label - the label, such as a prompt.
 * @returns the label as History keeps it, ending in an ellipsis when cut.
 */
export function cutLabel(label: string): string {
  const line = oneLine(label)
  if (Array.from(line).length <= LABEL_MAX_CHARS) return line
  let cut = ''
  let used = 0
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(line)) {
    const size = Array.from(segment).length
    if (used + size > LABEL_MAX_CHARS - 1) break
    cut += segment
    used += size
  }
  return `${cut}…`
}

function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

function changeView(change: TreeChange): ChangedFileView {
  if (change.before === undefined) return { path: change.path, change: 'added' }
  if (change.after === undefined) return { path: change.path, change: 'deleted' }
  return { path: change.path, change: 'modified' }
}

function sameEntry(a: TreeEntry | undefined, b: TreeEntry | undefined): boolean {
  return a === undefined ? b === undefined : b !== undefined && a.blob === b.blob && a.mode === b.mode
}

/** A path as an exclude pattern that matches only itself. */
function escapePattern(path: string): string {
  return path.replace(/[\\*?[\]!# ]/gu, character => `\\${character}`)
}

function signalOf(signal: AbortSignal | undefined): { signal?: AbortSignal } {
  return signal === undefined ? {} : { signal }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    // ENOENT or an unreadable parent: the path is not there for this store.
    return false
  }
}

async function fileSize(path: string): Promise<number | undefined> {
  try {
    const info = await stat(path)
    return info.isFile() ? info.size : undefined
  } catch {
    // The file is gone or unreadable; it is not kept out for its size.
    return undefined
  }
}

/**
 * Write a file through a temporary sibling that one rename moves into place.
 * @param file - the file.
 * @param text - its text.
 */
export async function writeAtomic(file: string, text: string): Promise<void> {
  const temporary = `${file}.${createHash('sha256').update(randomUUID()).digest('hex').slice(0, 12)}.tmp`
  await writeFile(temporary, text)
  try {
    await rename(temporary, file)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

export { GitCommandError }
