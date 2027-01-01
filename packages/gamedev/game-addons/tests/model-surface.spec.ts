/**
 * Model-visible declarations of `game_addons`: the tool that a Session's agent reads, and the same tool as agents
 * connected through WASD Engine's MCP server read it, with projects named by absolute path and the request to read the
 * catalog's index before a game is planned.
 */
import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import { GameAddonCatalog } from '../src/catalog.ts'
import { characterTool, sessionCharacters } from '../src/character.ts'
import { humanTool } from '../src/human.ts'
import { GameAddonManager } from '../src/manager.ts'
import { gameAddonMcpProvider } from '../src/mcp.ts'
import { gameAddonToolDefinition, SESSION_WORDING, type GameAddonToolHost } from '../src/tools.ts'
import { fakeDownloads } from './fixtures.ts'

/** A host whose tool is only declared: nothing is searched, read, installed, or resolved. */
const HOST: GameAddonToolHost = {
  manager: new GameAddonManager({
    catalog: new GameAddonCatalog('/unused/catalog', [], new Map()),
    downloads: { cacheDir: '/unused/archives', host: fakeDownloads({}) },
    blenderStore: '/unused/store',
    assetsDir: '/unused/assets',
    importProject: () => Promise.resolve(undefined),
    now: () => new Date('2026-11-23T12:00:00Z'),
    changed: () => {},
    allowed: () => true,
  }),
  guides: new Map(),
  resultChars: 8192,
  batchChars: 40_000,
  project: () => Promise.reject(new Error('No project.')),
  installProject: () => Promise.reject(new Error('No project.')),
}

it('pins the declaration that a Session\'s agent reads', () => {
  const definition = gameAddonToolDefinition(HOST, SESSION_WORDING)
  expect({ name: definition.name, description: definition.description, parameters: definition.parameters }).toMatchSnapshot('session declaration')
})

it('pins the declaration that connected agents read', () => {
  const [tool] = gameAddonMcpProvider(HOST, new Context()).tools()
  expect({ name: tool?.name, description: tool?.description, parameters: tool?.definition.parameters }).toMatchSnapshot('connected declaration')
})

it('offers the same human creator to both callers, requiring an absolute project only over MCP', () => {
  const context = new Context()
  const session = humanTool(context, HOST, false)
  const human = gameAddonMcpProvider(HOST, context).tools().find(tool => tool.name === 'game_create_human')!
  expect(human.readOnly).toBe(false)
  expect(human.definition.description).toEqual(session.description)
  expect(session.parameters.required).toEqual(['name'])
  expect(human.definition.parameters.required).toEqual(['name', 'project'])
  expect({ name: session.name, description: session.description, parameters: session.parameters }).toMatchSnapshot('human creator')
})

it('offers the same character creator to both callers, which name files and projects by absolute paths only over MCP', () => {
  const context = new Context()
  context.provide('gameImages', {})
  const session = characterTool(context, HOST, sessionCharacters(context))
  const connected = gameAddonMcpProvider(HOST, context).tools().find(tool => tool.name === 'game_create_character')!
  expect(connected.definition.description).toEqual(session.description)
  expect(session.parameters.required).toEqual(['name', 'description'])
  expect(connected.definition.parameters.required).toEqual(['name', 'description', 'project'])
  expect({ name: session.name, description: session.description, parameters: session.parameters }).toMatchSnapshot('character creator')
  const { picture, project } = connected.definition.parameters.properties as Record<string, object>
  expect({ picture, project }).toMatchSnapshot('connected character creator')
})
