// @vitest-environment jsdom
/**
 * The shipped Web client composition: the setup for another agent fills the Desktop introduction's setup step and the
 * logos of its With another agent card and adds the Other agents section to Settings, the plugin opens no Remote call
 * at boot, a reveal event opens the Session it names, and the projects view shadows the conversation exactly while the
 * introduction's workflow choice is With another agent, with Playtest, Export / Share, and Create devlog among each
 * project's actions, the games as buttons in place of the sidebar's Workspace browser, and the Connect another agent row
 * above Join Discord at the sidebar foot.
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { Config as OnboardingConfig } from '@deepseek-ai/dsh-client-ui-settings-account'
import type { OnboardingWorkflow } from '@deepseek-ai/dsh-client-ui-settings-account/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, expect, vi } from 'vitest'
import { AgentProjectList } from '../src/client/AgentProjectList.tsx'
import { AgentProjects } from '../src/client/AgentProjects.tsx'
import { AgentLogoRow, AgentSetupIcon, AgentSetupSection, AgentSetupStep } from '../src/client/AgentSetup.tsx'
import { AgentSetupLink } from '../src/client/AgentSetupLink.tsx'

const it = createClientTest({ roster: webApp })

afterEach(() => { vi.unstubAllGlobals() })

it('adds the Other agents section to Settings, after General', async ({ start }) => {
  const c = await start()
  const entries = c.ctx.slots.entries('settings.section').filter(entry => entry.component === AgentSetupSection)
  expect(entries.map(entry => [entry.options.id, entry.options.order])).toEqual([['other-agents', 5]])
  const label = entries[0]?.options.label
  expect(typeof label === 'function' ? label() : label).toBe('Other agents')
  const icons = c.ctx.slots.entries('settings.section.icon').filter(entry => entry.component === AgentSetupIcon)
  expect(icons.map(entry => entry.options.id)).toEqual(['other-agents'])
}, 60_000)

it('fills the Desktop introduction\'s setup step and the logos of its With another agent card', async ({ start }) => {
  // The account plugin declares the introduction, and with it the slots, in the Desktop app only.
  vi.stubGlobal('dshDesktop', {})
  const c = await start()
  expect(c.ctx.slots.entries('settings.account.onboarding.agents').map(entry => entry.component)).toEqual([AgentSetupStep])
  expect(c.ctx.slots.entries('settings.account.onboarding.agent-logos').map(entry => entry.component)).toEqual([AgentLogoRow])
}, 60_000)

it('opens the Session that a reveal event names', async ({ start }) => {
  const c = await start()
  const workspace = c.ctx.get('uiWorkspace')
  expect(workspace).toBeDefined()
  const openSession = vi.spyOn(workspace!, 'openSession').mockImplementation(() => {})
  c.mock.streams.push('$events', { type: 'emit', event: 'game-mcp/reveal', args: [brandString<SessionId>('session-of-claude')] })
  await vi.waitFor(() => { expect(openSession).toHaveBeenCalledWith('session-of-claude') })
}, 60_000)

/** The account plugin's settings schema as the Host serializes it. */
const ONBOARDING_SCHEMA: unknown = JSON.parse(JSON.stringify(OnboardingConfig.toJSON()))

/**
 * The Host's settings with the introduction's progress, finished with the given workflow choice.
 * @param workflow - the choice.
 * @returns the `settings/describe` answer.
 */
function onboardingServed(workflow: OnboardingWorkflow) {
  return {
    ok: true as const,
    value: { writable: true, hasDocument: true, namespaces: [{
      ns: 'ui-settings-account', schema: ONBOARDING_SCHEMA, applies: 'live' as const, secrets: [] as never[], revision: 1,
      value: { version: 1, step: 'done', completion: 'completed', usage: 'compact', developerTools: false, workflow },
    }] },
  }
}

it('shows the projects view in place of the conversation while the user builds games with another agent', async ({ mock, start }) => {
  mock.unary('settings/describe', onboardingServed('agent'))
  const c = await start()
  const projects = () => c.ctx.slots.entries('main')
    .filter(entry => entry.component === AgentProjects)
    .map(entry => [entry.options.key, entry.options.priority])
  await vi.waitFor(() => { expect(projects()).toEqual([['conversation', -1]]) })
  const sidebarList = () => c.ctx.slots.entriesOfSlot('sidebar.workspaces')[0]?.component === AgentProjectList
  expect(sidebarList()).toBe(true)
  expect(c.ctx.slots.entries('sidebar.workspaces')).toHaveLength(2)
  const footer = () => c.ctx.slots.entriesOfSlot('sidebar.footer.action').map(entry => entry.options.id)
  expect(footer().slice(0, 2)).toEqual(['game-mcp-setup', 'wasdengine-discord'])
  expect(c.ctx.slots.entries('sidebar.footer.action').find(entry => entry.options.id === 'game-mcp-setup')?.component).toBe(AgentSetupLink)
  // The conversation stays registered under it, and the view's tile slots are declared for other plugins.
  const conversation = c.ctx.slots.entries('main').filter(entry => entry.options.key === 'conversation')
  expect(conversation.map(entry => entry.component === AgentProjects)).toEqual([true, false])
  expect(c.ctx.slots.entriesOfSlot('main').find(entry => entry.options.key === 'conversation')?.component).toBe(AgentProjects)
  expect(c.ctx.slots.spec('game-mcp.projects.actions')).toBeDefined()
  const occupant = (name: 'game-mcp.projects.cover' | 'game-mcp.projects.play'): string[] => c.ctx.slots.spec(name) === undefined
    ? []
    : c.ctx.slots.entries(name).map((entry) => {
      const component: unknown = entry.component
      return typeof component === 'function' ? component.name : ''
    })
  const actions = () => c.ctx.slots.spec('game-mcp.projects.actions') === undefined
    ? []
    : c.ctx.slots.entries('game-mcp.projects.actions')
      .map(entry => ({ id: entry.options.id, order: entry.options.order ?? 0 }))
      .sort((a, b) => a.order - b.order)
  await vi.waitFor(() => {
    expect(actions()).toEqual([{ id: 'wasd-export-share', order: 10 }, { id: 'devlog-create', order: 20 }])
    expect(occupant('game-mcp.projects.cover')).toEqual(['ProjectCover'])
    expect(occupant('game-mcp.projects.play')).toEqual(['PlaytestAction'])
  })

  mock.unary('settings/describe', onboardingServed('standalone'))
  mock.streams.push('$events', { type: 'emit', event: 'settings/document-updated', args: ['ui-settings-account', 2] })
  await vi.waitFor(() => { expect(projects()).toEqual([]) })
  expect(footer()).not.toContain('game-mcp-setup')
  expect(sidebarList()).toBe(false)
  expect(c.ctx.slots.spec('game-mcp.projects.actions')).toBeUndefined()
  expect(actions()).toEqual([])
  expect(occupant('game-mcp.projects.cover')).toEqual([])
  expect(occupant('game-mcp.projects.play')).toEqual([])
  expect(c.ctx.slots.entriesOfSlot('main').find(entry => entry.options.key === 'conversation')?.component).not.toBe(AgentProjects)
}, 60_000)

it('keeps the conversation for a user who builds games with WASD Engine on its own', async ({ mock, start }) => {
  mock.unary('settings/describe', onboardingServed('standalone'))
  const c = await start()
  await c.ctx.configForms.describe().ensure()
  expect(c.ctx.slots.entries('main').filter(entry => entry.component === AgentProjects)).toEqual([])
}, 60_000)
