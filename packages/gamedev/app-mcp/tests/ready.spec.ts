/**
 * Calls that wait until the server can run them: a Session's call of one of the server's tools starts, and is reported
 * to the plugin, only once the wait ended, and fails with the wait's error, through the real tool pipeline.
 */
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished } from 'vitest'
import { AppMcpConfig } from '../src/index.ts'
import { registerAppMcpPlugin } from '../src/plugin.ts'

/** A plugin whose server's calls wait, and the calls that ran. */
async function mount(ready: (signal: AbortSignal) => Promise<void>) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  ctx.provide('mcpManager', { register: () => () => {} } as never)
  const events: string[] = []
  for (const name of ['mcp__wasd_fake__build', 'mcp__other__build']) {
    ctx.effect(() => ctx.tools.register({
      name,
      description: `The ${name} tool.`,
      parameters: { type: 'object', properties: {}, additionalProperties: true },
      output: { schema: {}, render: () => [{ type: 'text', text: name }] },
      execute: async () => { events.push(`ran ${name}`); return { content: [] } },
    }))
  }
  const config = Object.assign(AppMcpConfig({}), { dataRoot: '/data/fake', startupTimeoutMs: 30_000 })
  const fiber = ctx.plugin({
    name: 'fake',
    inject: ['mcpManager'],
    apply(child: Context) {
      registerAppMcpPlugin(child, config, {
        app: 'Fake', serverName: 'wasd_fake', module: 'file:///opt/fake/lib/index.js', paths: [], options: [], ready,
        makers: { tools: ['build'], called: ({ tool }) => { events.push(`reported ${tool}`) } },
      })
    },
  })
  await fiber
  const run = (name: string, signal = new AbortController().signal) => executeToolFixture(ctx, {
    callId: ToolCallId(name), name, arguments: {}, signal,
  })
  return { events, fiber, run }
}

it('holds the calls of the server\'s tools until the wait ends, and no others', async () => {
  const ready = Promise.withResolvers<undefined>()
  const { events, fiber, run } = await mount(() => ready.promise)
  const held = run('mcp__wasd_fake__build')
  expect((await run('mcp__other__build')).isError).toBe(false)
  expect(events).toEqual(['ran mcp__other__build'])
  ready.resolve(undefined)
  expect((await held).isError).toBe(false)
  expect(events).toEqual(['ran mcp__other__build', 'reported build', 'ran mcp__wasd_fake__build'])
  await fiber.dispose()
  expect((await run('mcp__wasd_fake__build')).isError).toBe(false)
  expect(events.slice(3)).toEqual(['ran mcp__wasd_fake__build'])
})

it('fails a call with the error of the wait, which the call\'s cancellation ends', async () => {
  const { events, run } = await mount(signal => new Promise((_resolve, reject) => {
    if (!signal.aborted) reject(new Error('The fake application could not be downloaded.'))
  }))
  const failed = await run('mcp__wasd_fake__build')
  expect(failed).toMatchObject({ isError: true, content: [{ type: 'text', text: 'Error: The fake application could not be downloaded.' }] })
  expect(events).toEqual([])

  const cancelled = new AbortController()
  const waiting = await mount(signal => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { reject(signal.reason as Error) })
  }))
  const call = waiting.run('mcp__wasd_fake__build', cancelled.signal)
  cancelled.abort(new Error('The user stopped the turn.'))
  expect((await call).isError).toBe(true)
  expect(waiting.events).toEqual([])
})
