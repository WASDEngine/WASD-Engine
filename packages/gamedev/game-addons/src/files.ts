/**
 * Inspect the files the Godot installer actually moves, including catalog overlays and rewritten resources.
 * Only the owner sees file contents. Tool failures name changed paths and never contain a way to approve the change.
 * @module @deepseek-ai/dsh-game-addons/src/files
 */
import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, readlink, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { createTwoFilesPatch } from 'diff'
import { GameAddonError } from './errors.ts'
import { isProjectPath } from './paths.ts'
import type { FileBaseline, HeldRecord } from './record.ts'
import type { GameAddon, GameAddonChange, GameAddonReview } from './types.ts'

/** Content hashes of an entire folder, in path order. A link is identified by its destination without following it. */
export type FileHashes = ReadonlyMap<string, string>

/** A staged folder with its final file hashes. */
export interface ProposedCopy {
  readonly folder: string
  readonly hashes: FileHashes
}

const NO_FOLLOW = constants.O_RDONLY | ('O_NOFOLLOW' in constants ? constants.O_NOFOLLOW : 0)
const MAX_PREVIEW_BYTES = 128 * 1024
const MAX_PREVIEW_PATHS = 100

function digest(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function unsafeFile(path: string): GameAddonError {
  return new GameAddonError(`Cannot check ${path} as a regular add-on file. Move it out of the add-on folder first.`, 'GAME_ADDON_NOT_REGULAR_FILE')
}

/**
 * Hash the bytes in place. Files in a staged installation must also be safe to record across platforms.
 * @param folder - absolute path of the folder to check.
 * @param staged - whether this folder is about to be installed.
 * @param signal - stop before moving any files.
 * @returns every file, including any sidecars supplied by the author.
 */
export async function fileHashes(folder: string, staged: boolean, signal: AbortSignal): Promise<FileHashes> {
  const files = new Map<string, string>()
  const visit = async (path: string, relative: string): Promise<void> => {
    signal.throwIfAborted()
    const info = await lstat(path)
    if (info.isDirectory()) {
      for (const name of (await readdir(path)).sort()) {
        await visit(join(path, name), relative === '' ? name : `${relative}/${name}`)
      }
      return
    }
    if (!staged && info.isSymbolicLink()) {
      files.set(relative || '.', `link:${digest(await readlink(path))}`)
      return
    }
    if (!info.isFile() || (staged && !isProjectPath(relative))) throw unsafeFile(path)
    const handle = await open(path, NO_FOLLOW)
    try {
      if (!(await handle.stat()).isFile()) throw unsafeFile(path)
      const hash = createHash('sha256')
      for await (const chunk of handle.createReadStream({ autoClose: false, signal })) {
        if (!Buffer.isBuffer(chunk)) throw unsafeFile(path)
        hash.update(chunk)
      }
      files.set(relative || '.', hash.digest('hex'))
    } finally {
      await handle.close()
    }
  }
  await visit(folder, '')
  return files
}

function stale(): GameAddonError {
  return new GameAddonError('The add-on or the proposed change has changed. Review its files again in Add-ons.', 'GAME_ADDON_REVIEW_STALE')
}

/**
 * Check the files again after the move. Editors and imports can change files while the installer holds its lock.
 * @param moved - the old copy in the trash or backup, before anything else changes.
 * @param expected - the files that passed the check under the project lock.
 * @param signal - cancellation rolls back the move.
 * @param subtree - a recorded path within the add-on when only part of the folder was removed.
 * @throws if this move took files other than those just checked.
 */
export async function verifyMovedFiles(
  moved: string, expected: FileHashes | undefined, signal: AbortSignal, subtree = '',
): Promise<void> {
  if (expected === undefined) throw stale()
  const actual = await fileHashes(moved, false, signal)
  let count = 0
  for (const [path, hash] of expected) {
    if (subtree !== '' && path !== subtree && !path.startsWith(`${subtree}/`)) continue
    const relative = subtree === '' ? path : path.slice(subtree.length + 1)
    if (actual.get(relative || '.') !== hash) throw stale()
    count += 1
  }
  if (actual.size !== count) throw stale()
  signal.throwIfAborted()
}

/** Read only small text files whose bytes still match this comparison. */
async function smallText(folder: string, path: string, expected: string | undefined): Promise<string | undefined> {
  if (expected === undefined) return ''
  if (expected.startsWith('link:') || !isProjectPath(path)) return undefined
  const absolute = join(folder, ...path.split('/'))
  if (!(await lstat(absolute)).isFile()) throw stale()
  const file = await open(absolute, NO_FOLLOW)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > MAX_PREVIEW_BYTES) return undefined
    const bytes = Buffer.alloc(info.size)
    const { bytesRead } = await file.read(bytes)
    if (bytesRead !== info.size || digest(bytes) !== expected) throw stale()
    return isUtf8(bytes) && !bytes.includes(0) ? bytes.toString() : undefined
  } finally {
    await file.close()
  }
}

/** Only newly generated files beside an actual asset can be skipped. Shipped sidecars always count. */
function generated(path: string, current: FileHashes, baseline: FileHashes): boolean {
  if (baseline.has(path) || current.get(path)?.startsWith('link:') === true) return false
  const source = path.replace(/\.(?:uid|import)$/u, '')
  return source !== path && current.has(source) && baseline.has(source)
}

/** Comparison shared by the installer, removal and the Add-ons dialog. */
export interface FileComparison {
  readonly fingerprint: string
  readonly verified: boolean
  readonly changes: readonly GameAddonChange[]
  readonly current: FileHashes
}

/**
 * Compare a folder against the installation's original files and a proposed replacement or removal.
 * @param projectDir - absolute project folder.
 * @param addon - catalog add-on.
 * @param record - the project's locked record.
 * @param folder - location of the copy in the project.
 * @param proposed - staged installation, absent for removal.
 * @param signal - stop before moving any files.
 * @returns changed paths and the fingerprint that identifies exactly this operation.
 */
export async function compareFiles(
  projectDir: string, addon: GameAddon, record: HeldRecord, folder: string, proposed: ProposedCopy | undefined, signal: AbortSignal,
): Promise<FileComparison> {
  const installed = record.entries.find(entry => entry.id === addon.id)
  const saved = record.files.get(addon.id)
  const verified = saved !== undefined && saved.version === installed?.version && saved.installedAt === installed.installedAt
  const baseline = new Map(Object.entries(verified ? saved.files : {}))
  const current = await fileHashes(folder, false, signal)
  const next = proposed?.hashes ?? new Map<string, string>()
  const fingerprint = digest(JSON.stringify([
    await realpath(projectDir), folder, addon.id, addon.version, addon.godot, installed, saved,
    [...current], proposed === undefined ? null : [...next],
  ]))
  const changes: GameAddonChange[] = []
  for (const path of new Set([...baseline.keys(), ...current.keys(), ...next.keys()])) {
    if (!next.has(path) && generated(path, current, baseline)) continue
    const local = verified && baseline.get(path) !== current.get(path)
    const before = current.get(path)
    const after = next.get(path)
    if (before === after && !local) continue
    let change: GameAddonChange['change'] = 'edit'
    if (before === after) change = 'same'
    else if (before === undefined) change = 'add'
    else if (after === undefined) change = 'delete'
    changes.push({ path, change, ...verified ? { local } : {} })
  }
  changes.sort((a, b) => Number(b.local === true) - Number(a.local === true) || a.path.localeCompare(b.path, 'en'))
  return { fingerprint, verified, changes, current }
}

/**
 * Require review of changed and unverified folders. A previous decision never authorizes a different change.
 * @param addon - the add-on being replaced or removed.
 * @param files - comparison repeated under the project lock, absent when there is no folder.
 * @param reviewed - fingerprint from the owner's decision, absent for agent calls.
 */
export function requireReview(addon: GameAddon, files: FileComparison | undefined, reviewed: string | undefined): void {
  if (reviewed !== undefined) {
    if (files?.fingerprint !== reviewed) throw stale()
    return
  }
  if (files === undefined) return
  const changed = files.changes.filter(item => item.local)
  if (files.verified && changed.length === 0) return
  const paths = changed.slice(0, 10).map(item => JSON.stringify(item.path)).join(', ').slice(0, 1000)
  const why = files.verified ? `has local edits (${changed.length}): ${paths}` : 'has no matching record of its original files'
  throw new GameAddonError(`${addon.title} ${why}. Its folder was left in place. Ask the user to review it in Add-ons. Do not remove it or retry with replace.`, 'GAME_ADDON_LOCALLY_MODIFIED')
}

/**
 * Show the owner what would change. Large or binary files still appear by path.
 * @param folder - the project's copy.
 * @param proposed - staged installation, absent for removal.
 * @param files - the comparison made under the lock.
 * @param signal - cancellation of the preview.
 * @returns changed paths and short unified diffs from the current to the proposed files.
 */
export async function previewFiles(
  folder: string, proposed: ProposedCopy | undefined, files: FileComparison, signal: AbortSignal,
): Promise<GameAddonReview> {
  const changes: GameAddonChange[] = []
  let remaining = MAX_PREVIEW_BYTES
  for (const item of files.changes.slice(0, MAX_PREVIEW_PATHS)) {
    signal.throwIfAborted()
    let patch: string | undefined
    if (remaining > 0 && item.change !== 'same') {
      const before = await smallText(folder, item.path, files.current.get(item.path))
      const after = proposed === undefined ? '' : await smallText(proposed.folder, item.path, proposed.hashes.get(item.path))
      if (before !== undefined && after !== undefined) {
        const diff = createTwoFilesPatch(`a/${item.path}`, `b/${item.path}`, before, after, undefined, undefined, { context: 3, maxEditLength: 1000, timeout: 50 })
        if (diff !== undefined && Buffer.byteLength(diff) <= remaining) {
          patch = diff
          remaining -= Buffer.byteLength(diff)
        }
      }
    }
    changes.push({ ...item, ...patch === undefined ? {} : { patch } })
  }
  return { fingerprint: files.fingerprint, verified: files.verified, changes, omitted: files.changes.length - changes.length }
}

/**
 * Update one installation's file list under the record lock.
 * @param record - project record before the change.
 * @param id - catalog id.
 * @param baseline - final installed files, absent on removal.
 */
export async function writeBaseline(record: HeldRecord, id: string, baseline: FileBaseline | undefined): Promise<void> {
  const files = new Map(record.files)
  if (baseline === undefined) files.delete(id)
  else files.set(id, baseline)
  await record.writeFiles(files)
}
