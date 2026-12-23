/**
 * WASDEngine fork spec for the connected agents' tool calls, such as Claude Code's, in the Host's answers before a quit
 * and before an update installation: a call that runs counts as a running task, and the other work of the game tools is
 * neither counted nor waited for. `wasdengine/FORK.md` (repository root) runs this spec after every upstream merge.
 */
import { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installDesktopQuitInspection } from '../../desktop-host/src/quit-inspection.ts'
import { installDesktopUpdateTaskControl } from '../../desktop-host/src/update-tasks.ts'

let ctx: Context
let updateTasks: ReturnType<typeof installDesktopUpdateTaskControl>
let inspectQuit: ReturnType<typeof installDesktopQuitInspection>
/** Whether a connected agent's call runs, as the game tools' server reports it. */
let calling: boolean
const agents: { id: string; status: 'idle' | 'running'; inbox: { nextTurn: object[]; nextStep: object[] } }[] = []
/** Every game tool's work, whose read takes longer than the shell waits, as the library's can on Windows. */
const activity = vi.fn(() => new Promise<never>(() => {}))

beforeEach(() => {
  agents.length = 0
  calling = false
  activity.mockClear()
  ctx = new Context()
  // Narrow service doubles exercise the inspectors against a real Cordis event lifecycle.
  ctx.provide('agents', { list: () => agents } as never)
  ctx.provide('jobs', { list: () => [] } as never)
  updateTasks = installDesktopUpdateTaskControl(ctx)
  inspectQuit = installDesktopQuitInspection(ctx)
})

afterEach(async () => { await ctx.fiber.dispose() })

function provideGameMcp(): void {
  ctx.provide('gameMcp', { callsRunning: () => calling, activity } as never)
}

/** What the Host answers now to a quit, to an update installation, and to the installation's lock, which it releases. */
async function answers(): Promise<{ quit: boolean; inspect: boolean; lock: boolean }> {
  const { activeTasks: quit } = await inspectQuit()
  const inspect = await updateTasks('inspect')
  const lock = await updateTasks('lock')
  await updateTasks('unlock')
  return { quit, inspect, lock }
}

const ACTIVE = { quit: true, inspect: true, lock: true }
const IDLE = { quit: false, inspect: false, lock: false }

describe('connected agents before a quit and an update installation', () => {
  it('counts a tool call while it runs, without asking the other game tools', async () => {
    provideGameMcp()
    expect(await answers()).toEqual(IDLE)
    calling = true
    expect(await answers()).toEqual(ACTIVE)
    calling = false
    expect(await answers()).toEqual(IDLE)
    expect(activity).not.toHaveBeenCalled()
  })

  it('counts a tool call that starts while the lock waits for admitted requests', async () => {
    provideGameMcp()
    const finish = Promise.withResolvers<undefined>()
    const request = ctx.waterfall('connection/request', {} as IncomingMessage, {} as ServerResponse, () => finish.promise)
    expect(await updateTasks('inspect')).toBe(false)
    const locking = updateTasks('lock')
    calling = true
    finish.resolve(undefined)
    expect(await locking).toBe(true)
    await request
  })

  it.each([
    { server: 'an idle server', provide: provideGameMcp },
    { server: 'no server, as while its plugin is switched off', provide: () => {} },
  ])('answers by the Sessions\' own tasks with $server', async ({ provide }) => {
    provide()
    expect(await answers()).toEqual(IDLE)
    agents.push({ id: 'busy', status: 'running', inbox: { nextTurn: [], nextStep: [] } })
    expect(await answers()).toEqual(ACTIVE)
  })
})
