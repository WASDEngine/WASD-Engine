/**
 * Model-visible text of the library: the tool declarations and the prompt section that a Session's agent reads, and the
 * description and guide that agents connected through WASD Engine's MCP server read.
 */
import { expect, it } from 'vitest'
import { libraryMcpProvider } from '../src/mcp.ts'
import { SESSION_PROMPT } from '../src/prompt.ts'
import { libraryToolDefinitions, type LibraryToolHost } from '../src/tools.ts'

// Declaring the tools calls nothing on the host; only a tool call would.
const HOST: LibraryToolHost = new Proxy({ requestTimeoutMs: 1, downloadTimeoutMs: 1 } as LibraryToolHost, {
  get: (target, name): unknown => Reflect.get(target, name) ?? (() => Promise.reject(new Error('no tool runs in this spec'))),
})

it('pins the tool declarations and the prompt section that a Session\'s agent reads', () => {
  expect(libraryToolDefinitions(HOST, { preview: () => Promise.resolve(undefined) }).map(definition => ({
    name: definition.name, description: definition.description, parameters: definition.parameters,
  }))).toMatchSnapshot('tool declarations')
  expect(SESSION_PROMPT).toMatchSnapshot('prompt section')
})

it('pins the description and the guide that connected agents read', () => {
  const { description, instructions } = libraryMcpProvider(HOST)
  expect(description).toMatchSnapshot('connected description')
  expect(instructions).toMatchSnapshot('connected guide')
})
