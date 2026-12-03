// @vitest-environment jsdom
/**
 * The shipped Web client composition: WASD Engine Plugins registers the Export / Share button among the Session header actions
 * and among the New Session options, which a blank Session shows while its header has no actions, the Play and Build
 * switch in the sidebar's mode seat with the Play page as its main panel, the first build tip among the model seat's
 * callouts, and the Chat Definition that leaves the new game guidance out of the conversation; unloading the plugin
 * removes all of them. A Desktop window opens on the Play page when it starts, and a Web window on the Conversation.
 */
import { LayoutController } from '@deepseek-ai/dsh-client-ui-layout/client'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { afterEach, expect, vi } from 'vitest'
import type { DesktopWasdLinksBridge } from '../src/types.ts'
import { PLAY_PANEL } from '../src/client/play.ts'
import { PlayBuildToggle } from '../src/client/PlayBuildToggle.tsx'
import { PlayPage } from '../src/client/PlayPage.tsx'
import { FirstBuildTip } from '../src/client/FirstBuildTip.tsx'
import { ExportShareButton } from '../src/client/ExportShareButton.tsx'
import { newGameGuidanceDefinition } from '../src/client/new-game-guidance.ts'

const it = createClientTest({ roster: webApp })

const SELF = '@deepseek-ai/dsh-wasd-plugins'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('registers the Export / Share button, the Play page and its switch, the first build tip, and the new game guidance Definition, and removes them on unload', async ({ mock, start }) => {
  // The tier proxies a Remote namespace that a roster module injects or the mock answers; the first build tip
  // waits for Agent Teams' namespace, which no roster module injects.
  mock.unary('agentTeams/setEnabled', undefined)
  const c = await start()
  const placements = () => (['conversation.session.header.actions', 'conversation.hero.options'] as const).map(slot => c.ctx.slots.entries(slot)
    .filter(entry => entry.component === ExportShareButton)
    .map((entry) => {
      const face: unknown = typeof entry.inject === 'function' ? entry.inject() : undefined
      return [slot, entry.options.id, entry.options.order, typeof face === 'object' && face !== null && 'placement' in face ? face.placement : undefined]
    }))
  expect(placements()).toEqual([
    [['conversation.session.header.actions', 'wasd-export-share', -9, 'header']],
    [['conversation.hero.options', 'wasd-export-share', -9, 'newSession']],
  ])
  const play = () => [
    ...c.ctx.slots.entries('sidebar.mode').filter(entry => entry.component === PlayBuildToggle).map(() => 'switch'),
    ...c.ctx.slots.entries('main').filter(entry => entry.component === PlayPage).map(entry => entry.options.key),
  ]
  expect(play()).toEqual(['switch', PLAY_PANEL])
  expect(c.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
  const tips = () => c.ctx.slots.entries('conversation.input.model.callout')
    .filter(entry => entry.component === FirstBuildTip)
    .map(entry => entry.options.id)
  expect(tips()).toEqual(['wasd-first-build'])
  const guidance = () => c.ctx.uiConversation.events.entries()
    .filter(definition => definition.kind === newGameGuidanceDefinition.kind)
    .map(definition => definition.target)
  expect(guidance()).toEqual(['chat'])

  await c.unload(SELF)
  expect(placements()).toEqual([[], []])
  expect(play()).toEqual([])
  expect(tips()).toEqual([])
  expect(guidance()).toEqual([])
}, 60_000)

it('opens a Desktop window on the Play page once, behind the navigation under way, and leaves later choices alone', async ({ mock, start }) => {
  mock.unary('agentTeams/setEnabled', undefined)
  const links: DesktopWasdLinksBridge = { take: () => Promise.resolve([]), subscribe: () => () => {} }
  vi.stubGlobal('dshDesktop', { wasdLinks: links })
  const select = vi.spyOn(LayoutController.prototype, 'selectPanel')
  const c = await start()
  expect(c.ctx.layout.panelInfo.getSnapshot().activePanelId).toBe(PLAY_PANEL)
  expect(select.mock.calls).toContainEqual([PLAY_PANEL, { supersede: false }])
  // The user goes to Build; the page registers again in the layout that returns after a reload, and stays behind.
  c.ctx.layout.selectPanel(null)
  await c.reload('@deepseek-ai/dsh-client-ui-layout')
  expect(c.ctx.slots.entries('main').filter(entry => entry.component === PlayPage).map(entry => entry.options.key)).toEqual([PLAY_PANEL])
  expect(c.ctx.layout.panelInfo.getSnapshot().activePanelId).toBeNull()
}, 60_000)
