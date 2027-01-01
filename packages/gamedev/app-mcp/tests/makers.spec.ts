/**
 * The makers of Sessions' calls: the calls of the tools a plugin asks for are reported before they run, with the
 * display name of the model the Session's agent runs on, the Session, absolute paths, and whether the tool ran, through
 * the real tool pipeline.
 */
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished } from 'vitest'
import { reportSessionCalls, type AppToolCall } from '../src/makers.ts'
import type { JsonObject } from '../src/types.ts'

function tool(name: string, ran: string[]): ToolDefinition {
  return {
    name,
    description: `The ${name} tool.`,
    parameters: { type: 'object', properties: {}, additionalProperties: true },
    output: { schema: {}, render: () => [{ type: 'text', text: name }] },
    execute: async () => { ran.push(name); return { content: [] } },
  }
}

async function mount(describeModel: (provider: string, model: string) => Promise<{ name: string }>, alsoReported?: readonly string[]) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.provide('llm', { resolveModelInfo: describeModel } as never)
  const ran: string[] = []
  for (const name of ['mcp__wasd_fake__build', 'mcp__wasd_fake__look', 'mcp__other__build']) ctx.effect(() => ctx.tools.register(tool(name, ran)))
  const calls: (AppToolCall & { readonly ranBefore: number })[] = []
  reportSessionCalls(ctx, 'wasd_fake', {
    tools: ['build'], ...alsoReported === undefined ? {} : { alsoReported }, called: (call) => { calls.push({ ...call, ranBefore: ran.length }) },
  }, ['script'])
  const run = async (name: string, withAgent = false, args: JsonObject = { size: 1 }): Promise<void> => {
    // The pipeline and the plugin read only the id, the scope, and the model of the Agent.
    const agent = { id: 'owner', ctx, model: { current: () => ({ provider: 'test', model: 'test-model' }) } } as never
    const result = await executeToolFixture(ctx, {
      callId: ToolCallId(name), name, arguments: args, signal: new AbortController().signal, ...withAgent ? { agent } : {},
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

it('reports the calls of the tools that are also reported as those of the others', async () => {
  const { calls, run } = await mount((_provider, model) => Promise.resolve({ name: `Display ${model}` }), ['look'])
  for (const name of ['mcp__wasd_fake__look', 'mcp__wasd_fake__build', 'mcp__other__build']) await run(name, true)
  expect(calls.map(call => call.tool)).toEqual(['look', 'build'])
  expect(await calls[0]!.maker).toEqual({ model: 'Display test-model', agent: 'WASD Engine' })
})

it('names the model a Session\'s agent runs on as its provider does, or by its id when the provider cannot', async () => {
  const described = await mount((_provider, model) => Promise.resolve({ name: `Display ${model}` }))
  await described.run('mcp__wasd_fake__build', true)
  expect(await described.calls[0]!.maker).toEqual({ model: 'Display test-model', agent: 'WASD Engine' })
  const unknown = await mount(() => Promise.reject(new Error('unknown model')))
  await unknown.run('mcp__wasd_fake__build', true)
  expect(await unknown.calls[0]!.maker).toEqual({ model: 'test-model', agent: 'WASD Engine' })
})

it('reports the Session of each call, and once the call has ended whether its tool ran', async () => {
  const { ctx, calls, ran, run } = await mount(() => Promise.reject(new Error('no model')))
  await run('mcp__wasd_fake__build', true)
  await run('mcp__wasd_fake__build')
  expect(calls.map(call => call.session)).toEqual(['owner', undefined])
  expect(await Promise.all(calls.map(async call => await call.ran))).toEqual([true, true])
  // A call cancelled after it was reported, before its tool ran, ended without running it.
  const cancel = new AbortController()
  ctx.on('tools/execute', async (_exec, next) => { cancel.abort(); return await next() })
  const cancelled = await executeToolFixture(ctx, {
    callId: ToolCallId('cancelled'), name: 'mcp__wasd_fake__build', arguments: { size: 2 }, signal: cancel.signal,
  })
  expect(cancelled.error?.info?.code).toBe('ABORTED_BEFORE_DISPATCH')
  expect(ran).toEqual(['mcp__wasd_fake__build', 'mcp__wasd_fake__build'])
  expect(calls).toHaveLength(3)
  expect(await calls[2]!.ran).toBe(false)
})

it('reports a call\'s relative paths from the Session\'s working directory, as the server completes them', async () => {
  const { ctx, calls, run } = await mount(() => Promise.reject(new Error('no model')))
  const args = { models: [{ script: 'tools/crate.py' }, { script: resolve('/shared/barrel.py') }], size: 1 }
  await run('mcp__wasd_fake__build', true, args)
  ctx.provide('workingDirectory', { get: () => resolve('/games/zombies') } as never)
  await run('mcp__wasd_fake__build', true, args)
  await run('mcp__wasd_fake__build', false, args)
  const completed = { models: [{ script: join(resolve('/games/zombies'), 'tools', 'crate.py') }, { script: resolve('/shared/barrel.py') }], size: 1 }
  // Without the service or an agent, no folder is known, and the server refuses the call.
  expect(calls.map(call => call.args)).toEqual([args, completed, args])
})
