/**
 * Unreal prefers MetaHuman with optional Epic preparation for stock presets. Blender handles automatic fallback and
 * Godot with MakeHuman. A completed GLB remains usable if import fails.
 * @module @deepseek-ai/dsh-game-addons/src/human
 */
import { writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { crc32 } from 'node:zlib'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError, errorMessage } from '@deepseek-ai/dsh-error'
import type { HumanSpec, UnrealHumanResult } from '@deepseek-ai/dsh-game-mcp'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type InferValue, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { GameAddonError } from './errors.ts'
import { projectEntry, projectFolder } from './paths.ts'
import type { GameAddonToolHost } from './tools.ts'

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
const PEOPLE = 'Models/People'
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
    note: { type: 'string', description: 'Appearance limits or import work remaining after the rig was saved.' },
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

/** The add-on batch imports the finished GLB along with its helpers. Never retry an interrupted import. */
async function importGodotRig(
  ctx: Context, manager: GameAddonToolHost['manager'], folder: string, quality: HumanSpec['quality'], signal: AbortSignal,
): Promise<Pick<HumanValue, 'note'>> {
  const helpers = quality === 'crowd' ? [] : manager.allowedEntries().filter(entry =>
    entry.host === 'godot' && (entry.id === 'wasd-face' || entry.id === 'wasd-materials'))
  if (helpers.length > 0) {
    const presence = await manager.presence(folder)
    const missing = helpers.map(entry => entry.id).filter(id => presence.get(id)?.state === 'absent')
    if (missing.length > 0) {
      const batch = await manager.installAll(folder, missing, {}, signal)
      signal.throwIfAborted()
      const failure = batch.outcomes.find(outcome => outcome.state === 'failed')
      const notes = [batch.notes[0], batch.importIssues[0], failure?.error.message].filter(Boolean).join(' ')
      return notes ? { note: `GLB saved. ${notes.slice(0, 400)}` } : {}
    }
  }
  const report = await ctx.get('godot')?.importProject(folder, signal)
  if (report === undefined) return { note: 'GLB saved. Import pending. The Godot runtime is unavailable.' }
  const issue = report.issues[0]
  return issue === undefined ? {} : { note: `Check the Godot project import. ${issue.message.slice(0, 400)}` }
}

async function importRig(
  ctx: Context, manager: GameAddonToolHost['manager'], folder: string, spec: HumanSpec, glb: string, engine: 'godot' | 'unreal', signal: AbortSignal,
): Promise<Pick<HumanValue, 'note' | 'mesh'>> {
  try {
    signal.throwIfAborted()
    if (engine === 'godot') return await importGodotRig(ctx, manager, folder, spec.quality, signal)
    const result = await ctx.serial('game-mcp/unreal-human', folder, spec, glb, signal)
    if (result?.ok && 'mesh' in result) return { mesh: result.mesh }
    return { note: `GLB saved. Import pending. ${result?.ok === false ? result.reason : NO_EDITOR}` }
  } catch (error) {
    signal.throwIfAborted()
    return { note: `GLB saved. Check the import. ${String(error).slice(0, 400)}` }
  }
}

/** Keep attribution with the model. If the file is occupied or unwritable, give the caller the complete text. */
async function saveCredit(glb: string, credit: string | undefined): Promise<Pick<HumanValue, 'creditFile'>> {
  if (!credit) return {}
  try {
    await writeFile(`${glb}.credits.txt`, `${credit}\n`, { flag: 'wx' })
    return { creditFile: `${PEOPLE}/${basename(glb)}.credits.txt` }
  } catch (_writeFailed) {
    // The complete text stays in the result for manual inclusion.
    return {}
  }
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
  return defineTool({
    name: HUMAN_TOOL,
    description: 'Create a dressed human with body and facial rigs in Godot or Unreal. Use the returned mesh, GLB or Blueprint and keep any credit.',
    parameters: {
      name: { type: 'string', required: true, description: 'New asset name, e.g. Ari. ASCII letter then up to 31 letters, digits or underscores.' },
      preset: { type: 'string', enum: PRESETS, description: 'Default lead. Overrides below are optional.' },
      quality: { type: 'string', enum: QUALITY, description: 'Defaults to hero, or cinematic for MetaHuman with Epic enabled. Use game or crowd for lighter models. MakeHuman uses hero for cinematic and rigs only the body for crowd.' },
      seed: { type: 'integer', description: 'Defaults to a number based on name. Reuse with the same preset to repeat a face.' },
      gender: { type: 'string', enum: ['female', 'male'] },
      age: { type: 'integer', description: '18–90. MetaHuman keeps the preset’s age.' },
      eyes: { type: 'string', enum: ['brown', 'dark', 'hazel', 'green', 'blue', 'gray'] },
      hair_color: { type: 'string', enum: ['black', 'dark', 'brown', 'auburn', 'red', 'blonde', 'gray', 'white'] },
      outfit: { type: 'string', enum: ['casual', 'formal', 'work', 'sport'] },
      creator: { type: 'string', enum: ['auto', 'metahuman', 'makehuman'], description: 'Leave on auto (default). Unreal prefers MetaHuman with the user’s settings and falls back to MakeHuman. Godot uses MakeHuman. An explicit creator disables fallback.' },
      metahuman_preset: { type: 'string', description: 'Require this exact local MetaHuman preset in Unreal.' },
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
    // Local export and a cold editor import have separate, shorter time limits.
    timeoutMs: 90 * 60_000,
    isConcurrencySafe: () => false,
    async execute(args, exec): Promise<HumanValue> {
      const { project, creator = 'auto', preset = 'lead', quality = 'hero', name, seed = crc32(name) >>> 1, gender, age, eyes, hair_color, outfit, metahuman_preset } = args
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
      if (engine === 'unreal' && creator !== 'makehuman') {
        const nativeSpec: HumanSpec = {
          ...metahuman_preset === undefined ? CAST[preset] : {}, ...spec,
          quality: args.quality === undefined && ctx.get('gameEngines')?.usesMetaHumanCloud() ? 'cinematic' : quality,
        }
        const result = await ctx.serial('game-mcp/unreal-human', folder, nativeSpec, undefined, signal)
        signal.throwIfAborted()
        // A failed assembly can leave assets behind. Only retry when the provider permits it.
        if (requireNative || result?.ok || result?.fallback === false) return nativeResult(result, nativeSpec)
      }
      const relative = `${PEOPLE}/${name}.glb`
      if (await projectEntry(folder, relative) !== undefined) throw new ToolArgsError([`${relative} exists. Choose a new name.`])
      if (!host.manager.allowed('mpfb')) throw new GameAddonError('MakeHuman is turned off in Add-ons.', 'GAME_ADDON_PERMISSION_DENIED')
      await host.manager.install(folder, 'mpfb', {}, signal)
      const path = join(await projectFolder(folder, PEOPLE), `${name}.glb`)
      signal.throwIfAborted()
      const rig = await ctx.serial('game-mcp/make-human', path, engine, spec, exec).catch((error: unknown) => {
        signal.throwIfAborted()
        if (error instanceof HarnessError) throw error
        throw new GameAddonError(`MakeHuman failed. ${errorMessage(error)}`, 'GAME_HUMAN_CREATOR_FAILED', { cause: error })
      })
      signal.throwIfAborted()
      if (!rig) throw new ToolContextUnavailableError('MakeHuman needs the WASD Engine Blender tools.')
      const attribution = await saveCredit(path, rig.credit)
      const imported = await importRig(ctx, host.manager, folder, spec, path, engine, signal)
      signal.throwIfAborted()
      return {
        creator: 'makehuman', seed, quality: quality === 'cinematic' ? 'hero' : quality, ...rig, ...attribution,
        path: engine === 'godot' ? `res://${relative}` : rig.path, ...imported,
      }
    },
  })
}
