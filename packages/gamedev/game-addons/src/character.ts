/**
 * The tool that makes a rigged character of any look: WASD Engine's image tools draw it from all sides, its Blender tools
 * build the model from the drawings, and the project's engine imports it. A finished GLB remains usable if the import
 * fails, and the next call with the same choices imports it without building it again. A call for a character that
 * another call with the same choices is making gets that character.
 * @module @deepseek-ai/dsh-game-addons/src/character
 */
import type { Buffer } from 'node:buffer'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError, errorMessage } from '@deepseek-ai/dsh-error'
import type { CharacterSpec, GameMcpContent, GameMcpTool, HumanSpec, MakeCharacterResult } from '@deepseek-ai/dsh-game-mcp'
import { ATTACHED_IMAGE_SCHEMA } from '@deepseek-ai/dsh-game-mcp/kit'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolArgsError, ToolContextUnavailableError, type InferValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { GameAddonError } from './errors.ts'
import { projectRelative } from './manager.ts'
import { projectEntry, projectFolder } from './paths.ts'
import {
  absolutePath, againNote, checkName, importGodot, importUnreal, makeOnce, NAME_RULE, PendingRigs, PEOPLE, peopleProject, shownPath,
  type Imported, type PeopleProject,
} from './people.ts'
import { NETWORK_PATH } from './project.ts'
import { STATE_DIR } from './record.ts'
import type { GameAddonToolHost } from './tools.ts'

/** The same name works in both Sessions and the game MCP provider. */
export const CHARACTER_TOOL = 'game_create_character'

/** Where the game tools keep the pictures that they draw of a game's assets, which Godot and git leave out. */
const SHEETS = `${STATE_DIR}/sheets`

const QUALITY = ['game', 'crowd'] as const
const PARTS = ['tail', 'cape'] as const

/** Heights in meters. */
const HEIGHT = { least: 0.1, most: 50, usual: 1.8 } as const

/** Most characters of a description, which every drawing repeats. */
const MAX_DESCRIPTION = 1500

const OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    path: { type: 'string', required: true },
    mesh: { type: 'string' },
    size: {
      type: 'array', items: { type: 'number' }, required: true,
      description: 'Meters across the stretched arms, from front to back, and from the ground to the top.',
    },
    bones: { type: 'integer', required: true },
    triangles: { type: 'integer', required: true },
    bytes: { type: 'integer', required: true },
    parts: { type: 'array', items: { type: 'string', enum: PARTS }, required: true, description: 'Parts with bones of their own.' },
    sheet: { type: 'string', description: 'The file with its picture.' },
    note: { type: 'string', description: 'Its limits, how to use it, or import work remaining after it was saved.' },
    models: { type: 'array', items: { type: 'string' }, required: true, description: 'Ids of the image models that drew it.' },
    picture: ATTACHED_IMAGE_SCHEMA,
  },
} as const

type CharacterValue = InferValue<typeof OUTPUT>

/** How the tool reaches its callers: a Session's own agent, or agents connected through WASD Engine's MCP server. */
export interface CharacterSurface {
  /** Whether callers name files by absolute paths, since they have no working directory here. */
  readonly connected: boolean
  /**
   * The file that a call names.
   * @param requested - the path as the call has it.
   * @param exec - the call's execution.
   * @returns its absolute path.
   */
  file(requested: string, exec: ToolRunContext): Promise<string>
  /**
   * Show a caller the picture of its character.
   * @param exec - the call's execution.
   * @param picture - a JPEG file.
   * @param name - the file's name.
   * @returns the stored picture that the result carries, or undefined when it reaches the caller another way or not at all.
   */
  show(exec: ToolRunContext, picture: Buffer, name: string): Promise<CharacterValue['picture']>
}

/** The finished GLBs that wait for their import. */
const pendingCharacters = new PendingRigs('character', z.object({
  size: z.tuple([z.number(), z.number(), z.number()]).readonly(), bones: z.int(), triangles: z.int(), bytes: z.int(),
  parts: z.array(z.enum(PARTS)).readonly(), models: z.array(z.string()).readonly(), notes: z.array(z.string()).readonly(),
}))

type Engine = PeopleProject['engine']

/** How a character moves, by the project's engine. */
const MOTION: Readonly<Record<Engine, string>> = {
  godot: 'It faces +Z and plays the clips of universal-animation-library as imported, without retarget.gd. Its skeleton, %GeneralSkeleton, has the '
    + 'bone names of Godot\'s humanoid profile, such as RightHand.',
  unreal: 'Its bones have the names of Unreal\'s mannequins, such as hand_r. To retarget clips to it, let IKRigController.apply_auto_generated_retarget_definition '
    + 'set up its IK Rig.',
}

/** How a part gets its motion that no clip moves, by the project's engine. */
const SWING: Readonly<Record<typeof PARTS[number], Readonly<Record<Engine, string>>>> = {
  tail: {
    godot: 'No clip moves its tail, bones tail_01 to tail_05: to let it swing, add a SpringBoneSimulator3D to the skeleton with one setting, root bone '
      + 'tail_01, end bone tail_05, stiffness 4, drag 0.5, gravity 0.',
    unreal: 'No clip moves its tail, bones tail_01 to tail_05: to let it swing, simulate them in its Animation Blueprint.',
  },
  cape: {
    godot: 'No clip moves its cape, bones cloth_cape_0_0 to cloth_cape_0_3: to let it hang and fly, install wasd-cloth and add a WasdClothChains3D '
      + 'with fabric canvas to the skeleton.',
    unreal: 'No clip moves its cape, bones cloth_cape_0_0 to cloth_cape_0_3: to let it swing, simulate them in its Animation Blueprint.',
  },
}

/** Refuse choices that no character can be made from, before anything is drawn. */
function validate({ name, description, height }: CharacterSpec): void {
  checkName(name)
  if (description === '') throw new ToolArgsError(['description must say what the character looks like.'])
  if (description.length > MAX_DESCRIPTION) {
    throw new ToolArgsError([`description has ${String(description.length)} characters. Use at most ${String(MAX_DESCRIPTION)}.`])
  }
  if (!(height >= HEIGHT.least && height <= HEIGHT.most)) {
    throw new ToolArgsError([`height must be ${String(HEIGHT.least)}–${String(HEIGHT.most)} meters.`])
  }
}

/** The picture that a call names, as an absolute path of a file that is there. */
async function pictureFile(surface: CharacterSurface, requested: string, exec: ToolRunContext): Promise<string> {
  if (NETWORK_PATH.test(requested)) throw new ToolArgsError([`${requested} is a network path; pass a picture on this computer.`])
  const path = await surface.file(requested, exec)
  if (!await stat(path).then(found => found.isFile(), () => false)) throw new ToolArgsError([`There is no picture ${requested}.`])
  return path
}

/** Have a character drawn and built. One that is finished comes back also when the call was stopped by then. */
async function build(
  ctx: Context, { folder, root, engine }: PeopleProject, spec: CharacterSpec, exec: ToolRunContext,
): Promise<{ readonly path: string; readonly rig: MakeCharacterResult }> {
  const path = join(await projectFolder(folder, PEOPLE), `${spec.name}.glb`)
  const files = {
    glb: path, sheet: join(await projectFolder(folder, SHEETS), `${spec.name}.jpg`),
    ...engine === 'godot' ? { resource: `res://${projectRelative(root, path)}` } : {},
  }
  const rig = await ctx.serial('game-mcp/make-character', files, spec, exec).catch((error: unknown) => {
    exec.signal.throwIfAborted()
    // The image tools' own failures say what the user can do, such as to get more AI usage.
    if (error instanceof HarnessError) throw error
    throw new GameAddonError(errorMessage(error), 'GAME_CHARACTER_CREATOR_FAILED', { cause: error })
  })
  if (rig !== undefined) return { path, rig }
  exec.signal.throwIfAborted()
  throw new ToolContextUnavailableError('Characters need the WASD Engine Blender tools.')
}

/** Import a finished character into its project. */
async function importCharacter(
  ctx: Context, { folder, engine }: PeopleProject, name: string, glb: string, convert: boolean, signal: AbortSignal,
): Promise<Imported> {
  if (engine === 'godot') return await importGodot(ctx, folder, signal)
  // Of a person, an import reads the name and whether to look for the controls of a face, which a crowd has none of.
  const person: HumanSpec = { name, preset: 'lead', quality: 'crowd', seed: 0 }
  return await importUnreal(ctx, folder, person, glb, convert, signal)
}

/** Show a caller its character. A picture that cannot be shown takes nothing away from the model. */
async function shownPicture(surface: CharacterSurface, sheet: string | undefined, name: string, exec: ToolRunContext): Promise<CharacterValue['picture']> {
  if (sheet === undefined) return undefined
  try {
    return await surface.show(exec, await readFile(sheet), `${name}.jpg`)
  } catch (_notShown) {
    // The file was deleted or cannot be read, or the attachment store refused it. The result names the file.
    return undefined
  }
}

/**
 * Define the tool for a Session or for connected agents.
 * @param ctx - provider events and the optional Godot importer.
 * @param host - add-on manager and project resolution.
 * @param surface - how the tool reaches its callers.
 * @returns a single tool that makes one rigged character.
 */
export function characterTool(ctx: Context, host: GameAddonToolHost, surface: CharacterSurface): ToolDefinition {
  const { connected } = surface
  return defineTool({
    name: CHARACTER_TOOL,
    description: 'Make a rigged 3D character of any look from a description, a picture, or both: a monster, robot, animal, knight, or cartoon hero '
      + 'that stands upright on two legs. The tool draws it from all sides, builds the model from the drawings, gives it a human skeleton down to '
      + 'the fingers, and imports it into the Godot or Unreal project. Use game_create_human for a realistic human seen up close, and the Blender '
      + 'tools, or model_generate if you have it, for anything that is no upright character. Leave out of the description what it holds, wings, '
      + 'and extra arms: make them as models of their own and attach them to its bones. Several calls at the same time make several characters. '
      + 'Judge each from the picture in the result. Make one that falls short again, under a new name and with a better description.',
    parameters: {
      name: { type: 'string', required: true, description: `New asset name, e.g. Orc. ${NAME_RULE}` },
      description: {
        type: 'string', required: true,
        description: 'What it looks like from head to foot: build, face, hair, clothes, materials, colors, and the art style of the game. At most '
          + `${String(MAX_DESCRIPTION)} characters.`,
      },
      picture: {
        type: 'string',
        description: `${connected ? 'Absolute path' : 'Path'} of an image that shows its looks, such as concept art. Its pose and surroundings do not matter.`,
      },
      height: { type: 'number', description: `Meters from the ground to its top. Default ${String(HEIGHT.usual)}.` },
      quality: {
        type: 'string', enum: QUALITY,
        description: 'game (default) has about 25,000 triangles and 2K textures. crowd has about 4,000 and 1K textures, for characters in numbers or far away.',
      },
      tail: { type: 'boolean', description: 'It has a tail, which gets bones of its own. Default: false.' },
      cape: { type: 'boolean', description: 'It wears a cape that hangs free behind it, which gets bones of its own. Default: false.' },
      convert: { type: 'boolean', description: 'Convert a project of an older Unreal Engine, which cannot open what this one saves. Only after the user agreed to it. Default: false.' },
      project: { type: 'string', ...connected ? { required: true } : {}, description: connected ? 'Absolute project folder.' : 'Project folder. Defaults to the nearest game.' },
    },
    output: {
      schema: OUTPUT,
      render(_args, { models: _credited, picture, ...fields }): ContentBlock[] {
        const text: ContentBlock = { type: 'text', text: JSON.stringify(fields) }
        if (picture === undefined) return [text]
        return [text, { type: 'image', attachment: { ...picture, attachmentId: brandString<AttachmentId>(picture.attachmentId) } }]
      },
      presentationMeta: (_args, { models }) => ({ models }),
    },
    // No time limit here: the image service, Blender, and Unreal have their own, and a character can wait for another one.
    isConcurrencySafe: () => true,
    presentCall: ({ name }) => ({ card: 'generic', kind: 'edit', title: `character ${name}` }),
    async execute(args, exec): Promise<CharacterValue> {
      const { name, height = HEIGHT.usual, quality = 'game', tail = false, cape = false, convert = false, project } = args
      const { signal } = exec
      const look: CharacterSpec = { name, description: args.description.trim(), height, quality, tail, cape }
      validate(look)
      if (connected && (project === undefined || !isAbsolute(project))) throw new ToolArgsError(['Pass project as an absolute folder.'])
      const spec = args.picture === undefined ? look : { ...look, picture: await pictureFile(surface, args.picture, exec) }
      const target = await peopleProject(await host.project(project, exec))
      const { folder, engine } = target
      signal.throwIfAborted()
      const value = await makeOnce(host.manager, target, name, JSON.stringify([CHARACTER_TOOL, convert, spec]), signal, async () => {
        const pending = await pendingCharacters.open(ctx, target, spec, convert, signal)
        const { path, rig } = pending ?? await build(ctx, target, spec, exec)
        // Before anything looks at the signal, since the GLB of a call that was stopped by now is finished too.
        const kept = pending !== undefined || await pendingCharacters.keep(folder, spec, { rig, addons: [] })
        signal.throwIfAborted()
        const { done, mesh, notes } = pending?.mesh === undefined
          ? await importCharacter(ctx, target, name, path, convert, signal)
          : { done: true, mesh: pending.mesh, notes: [] }
        if (mesh !== undefined && pending?.mesh === undefined) await pendingCharacters.keep(folder, spec, { rig, addons: [], mesh })
        const { size, notes: limits, ...measured } = rig
        const sheet = await projectEntry(folder, `${SHEETS}/${name}.jpg`)
        const usage = [MOTION[engine], ...rig.parts.map(part => SWING[part][engine])]
        return {
          value: {
            path: shownPath(target, path),
            ...mesh === undefined ? {} : { mesh },
            ...measured, size: [...size], parts: [...rig.parts], models: [...rig.models],
            ...sheet === undefined ? {} : { sheet: absolutePath(target, sheet) },
            note: [...limits, ...usage, ...notes, ...done ? [] : [againNote(kept)]].join(' '),
          },
          told: async () => { if (done) await pendingCharacters.drop(folder, name) },
        }
      })
      const picture = await shownPicture(surface, value.sheet, name, exec)
      return { ...value, ...picture === undefined ? {} : { picture } }
    },
  })
}

/** Whether the model of the calling Session takes images. */
async function seesImages(ctx: Context, exec: ToolRunContext): Promise<boolean> {
  const llm = ctx.get('llm')
  const route = exec.agent?.model.current()
  if (llm === undefined || route === undefined) return false
  return (await llm.resolveModelInfo(route.provider, route.model, exec.signal)).inputModalities?.includes('image') === true
}

/**
 * How the tool reaches a Session's own agent: the picture becomes an attachment of the Session, for a model that takes
 * images.
 * @param ctx - plugin context with the working directory and the optional attachment and model services.
 * @returns the surface.
 */
export function sessionCharacters(ctx: Context): CharacterSurface {
  return {
    connected: false,
    async file(requested, exec) {
      if (isAbsolute(requested)) return requested
      if (exec.agent === undefined) throw new ToolArgsError(['Pass picture as an absolute path.'])
      return resolve(await ctx.workingDirectory.ensure(exec.agent, exec.signal), requested)
    },
    async show(exec, data, name) {
      const attachments = ctx.get('attachments')
      if (attachments === undefined || !await seesImages(ctx, exec)) return undefined
      const [stored] = await attachments.saveImages([{ data, mediaType: 'image/jpeg', name }])
      return stored
    },
  }
}

/**
 * The tool for agents connected through WASD Engine's MCP server, which get the picture as image bytes after the text.
 * @param ctx - provider events and the optional Godot importer.
 * @param host - add-on manager and project resolution.
 * @returns the server's tool.
 */
export function connectedCharacterTool(ctx: Context, host: GameAddonToolHost): GameMcpTool {
  /** The picture of each call, waiting for the call's result. */
  const shown = new WeakMap<ToolRunContext, Buffer>()
  const definition = characterTool(ctx, host, {
    connected: true,
    file(requested) {
      if (isAbsolute(requested)) return Promise.resolve(requested)
      return Promise.reject(new ToolArgsError(['Pass picture as an absolute path.']))
    },
    show(exec, picture) {
      shown.set(exec, picture)
      return Promise.resolve(undefined)
    },
  })
  return {
    name: definition.name,
    definition,
    readOnly: false,
    spendsUsage: true,
    content(value, args, exec) {
      const text = definition.output.render(args, value).flatMap((block): GameMcpContent[] => block.type === 'text' ? [{ type: 'text', text: block.text }] : [])
      const picture = shown.get(exec)
      return picture === undefined ? text : [...text, { type: 'image', data: picture.toString('base64'), mimeType: 'image/jpeg' }]
    },
  }
}
