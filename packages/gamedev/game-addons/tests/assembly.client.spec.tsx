// @vitest-environment jsdom
/**
 * The shipped Web client composition: the game add-ons fill the Desktop introduction's pages on each part of a game
 * and, while the user builds games with another agent, the section under the Your games view's projects; unloading the
 * plugin removes both.
 */
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { Config as OnboardingConfig } from '@deepseek-ai/dsh-client-ui-settings-account'
import { afterEach, expect, vi } from 'vitest'
import { AreaShowcase } from '../src/client/AreaShowcase.tsx'
import { OnboardingAreas } from '../src/client/OnboardingAreas.tsx'

const it = createClientTest({ roster: webApp })

const SELF = '@deepseek-ai/dsh-game-addons'

/** The account plugin's settings schema as the Host serializes it. */
const ONBOARDING_SCHEMA: unknown = JSON.parse(JSON.stringify(OnboardingConfig.toJSON()))

afterEach(() => { vi.unstubAllGlobals() })

it('fills the introduction\'s pages on each part of a game and the Your games section, and removes them on unload', async ({ mock, start }) => {
  // The account plugin declares the introduction, and with it the pages' slot, in the Desktop app only; the projects
  // view, which declares the section's slot, shows while the introduction's workflow choice is With another agent.
  vi.stubGlobal('dshDesktop', {})
  mock.unary('settings/describe', {
    ok: true as const,
    value: { writable: true, hasDocument: true, namespaces: [{
      ns: 'ui-settings-account', schema: ONBOARDING_SCHEMA, applies: 'live' as const, secrets: [] as never[], revision: 1,
      value: { version: 1, step: 'done', completion: 'completed', usage: 'compact', developerTools: false, workflow: 'agent' },
    }] },
  })
  const c = await start()
  const occupants = (name: 'settings.account.onboarding.areas' | 'game-mcp.projects.areas'): unknown[] =>
    c.ctx.slots.spec(name) === undefined ? [] : c.ctx.slots.entries(name).map(entry => entry.component)
  await vi.waitFor(() => {
    expect(occupants('settings.account.onboarding.areas')).toEqual([OnboardingAreas])
    expect(occupants('game-mcp.projects.areas')).toEqual([AreaShowcase])
  })

  await c.unload(SELF)
  expect(occupants('settings.account.onboarding.areas')).toEqual([])
  expect(occupants('game-mcp.projects.areas')).toEqual([])
}, 60_000)
