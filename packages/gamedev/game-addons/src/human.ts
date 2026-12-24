/**
 * Unreal prefers a MetaHuman, with optional Epic preparation for stock presets. Blender rigs and exports a MakeHuman
 * character for the automatic fallback and for Godot. A completed GLB remains usable if import fails, and the next call
 * with the same choices imports it without building it again, and says what a stopped call could not say any more. A call
 * for a person that another call with the same choices is making gets that person.
 * @module @deepseek-ai/dsh-game-addons/src/human
 */
import { lstat, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { crc32 } from 'node:zlib'
import type { Context } from '@deepseek-ai/cordis'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError, errorMessage } from '@deepseek-ai/dsh-error'
import type { HumanSpec, MakeHumanResult, UnrealHumanResult } from '@deepseek-ai/dsh-game-mcp'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type InferValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { GameAddonError } from './errors.ts'
import { newerThanCatalog, projectRelative, settled } from './manager.ts'
import { projectEntry, projectFolder } from './paths.ts'
import { STATE_DIR } from './record.ts'
import type { GameAddonToolHost } from './tools.ts'
import type { GameAddonBatchInstallResult } from './types.ts'

/** The same name works in both Sessions and the game MCP provider. */
export const HUMAN_TOOL = 'game_create_human'

const PRESETS = ['lead', 'runner', 'detective', 'mechanic', 'director', 'mentor'] as const
// Match the casting choices in the shipped MakeHuman presets. Creator applies these to the nearest installed face.
const CAST = {
  lead: { gender: 'female', age: 29, eyes: 'hazel', hair_color: 'brown', outfit: 'casual' },
  runner: { gender: 'female', age: 24, eyes: 'brown', hair_color: 'black', outfit: 'sport' },
  detective: { gender: 'male', age: 43, eyes: 'green', hair_color: 'dark', outfit: 'formal' },
  mechanic: { gender: 'male', age: 35, eyes: 'brown', hair_color: 'black', outfit: 'work' },
  director: { gender: 'female', age: 51, eyes: 'dark', hair_color: 'dark', outfit: 'formal' },
  mentor: { gender: 'male', age: 68, eyes: 'brown', hair_color: 'gray', outfit: 'formal' },
} as const
const QUALITY = ['hero', 'game', 'crowd', 'cinematic'] as const
/** Where the GLBs go, below the folder that the add-ons' guides keep a game's models in. */
const PEOPLE = 'models/people'
/** The Godot add-ons that move a person's face and draw the skin, eyes and hair. */
const FACE = 'wasd-face'
const MATERIALS = 'wasd-materials'
const CHARACTER = 'wasd-character'
const NO_EDITOR = 'Unreal Engine tools are unavailable in this Host.'
const OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    creator: { type: 'string', enum: ['metahuman', 'makehuman'], required: true },
    quality: { type: 'string', enum: QUALITY, required: true },
    preset: { type: 'string' },
    seed: { type: 'integer', required: true },
    character: { type: 'string' },
    blueprint: { type: 'string' },
    mesh: { type: 'string' },
    path: { type: 'string' },
    bones: { type: 'integer' },
    expressions: { type: 'integer' },
    triangles: { type: 'integer' },
    bytes: { type: 'integer' },
    credit: { type: 'string' },
    creditFile: { type: 'string' },
    addons: { type: 'array', items: { type: 'string' }, description: 'Add-ons that the call added to the project or updated.' },
    note: { type: 'string', description: 'Appearance limits, changed import settings, how to get a MetaHuman instead, or import work remaining after the rig was saved.' },
  },
} as const

type HumanValue = InferValue<typeof OUTPUT>

function validate(spec: HumanSpec): void {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/u.test(spec.name) || /^(?:con|prn|aux|nul|com\d|lpt\d|none)$/iu.test(spec.name)) {
    throw new ToolArgsError(['Use an asset name of 1–32 letters, digits or underscores starting with a letter, such as Ari. Avoid reserved file names.'])
  }
  if (spec.age !== undefined && (spec.age < 18 || spec.age > 90)) throw new ToolArgsError(['age must be 18–90.'])
  if (spec.seed < -2147483648 || spec.seed > 2147483647) throw new ToolArgsError(['seed must be a signed 32-bit integer.'])
  if (spec.metahuman_preset !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_ -]{0,63}$/u.test(spec.metahuman_preset)) {
    throw new ToolArgsError(['metahuman_preset must be an installed Creator preset name.'])
  }
}

/** What became of the import of a finished GLB. */
interface Imported {
  /** Whether the engine has the person now. */
  readonly done: boolean
  readonly mesh?: string
  /** The add-ons that it added to the project or updated. */
  readonly addons?: readonly string[]
  readonly notes: readonly string[]
}

/** A reason as whole sentences, which others can follow: a long one is cut between two words. */
function sentences(reason: string, limit: number): string {
  const text = reason.trim()
  const kept = text.length <= limit ? text : `${text.slice(0, limit).replace(/\s+\S*$/u, '')} …`
  return /[.!?…]$/u.test(kept) ? kept : `${kept}.`
}

/** The note on a GLB whose import did not happen. */
function pendingNote(reason: string): string {
  return `GLB saved. Import pending. ${sentences(reason, 1000)}`
}

/** What is wrong with a new person beside older copies of these helpers, or without them. */
function flaws(ids: readonly string[]): string {
  const each = ids.map(id => id === CHARACTER ? 'the person\'s hair does not sway' : 'the person\'s face or eyes can look wrong')
  return [...new Set(each)].join(' and ')
}

/**
 * Add the helpers that a person needs to a Godot project, and bring older copies up to date: an older WASD Materials draws
 * the eyes of a new person nearly black, and an older WASD Character does not move its hair. WASD Character is never added,
 * since a game may move its people itself. A crowd rig has no facial controls and no strands of hair, so it adds nothing,
 * but it has the same eyes. A copy that the installer does not replace stays.
 * @returns the installation, which also imports the project; absent when there was nothing to install or all of it failed.
 *   The other two say what changed and what the caller has to know.
 */
async function updateHelpers(
  manager: GameAddonToolHost['manager'], folder: string, quality: HumanSpec['quality'], signal: AbortSignal,
): Promise<{ readonly batch: GameAddonBatchInstallResult | undefined; readonly addons: string[]; readonly notes: string[] }> {
  const wanted = new Map<string, string | undefined>()
  const addons: string[] = []
  const notes: string[] = []
  let batch: GameAddonBatchInstallResult | undefined
  try {
    const presence = await manager.presence(folder)
    for (const id of quality === 'crowd' ? [MATERIALS] : [FACE, MATERIALS, CHARACTER]) {
      const addon = manager.catalog.get(id)
      const copy = presence.get(id)
      if (addon?.godot === undefined || copy === undefined) continue
      const allowed = manager.allowed(id)
      if (copy.state === 'absent') {
        if (allowed && quality !== 'crowd' && id !== CHARACTER) wanted.set(id, undefined)
        continue
      }
      if (copy.version === addon.version || newerThanCatalog(copy.version, addon)) continue
      if (copy.state === 'found' && await manager.isCurrentCopy(folder, addon)) continue
      if (!allowed) {
        notes.push(`${addon.title} is turned off in Add-ons, so the project's copy was not updated and ${flaws([id])}. Ask the user to turn it on, then install ${id} with game_addons.`)
      } else if (copy.state === 'found') {
        notes.push(`addons/${addon.godot.addonDir} has no WASD Engine record and differs from ${addon.title} ${addon.version}, so it was left as it is. If it is older, ${flaws([id])}: install ${id} with game_addons and replace: true, which keeps the old folder in a backup.`)
      } else {
        wanted.set(id, copy.version)
      }
    }
    if (wanted.size > 0) batch = await manager.installAll(folder, [...wanted.keys()], {}, signal)
  } catch (error) {
    // No helper took its place, and the project still imports the person.
    signal.throwIfAborted()
    const missing = [...wanted.keys()]
    const install = missing.length === 0 ? '' : ` Install ${missing.join(' and ')} with game_addons once that is solved.`
    notes.push(`Without current helper add-ons ${flaws(missing.length === 0 ? [FACE] : missing)}. ${sentences(errorMessage(error), 400)}${install}`)
  }
  for (const outcome of batch?.outcomes ?? []) {
    const before = wanted.get(outcome.id)
    if (outcome.state === 'failed') {
      notes.push(`Without a current ${outcome.id} ${flaws([outcome.id])}. ${sentences(outcome.error.message, 400)} Install it with game_addons once that is solved.`)
    } else if (!outcome.unchanged) {
      const { title, version, license } = outcome.addon
      const change = before === undefined ? `Added ${title} ${version} (${license}).` : `Updated ${title} from ${before} to ${version} (${license}).`
      // The replaced folder may hold changes of the project's own, which nothing tells from the add-on's files.
      addons.push([change, ...outcome.notes, ...before === undefined ? [] : ['Copy any changes made in it from there.']].join(' '))
    }
  }
  return { batch, addons, notes }
}

/**
 * Import the finished GLB along with its helpers, once. Never retry an interrupted import.
 * @param keep - remembers which add-ons changed, for the next call to say when this one is stopped during the import.
 */
async function importGodotRig(
  ctx: Context, manager: GameAddonToolHost['manager'], folder: string, quality: HumanSpec['quality'],
  keep: (addons: readonly string[]) => Promise<void>, signal: AbortSignal,
): Promise<Imported> {
  const { batch, addons, notes } = await updateHelpers(manager, folder, quality, signal)
  if (addons.length > 0) await keep(addons)
  signal.throwIfAborted()
  let issue = batch?.importIssues[0]
  let missed = batch?.imported === false ? batch.notes.join(' ') : undefined
  if (batch === undefined) {
    try {
      const report = await ctx.get('godot')?.importProject(folder, signal)
      issue = report?.issues[0]?.message
      if (report === undefined) missed = 'The Godot runtime is unavailable.'
    } catch (error) {
      signal.throwIfAborted()
      missed = errorMessage(error)
    }
  }
  if (missed !== undefined) notes.push(pendingNote(missed))
  else if (issue !== undefined) notes.push(`Check the Godot project import. ${sentences(issue, 400)}`)
  return { done: missed === undefined, addons, notes }
}

async function importRig(
  ctx: Context, manager: GameAddonToolHost['manager'], folder: string, spec: HumanSpec, glb: string,
  engine: 'godot' | 'unreal', convert: boolean, keep: (addons: readonly string[]) => Promise<void>, signal: AbortSignal,
): Promise<Imported> {
  signal.throwIfAborted()
  if (engine === 'godot') return await importGodotRig(ctx, manager, folder, spec.quality, keep, signal)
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

/** Keep attribution with the model. If the file is occupied or unwritable, give the caller the complete text. */
async function saveCredit(root: string, { path, credit }: MakeHumanResult): Promise<Pick<HumanValue, 'creditFile'>> {
  if (!credit) return {}
  const file = `${path}.credits.txt`
  const text = `${credit}\n`
  try {
    await writeFile(file, text, { flag: 'wx' })
  } catch (_writeFailed) {
    // An earlier call saved the same text, or the complete text stays in the result for manual inclusion.
    if (await readFile(file, 'utf8').catch(() => undefined) !== text) return {}
  }
  return { creditFile: projectRelative(root, file) }
}

/**
 * What is left to do for a finished GLB and to say of it: the choices it was built from, its measurements, the add-ons that
 * a call changed which was stopped then, and the mesh once Unreal has imported it.
 */
const Pending = z.object({
  spec: z.unknown(),
  rig: z.object({
    bones: z.int(), expressions: z.int(), triangles: z.int(), bytes: z.int(),
    credit: z.string().exactOptional(), note: z.string().exactOptional(),
  }),
  addons: z.array(z.string()).exactOptional(),
  mesh: z.string().startsWith('/Game/').exactOptional(),
})

/** A finished GLB for which a call still has something to do or to say. */
interface PendingRig {
  readonly rig: MakeHumanResult
  readonly addons: readonly string[]
  readonly mesh?: string | undefined
}

const pendingFile = (name: string): string => `human-${name}.json`

/**
 * Remember a finished GLB until a call has said that it is imported, so that repeating the call builds nothing.
 * @returns whether the record could be written.
 */
async function keepPending(folder: string, spec: HumanSpec, { rig: { path: _path, ...rig }, addons, mesh }: PendingRig): Promise<boolean> {
  try {
    const file = join(await projectFolder(folder, STATE_DIR), pendingFile(spec.name))
    const kept = { spec, rig, ...addons.length === 0 ? {} : { addons }, ...mesh === undefined ? {} : { mesh } }
    await writeFileAtomic(file, `${JSON.stringify(kept)}\n`, { mode: 0o644 })
    return true
  } catch (_unwritable) {
    // The GLB is finished; without the record, a repeated call only asks for a new name.
    return false
  }
}

async function dropPending(folder: string, name: string): Promise<void> {
  try {
    const file = await projectEntry(folder, `${STATE_DIR}/${pendingFile(name)}`)
    // Node tries again on Windows, where a virus scanner may hold the file for a moment, only for a recursive removal.
    if (file !== undefined) await rm(file, { force: true, recursive: true, maxRetries: 3 })
  } catch (error) {
    // The person is finished, and a repeated call that finds the record gets the same answer.
    void error
  }
}

/** The GLB that an earlier call built from the same choices without saying that it is imported; undefined for any other file. */
async function pendingRig(folder: string, spec: HumanSpec, glb: string): Promise<PendingRig | undefined> {
  let kept: unknown
  try {
    kept = JSON.parse(await readFile(join(folder, STATE_DIR, pendingFile(spec.name)), 'utf8'))
  } catch (_none) {
    // ENOENT: no GLB of that name waits. A damaged file names none either.
    return undefined
  }
  const { data } = Pending.safeParse(kept)
  if (data === undefined || JSON.stringify(data.spec) !== JSON.stringify(spec)) return undefined
  if ((await lstat(glb)).size !== data.rig.bytes) return undefined
  return { rig: { path: glb, ...data.rig }, addons: data.addons ?? [], mesh: data.mesh }
}

/** Whether an earlier call built the GLB of that name from the same choices without saying that it is imported. */
async function isPending(folder: string, spec: HumanSpec): Promise<boolean> {
  const glb = await projectEntry(folder, `${PEOPLE}/${spec.name}.glb`)
  return glb !== undefined && await pendingRig(folder, spec, glb) !== undefined
}

/** Whether an Unreal project still has an asset, which the user may have deleted since its import. */
async function hasAsset(folder: string, asset: string): Promise<boolean> {
  const file = join(folder, 'Content', `${asset.slice('/Game/'.length)}.uasset`)
  return await stat(file).then(found => found.isFile(), () => false)
}

/** Build a person with MakeHuman. A GLB that is finished comes back also when the call was stopped by then. */
async function buildRig(
  ctx: Context, manager: GameAddonToolHost['manager'], folder: string, engine: 'godot' | 'unreal', spec: HumanSpec, exec: ToolRunContext,
): Promise<MakeHumanResult> {
  const { signal } = exec
  if (!manager.allowed('mpfb')) throw new GameAddonError('MakeHuman is turned off in Add-ons.', 'GAME_ADDON_PERMISSION_DENIED')
  async function inBlender<T>(answer: Promise<T | undefined>): Promise<T> {
    const value = await answer.catch((error: unknown) => {
      signal.throwIfAborted()
      if (error instanceof HarnessError) throw error
      throw new GameAddonError(`MakeHuman failed. ${errorMessage(error)}`, 'GAME_HUMAN_CREATOR_FAILED', { cause: error })
    })
    if (value !== undefined) return value
    signal.throwIfAborted()
    throw new ToolContextUnavailableError('MakeHuman needs the WASD Engine Blender tools.')
  }
  // The installation leaves a record in the project, which nothing would use without Blender.
  await inBlender(ctx.serial('game-mcp/check-make-human', signal))
  signal.throwIfAborted()
  await manager.install(folder, 'mpfb', {}, signal)
  const path = join(await projectFolder(folder, PEOPLE), `${spec.name}.glb`)
  signal.throwIfAborted()
  return await inBlender(ctx.serial('game-mcp/make-human', path, engine, spec, exec))
}

/** A failure of MakeHuman, with its code, after the reason why Unreal made no MetaHuman, if it was asked for one. */
function afterRefusal(refused: string | undefined, error: unknown): unknown {
  if (refused === undefined) return error
  const code = error instanceof HarnessError ? error.code : 'GAME_HUMAN_CREATOR_FAILED'
  return new HarnessError(`${refused} ${errorMessage(error)}`, code, { cause: error })
}

/** A person that a call made or found. */
interface Made {
  readonly value: HumanValue
  /** Forget what was left to say, once a caller gets the value; it never rejects. */
  readonly told: () => Promise<void>
}

/** A person that a call is making. */
interface Making {
  /** Everything that the call asks for besides the project and the name. */
  readonly choices: string
  /** The call's cancellation. */
  readonly signal: AbortSignal
  /** Settles once nothing works on the person any more, which can be a while after the call was stopped. */
  readonly made: Promise<Made>
}

/** The people that calls are making, for each add-on manager, which the Session's tool and that of connected agents share. */
const making = new WeakMap<GameAddonToolHost['manager'], Map<string, Making>>()

/** Give a person to a caller, unless the caller is gone by then. */
async function hand(made: Promise<Made>, signal: AbortSignal): Promise<HumanValue> {
  await settled(made, signal)
  const { value, told } = await made
  await told()
  return value
}

/**
 * Make a person, or get the one that another call is making. The same call again, as from a client that gave up on the
 * first, gets the same result, also of a first one that was stopped and finished anyway, and otherwise goes on with what
 * is there when that one was stopped.
 * @param people - the people that calls are making.
 * @param person - the project's folder and the asset name.
 * @param choices - everything else that the call asks for.
 * @param signal - the call's cancellation, which ends the wait at once.
 * @param make - makes the person.
 * @returns the person.
 * @throws {ToolArgsError} while another call makes a person of that name from other choices.
 */
async function makeOnce(
  people: Map<string, Making>, person: { readonly root: string; readonly name: string }, choices: string, signal: AbortSignal,
  make: () => Promise<Made>,
): Promise<HumanValue> {
  // A disk that takes both letter cases has one file for Ari and ari.
  const key = `${person.root}\n${person.name.toLowerCase()}`
  for (let other = people.get(key); other !== undefined; other = people.get(key)) {
    if (!other.signal.aborted && other.choices !== choices) {
      throw new ToolArgsError([`Another call is still making ${person.name}. Wait until it is done, or choose another name.`])
    }
    await settled(other.made, signal)
    // A call that was stopped, also during this wait, leaves the person to this one, unless its editor finished it.
    const finished = !other.signal.aborted || (other.choices === choices && await other.made.then(() => true, () => false))
    if (finished) return await hand(other.made, signal)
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

function nativeResult(result: UnrealHumanResult | undefined, spec: HumanSpec): HumanValue {
  if (!result?.ok) throw new GameAddonError(result?.reason ?? NO_EDITOR, 'GAME_HUMAN_CREATOR_FAILED')
  if (!('blueprint' in result)) throw new GameAddonError('Creator returned no assembled Blueprint.', 'GAME_HUMAN_CREATOR_FAILED')
  const { character, blueprint, preset, note } = result
  return { creator: 'metahuman', quality: spec.quality, seed: spec.seed, character, blueprint, ...preset === undefined ? {} : { preset }, ...note === undefined ? {} : { note } }
}

/**
 * Define the project-aware character tool for a Session or a connected agent.
 * @param ctx - provider events and the optional Godot importer.
 * @param host - add-on installation and project resolution.
 * @param connected - whether the caller must supply an absolute project path.
 * @returns a single tool that creates and rigs one human.
 */
export function humanTool(ctx: Context, host: GameAddonToolHost, connected: boolean): ToolDefinition {
  const people = making.get(host.manager) ?? new Map<string, Making>()
  making.set(host.manager, people)
  return defineTool({
    name: HUMAN_TOOL,
    description: 'Create a dressed human with body and facial rigs in Godot or Unreal. Use the returned mesh, GLB or Blueprint, keep any credit, and tell the user which add-ons it added or updated.',
    parameters: {
      name: { type: 'string', required: true, description: 'New asset name, e.g. Ari. ASCII letter then up to 31 letters, digits or underscores.' },
      preset: { type: 'string', enum: PRESETS, description: 'Default lead. Overrides below are optional.' },
      quality: { type: 'string', enum: QUALITY, description: 'Defaults to hero, or cinematic for MetaHuman with Epic enabled. MakeHuman hero and game have 15 expressions and 52 ARKit-style facial controls. game has lighter maps and hair, for Web and phone games. crowd rigs the body only. cinematic is hero with 8K skin.' },
      seed: { type: 'integer', description: 'Defaults to a number based on name. Reuse with the same preset to repeat a face.' },
      gender: { type: 'string', enum: ['female', 'male'] },
      age: { type: 'integer', description: '18–90. MetaHuman keeps the preset’s age.' },
      eyes: { type: 'string', enum: ['brown', 'dark', 'hazel', 'green', 'blue', 'gray'] },
      hair_color: { type: 'string', enum: ['black', 'dark', 'brown', 'auburn', 'red', 'blonde', 'gray', 'white'] },
      outfit: { type: 'string', enum: ['casual', 'formal', 'work', 'sport'] },
      creator: { type: 'string', enum: ['auto', 'metahuman', 'makehuman'], description: 'Leave on auto (default). Unreal prefers MetaHuman with the user’s settings and falls back to MakeHuman. Godot uses MakeHuman. An explicit creator disables fallback.' },
      metahuman_preset: { type: 'string', description: 'Require this exact local MetaHuman preset in Unreal.' },
      convert: { type: 'boolean', description: 'Convert a project of an older Unreal Engine, which cannot open what this one saves. Only after the user agreed to it. Default: false.' },
      project: { type: 'string', ...connected ? { required: true } : {}, description: connected ? 'Absolute project folder.' : 'Project folder. Defaults to the nearest game.' },
    },
    output: {
      schema: OUTPUT,
      render(_args, value) {
        const { creditFile, ...fields } = value
        if (creditFile !== undefined) fields.credit = `Include the text of ${creditFile} in game credits.`
        return [{ type: 'text', text: JSON.stringify(fields) }]
      },
    },
    // No time limit here: Blender and Unreal have their own, which a user may raise, and a person can wait for another one.
    isConcurrencySafe: () => false,
    async execute(args, exec): Promise<HumanValue> {
      const { project, creator = 'auto', preset = 'lead', quality = 'hero', name, seed = crc32(name) >>> 1, gender, age, eyes, hair_color, outfit, metahuman_preset, convert = false } = args
      const spec: HumanSpec = {
        name, preset, quality, seed,
        ...gender === undefined ? {} : { gender },
        ...age === undefined ? {} : { age },
        ...eyes === undefined ? {} : { eyes },
        ...hair_color === undefined ? {} : { hair_color },
        ...outfit === undefined ? {} : { outfit },
        ...metahuman_preset === undefined ? {} : { metahuman_preset },
      }
      validate(spec)
      if (connected && (project === undefined || !isAbsolute(project))) throw new ToolArgsError(['Pass project as an absolute folder.'])
      const { signal } = exec
      const folder = await host.project(project, exec)
      const engine = await projectEntry(folder, 'project.godot') === undefined ? 'unreal' : 'godot'
      const requireNative = creator === 'metahuman' || metahuman_preset !== undefined
      if (requireNative && (creator === 'makehuman' || engine !== 'unreal')) {
        throw new ToolArgsError(['MetaHuman Creator and metahuman_preset require an Unreal project and cannot use MakeHuman.'])
      }
      signal.throwIfAborted()
      const { manager } = host
      // macOS and Windows take models and Models for one folder, an exported game does not: results name what is on the disk.
      const root = await realpath(folder)
      let native: HumanSpec | undefined
      if (engine === 'unreal' && creator !== 'makehuman') {
        native = {
          ...metahuman_preset === undefined ? CAST[preset] : {}, ...spec,
          quality: args.quality === undefined && ctx.get('gameEngines')?.usesMetaHumanCloud() ? 'cinematic' : quality,
        }
      }
      return await makeOnce(people, { root, name }, JSON.stringify([native ?? null, requireNative, convert, spec]), signal, async () => {
        let refusal: Extract<UnrealHumanResult, { readonly ok: false }> | undefined
        // A finished GLB of the same choices only waits for its import.
        if (native !== undefined && (requireNative || !await isPending(folder, spec))) {
          const result = await ctx.serial('game-mcp/unreal-human', folder, native, undefined, convert, signal)
          // An editor with unsaved work finishes the MetaHuman of a call that is stopped, which the same call may wait for.
          if (!result?.ok) signal.throwIfAborted()
          // A failed assembly can leave assets behind. Only retry when the provider permits it.
          if (requireNative || result?.ok || result?.fallback === false) {
            return { value: nativeResult(result, native), told: () => Promise.resolve() }
          }
          refusal = result
        }
        const refused = refusal === undefined ? undefined : `Unreal made no MetaHuman. ${sentences(refusal.reason, 500)}`
        const existing = await projectEntry(folder, `${PEOPLE}/${name}.glb`)
        const pending = existing === undefined ? undefined : await pendingRig(folder, spec, existing)
        if (existing !== undefined && pending === undefined) {
          throw new ToolArgsError([`${projectRelative(root, await realpath(existing).catch(() => existing))} exists. Choose a new name.`])
        }
        const imported = pending?.mesh !== undefined && await hasAsset(folder, pending.mesh) ? pending.mesh : undefined
        if (engine === 'unreal' && imported === undefined) {
          await ctx.serial('game-mcp/check-unreal-human', folder, name, pending !== undefined, convert, signal)
        }
        const rig = pending?.rig ?? await buildRig(ctx, manager, folder, engine, spec, exec).catch((error: unknown) => {
          signal.throwIfAborted()
          throw afterRefusal(refused, error)
        })
        // Before anything looks at the signal, since the GLB of a call that was stopped by now is finished too.
        const kept = pending !== undefined || await keepPending(folder, spec, { rig, addons: [] })
        const untold = pending?.addons ?? []
        const attribution = await saveCredit(root, rig)
        const { done, mesh, addons = [], notes } = imported === undefined
          ? await importRig(ctx, manager, folder, spec, rig.path, engine, convert, async (changed) => {
            await keepPending(folder, spec, { rig, addons: [...untold, ...changed] })
          }, signal)
          : { done: true, mesh: imported, notes: [] }
        if (mesh !== undefined && imported === undefined) await keepPending(folder, spec, { rig, addons: [], mesh })
        const changed = [...untold, ...addons]
        // Of all reasons for no MetaHuman, the agent can only save the project itself.
        const instead = refusal?.unsaved === true ? `${refused} The same call with creator: metahuman then tries again, and leaves this human in the project.` : undefined
        const again = kept
          ? 'The same call imports it without building it again.'
          : `Its record in ${STATE_DIR} could not be written, so delete the GLB before you call again.`
        const note = [rig.note, instead, ...notes, done ? undefined : again].filter(part => part !== undefined).join(' ')
        // Windows resolves a mapped drive to a path of another computer, which the tools that get this path refuse.
        const place = projectRelative(root, rig.path)
        return {
          value: {
            creator: 'makehuman', seed, quality, ...rig, ...attribution,
            path: engine === 'godot' ? `res://${place}` : join(folder, ...place.split('/')),
            ...mesh === undefined ? {} : { mesh },
            ...changed.length === 0 ? {} : { addons: changed },
            ...note === '' ? {} : { note },
          },
          told: async () => {
            if (done) await dropPending(folder, name)
            else if (changed.length > 0) await keepPending(folder, spec, { rig, addons: [] })
          },
        }
      })
    },
  })
}
