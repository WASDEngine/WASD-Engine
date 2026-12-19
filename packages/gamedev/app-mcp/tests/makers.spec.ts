/**
 * The makers of Sessions' calls: the calls of the tools a plugin asks for are reported before they run, with the
 * display name of the model the Session's agent runs on, through the real tool pipeline.
 */
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished } from 'vitest'
import { reportSessionCalls, type AppToolCall } from '../src/makers.ts'

function tool(name: string, ran: string[]): ToolDefinition {
  return {
    name,
    description: `The ${name} tool.`,
    parameters: { type: 'object', properties: {}, additionalProperties: true },
    output: { schema: {}, render: () => [{ type: 'text', text: name }] },
    execute: async () => { ran.push(name); return { content: [] } },
  }
}

async function mount(describeModel: (provider: string, model: string) => Promise<{ name: string }>) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.provide('llm', { resolveModelInfo: describeModel } as never)
  const ran: string[] = []
  for (const name of ['mcp__wasd_fake__build', 'mcp__wasd_fake__look', 'mcp__other__build']) ctx.effect(() => ctx.tools.register(tool(name, ran)))
  const calls: (AppToolCall & { readonly ranBefore: number })[] = []
  reportSessionCalls(ctx, 'wasd_fake', { tools: ['build'], called: (call) => { calls.push({ ...call, ranBefore: ran.length }) } })
  const run = async (name: string, withAgent = false): Promise<void> => {
    // The pipeline and the plugin read only the id, the scope, and the model of the Agent.
    const agent = { id: 'owner', ctx, model: { current: () => ({ provider: 'test', model: 'test-model' }) } } as never
    const result = await executeToolFixture(ctx, {
      callId: ToolCallId(name), name, arguments: { size: 1 }, signal: new AbortController().signal, ...withAgent ? { agent } : {},
    })
    expect(result.isError).toBe(false)
  }
  return { ctx, calls, ran, run }
}

it('reports only the calls of the tools asked for, before they run, and runs every call', async () => {
  const { calls, ran, run } = await mount(() => Promise.reject(new Error('no agent asks')))
  for (const name of ['mcp__wasd_fake__look', 'mcp__wasd_fake__build', 'mcp__other__build']) await run(name)
  expect(ran).toEqual(['mcp__wasd_fake__look', 'mcp__wasd_fake__build', 'mcp__other__build'])
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({ tool: 'build', args: { size: 1 }, ranBefore: 1 })
  // A call without an agent runs on no model the Host knows.
  expect(await calls[0]!.maker).toEqual({ model: '', agent: 'WASD Engine' })
})

it('names the model a Session\'s agent runs on as its provider does, or by its id when the provider cannot', async () => {
  const described = await mount((_provider, model) => Promise.resolve({ name: `Display ${model}` }))
  await described.run('mcp__wasd_fake__build', true)
  expect(await described.calls[0]!.maker).toEqual({ model: 'Display test-model', agent: 'WASD Engine' })
  const unknown = await mount(() => Promise.reject(new Error('unknown model')))
  await unknown.run('mcp__wasd_fake__build', true)
  expect(await unknown.calls[0]!.maker).toEqual({ model: 'test-model', agent: 'WASD Engine' })
})
