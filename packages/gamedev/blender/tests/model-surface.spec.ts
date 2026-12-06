/**
 * Model-visible text of the Blender MCP server: its name, which qualifies every tool name, instructions, and tool
 * declarations, and the description that agents connected through WASD Engine's MCP server read.
 */
import { expect, it } from 'vitest'
import { z } from 'zod'
import { TOOL_CALL_RESERVE_MS } from '@deepseek-ai/dsh-app-mcp'
import { BLENDER_GAME_MCP_DESCRIPTION, BLENDER_INSTRUCTIONS, BLENDER_SERVER_NAME } from '../src/instructions.ts'
import { blenderTools } from '../src/tools.ts'

// The budgets and preview size of the default Config, as the server passes them: a worker request may use the tool-call
// budget less the reserve.
const tools = blenderTools({
  call: async () => null, takeNotes: () => [], stopWorker: async () => false, dataRoot: '/data/blender', requestTimeoutMs: 600_000, maxTimeoutMs: 900_000 - TOOL_CALL_RESERVE_MS,
}, { run: () => Promise.reject(new Error('no script runs in this spec')) }, { executePreviewEdge: 512, executePreviewMaxEdge: 768 })

it('names the server wasd_blender, so the model calls mcp__wasd_blender__<tool>', () => {
  expect(BLENDER_SERVER_NAME).toBe('wasd_blender')
})

it('tells connected agents to make the game\'s 3D models that they do not download in Blender rather than from primitives built in code', () => {
  expect(BLENDER_GAME_MCP_DESCRIPTION).toBe('Model, texture, rig, and animate 3D assets in a headless Blender and export .glb files: '
    + 'real shapes, bevels, and baked textures that code-built primitives cannot match. Make every model the player sees here unless '
    + 'downloaded, and the mesh parts the game builds at runtime; in Godot a .glb still takes your shaders, animation, and per-instance variation.')
})

it('keeps the instructions within 6100 characters and names only tools the server provides', () => {
  expect(BLENDER_INSTRUCTIONS.length).toBeLessThanOrEqual(6100)
  const names = new Set(tools.map(tool => tool.name))
  const mentioned = ['scene_info', 'object_info', 'execute_python', 'render_preview', 'render', 'python_api', 'new_scene', 'open_blend', 'save_blend', 'export_gltf', 'run_script', 'checkpoint', 'undo', 'close_session']
  for (const name of mentioned) {
    expect(BLENDER_INSTRUCTIONS).toContain(name)
    expect(names.has(name)).toBe(true)
  }
  expect(BLENDER_INSTRUCTIONS).toMatchSnapshot('instructions')
})

it('pins the tool declarations', () => {
  const declarations = tools.map(tool => ({
    name: tool.name, title: tool.title, description: tool.description, input: z.toJSONSchema(z.object(tool.input)),
  }))
  expect(declarations).toMatchSnapshot('tool declarations')
})
