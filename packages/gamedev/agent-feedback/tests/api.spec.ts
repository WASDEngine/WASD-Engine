/**
 * The client of the site's report routes: an answer counts by its status, also when the connection breaks, or the request
 * is cancelled, before the answer's body ends.
 */
import { describe, expect, it } from 'vitest'
import { ReportsApi, signInOf, type SiteAccess, type UsageOutcome } from '../src/api.ts'
import { WASD_ENGINE_AGENT } from '../src/tools.ts'
import type { ToolUsageCount } from '../src/types.ts'

const ACCESS: SiteAccess = { origin: 'https://site.example', token: 'wasd-token-for-tests' }

const COUNT: ToolUsageCount = {
  key: { agent: WASD_ENGINE_AGENT, custom: false, server: 'godot', serverTitle: 'Godot', tool: 'godot_run' }, calls: 1, errors: 0, failures: {}, messages: [],
}

/** A client whose requests all get this status from a connection that breaks right after the answer's headers. */
function clientOfBrokenAnswers(status: number): ReportsApi {
  return new ReportsApi({
    access: () => Promise.resolve(ACCESS),
    fetch: () => Promise.resolve(new Response(new ReadableStream({ start: (controller) => { controller.error(new TypeError('terminated')) } }), { status })),
    timeoutMs: 1000,
    appVersion: '',
    platform: 'darwin',
  })
}

describe('an answer whose connection breaks after its status', () => {
  it.each<readonly [number, UsageOutcome]>([[200, 'sent'], [503, 'kept'], [400, 'dropped']])('counts a report answered with %i as %s', async (status, outcome) => {
    const api = clientOfBrokenAnswers(status)
    const signal = new AbortController().signal
    await expect(api.sendUsage(signInOf(ACCESS), [COUNT], signal)).resolves.toBe(outcome)
    await expect(api.sendEngines(signInOf(ACCESS), ['godot'], signal)).resolves.toBe(outcome)
  })

  it('counts feedback that the site took as sent', async () => {
    const feedback = { kind: 'bug', message: 'Broken.', about: '', agent: WASD_ENGINE_AGENT, model: '' } as const
    await expect(clientOfBrokenAnswers(201).sendFeedback(feedback, new AbortController().signal)).resolves.toMatchObject({ kind: 'bug', message: 'Broken.' })
  })
})
