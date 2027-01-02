/**
 * The ElevenLabs tools for agents connected through WASD Engine's MCP server: the Session's own tool definitions,
 * which need no Session, with each file named by an absolute path, by one from the agent's game project, or by one
 * relative to a sound effect call's folder, and a set's picture sent as image bytes after its table. The audio is
 * charged to the account WASD Engine is signed in to, like the Session's own calls. A clone needs `consent: true`, which
 * the agent may pass only after its user confirmed the consent statement; WASD Engine's approval prompt does not reach
 * these calls.
 * @module @deepseek-ai/dsh-elevenlabs/src/mcp
 */
import type { GameMcpContent, GameMcpProvider, GameMcpTool, JsonObject } from '@deepseek-ai/dsh-game-mcp'
import { projectPaths, setCallPaths, type PathArguments } from '@deepseek-ai/dsh-game-mcp/kit'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { CONSENT_STATEMENT } from './consent.ts'
import { argumentError } from './errors.ts'
import { mcpDescription, mcpInstructions } from './guide.ts'
import { SOUND_EFFECT_NAMES } from './sound-effect.ts'
import type { AudioSwitch } from './switches.ts'
import { elevenLabsToolDefinitions, MUSIC_NAMES, SPEECH_NAMES, type ElevenLabsToolHost, type ElevenLabsToolSurface } from './tools.ts'

/** The picture of each sound effect call, waiting for the call's result. */
type CapturedPictures = WeakMap<ToolRunContext, Buffer>

/**
 * The connected agents' surface: absolute paths, consent that `prepare` checked before the call ran, and each call's
 * picture kept for its result, which sends it after its text.
 * @param pictures - the picture of each call.
 * @returns the surface.
 */
function mcpSurface(pictures: CapturedPictures): ElevenLabsToolSurface {
  return {
    pathDescription: 'Absolute path of the file to write, such as <game project>/audio/voices/guard_halt.mp3.',
    soundPathDescription: 'For a single sound: absolute path of the file to write, such as <game project>/audio/sfx/door_open.wav. Ends in .wav or .mp3.',
    soundFolderDescription: 'Absolute path of the folder that the items\' paths are relative to.',
    soundItemPathDescription: 'File to write, relative to folder, or absolute without it. Ends in .wav or .mp3.',
    samplesDescription: 'Recordings to clone, each an absolute path, such as <game project>/recordings/rhea-1.wav.',
    consentChannel: 'mcp',
    consentInstruction: 'show your user the consent statement and pass consent: true only if they confirm it',
    confirmClone: () => Promise.resolve('confirmed'),
    seesImages: () => Promise.resolve(true),
    keep(exec, png) {
      pictures.set(exec, png)
      return Promise.resolve([])
    },
  }
}

/** The `consent` parameter connected agents pass to a clone. */
const CONSENT_PARAMETER = { type: 'boolean', description: `true only once your user confirmed: "${CONSENT_STATEMENT}"` } as const

/** The argument of a clone that holds its recordings, which it only reads. */
const CLONE_PATHS: PathArguments = { names: new Set(['samples']), read: new Set(['samples']) }

/** The argument of speech and music that holds the file to write. */
const FILE_PATHS: PathArguments = { names: new Set(['path']) }

/**
 * Offer one ElevenLabs tool definition to connected agents.
 * @param definition - the tool, built with the connected agents' path wording.
 * @param pictures - the picture of each sound effect call.
 * @returns the server tool.
 */
function mcpTool(definition: ToolDefinition, pictures: CapturedPictures): GameMcpTool {
  switch (definition.name) {
    case 'elevenlabs_voices':
      return { name: definition.name, definition, readOnly: true }
    case 'elevenlabs_delete_voice':
      return { name: definition.name, definition, readOnly: false }
    case 'elevenlabs_clone_voice': {
      // `defineTool` writes an object schema whose properties and required list describe the arguments.
      const { properties, required } = definition.parameters as {
        readonly properties: Readonly<Record<string, JsonObject>>
        readonly required: readonly string[]
      }
      return {
        name: definition.name,
        definition,
        inputSchema: { type: 'object', additionalProperties: false, properties: { ...properties, consent: CONSENT_PARAMETER }, required: [...required, 'consent'] },
        readOnly: false,
        prepare: ({ consent, ...args }, call) => new Promise((resolve) => {
          if (consent !== true) throw argumentError('Pass consent: true only after your user confirmed the consent statement; nothing was cloned.')
          resolve({ args: projectPaths(args, CLONE_PATHS, call.projects, argumentError) })
        }),
      }
    }
    case 'elevenlabs_sound_effect':
      return {
        name: definition.name,
        definition,
        otherNames: SOUND_EFFECT_NAMES,
        readOnly: false,
        prepare: (args, call) => new Promise((resolve) => {
          resolve({ args: projectPaths(args, setCallPaths(args), call.projects, argumentError) })
        }),
        content: (value, args, exec): GameMcpContent[] => {
          const picture = pictures.get(exec)
          return [
            ...definition.output.render(args, value).flatMap((block): GameMcpContent[] => block.type === 'text' ? [{ type: 'text', text: block.text }] : []),
            ...picture === undefined ? [] : [{ type: 'image' as const, data: picture.toString('base64'), mimeType: 'image/png' }],
          ]
        },
      }
    default:
      return {
        name: definition.name,
        definition,
        otherNames: definition.name === 'elevenlabs_speech' ? SPEECH_NAMES : MUSIC_NAMES,
        readOnly: false,
        prepare: (args, call) => new Promise((resolve) => {
          resolve({ args: projectPaths(args, FILE_PATHS, call.projects, argumentError) })
        }),
      }
  }
}

/**
 * The ElevenLabs provider of WASD Engine's MCP server.
 * @param host - plugin operations the tools call.
 * @param on - the switches that are on, at least one, whose tools and guide connected agents get.
 * @returns the provider.
 */
export function elevenLabsMcpProvider(host: ElevenLabsToolHost, on: ReadonlySet<AudioSwitch>): GameMcpProvider {
  const pictures: CapturedPictures = new WeakMap()
  const tools = elevenLabsToolDefinitions(host, mcpSurface(pictures), on).map(definition => mcpTool(definition, pictures))
  return {
    id: 'elevenlabs',
    title: 'ElevenLabs',
    description: mcpDescription(on),
    instructions: mcpInstructions(host.defaultLoudness, on),
    spendsUsage: true,
    tools: () => tools,
    status: () => Promise.resolve({ state: 'ready' }),
  }
}
