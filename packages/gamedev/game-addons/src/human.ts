/**
 * Unreal prefers a MetaHuman, with optional Epic preparation for stock presets. Blender rigs and exports a MakeHuman
 * character for the automatic fallback and for Godot. A completed GLB remains usable if import fails, and the next call
 * with the same choices imports it without building it again, and says what a stopped call could not say any more. A call
 * for a person that another call with the same choices made or is making gets that person.
 * @module @deepseek-ai/dsh-game-addons/src/human
 */
import { readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { crc32 } from 'node:zlib'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError, errorMessage } from '@deepseek-ai/dsh-error'
import type { HumanSpec, MakeHumanResult, UnrealHumanResult } from '@deepseek-ai/dsh-game-mcp'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type InferValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { GameAddonError } from './errors.ts'
import { newerThanCatalog, projectRelative } from './manager.ts'
import { projectEntry, projectFolder } from './paths.ts'
import {
  againNote, checkName, hasAsset, importGodot, importUnreal, issueNotes, makeOnce, NAME_RULE, NameTaken, NO_EDITOR, numberedName,
  PendingRigs, pendingNote, PEOPLE, peopleProject, readRecord, sentences, shownPath, writeRecord, type Imported, type Made,
} from './people.ts'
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
/** The Godot add-ons that move a person's face and draw the skin, eyes and hair. */
const FACE = 'wasd-face'
const MATERIALS = 'wasd-materials'
const CHARACTER = 'wasd-character'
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
    note: { type: 'string', description: 'Another name than the one asked for, appearance limits, changed import settings, how to get a MetaHuman instead, or import work remaining after the rig was saved.' },
  },
} as const

type HumanValue = InferValue<typeof OUTPUT>

function validate(spec: HumanSpec): void {
  checkName(spec.name)
  if (spec.age !== undefined && (spec.age < 18 || spec.age > 90)) throw new ToolArgsError(['age must be 18–90.'])
  if (spec.seed < -2147483648 || spec.seed > 2147483647) throw new ToolArgsError(['seed must be a signed 32-bit integer.'])
  if (spec.metahuman_preset !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_ -]{0,63}$/u.test(spec.metahuman_preset)) {
    throw new ToolArgsError(['metahuman_preset must be an installed Creator preset name.'])
  }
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
        notes.push(`addons/${addon.godot.addonDir} has no WASD Engine record and differs from ${addon.title} ${addon.version}, so it was left as it is. If it is older, ${flaws([id])}: ask the user to review ${id} in Add-ons before replacing it.`)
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
      addons.push([change, ...outcome.notes].join(' '))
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
  if (batch === undefined) {
    const imported = await importGodot(ctx, folder, signal)
    return { done: imported.done, addons, notes: [...notes, ...imported.notes] }
  }
  if (!batch.imported) return { done: false, addons, notes: [...notes, pendingNote(batch.notes.join(' '))] }
  return { done: true, addons, notes: [...notes, ...issueNotes(batch.importIssues[0])] }
}

/** Keep attribution with the model. If the file is occupied or unwritable, give the caller the complete text. */
async function saveCredit(root: string, path: string, credit: string | undefined): Promise<Pick<HumanValue, 'creditFile'>> {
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

/** The finished GLBs. The same choices make the same person, so their records stay, and the same call finds that person. */
const pendingHumans = new PendingRigs('human', z.object({
  bones: z.int(), expressions: z.int(), triangles: z.int(), bytes: z.int(),
  credit: z.string().exactOptional(), note: z.string().exactOptional(),
}))

/** Whether an earlier call built the GLB of that name from the same choices without saying that it is imported. */
async function isPending(folder: string, spec: HumanSpec): Promise<boolean> {
  const glb = await projectEntry(folder, `${PEOPLE}/${spec.name}.glb`)
  const found = glb === undefined ? undefined : await pendingHumans.find(folder, spec, glb)
  return found !== undefined && found.told !== true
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

/** The record of the MetaHuman that a call made from `spec`, whose name it has. */
function metaHumanRecord(spec: HumanSpec): string {
  return `metahuman-${spec.name}.json`
}

const MetaHumanValue = z.object({
  creator: z.literal('metahuman'), quality: z.enum(QUALITY), seed: z.int(), character: z.string(), blueprint: z.string().startsWith('/Game/'),
  preset: z.string().exactOptional(), note: z.string().exactOptional(),
})

/** The MetaHuman that an earlier call made from the same choices, while the project has it. */
async function madeMetaHuman(folder: string, spec: HumanSpec): Promise<HumanValue | undefined> {
  const { data } = z.object({ spec: z.unknown(), value: MetaHumanValue }).safeParse(await readRecord(folder, metaHumanRecord(spec)))
  if (data === undefined || JSON.stringify(data.spec) !== JSON.stringify(spec)) return undefined
  return await hasAsset(folder, data.value.blueprint) ? data.value : undefined
}

function nativeResult(result: UnrealHumanResult | undefined, spec: HumanSpec): HumanValue {
  if (result?.ok === false && result.taken !== undefined) throw new NameTaken(`${result.taken} exists`, 'Choose a new name.')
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
  return defineTool({
    name: HUMAN_TOOL,
    description: 'Create a dressed human with body and facial rigs in Godot or Unreal. Use the returned mesh, GLB or Blueprint, keep any credit, and tell the user which add-ons it added or updated.',
    parameters: {
      name: { type: 'string', required: true, description: `New asset name, e.g. Ari. ${NAME_RULE}` },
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
      const asked: HumanSpec = {
        name, preset, quality, seed,
        ...gender === undefined ? {} : { gender },
        ...age === undefined ? {} : { age },
        ...eyes === undefined ? {} : { eyes },
        ...hair_color === undefined ? {} : { hair_color },
        ...outfit === undefined ? {} : { outfit },
        ...metahuman_preset === undefined ? {} : { metahuman_preset },
      }
      validate(asked)
      if (connected && (project === undefined || !isAbsolute(project))) throw new ToolArgsError(['Pass project as an absolute folder.'])
      const { signal } = exec
      const target = await peopleProject(await host.project(project, exec))
      const { folder, root, engine } = target
      const requireNative = creator === 'metahuman' || metahuman_preset !== undefined
      if (requireNative && (creator === 'makehuman' || engine !== 'unreal')) {
        throw new ToolArgsError(['MetaHuman Creator and metahuman_preset require an Unreal project and cannot use MakeHuman.'])
      }
      signal.throwIfAborted()
      const { manager } = host
      // Why there is no MetaHuman. Creator is asked once, also for a person that then gets another name.
      let refusal: Extract<UnrealHumanResult, { readonly ok: false }> | undefined
      const make = async (spec: HumanSpec, native: HumanSpec | undefined): Promise<Made<HumanValue>> => {
        // A finished GLB of the same choices only waits for its import.
        if (native !== undefined && refusal === undefined && (requireNative || !await isPending(folder, spec))) {
          const earlier = await madeMetaHuman(folder, native)
          if (earlier !== undefined) return { value: earlier, told: () => Promise.resolve() }
          const result = await ctx.serial('game-mcp/unreal-human', folder, native, undefined, convert, signal)
          // An editor with unsaved work finishes the MetaHuman of a call that is stopped, which the same call may wait for.
          if (!result?.ok) signal.throwIfAborted()
          // A failed assembly can leave assets behind. Only retry when the provider permits it.
          if (requireNative || result?.ok || result?.fallback === false) {
            const value = nativeResult(result, native)
            await writeRecord(folder, metaHumanRecord(native), { spec: native, value })
            return { value, told: () => Promise.resolve() }
          }
          refusal = result
        }
        const refused = refusal === undefined ? undefined : `Unreal made no MetaHuman. ${sentences(refusal.reason, 500)}`
        const pending = await pendingHumans.open(ctx, target, spec, convert, signal)
        const { path, ...rig } = pending === undefined
          ? await buildRig(ctx, manager, folder, engine, spec, exec).catch((error: unknown) => {
            signal.throwIfAborted()
            throw afterRefusal(refused, error)
          })
          : { path: pending.path, ...pending.rig }
        // Before anything looks at the signal, since the GLB of a call that was stopped by now is finished too.
        const kept = pending !== undefined || await pendingHumans.keep(folder, spec, { rig, addons: [] })
        const untold = pending?.addons ?? []
        const attribution = await saveCredit(root, path, rig.credit)
        signal.throwIfAborted()
        const { done, mesh, addons = [], notes } = await (async (): Promise<Imported> => {
          if (pending?.mesh !== undefined) return { done: true, mesh: pending.mesh, notes: [] }
          if (pending?.told === true && engine === 'godot') return { done: true, notes: [] }
          if (engine === 'unreal') return await importUnreal(ctx, folder, spec, path, convert, signal)
          return await importGodotRig(ctx, manager, folder, quality, async (changed) => {
            await pendingHumans.keep(folder, spec, { rig, addons: [...untold, ...changed] })
          }, signal)
        })()
        if (mesh !== undefined && pending?.mesh === undefined) await pendingHumans.keep(folder, spec, { rig, addons: [], mesh })
        const changed = [...untold, ...addons]
        // Of all reasons for no MetaHuman, the agent can only save the project itself.
        const instead = refusal?.unsaved === true ? `${refused} The same call with creator: metahuman then tries again, and leaves this human in the project.` : undefined
        const note = [rig.note, instead, ...notes, done ? undefined : againNote(kept)].filter(part => part !== undefined).join(' ')
        return {
          value: {
            creator: 'makehuman', seed, quality, ...rig, ...attribution,
            path: shownPath(target, path),
            ...mesh === undefined ? {} : { mesh },
            ...changed.length === 0 ? {} : { addons: changed },
            ...note === '' ? {} : { note },
          },
          told: async () => {
            if (done || changed.length > 0) await pendingHumans.keep(folder, spec, { rig, addons: [], mesh, told: done })
          },
        }
      }
      const nativeQuality = args.quality === undefined && ctx.get('gameEngines')?.usesMetaHumanCloud() ? 'cinematic' : quality
      const nativeLook = metahuman_preset === undefined ? CAST[preset] : {}
      let taken: string | undefined
      for (let number = 1; ; number += 1) {
        const spec = number === 1 ? asked : { ...asked, name: numberedName(name, number) }
        const native: HumanSpec | undefined = engine === 'godot' || creator === 'makehuman'
          ? undefined
          : { ...nativeLook, ...spec, quality: nativeQuality }
        const choices = JSON.stringify([HUMAN_TOOL, native ?? null, requireNative, convert, spec])
        try {
          const made = await makeOnce(manager, target, spec.name, choices, signal, async () => await make(spec, native))
          if (taken === undefined) return made
          return { ...made, note: [`${taken}, so this person is ${spec.name}.`, ...made.note === undefined ? [] : [made.note]].join(' ') }
        } catch (error) {
          if (!(error instanceof NameTaken)) throw error
          taken ??= error.by
        }
      }
    },
  })
}
