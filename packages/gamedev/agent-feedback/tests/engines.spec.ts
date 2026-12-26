/**
 * The report of the game engines that agents can use on this computer: when it goes to the site and for which sign-in,
 * and, in a real Host composition with the choice of game engines, what the plugin sends to a fake WASD Engine site,
 * also one from before the report, and that it stops with the usage reports.
 */
import type { Context } from '@deepseek-ai/cordis'
import GameEngines, { type GameEngineId, type GameEngineState } from '@deepseek-ai/dsh-game-engines'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UsageOutcome } from '../src/api.ts'
import { EngineReport } from '../src/engines.ts'
import * as AgentFeedback from '../src/index.ts'
import { compose, TIMEOUT, TOKEN, type Composition } from './composition.ts'
import { USAGE_PATH } from './fixtures.ts'

let composition: Composition | undefined

afterEach(async () => {
  await composition?.cleanup()
  composition = undefined
})

/** A report for `now.signIn` on a computer with `now.engines`, whose sends answer or fail with what a spec queues. */
function recordingReport(outcomes: Array<UsageOutcome | Error> = []) {
  const now: { signIn: string | undefined; engines: readonly string[] | undefined } = { signIn: 'sign-in-a', engines: ['godot'] }
  const sent: Array<readonly [string, readonly string[]]> = []
  const usable = vi.fn((_signal: AbortSignal) => Promise.resolve(now.engines))
  const report = new EngineReport({
    signIn: () => Promise.resolve(now.signIn),
    usable,
    send: (signIn, engines) => {
      sent.push([signIn, engines])
      const outcome = outcomes.shift() ?? 'sent'
      return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome)
    },
  })
  return { report, now, sent, usable, flush: () => report.flush(new AbortController().signal) }
}

describe('EngineReport', () => {
  it('tells the engines once for each sign-in, and again when they changed', async () => {
    const { now, sent, flush } = recordingReport()
    await flush()
    await flush()
    expect(sent).toEqual([['sign-in-a', ['godot']]])
    now.engines = ['godot', 'unreal']
    await flush()
    await flush()
    now.engines = []
    await flush()
    now.signIn = 'sign-in-b'
    await flush()
    await flush()
    expect(sent.slice(1)).toEqual([['sign-in-a', ['godot', 'unreal']], ['sign-in-a', []], ['sign-in-b', []]])
  })

  it('tells them again after a report that the site may take later, and not after one it refused', async () => {
    const { sent, flush } = recordingReport(['kept', 'kept', 'dropped'])
    for (let time = 0; time < 5; time++) await flush()
    expect(sent).toHaveLength(3)
  })

  it('never rejects, and tells the engines the next time, when the look or the report fails', async () => {
    const { sent, usable, flush } = recordingReport([new Error('the report failed')])
    usable.mockRejectedValueOnce(new Error('the look failed'))
    await expect(flush()).resolves.toBeUndefined()
    expect(sent).toEqual([])
    await expect(flush()).resolves.toBeUndefined()
    expect(sent).toHaveLength(1)
    await flush()
    await flush()
    expect(sent).toHaveLength(2)
  })

  it('tells nothing while signed out, or while no service tells the engines', async () => {
    const { now, sent, usable, flush } = recordingReport()
    now.signIn = undefined
    await flush()
    expect(usable).not.toHaveBeenCalled()
    now.signIn = 'sign-in-a'
    now.engines = undefined
    await flush()
    expect(sent).toEqual([])
  })

  it('runs one look at a time, and tells nothing when its signal ends the look', async () => {
    const { report, sent, usable, flush } = recordingReport()
    usable.mockImplementationOnce(signal => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true })
    }))
    const stop = new AbortController()
    const first = report.flush(stop.signal)
    const second = flush()
    await vi.waitFor(() => { expect(usable).toHaveBeenCalledOnce() })
    stop.abort()
    await Promise.all([first, second])
    expect(usable).toHaveBeenCalledOnce()
    expect(sent).toEqual([])
    await flush()
    expect(sent).toEqual([['sign-in-a', ['godot']]])
  })
})

/** Register an engine in `state`, which a spec changes; its installation leaves the state as it is. */
function provide(ctx: Context, id: GameEngineId, state: GameEngineState): { state: GameEngineState } {
  const engine = { state }
  const view = () => Promise.resolve({ id, state: engine.state })
  ctx.gameEngines.provide({ id, view, install: view, watch: () => () => {} })
  return engine
}

/** Let more than one report time pass. */
const oneReportTime = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 1500) })

describe('the plugin\'s report of the game engines', () => {
  it('names the engines that agents can use and the operating system, once until they change, and only with usage reports on', async () => {
    const live = { on: false }
    const { ctx, site } = composition = await compose({
      liveConfig: { ...AgentFeedback.Config({ reportIntervalMs: 1000 }), usageReports: { get: () => live.on } },
    })
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(GameEngines, { engines: 'both' })
    provide(ctx, 'godot', 'ready')
    const unreal = provide(ctx, 'unreal', 'missing')
    await oneReportTime()
    expect(site.requests).toEqual([])
    live.on = true
    await vi.waitFor(() => { expect(site.to(USAGE_PATH)).toHaveLength(1) }, { timeout: 5000 })
    unreal.state = 'ready'
    await vi.waitFor(() => { expect(site.to(USAGE_PATH)).toHaveLength(2) }, { timeout: 5000 })
    await oneReportTime()
    expect(site.to(USAGE_PATH).map(({ token, body }) => [token, body])).toEqual([
      [TOKEN, { calls: [], engines: { platform: process.platform, installed: ['godot'] } }],
      [TOKEN, { calls: [], engines: { platform: process.platform, installed: ['godot', 'unreal'] } }],
    ])
  }, TIMEOUT)

  it('stays unsent when Settings turns usage reports off during the look, and goes once they are on again', async () => {
    const live = { on: true }
    const { ctx, site } = composition = await compose({
      liveConfig: { ...AgentFeedback.Config({ reportIntervalMs: 1000 }), usageReports: { get: () => live.on } },
    })
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(GameEngines, {})
    const godot = provide(ctx, 'godot', 'ready')
    let looks = 0
    Object.defineProperty(godot, 'state', { get: () => {
      looks += 1
      if (looks === 1) live.on = false
      return 'ready'
    } })
    await vi.waitFor(() => { expect(looks).toBe(1) }, { timeout: 5000 })
    await oneReportTime()
    expect(site.requests).toEqual([])
    live.on = true
    await vi.waitFor(() => { expect(site.to(USAGE_PATH)).toHaveLength(1) }, { timeout: 5000 })
  }, TIMEOUT)

  it('goes apart from the counts, which a site from before it takes while it refuses the engines, once', async () => {
    const { ctx, site } = composition = await compose({ config: { reportIntervalMs: 1000 } })
    site.failures.set(USAGE_PATH, {
      status: 400, message: 'calls must be a list of 1 to 500 calls.', when: request => (request.body.calls as unknown[]).length === 0,
    })
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(GameEngines, {})
    provide(ctx, 'godot', 'ready')
    ctx.emit('game-mcp/tool-result', {
      provider: 'godot', tool: 'godot_run', args: {}, client: { id: 'claude-code', title: 'Claude Code' }, isError: false, cancelled: false,
    })
    await vi.waitFor(() => { expect(site.to(USAGE_PATH)).toHaveLength(2) }, { timeout: 5000 })
    await oneReportTime()
    const bodies = site.to(USAGE_PATH).map(({ body }) => ['engines' in body, (body.calls as Array<{ tool: string }>).map(call => call.tool)])
    expect(bodies).toHaveLength(2)
    expect(bodies).toEqual(expect.arrayContaining([[true, []], [false, ['godot_run']]]))
  }, TIMEOUT)
})
