/**
 * The 3D model tool for agents connected through WASD Engine's MCP server: the Session's own tool definition, which
 * needs no Session, with every file named by absolute path or from the agent's game project. The models are charged to
 * the account WASD Engine is signed in to, like the Session's own calls.
 * @module @deepseek-ai/dsh-model-generation/src/mcp
 */
import type { GameMcpProvider, GameMcpTool } from '@deepseek-ai/dsh-game-mcp'
import { projectPaths, type PathArguments } from '@deepseek-ai/dsh-game-mcp/kit'
import type { ParameterTexts } from './call.ts'
import { MODEL3D_ERROR, ModelGenerationError } from './errors.ts'
import { modelToolDefinition, type ModelToolHost } from './tools.ts'

/**
 * How connected agents use the 3D model tool, read right before they use it. Like the tool's description, it leaves out
 * what a model costs in money; only the usage-limit failure asks the user to upgrade.
 */
export const MCP_INSTRUCTIONS = 'model_generate turns an image of one object into a textured 3D model. Use it for the few organic or ornate things '
  + 'that matter most in the game, such as its creatures and statues, and make everything else with blender_build_models.\n\n'
  + 'For each model:\n'
  + '1. Make its image with image_generate or, without that tool, ask the user for one, in the game\'s art style and as model_generate\'s '
  + 'description says. Look at it, and make it again until it shows what the model should be: a model takes far more time and AI usage than an '
  + 'image.\n'
  + '2. Call model_generate with image, path, height, and wait: false, and go on with other work. At most two models can be in the making at once.\n'
  + '3. After about 10 minutes, call it with path and the task_id that the result named, which waits until the model is finished and saves it. If '
  + 'your tool calls are cut off early, pass wait: false there too, and call again until the model is saved.\n'
  + '4. Look at the model with asset_view, from the front and the back. If it is close, fix it in Blender rather than making it again.\n\n'
  + 'A failed model costs nothing. When the tool says that the service is not available, build the model in Blender and don\'t wait for it.'

/** The arguments that hold paths: the image, which the tool only reads, and the model to write. */
const PATHS: PathArguments = { names: new Set(['image', 'path']), read: new Set(['image']) }

/** How the parameters that name files read to connected agents: absolute paths, to which `prepare` completes others. */
const MCP_TEXTS: ParameterTexts = {
  image: 'Absolute path of the PNG or WebP image of the object, such as <game project>/art/golem.png.',
  path: 'Absolute path of the .glb file to write, such as <game project>/models/golem.glb.',
}

/**
 * The 3D model provider of WASD Engine's MCP server.
 * @param host - plugin operations and times the tool uses.
 * @returns the provider.
 */
export function modelMcpProvider(host: ModelToolHost): GameMcpProvider {
  const definition = modelToolDefinition(host, MCP_TEXTS)
  const tool: GameMcpTool = {
    name: definition.name,
    definition,
    readOnly: false,
    prepare: (args, call) => new Promise((resolve) => {
      resolve({ args: projectPaths(args, PATHS, call.projects, message => new ModelGenerationError(message, MODEL3D_ERROR.refused)) })
    }),
  }
  return {
    id: 'model',
    title: '3D model generation',
    description: 'Make 3D creatures and ornate props from images.',
    instructions: MCP_INSTRUCTIONS,
    spendsUsage: true,
    tools: () => [tool],
    status: () => Promise.resolve({ state: 'ready' }),
  }
}
