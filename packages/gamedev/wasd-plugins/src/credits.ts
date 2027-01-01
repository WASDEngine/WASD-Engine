/**
 * What a game was made with, which its page on the WASD Engine site credits: the AI models that worked on the
 * project, the game tools whose calls succeeded for it, and the add-ons installed in it through WASD Engine. A project
 * keeps the models and tools in `.wasdengine/credits.json`, which grows as agents use game tools on the project and as
 * releases name the model that released them; the add-ons come from the project's add-on record,
 * `.wasdengine/addons.json`, at each release. One {@link CreditsLedger} owns the credits files of this process, writes
 * each project's file one change at a time, and attributes the tool calls of agents connected through WASD Engine's MCP
 * server that name no project to the project the same agent used last. A connected agent runs a model that WASD Engine
 * cannot see, so the agent names it: its work on a project is credited to the model it named for the project last,
 * which the file keeps by the agent's application, and until it names one, to its application's name. A piece of
 * music that ACE Music or Stable Audio composed through the ElevenLabs plugin's music tool credits that one instead of
 * ElevenLabs: the Session's result names its model in its metadata, a connected agent's piece is found in the project's
 * music record, `.wasdengine/music.json`, which the ElevenLabs plugin writes with each piece, and every release credits
 * either while that record names a piece of its, so a call that ended in an error after it saved its piece still counts.
 * The calls of the image tool, of the sound effects tool, and of the 3D model tool credit the models that made their
 * images, sounds, and 3D models, which the metadata of their results names, and the character tool's calls credit Blender
 * and the models that made their drawings. WASD Engine's service chooses these models, also for versions of the app older
 * than a model, so a model that this version does not know is credited by its id, which the site turns into the model's
 * name.
 * @module @deepseek-ai/dsh-wasd-plugins/src/credits
 */
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import type { GameEngineId } from '@deepseek-ai/dsh-game-engines/types'
import type { GameMcpToolResult } from '@deepseek-ai/dsh-game-mcp'
import { z } from 'zod'
import { RealFolders, STATE_DIR, writeWhole } from './state.ts'

/** File name of a project's credits inside its state folder. */
export const CREDITS_FILE = 'credits.json'

/** File name of a project's add-on record inside its state folder, which the game add-ons plugin writes. */
const ADDONS_FILE = 'addons.json'

/** Version of the credits file's format. */
const CREDITS_FORMAT = 1

/** Most models a project credits; a new model past it replaces the earliest. */
export const MAX_MODEL_CREDITS = 6

/** Longest model name in characters. */
export const MAX_MODEL_NAME = 60

/** Most connected applications whose named model a project keeps; a new one past it replaces the earliest. */
export const MAX_AGENT_MODELS = 8

/** Most models unknown to this version that a project credits by their ids; a new one past it replaces the earliest. */
export const MAX_MODEL_ID_CREDITS = 8

/** Most add-ons a release credits. */
export const MAX_ADDON_CREDITS = 24

/** Longest add-on title in characters. */
const MAX_ADDON_TITLE = 80

/** Game tools a game can credit, in the order its page lists them. */
export const TOOL_CREDITS = [
  'godot', 'unreal', 'blender', 'elevenlabs', 'ace-music', 'stable-audio', 'pika-sfx', 'kandinsky3d', 'nano-banana', 'muse-image',
  'polyhaven', 'ambientcg',
] as const

/** A game tool a game can credit. */
export type ToolCredit = typeof TOOL_CREDITS[number]

/** A model of WASD Engine's service that this version does not know, by the id that the service names it by. */
export type ModelIdCredit = `model:${string}`

/** What a game's tools can credit: a game tool, or a model that this version does not know. */
export type MadeWithCredit = ToolCredit | ModelIdCredit

/** An AI model a game credits: WASD Engine's built-in AI, or another model by its name. */
export type ModelCredit = { readonly builtin: true } | { readonly name: string }

/** An add-on a game credits, by its catalog id and title, with the tool it extends. */
export interface AddonCredit {
  readonly id: string
  readonly title: string
  /** The tool the add-on extends, such as Blender for MPFB; absent when the record names no tool a game credits. */
  readonly host?: ToolCredit
}

/** What a game was made with. */
export interface GameCredits {
  /** AI models, earliest first. */
  readonly models: readonly ModelCredit[]
  /** Game tools, in {@link TOOL_CREDITS} order, then the models that this version does not know, earliest first. */
  readonly tools: readonly MadeWithCredit[]
  /** Add-ons, in the order the project installed them; the tool each extends is among `tools`. */
  readonly addons: readonly AddonCredit[]
}

/** An agent connected through WASD Engine's MCP server, as a game's credits know it. */
export interface ConnectedAgent {
  /** Id of the agent's application, as the server identifies it, such as `claude-code`. */
  readonly id: string
  /**
   * The application's name as a credit holds it, such as `Claude Code`, which stands for the agent's model until the
   * agent names one; absent for an agent whose requests name no application.
   */
  readonly title?: string
}

/** The model that a connected agent's application named for a project. */
export interface AgentModel {
  /** Id of the application, such as `claude-code`. */
  readonly id: string
  /** The model's name, as a credit holds it. */
  readonly model: string
}

/** The models and tools a project's credits file holds, and the models its connected agents named. */
export interface ProjectCredits {
  readonly models: readonly ModelCredit[]
  readonly tools: readonly MadeWithCredit[]
  /** The model each connected application named for the project last, in the order the applications first named one. */
  readonly agents: readonly AgentModel[]
}

/** Display names of the tools. */
const TOOL_NAMES: Readonly<Record<ToolCredit, string>> = {
  godot: 'Godot',
  unreal: 'Unreal Engine',
  blender: 'Blender',
  elevenlabs: 'ElevenLabs',
  'ace-music': 'ACE Music',
  'stable-audio': 'Stable Audio',
  'pika-sfx': 'Pika SFX',
  kandinsky3d: 'Kandinsky3D',
  'nano-banana': 'Nano Banana',
  'muse-image': 'Muse Image',
  polyhaven: 'Poly Haven',
  ambientcg: 'ambientCG',
}

/** The game add-ons' tool that builds a character in Blender from drawings, which an image model makes. */
const CHARACTER_TOOL = 'game_create_character'

/**
 * Session tool name prefixes of each tool. Blender reaches a Session as the MCP server `wasd_blender` of its plugin.
 */
const SESSION_TOOL_PREFIXES: ReadonlyArray<readonly [string, ToolCredit]> = [
  ['godot_', 'godot'],
  ['unreal_', 'unreal'],
  ['mcp__wasd_blender__', 'blender'],
  [CHARACTER_TOOL, 'blender'],
  ['elevenlabs_', 'elevenlabs'],
  ['image_', 'nano-banana'],
  ['model_', 'kandinsky3d'],
  ['polyhaven_', 'polyhaven'],
  ['ambientcg_', 'ambientcg'],
]

/** Name prefix of this plugin's own tools, whose calls work on a game project too. */
const WASD_TOOL_PREFIX = 'wasd_'

/** Id of this plugin's provider on WASD Engine's MCP server. */
export const WASD_PROVIDER = 'wasd'

/**
 * The tool a Session's tool call credits.
 * @param name - the tool name as the Session calls it.
 * @returns the tool, or undefined for a tool no game credits.
 */
export function sessionToolCredit(name: string): ToolCredit | undefined {
  return SESSION_TOOL_PREFIXES.find(([prefix]) => name.startsWith(prefix))?.[1]
}

/** The ElevenLabs plugin's music tool, for which ACE Music and Stable Audio compose instead of ElevenLabs while they can. */
export const MUSIC_TOOL = 'elevenlabs_music'

/**
 * The tools whose images, sounds, 3D models, and drawings the model that WASD Engine chose for each request makes, which
 * the metadata of their results names, with what a result credits that names no models: images and sounds, as those of
 * earlier versions, their plugin's own model, and the 3D model tool nothing, whose call then saved no 3D model. A
 * character's result always names the models that drew it.
 */
const MODELS_TOOLS: ReadonlyMap<string, readonly ToolCredit[]> = new Map([
  ['image_generate', ['nano-banana']],
  ['elevenlabs_sound_effect', ['elevenlabs']],
  ['model_generate', []],
  [CHARACTER_TOOL, []],
])

/**
 * What the images, the music, the sounds, and the 3D models of each model credit, by the id that WASD Engine's service
 * names the model by.
 */
const MODEL_TOOLS: ReadonlyMap<string, ToolCredit> = new Map([
  ['gemini-nano-banana-3', 'nano-banana'],
  ['muse-image-2.0', 'muse-image'],
  ['ace-music-v1-flash', 'ace-music'],
  ['stable-audio-3-medium', 'stable-audio'],
  ['music_v2_5', 'elevenlabs'],
  ['eleven_text_to_sound_v3', 'elevenlabs'],
  ['pika-sfx', 'pika-sfx'],
  ['kandinsky3d', 'kandinsky3d'],
])

/** What the credit of a model that this version does not know begins with, before the model's id. */
const MODEL_ID_PREFIX = 'model:'

/** A model's id, as WASD Engine's service writes it: a letter or digit, then up to 63 letters, digits, `.`, `_`, or `-`. */
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u

/**
 * What the work of a model of WASD Engine's service credits.
 * @param model - the model's id, from a result's metadata, a project's music record, or its credits file.
 * @returns the model's tool, the model by its id when this version does not know it, or undefined for no model id.
 */
function modelCredit(model: unknown): MadeWithCredit | undefined {
  if (typeof model !== 'string' || !MODEL_ID_PATTERN.test(model)) return undefined
  return MODEL_TOOLS.get(model) ?? `${MODEL_ID_PREFIX}${model}`
}

/**
 * What a piece of music credits.
 * @param model - the id of the model that composed it.
 * @returns the model's credit, which is ElevenLabs for a piece that names no model.
 */
function musicCredit(model: unknown): MadeWithCredit {
  return modelCredit(model) ?? 'elevenlabs'
}

/**
 * What the images, the sounds, or the 3D model of a call credit.
 * @param tool - the call's tool.
 * @param meta - the metadata of the call's result.
 * @returns the credit of each model that made one, or undefined for a tool whose results name no models.
 */
function modelsCredits(tool: string, meta: unknown): MadeWithCredit[] | undefined {
  const unnamed = MODELS_TOOLS.get(tool)
  if (unnamed === undefined) return undefined
  if (typeof meta !== 'object' || meta === null || !('models' in meta) || !Array.isArray(meta.models)) return [...unnamed]
  return [...new Set(meta.models.flatMap((model: unknown) => modelCredit(model) ?? []))]
}

/**
 * What a character credits.
 * @param meta - the metadata of the call's result.
 * @returns Blender, whose tools build it, and the models that made the drawings it is built from.
 */
function characterCredits(meta: unknown): MadeWithCredit[] {
  return ['blender', ...modelsCredits(CHARACTER_TOOL, meta) ?? []]
}

/** File name of a project's music record inside its state folder, which the ElevenLabs plugin writes. */
export const MUSIC_FILE = 'music.json'

/**
 * The tools a Session's successful tool call credits. Music, images, sound effects, 3D models, and the drawings of a
 * character credit the models that their result's metadata names.
 * @param name - the tool name as the Session calls it.
 * @param meta - the result's metadata.
 * @returns the tools, none for a tool no game credits.
 */
export function sessionCallCredits(name: string, meta: unknown): MadeWithCredit[] {
  if (name === CHARACTER_TOOL) return characterCredits(meta)
  if (name === MUSIC_TOOL) return [musicCredit(typeof meta === 'object' && meta !== null && 'model' in meta ? meta.model : undefined)]
  const tool = sessionToolCredit(name)
  return modelsCredits(name, meta) ?? (tool === undefined ? [] : [tool])
}

/**
 * Whether a Session's successful call of a tool credits the Session's model: a call of a credited tool or of this
 * plugin's tools.
 * @param name - the tool name as the Session calls it.
 * @returns whether the call is game work.
 */
export function isGameWork(name: string): boolean {
  return sessionToolCredit(name) !== undefined || name.startsWith(WASD_TOOL_PREFIX)
}

/**
 * Whether a tool name names a project in its `project` argument: the game engines' tools, the character tool, and this
 * plugin's tools do.
 * @param name - the tool name as the Session calls it, or as a connected agent calls it.
 * @returns whether `project` is the folder of the game.
 */
export function namesProject(name: string): boolean {
  return ['godot_', 'unreal_', CHARACTER_TOOL, WASD_TOOL_PREFIX].some(prefix => name.startsWith(prefix))
}

/** The tool a game credits under an id, such as a provider's id or the host of an add-on record's entry. */
function toolCredit(id: string): ToolCredit | undefined {
  return (TOOL_CREDITS as readonly string[]).includes(id) ? id as ToolCredit : undefined
}

/**
 * What an entry of a credits file's tools credits: a tool, or a model by its id. An entry that a version older than the
 * model wrote credits the model's tool once this version knows it.
 */
function storedCredit(entry: unknown): MadeWithCredit | undefined {
  if (typeof entry !== 'string') return undefined
  return entry.startsWith(MODEL_ID_PREFIX) ? modelCredit(entry.slice(MODEL_ID_PREFIX.length)) : toolCredit(entry)
}

/** Credits in the order that a project keeps them, each once: see {@link GameCredits.tools}. */
function ordered(credits: readonly MadeWithCredit[]): MadeWithCredit[] {
  const byId = new Set(credits.filter(credit => toolCredit(credit) === undefined))
  return [...TOOL_CREDITS.filter(tool => credits.includes(tool)), ...[...byId].slice(-MAX_MODEL_ID_CREDITS)]
}

/**
 * Providers whose id is not the id of the tool they credit: those of the image tool and the 3D model tool credit the
 * models that work for them.
 */
const PROVIDER_CREDITS: ReadonlyMap<string, ToolCredit> = new Map([['image', 'nano-banana'], ['model', 'kandinsky3d']])

/**
 * The tool a provider of WASD Engine's MCP server credits: the image provider credits Nano Banana, the 3D model provider
 * Kandinsky3D, and every other credited tool's provider has the tool's id.
 * @param provider - the provider id.
 * @returns the tool, or undefined for a provider no game credits.
 */
export function providerToolCredit(provider: string): ToolCredit | undefined {
  return PROVIDER_CREDITS.get(provider) ?? toolCredit(provider)
}

/**
 * The tools that a connected agent's successful tool call credits. An image, a sound effect, a 3D model, or a character's
 * drawings credit the models that made them, which the result's metadata names, and a piece of music what the project's
 * music record credits it to ({@link connectedMusicCredit}).
 * @param result - the call, as WASD Engine's MCP server reports it.
 * @returns the tools, none for a provider no game credits.
 */
export async function connectedCallCredits(result: Pick<GameMcpToolResult, 'provider' | 'tool' | 'args' | 'meta'>): Promise<MadeWithCredit[]> {
  if (result.tool === CHARACTER_TOOL) return characterCredits(result.meta)
  if (result.tool === MUSIC_TOOL) return [await connectedMusicCredit(result.args.path)]
  const tool = providerToolCredit(result.provider)
  return modelsCredits(result.tool, result.meta) ?? (tool === undefined ? [] : [tool])
}

/** File name extensions of model weights, which a credit leaves out. */
const WEIGHTS_EXTENSION = /\.(?:gguf|ggml|ggjt|bin|safetensors|onnx|pt|pth|ckpt|llamafile|mlmodel|mlpackage|tflite)$/iu

/**
 * A model id or name reduced to what a public page may show: a name with a `/` or `\`, such as the file path a local
 * model server reports as its model's id, a `file:` URL, or a provider's `org/model` id, becomes its last part, so no
 * folder of the user's computer reaches the page, and a model file's extension goes.
 */
function shownModel(name: string): string {
  let last = name.split(/[\\/]/u).map(part => part.trim()).filter(part => part !== '').at(-1) ?? ''
  // A folder's dots and a drive or URL scheme alone, such as `C:` or `file:`, name no model.
  if (last === '.' || last === '..' || (last !== name.trim() && last.endsWith(':'))) return ''
  while (WEIGHTS_EXTENSION.test(last)) last = last.replace(WEIGHTS_EXTENSION, '').trim()
  return last
}

/**
 * A model name as a release credits it on the game's public page: a name that looks like a path keeps only its last
 * part, without a model file's extension (`/Users/me/models/Qwen3-8B-Q4_K_M.gguf` credits `Qwen3-8B-Q4_K_M`); then it
 * is trimmed, at most {@link MAX_MODEL_NAME} characters, without control characters. Cleaning a cleaned name changes
 * nothing, so a credits file whose name differs from its cleaned form, such as a path an earlier version stored, credits
 * no model.
 * @param name - the name.
 * @returns the cleaned name, or undefined when nothing is left.
 */
export function modelName(name: string): string | undefined {
  let current = name
  for (;;) {
    const cleaned = cleanText(shownModel(current), MAX_MODEL_NAME)
    // A cut at the length limit can leave a model file's extension at the end, which the next round takes off.
    if (cleaned === undefined || cleaned === current) return cleaned
    current = cleaned
  }
}

/** The id WASD Engine's MCP server gives an agent whose requests name no application; its title names no model. */
const UNNAMED_AGENT = 'agent'

/**
 * A connected agent as a game's credits know it.
 * @param client - the agent's application, by the id and display name WASD Engine's MCP server gives it.
 * @returns the agent, with its application's name as a credit holds it, unless its requests name no application.
 */
export function connectedAgent(client: { readonly id: string; readonly title: string }): ConnectedAgent {
  const title = client.id === UNNAMED_AGENT ? undefined : modelName(client.title)
  return title === undefined ? { id: client.id } : { id: client.id, title }
}

/**
 * Text as a credit holds it: control characters and runs of white space become one space, trimmed, and cut after the
 * last whole character (grapheme) that keeps it within `max` code points, the unit the site counts.
 */
function cleanText(text: string, max: number): string | undefined {
  let spaced = ''
  for (const char of text) {
    const code = char.codePointAt(0) as number
    spaced += code < 0x20 || code === 0x7F ? ' ' : char
  }
  let cleaned = ''
  let points = 0
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(spaced.replace(/\s+/gu, ' ').trim())) {
    const size = Array.from(segment).length
    if (points + size > max) break
    cleaned += segment
    points += size
  }
  cleaned = cleaned.trim()
  return cleaned === '' ? undefined : cleaned
}

/** The name of a credited tool, or the id of a model that this version does not know. */
function creditName(credit: MadeWithCredit): string {
  const tool = toolCredit(credit)
  return tool === undefined ? credit.slice(MODEL_ID_PREFIX.length) : TOOL_NAMES[tool]
}

/**
 * The names a release's result lists for its credits, as the game's page lists them.
 * @param credits - the credits.
 * @returns the models, then each tool with the add-ons that extend it, such as `Blender with MPFB (MakeHuman)`, then
 * add-ons of no credited tool. A model that this version does not know goes by its id, where the page has its name.
 */
export function creditNames(credits: GameCredits): string[] {
  return [
    ...credits.models.map(model => 'builtin' in model ? 'WASD Engine\'s built-in AI' : model.name),
    ...credits.tools.map((tool) => {
      const addons = credits.addons.filter(addon => addon.host === tool).map(addon => addon.title)
      return addons.length === 0 ? creditName(tool) : `${creditName(tool)} with ${addons.join(', ')}`
    }),
    ...credits.addons.filter(addon => addon.host === undefined || !credits.tools.includes(addon.host)).map(addon => addon.title),
  ]
}

const ModelEntry = z.union([
  z.strictObject({ builtin: z.literal(true) }),
  z.strictObject({ name: z.string().refine(name => modelName(name) === name, 'must be a cleaned model name') }),
])

/** Pattern of a connected application's id, as WASD Engine's MCP server writes it. */
const AGENT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

/** Longest connected application's id, as WASD Engine's MCP server writes it. */
const MAX_AGENT_ID = 64

const AgentEntry = z.strictObject({
  id: z.string().max(MAX_AGENT_ID).regex(AGENT_ID_PATTERN),
  model: z.string().refine(name => modelName(name) === name, 'must be a cleaned model name'),
})

const CreditsFile = z.object({
  format: z.literal(CREDITS_FORMAT),
  models: z.array(z.unknown()),
  tools: z.array(z.unknown()),
  // A file without the list, as earlier versions wrote it, or with something else in its place, names no agent's model.
  agents: z.array(z.unknown()).optional().catch(undefined),
})

const AddonRecord = z.object({
  addons: z.array(z.object({ id: z.string(), title: z.string(), host: z.string().optional() })),
})

/** Pattern of an add-on catalog id, as the game add-ons plugin defines it. */
const ADDON_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

/** Longest add-on id a release credits. */
const MAX_ADDON_ID = 64

function modelKey(model: ModelCredit): string {
  return 'builtin' in model ? 'builtin' : `model:${model.name.toLowerCase()}`
}

function creditKeys(credits: ProjectCredits): string[] {
  return [
    ...credits.models.map(modelKey),
    ...credits.tools.map(tool => `tool:${tool}`),
    ...credits.agents.map(agent => `agent:${agent.id}=${agent.model}`),
  ]
}

/** Whether two readings of a project's credits hold the same credits in the same order. */
function sameCredits(left: ProjectCredits, right: ProjectCredits): boolean {
  return creditKeys(left).join('\n') === creditKeys(right).join('\n')
}

function creditsPath(projectDir: string): string {
  return join(projectDir, STATE_DIR, CREDITS_FILE)
}

async function readJson(path: string): Promise<unknown> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch {
    // A file that is not JSON holds nothing to credit; the next change replaces it.
    return undefined
  }
}

/**
 * Read a project's credits file. Entries this version does not know, and a file that is missing or not this format,
 * credit nothing.
 * @param projectDir - absolute project folder.
 * @returns the models and tools, and the model each connected application named, each application once.
 */
export async function readCredits(projectDir: string): Promise<ProjectCredits> {
  const parsed = CreditsFile.safeParse(await readJson(creditsPath(projectDir)))
  if (!parsed.success) return { models: [], tools: [], agents: [] }
  const models: ModelCredit[] = []
  for (const entry of parsed.data.models) {
    const model = ModelEntry.safeParse(entry)
    if (model.success && !models.some(seen => modelKey(seen) === modelKey(model.data))) models.push(model.data)
  }
  const tools = ordered(parsed.data.tools.flatMap(entry => storedCredit(entry) ?? []))
  const agents: AgentModel[] = []
  for (const entry of parsed.data.agents ?? []) {
    const agent = AgentEntry.safeParse(entry)
    if (agent.success && !agents.some(seen => seen.id === agent.data.id)) agents.push(agent.data)
  }
  return { models: models.slice(-MAX_MODEL_CREDITS), tools, agents: agents.slice(-MAX_AGENT_MODELS) }
}

/**
 * Read the add-ons a project's add-on record lists, each with the tool it extends. A record that is missing or cannot
 * be read credits none.
 * @param projectDir - absolute project folder.
 * @returns the add-ons, each id once, at most {@link MAX_ADDON_CREDITS}.
 */
export async function readAddonCredits(projectDir: string): Promise<AddonCredit[]> {
  const parsed = AddonRecord.safeParse(await readJson(join(projectDir, STATE_DIR, ADDONS_FILE)))
  if (!parsed.success) return []
  const addons: AddonCredit[] = []
  for (const { id, title, host } of parsed.data.addons) {
    const name = cleanText(title, MAX_ADDON_TITLE)
    if (!ADDON_ID_PATTERN.test(id) || id.length > MAX_ADDON_ID || name === undefined || addons.some(seen => seen.id === id)) continue
    const tool = host === undefined ? undefined : toolCredit(host)
    addons.push({ id, title: name, ...tool === undefined ? {} : { host: tool } })
  }
  return addons.slice(0, MAX_ADDON_CREDITS)
}

const MusicRecord = z.object({ format: z.literal(1), pieces: z.array(z.unknown()) })

const MusicPiece = z.object({ path: z.string(), model: z.string() })

/** What each piece of a music record credits, by the piece's path in the project, `/`-separated and in lowercase. */
type RecordedMusic = ReadonlyMap<string, MadeWithCredit>

/**
 * What the pieces of a folder's music record credit; undefined for a folder without a record of this format. Two paths that
 * differ only in case name one file on macOS and Windows. Of such entries the later one counts, unless either names ACE
 * Music, whose license asks for the credit.
 */
async function recordedMusic(folder: string): Promise<RecordedMusic | undefined> {
  const record = MusicRecord.safeParse(await readJson(join(folder, STATE_DIR, MUSIC_FILE)))
  if (!record.success) return undefined
  const pieces = new Map<string, MadeWithCredit>()
  for (const entry of record.data.pieces) {
    const piece = MusicPiece.safeParse(entry)
    if (!piece.success) continue
    const path = piece.data.path.toLowerCase()
    if (pieces.get(path) !== 'ace-music') pieces.set(path, musicCredit(piece.data.model))
  }
  return pieces
}

/**
 * What the pieces of a project's music record credit. A record that is missing or not this format names no piece.
 * @param projectDir - absolute project folder.
 * @returns each piece's credit, by its path in the project, `/`-separated and in lowercase.
 * @throws the read's failure for a record that exists but cannot be read.
 */
export async function projectMusic(projectDir: string): Promise<RecordedMusic> {
  return await recordedMusic(projectDir) ?? new Map()
}

/**
 * What a connected agent's successful `elevenlabs_music` call credits: what the nearest music record above the piece
 * credits the piece to, else ElevenLabs. The ElevenLabs plugin writes that record, in the folder of the piece's game
 * project, before the call ends.
 * @param path - the piece's absolute path, as the call's prepared arguments name it.
 * @returns the credit.
 */
export async function connectedMusicCredit(path: unknown): Promise<MadeWithCredit> {
  if (typeof path !== 'string' || path === '') return 'elevenlabs'
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    // A record that cannot be read credits ElevenLabs, whose tool made the call; the release reads the record again.
    const pieces = await recordedMusic(folder).catch((_unreadable: unknown): RecordedMusic => new Map())
    if (pieces !== undefined) return pieces.get(relative(folder, path).split(sep).join('/').toLowerCase()) ?? 'elevenlabs'
    if (dirname(folder) === folder) return 'elevenlabs'
  }
}

/**
 * Add credits to a project's credits.
 * @param current - the credits now.
 * @param models - models to credit; one credited already keeps its place.
 * @param tools - tools to credit.
 * @returns the credits afterwards.
 */
function merged(current: ProjectCredits, models: readonly ModelCredit[], tools: readonly MadeWithCredit[]): ProjectCredits {
  const allModels = [...current.models]
  for (const model of models) {
    if (!allModels.some(seen => modelKey(seen) === modelKey(model))) allModels.push(model)
  }
  return {
    models: allModels.slice(-MAX_MODEL_CREDITS),
    tools: ordered([...current.tools, ...tools]),
    agents: current.agents,
  }
}

/**
 * Put one model credit in the place of another.
 * @param models - the credited models.
 * @param from - the credit to replace.
 * @param to - the credit that takes its place.
 * @returns the models with `to` where `from` was, or without `from` when they credit `to` already; unchanged when they
 * do not credit `from`.
 */
function replaced(models: readonly ModelCredit[], from: ModelCredit, to: ModelCredit): readonly ModelCredit[] {
  if (modelKey(from) === modelKey(to)) return models
  const credited = models.some(model => modelKey(model) === modelKey(to))
  return models.flatMap(model => modelKey(model) !== modelKey(from) ? [model] : credited ? [] : [to])
}

/**
 * Credit a connected agent's work on a project. An agent that names its model is credited by it, and the project keeps
 * the name for the agent's application, whose own name it replaces among the credits. An agent that names none is
 * credited by the model its application named for the project last, else by its application's name.
 * @param current - the credits now.
 * @param agent - the connected agent.
 * @param named - the model the agent names, cleaned; undefined when it names none.
 * @param tools - tools to credit.
 * @returns the credits afterwards.
 */
function creditedTo(
  current: ProjectCredits, agent: ConnectedAgent, named: string | undefined, tools: readonly MadeWithCredit[],
): ProjectCredits {
  const before = current.agents.find(entry => entry.id === agent.id)
  if (named === undefined) {
    const name = before?.model ?? agent.title
    return merged(current, name === undefined ? [] : [{ name }], tools)
  }
  const model: ModelCredit = { name: named }
  if (before === undefined) {
    const models = agent.title === undefined ? current.models : replaced(current.models, { name: agent.title }, model)
    const agents = [...current.agents, { id: agent.id, model: named }].slice(-MAX_AGENT_MODELS)
    return merged({ ...current, models, agents }, [model], tools)
  }
  // Another spelling of the model it named before names the same model, whose credit keeps its first spelling.
  const agents = modelKey({ name: before.model }) === modelKey(model)
    ? current.agents
    : current.agents.map(entry => entry === before ? { id: agent.id, model: named } : entry)
  return merged({ ...current, agents }, [model], tools)
}

async function writeCredits(projectDir: string, credits: ProjectCredits): Promise<void> {
  await mkdir(join(projectDir, STATE_DIR), { recursive: true })
  const file = {
    format: CREDITS_FORMAT,
    models: credits.models,
    tools: credits.tools,
    // A project that no connected agent named a model for keeps the file earlier versions wrote.
    ...credits.agents.length === 0 ? {} : { agents: credits.agents },
  }
  await writeWhole(creditsPath(projectDir), `${JSON.stringify(file, null, 2)}\n`)
}

/**
 * Owner of the credits files that this process writes, and of what connected agents used before they named a project.
 * It knows a project by its real path, so two paths of one folder, such as one through a symbolic link, change one file
 * in turn.
 */
export class CreditsLedger {
  /** Each project's latest change, by the project's real path, which the next change waits for. */
  private readonly changes = new Map<string, Promise<void>>()
  /**
   * Each project's credits as this ledger last wrote or read them, by the project's real path, which a call that changes
   * nothing in them skips reading.
   */
  private readonly known = new Map<string, ProjectCredits>()
  private readonly folders = new RealFolders()
  /** The project each connected agent used last. */
  private readonly clientProjects = new Map<string, string>()
  /** Tools each connected agent used before it named a project. */
  private readonly unattributed = new Map<string, Set<MadeWithCredit>>()

  /**
   * Credit models and tools to a project. A call that adds nothing this ledger has not seen in the file writes nothing.
   * @param projectDir - absolute project folder.
   * @param models - models that worked on the project.
   * @param tools - tools whose calls succeeded for the project.
   * @returns once the file holds them.
   */
  async add(projectDir: string, models: readonly ModelCredit[], tools: readonly MadeWithCredit[]): Promise<void> {
    await this.apply(projectDir, current => merged(current, models, tools))
  }

  /**
   * Credit a connected agent's successful tool call: its tools, and the agent, by the model the call names, else by the
   * model its application named for the project last, else by its application's name. A call that names no project
   * credits the project the agent used last; before the agent used one, the tools wait for the next call that names one,
   * or for {@link CreditsLedger.claim} or {@link CreditsLedger.created}.
   * @param agent - the connected agent.
   * @param projectDir - absolute project folder that the call worked on, when it named one.
   * @param tools - the tools the call credits.
   * @param model - the name of the model the agent says it is, as the call gave it; undefined when it gave none.
   * @returns once the file holds the credits.
   */
  async connected(agent: ConnectedAgent, projectDir: string | undefined, tools: readonly MadeWithCredit[], model?: string): Promise<void> {
    const target = projectDir ?? this.clientProjects.get(agent.id)
    if (target === undefined) {
      if (tools.length === 0) return
      this.unattributed.set(agent.id, new Set([...this.unattributed.get(agent.id) ?? [], ...tools]))
      return
    }
    const waiting = this.claimWaiting(agent.id, target)
    const named = model === undefined ? undefined : modelName(model)
    await this.apply(target, current => creditedTo(current, agent, named, [...waiting, ...tools]))
  }

  /**
   * Make a project the one a connected agent works on, and credit it with the agent, as {@link CreditsLedger.connected}
   * does, and with the tools the agent used before it named a project, as a release by that agent does before it reads
   * the credits.
   * @param agent - the connected agent.
   * @param projectDir - absolute project folder.
   * @param model - the name of the model the agent says it is, as the release gave it; undefined when it gave none.
   * @returns once the file holds the credits.
   */
  async claim(agent: ConnectedAgent, projectDir: string, model?: string): Promise<void> {
    const waiting = this.claimWaiting(agent.id, projectDir)
    const named = model === undefined ? undefined : modelName(model)
    await this.apply(projectDir, current => creditedTo(current, agent, named, waiting))
  }

  /**
   * Make a game project that a connected agent created the one it works on, and credit it with the model the agent
   * named and with the tools the agent used before it named a project. Creating a project is no work on a game, so an
   * agent that named no model is not credited by its application's name until a game tool call of its succeeds.
   * @param agent - the connected agent.
   * @param projectDir - absolute folder of the new game project, which holds no project file yet.
   * @param model - the name of the model the agent says it is, as the creation gave it; undefined when it gave none.
   * @returns once the file holds the credits; a creation with nothing to credit writes no file.
   */
  async created(agent: ConnectedAgent, projectDir: string, model?: string): Promise<void> {
    const waiting = this.claimWaiting(agent.id, projectDir)
    const named = model === undefined ? undefined : modelName(model)
    await this.apply(projectDir, current => named === undefined ? merged(current, [], waiting) : creditedTo(current, agent, named, waiting))
  }

  /**
   * Credit a release's model, then collect what the game was made with.
   * @param projectDir - absolute project folder.
   * @param engine - the project's engine, which builds the release.
   * @param model - the model that releases the game, if known.
   * @returns the project's models; its tools, with the engine, each tool an add-on extends, and what the pieces of the
   * project's music record credit beside ElevenLabs; and its add-ons.
   */
  async release(projectDir: string, engine: GameEngineId, model: ModelCredit | undefined): Promise<GameCredits> {
    const models = model === undefined ? [] : [model]
    const addons = await readAddonCredits(projectDir)
    // A piece that no tool result credited, such as one of a call stopped once the piece was saved. The entries of
    // ElevenLabs' pieces add nothing, nor does a record that cannot be read.
    const music = await projectMusic(projectDir).catch((_unreadable: unknown): RecordedMusic => new Map())
    const tools: MadeWithCredit[] = [
      engine, ...addons.flatMap(addon => addon.host === undefined ? [] : [addon.host]), ...[...music.values()].filter(tool => tool !== 'elevenlabs'),
    ]
    await this.add(projectDir, models, tools)
    await this.changes.get(await this.folders.find(projectDir))
    const credits = merged(await readCredits(projectDir), models, tools)
    return { models: credits.models, tools: credits.tools, addons }
  }

  private claimWaiting(client: string, projectDir: string): MadeWithCredit[] {
    this.clientProjects.set(client, projectDir)
    const waiting = [...this.unattributed.get(client) ?? []]
    this.unattributed.delete(client)
    return waiting
  }

  /**
   * Change a project's credits, one change at a time. A change that leaves the credits this ledger last saw in the file
   * as they are writes nothing.
   * @param projectDir - absolute folder of the project, by any of its paths.
   * @param change - the credits afterwards, from the credits now; it may run twice.
   * @returns once the file holds the changed credits.
   */
  private async apply(projectDir: string, change: (current: ProjectCredits) => ProjectCredits): Promise<void> {
    const project = await this.folders.find(projectDir)
    const known = this.known.get(project)
    if (known !== undefined && sameCredits(change(known), known)) return
    await this.change(project, async () => {
      const current = await readCredits(project)
      const next = change(current)
      if (!sameCredits(next, current)) await writeCredits(project, next)
      this.known.set(project, next)
    })
  }

  private async change(project: string, run: () => Promise<void>): Promise<void> {
    const previous = this.changes.get(project) ?? Promise.resolve()
    const next = previous.then(run)
    // The next change runs after this one also when this one fails; its caller receives the failure.
    const settled = next.catch(() => {})
    this.changes.set(project, settled)
    try {
      await next
    } finally {
      if (this.changes.get(project) === settled) this.changes.delete(project)
    }
  }
}
