/**
 * The notification whose button opens WASD Engine's plans page (fork-owned drift spec; `wasdengine/FORK.md` lists the
 * fork changes): the account service sends it, in the list and as one notification's content, to an app that names
 * `plan-payment`, and it is read like one that opens Account settings. A button that opens anything else still makes the
 * app leave the notification out.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { readNotificationContent, readNotifications } from '../src/notifications.ts'
import { requestNotificationContent, requestNotifications } from '../src/protocol.ts'
import type { AccountNotificationId } from '../src/types.ts'

vi.mock('../src/protocol.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/protocol.ts')>(),
  requestNotifications: vi.fn(), requestNotificationContent: vi.fn(),
}))

afterEach(() => { vi.restoreAllMocks(); vi.mocked(requestNotifications).mockReset(); vi.mocked(requestNotificationContent).mockReset() })

/** @param page - what the card's button opens. @returns the card about an open payment, as the service sends it. */
const card = (page: string): object => ({
  id: page, created_at: '2027-01-01T09:02:00Z', display_until: '2027-01-15T00:00:00Z',
  title: "Your Max plan payment didn't go through", body: 'Pay with another card by January 14 to keep Max.',
  actions: [{ label: 'Go to payment', style: 'primary', target: { type: 'app_route', name: page } }],
})
const request = ['https://platform.example', 'token'] as const

it('reads a card whose button opens the plans page, beside one that opens Account settings, and leaves out any other', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(requestNotifications).mockResolvedValue({
    next_poll_after: 3600, notifications: [card('plans'), card('account'), card('upgrade')],
  })
  const { notifications } = await readNotifications(...request, new AbortController().signal, {})
  expect(notifications.map(({ id, actions }) => [id, actions[0]?.target])).toEqual([
    ['plans', { type: 'app_route', name: 'plans' }], ['account', { type: 'app_route', name: 'account' }],
  ])
  expect(log).toHaveBeenCalledOnce()
})

it('reads the content of such a card again', async () => {
  vi.mocked(requestNotificationContent).mockResolvedValue(card('plans'))
  const content = await readNotificationContent(...request, 'plans' as AccountNotificationId, new AbortController().signal, {})
  expect(content.actions).toEqual([{ label: 'Go to payment', style: 'primary', target: { type: 'app_route', name: 'plans' } }])
})
