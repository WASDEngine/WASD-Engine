// @vitest-environment jsdom
/**
 * The card whose button opens WASD Engine's plans page (fork-owned drift spec; `wasdengine/FORK.md` lists the fork
 * changes): the button hands the page that its action names to the account section, which opens it, reports the press,
 * and leaves the card where it is, since nothing is paid by that.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { AccountNotifications, type AccountNotificationsProps } from '../src/client/AccountNotifications.tsx'
import { notification } from './notification-fixture.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each(['plans', 'account'] as const)('opens the page that the button names, %s, and keeps the card', (name) => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const notices = [notification('payment', { actions: [{ label: 'Go', style: 'primary', target: { type: 'app_route', name } }] })]
  const openAccount = vi.fn()
  const dismiss = vi.fn()
  const ctaClicked = vi.fn()
  const props: AccountNotificationsProps = {
    ...({} as GlobalStandardProps), active: true, openAccount, ctaClicked, dismiss, shown: vi.fn(),
    useNotices: select => select(notices), t: () => 'Close',
  }
  render(<AccountNotifications {...props} />)
  fireEvent.click(screen.getByRole('button', { name: 'Go' }))
  expect(openAccount.mock.calls).toEqual([[name]])
  expect(ctaClicked).toHaveBeenCalledExactlyOnceWith('payment')
  expect(dismiss).not.toHaveBeenCalled()
  expect(screen.getByRole('status')).toBeTruthy()
})
