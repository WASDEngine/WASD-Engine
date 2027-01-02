/**
 * Model-visible text of WASD Engine's own tools: the export, preview, release, and multiplayer tool declarations that a
 * Session's agent and agents connected through WASD Engine's MCP server read, the `multiplayer` and `share` system prompt
 * sections, and the provider's description and instructions to connected agents.
 */
import { expect, it } from 'vitest'
import {
  MCP_SURFACE, MULTIPLAYER_MCP_INSTRUCTIONS, MULTIPLAYER_PROMPT, multiplayerMcpTools, multiplayerToolDefinitions, SESSION_PROJECT,
  type MultiplayerSurface, type MultiplayerToolHost,
} from '../src/multiplayer-tools.ts'
import { sharePrompt } from '../src/share-card.ts'
import { wasdMcpProvider, wasdToolDefinitions, type WasdToolAudience, type WasdToolHost } from '../src/tools.ts'

// The preview lengths of the default Config (index.ts), which the recording tool's description names.
const LENGTHS = { seconds: 4, maxSeconds: 10 }

// The Explore page of the default Config (index.ts), which the share section and the provider's description and guide link.
const EXPLORE = 'https://wasdengine.com/explore'

// Declaring the tools calls nothing on the host; only a tool call would.
const HOST: WasdToolHost = new Proxy({} as WasdToolHost, {
  get: () => () => Promise.reject(new Error('no tool runs in this spec')),
})
const MULTIPLAYER_HOST: MultiplayerToolHost = new Proxy({} as MultiplayerToolHost, {
  get: (_host, name) => name === 'testTimeoutMs' ? 1 : () => Promise.reject(new Error('no tool runs in this spec')),
})

// The Session's surface as index.ts builds it; declaring the tools asks nothing of it.
const SESSION_SURFACE: MultiplayerSurface = {
  channel: 'app',
  projectDescription: SESSION_PROJECT,
  approve: () => Promise.reject(new Error('no tool runs in this spec')),
  openLink: () => Promise.reject(new Error('no tool runs in this spec')),
}

const declarations = (audience: WasdToolAudience) => wasdToolDefinitions(HOST, LENGTHS, audience).map(definition => ({
  name: definition.name, description: definition.description, parameters: definition.parameters,
}))

it('pins the tool declarations a Session\'s agent reads', () => {
  expect(declarations('session')).toMatchSnapshot('session tool declarations')
})

it('pins the tool declarations and instructions connected agents read', () => {
  expect(declarations('connected')).toMatchSnapshot('connected tool declarations')
  const provider = wasdMcpProvider(wasdToolDefinitions(HOST, LENGTHS, 'connected'), { claim: () => Promise.resolve() }, EXPLORE)
  expect(provider.description).toMatchSnapshot('connected description')
  expect(provider.instructions).toMatchSnapshot('connected instructions')
})

it('tells connected agents alone, whose application may stop a long call, to call the exports again, and a release only once they know that it did not go out', () => {
  const told = (audience: WasdToolAudience, text: string): string[] => declarations(audience)
    .filter(({ description }) => description.includes(text)).map(({ name }) => name)
  const exports = 'If the application you run in stops this call at its time limit, call again: Unreal Engine keeps the shaders it compiled'
  // A release that its application stopped waiting for may go on, so calling it again could publish it twice.
  const release = 'make it with wasd_export_desktop and wasd_export_web first, which publish nothing and can be called again. '
    + 'If the application you run in stops this call at its time limit, the release may go on, still publish, and then write its version '
    + 'into the project\'s .wasdengine/game.json: call again only when that file has no new version.'
  expect(told('connected', exports)).toEqual(['wasd_export_web', 'wasd_export_desktop'])
  expect(told('connected', release)).toEqual(['wasd_release_game'])
  expect(told('session', 'time limit')).toEqual([])
})

it('has agents record the game without Godot\'s tools for running it, which they have only while the user builds with Godot', () => {
  const { instructions } = wasdMcpProvider(wasdToolDefinitions(HOST, LENGTHS, 'connected'), { claim: () => Promise.resolve() }, EXPLORE)
  const recording = declarations('session').find(tool => tool.name === 'wasd_record_preview')?.description
  for (const text of [instructions, recording]) expect(text).not.toMatch(/godot_(?:run|control)/u)
  expect(recording).toContain('Without a running game, the recording starts the game')
})

it('pins the share section a Session\'s agent reads', () => {
  expect(sharePrompt(EXPLORE)).toMatchSnapshot('share section')
})

it('pins the multiplayer tool declarations and the multiplayer section a Session\'s agent reads', () => {
  expect(multiplayerToolDefinitions(MULTIPLAYER_HOST, SESSION_SURFACE).map(definition => ({
    name: definition.name, description: definition.description, parameters: definition.parameters,
  }))).toMatchSnapshot('session multiplayer tool declarations')
  expect(MULTIPLAYER_PROMPT).toMatchSnapshot('multiplayer section')
})

it('pins the multiplayer tool declarations and instructions connected agents read', () => {
  const tools = multiplayerMcpTools(multiplayerToolDefinitions(MULTIPLAYER_HOST, MCP_SURFACE))
  // As the MCP server lists them.
  expect(tools.map(tool => ({
    name: tool.name,
    description: tool.description ?? tool.definition.description,
    inputSchema: tool.inputSchema ?? tool.definition.parameters,
  }))).toMatchSnapshot('connected multiplayer tool declarations')
  const connected = wasdToolDefinitions(HOST, LENGTHS, 'connected')
  const provider = wasdMcpProvider(connected, { claim: () => Promise.resolve() }, EXPLORE, tools, MULTIPLAYER_MCP_INSTRUCTIONS)
  expect(provider.description).toMatchSnapshot('connected description with multiplayer')
  expect(provider.instructions).toMatchSnapshot('connected instructions with multiplayer')
})
