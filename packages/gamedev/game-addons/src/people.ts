/**
 * What the tools that make rigged people and characters share: their folder and their names, one call at a time for each
 * name, the import of a finished GLB, and its record, by which the same call again goes on where a stopped one ended.
 * @module @deepseek-ai/dsh-game-addons/src/people
 */
import { lstat, readFile, realpath, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { errorMessage } from '@deepseek-ai/dsh-error'
import type { HumanSpec } from '@deepseek-ai/dsh-game-mcp'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { projectRelative, settled } from './manager.ts'
import { projectEntry, projectFolder } from './paths.ts'
import { STATE_DIR } from './record.ts'
import type { GameAddonToolHost } from './tools.ts'

/** Where the GLBs go, below the folder that the add-ons' guides keep a game's models in. */
export const PEOPLE = 'models/people'

/** The game project that gets a person or a character. */
export interface PeopleProject {
  /** Its absolute folder. */
  readonly folder: string
  /** The same with its links resolved and its letters as they are on the disk. */
  readonly root: string
  readonly engine: 'godot' | 'unreal'
}

/**
 * Look at the project that a call names.
 * @param folder - its absolute folder.
 * @returns the project.
 */
export async function peopleProject(folder: string): Promise<PeopleProject> {
  const engine = await projectEntry(folder, 'project.godot') === undefined ? 'unreal' : 'godot'
  // macOS and Windows take models and Models for one folder, an exported game does not: results name what is on the disk.
  return { folder, root: await realpath(folder), engine }
}

/**
 * The absolute path of a file of a project, below the folder as the call named it: Windows resolves a mapped drive to a
 * path of another computer, which the tools that get the path of a result refuse.
 * @param project - its project.
 * @param path - its path with links resolved.
 * @returns the path for a result.
 */
export function absolutePath(project: PeopleProject, path: string): string {
  return join(project.folder, ...projectRelative(project.root, path).split('/'))
}

/**
 * A GLB's path as a result names it.
 * @param project - its project.
 * @param path - its path with links resolved.
 * @returns its `res://` path in a Godot project, else its absolute path.
 */
export function shownPath(project: PeopleProject, path: string): string {
  return project.engine === 'godot' ? `res://${projectRelative(project.root, path)}` : absolutePath(project, path)
}

/** Why nothing was imported into an Unreal project. */
export const NO_EDITOR = 'Unreal Engine tools are unavailable in this Host.'

/** What a tool says of its argument for the name. */
export const NAME_RULE = 'ASCII letter then up to 31 letters, digits or underscores.'

/**
 * Refuse a name that cannot be a file's and an asset's on every system.
 * @param name - the asset name that a call asks for.
 * @throws {ToolArgsError} for such a name.
 */
export function checkName(name: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/u.test(name) || /^(?:con|prn|aux|nul|com\d|lpt\d|none)$/iu.test(name)) {
    throw new ToolArgsError(['Use an asset name of 1–32 letters, digits or underscores starting with a letter, such as Ari. Avoid reserved file names.'])
  }
}

/**
 * A reason as whole sentences, which others can follow.
 * @param reason - the reason.
 * @param limit - the most characters of it. A longer one is cut between two words.
 * @returns the sentences.
 */
export function sentences(reason: string, limit: number): string {
  const text = reason.trim()
  const kept = text.length <= limit ? text : `${text.slice(0, limit).replace(/\s+\S*$/u, '')} …`
  return /[.!?…]$/u.test(kept) ? kept : `${kept}.`
}

/**
 * The note on a GLB whose import did not happen.
 * @param reason - why it did not.
 * @returns the note.
 */
export function pendingNote(reason: string): string {
  return `GLB saved. Import pending. ${sentences(reason, 1000)}`
}

/** What became of the import of a finished GLB. */
export interface Imported {
  /** Whether the engine has the model now. */
  readonly done: boolean
  readonly mesh?: string
  /** The add-ons that it added to the project or updated. */
  readonly addons?: readonly string[]
  readonly notes: readonly string[]
}

/**
 * Have Godot import a project, once. Never retry an interrupted import.
 * @param ctx - context with the optional Godot importer.
 * @param folder - the project's folder.
 * @param signal - cancellation.
 * @returns what is left to do or to check, if anything.
 */
export async function importGodot(ctx: Context, folder: string, signal: AbortSignal): Promise<Imported> {
  try {
    const report = await ctx.get('godot')?.importProject(folder, signal)
    if (report === undefined) return { done: false, notes: [pendingNote('The Godot runtime is unavailable.')] }
    return { done: true, notes: issueNotes(report.issues[0]?.message) }
  } catch (error) {
    signal.throwIfAborted()
    return { done: false, notes: [pendingNote(errorMessage(error))] }
  }
}

/**
 * The note on an import that Godot finished with errors or warnings.
 * @param issue - the first of them.
 * @returns the note, or none without one.
 */
export function issueNotes(issue: string | undefined): string[] {
  return issue === undefined ? [] : [`Check the Godot project import. ${sentences(issue, 400)}`]
}

/**
 * Import a finished GLB into an Unreal project.
 * @param ctx - context with the optional Unreal provider.
 * @param folder - the project's folder.
 * @param spec - the person, of whom an import reads the name and, for the controls that it looks for, the quality.
 * @param glb - the GLB.
 * @param convert - whether the user agreed to convert a project of an older Unreal Engine.
 * @param signal - cancellation.
 * @returns the mesh, or what is left to do.
 */
export async function importUnreal(
  ctx: Context, folder: string, spec: HumanSpec, glb: string, convert: boolean, signal: AbortSignal,
): Promise<Imported> {
  signal.throwIfAborted()
  try {
    // Of a call that is stopped, the person that Unreal finished anyway comes back too.
    const result = await ctx.serial('game-mcp/unreal-human', folder, spec, glb, convert, signal)
    if (result?.ok && 'mesh' in result) return { done: true, mesh: result.mesh, notes: [] }
    return { done: false, notes: [pendingNote(result?.ok === false ? result.reason : NO_EDITOR)] }
  } catch (error) {
    signal.throwIfAborted()
    return { done: false, notes: [pendingNote(errorMessage(error))] }
  }
}

/** Whether an Unreal project still has an asset, which the user may have deleted since its import. */
async function hasAsset(folder: string, asset: string): Promise<boolean> {
  const file = join(folder, 'Content', `${asset.slice('/Game/'.length)}.uasset`)
  return await stat(file).then(found => found.isFile(), () => false)
}

/** What is left to do for a finished GLB and to say of it. */
export interface PendingRig<Rig> {
  /** What its provider returned besides the path. */
  readonly rig: Rig
  /** The add-ons that a call changed which was stopped then. */
  readonly addons: readonly string[]
  /** The mesh, once Unreal has imported it. */
  readonly mesh?: string | undefined
}

/** The choices that a GLB is built from, among them the name of its asset. */
interface Choices {
  readonly name: string
}

/**
 * The records of finished GLBs of one kind, each with the choices that the GLB was built from. One stays until a call has
 * said that the model is imported, so that repeating the call builds nothing.
 */
export class PendingRigs<Rig extends { readonly bytes: number }> {
  /**
   * @param kind - what the names of the records' files start with.
   * @param rig - reads what a provider returned.
   */
  constructor(private readonly kind: string, private readonly rig: z.ZodType<Rig>) {}

  /**
   * Remember a finished GLB.
   * @param folder - the project's folder.
   * @param spec - the choices.
   * @param pending - what there is to remember.
   * @returns whether the record could be written.
   */
  async keep(folder: string, spec: Choices, pending: PendingRig<Rig>): Promise<boolean> {
    const { rig, addons, mesh } = pending
    try {
      const file = join(await projectFolder(folder, STATE_DIR), this.file(spec.name))
      const kept = { spec, rig, ...addons.length === 0 ? {} : { addons }, ...mesh === undefined ? {} : { mesh } }
      await writeFileAtomic(file, `${JSON.stringify(kept)}\n`, { mode: 0o644 })
      return true
    } catch (_unwritable) {
      // The GLB is finished; without the record, a repeated call only asks for a new name.
      return false
    }
  }

  /**
   * Forget a GLB once a call has said that it is imported.
   * @param folder - the project's folder.
   * @param name - the asset name.
   */
  async drop(folder: string, name: string): Promise<void> {
    try {
      const file = await projectEntry(folder, `${STATE_DIR}/${this.file(name)}`)
      // Node tries again on Windows, where a virus scanner may hold the file for a moment, only for a recursive removal.
      if (file !== undefined) await rm(file, { force: true, recursive: true, maxRetries: 3 })
    } catch (error) {
      // The model is finished, and a repeated call that finds the record gets the same answer.
      void error
    }
  }

  /**
   * Find the GLB that an earlier call built without saying that it is imported.
   * @param folder - the project's folder.
   * @param spec - the choices.
   * @param glb - the file that is there.
   * @returns what is remembered; undefined when the file was built from other choices or is no such GLB.
   */
  async find(folder: string, spec: Choices, glb: string): Promise<PendingRig<Rig> | undefined> {
    let kept: unknown
    try {
      kept = JSON.parse(await readFile(join(folder, STATE_DIR, this.file(spec.name)), 'utf8'))
    } catch (_none) {
      // ENOENT: no GLB of that name waits. A damaged file names none either.
      return undefined
    }
    const { data } = z.object({
      spec: z.unknown(), rig: this.rig, addons: z.array(z.string()).exactOptional(), mesh: z.string().startsWith('/Game/').exactOptional(),
    }).safeParse(kept)
    if (data === undefined || JSON.stringify(data.spec) !== JSON.stringify(spec)) return undefined
    if ((await lstat(glb)).size !== data.rig.bytes) return undefined
    return { rig: data.rig, addons: data.addons ?? [], mesh: data.mesh }
  }

  /**
   * Look for the GLB that a call asks for, before anything is built for it.
   * @param ctx - context with the optional Unreal provider.
   * @param project - the project.
   * @param spec - the choices.
   * @param convert - whether the user agreed to convert a project of an older Unreal Engine.
   * @param signal - cancellation.
   * @returns the finished GLB of an earlier call with the same choices, with its mesh while Unreal has that; undefined
   *   when the name is free.
   * @throws {ToolArgsError} when another GLB has the name; the Unreal tools' error for a project that can take none.
   */
  async open(
    ctx: Context, project: PeopleProject, spec: Choices, convert: boolean, signal: AbortSignal,
  ): Promise<PendingRig<Rig> & { readonly path: string } | undefined> {
    const { folder, root, engine } = project
    const path = await projectEntry(folder, `${PEOPLE}/${spec.name}.glb`)
    const pending = path === undefined ? undefined : await this.find(folder, spec, path)
    if (path !== undefined && pending === undefined) {
      throw new ToolArgsError([`${projectRelative(root, await realpath(path).catch(() => path))} exists. Choose a new name.`])
    }
    const mesh = pending?.mesh !== undefined && await hasAsset(folder, pending.mesh) ? pending.mesh : undefined
    if (engine === 'unreal' && mesh === undefined) {
      await ctx.serial('game-mcp/check-unreal-human', folder, spec.name, pending !== undefined, convert, signal)
    }
    return path === undefined || pending === undefined ? undefined : { ...pending, path, mesh }
  }

  private file(name: string): string {
    return `${this.kind}-${name}.json`
  }
}

/**
 * How a GLB that waits for its import gets there.
 * @param kept - whether its record could be written.
 * @returns the note.
 */
export function againNote(kept: boolean): string {
  return kept
    ? 'The same call imports it without building it again.'
    : `Its record in ${STATE_DIR} could not be written, so delete the GLB before you call again.`
}

/** A person or a character that a call made or found. */
export interface Made<Value> {
  readonly value: Value
  /** Forget what was left to say, once a caller gets the value; it never rejects. */
  readonly told: () => Promise<void>
}

/** One that a call is making. */
interface Making {
  /** Everything that the call asks for besides the project and the name, and the tool that it calls. */
  readonly choices: string
  /** The call's cancellation. */
  readonly signal: AbortSignal
  /** Settles once nothing works on it any more, which can be a while after the call was stopped. */
  readonly made: Promise<Made<unknown>>
}

/** Those that calls are making, for each add-on manager, which the Session's tools and those of connected agents share. */
const making = new WeakMap<GameAddonToolHost['manager'], Map<string, Making>>()

/** Give one to a caller, unless the caller is gone by then. */
async function hand<Value>(made: Promise<Made<Value>>, signal: AbortSignal): Promise<Value> {
  await settled(made, signal)
  const { value, told } = await made
  await told()
  return value
}

/**
 * Make a person or a character, or get the one that another call is making. The same call again, as from a client that
 * gave up on the first, gets the same result, also of a first one that was stopped and finished anyway, and otherwise
 * goes on with what is there when that one was stopped.
 * @param manager - the add-on manager that the tools share.
 * @param project - the project.
 * @param name - the asset name.
 * @param choices - the tool, and everything else that the call asks for.
 * @param signal - the call's cancellation, which ends the wait at once.
 * @param make - makes it.
 * @returns what was made.
 * @throws {ToolArgsError} while another call makes one of that name from other choices.
 */
export async function makeOnce<Value>(
  manager: GameAddonToolHost['manager'], project: PeopleProject, name: string, choices: string, signal: AbortSignal,
  make: () => Promise<Made<Value>>,
): Promise<Value> {
  const people = making.get(manager) ?? new Map<string, Making>()
  making.set(manager, people)
  // A disk that takes both letter cases has one file for Ari and ari.
  const key = `${project.root}\n${name.toLowerCase()}`
  for (let other = people.get(key); other !== undefined; other = people.get(key)) {
    if (!other.signal.aborted && other.choices !== choices) {
      throw new ToolArgsError([`Another call is still making ${name}. Wait until it is done, or choose another name.`])
    }
    await settled(other.made, signal)
    // A call that was stopped, also during this wait, leaves the person to this one, unless its editor finished it.
    const finished = !other.signal.aborted || (other.choices === choices && await other.made.then(() => true, () => false))
    // The same choices are those of the same tool, whose value this is.
    if (finished) return await hand(other.made as Promise<Made<Value>>, signal)
  }
  const made = (async () => {
    try {
      return await make()
    } finally {
      people.delete(key)
    }
  })()
  // A caller that is gone hears no failure, and nobody else may wait for this person.
  made.catch(() => {})
  people.set(key, { choices, signal, made })
  return await hand(made, signal)
}
