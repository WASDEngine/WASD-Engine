/**
 * The model-facing 3D model tool: `model_generate` makes a textured model of the object in an image and saves it as a
 * .glb file, waiting for it or, with `wait: false`, leaving it to a later call that names its task. The WASD Engine API
 * makes the models and charges the signed-in account's plan. One definition serves one set of {@link ParameterTexts}:
 * those of the Session's own agent, or of agents connected through WASD Engine's MCP server.
 * @module @deepseek-ai/dsh-model-generation/src/tools
 */
import { textBlocks } from '@deepseek-ai/dsh-game-mcp/kit'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { modelParameters, resolveCall, TOOL_NAME, type FileHost, type ModelArgs, type ModelCall, type ParameterTexts } from './call.ts'
import { MODEL3D_ERROR, modelError } from './errors.ts'
import { MODEL_VALUE_SCHEMA, renderModelValue } from './result.ts'
import { AFTER_WAIT_MS, makeModel, type RunHost } from './run.ts'
import type { ModelResultMeta } from './types.ts'

/** What the tool needs from the plugin. */
export interface ModelToolHost extends RunHost, FileHost {}

/** The tool's description. */
const DESCRIPTION = 'Make a textured 3D model of one object from an image and save it as a .glb file. Use it for organic and richly detailed things '
  + 'that are hard to build from shapes, such as creatures, stylized characters, statues, and ornate props. Build simple, modular, and mechanical '
  + 'things, and whatever must fit or move exactly, with the Blender tools, realistic people with game_create_human if you have it, and characters '
  + 'that stand upright and move with game_create_character, which gives them a skeleton, if you have it. A model '
  + 'takes about 10 minutes, longer while others wait before it, and far more of the user\'s AI usage than an image, so make only the few that '
  + 'matter most, and get the image right first. Make the image with image_generate and transparent: true if you have that tool, or use one from the '
  + 'user: one whole object, nothing cut off or in front of it, evenly lit, without a shadow on the ground; a character from the front with its arms '
  + 'away from its body, anything else turned a little to one side and seen slightly from above. Look at it before you use it: the model copies what '
  + 'it shows and makes up the rest. Pass '
  + 'wait: false to do other work meanwhile, then save the model with its task_id. The model is one mesh with color, roughness, and metallic '
  + 'textures; it stands on the ground at its origin and faces +Z. It has no skeleton: a character that has to move needs one, which you add in '
  + 'Blender.'

/** Read a call's arguments, whose failures come before anything is sent. */
async function resolved(args: ModelArgs, host: ModelToolHost, exec: ToolRunContext): Promise<ModelCall> {
  try {
    return await resolveCall(args, host, exec)
  } catch (error) {
    exec.signal.throwIfAborted()
    throw modelError(error, MODEL3D_ERROR.refused)
  }
}

/**
 * Build the 3D model tool's definition.
 * @param host - plugin operations and times the tool uses.
 * @param texts - how the parameters that name files read to these callers.
 * @returns the definition, not registered.
 */
export function modelToolDefinition(host: ModelToolHost, texts: ParameterTexts): ToolDefinition {
  return defineTool({
    name: TOOL_NAME,
    description: DESCRIPTION,
    parameters: modelParameters(texts),
    output: {
      schema: MODEL_VALUE_SCHEMA,
      render: (_args, value) => textBlocks(renderModelValue(value)).map(block => ({ ...block })),
      presentationMeta: (_args, value): ModelResultMeta => ({ models: value.status === 'saved' ? [value.model] : [] }),
    },
    timeoutMs: host.waitMs + AFTER_WAIT_MS,
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', kind: 'edit', title: args.path ?? args.image ?? '3D model' }),
    async execute(args, exec) {
      return await makeModel(await resolved(args, host, exec), host, exec.signal)
    },
  })
}
