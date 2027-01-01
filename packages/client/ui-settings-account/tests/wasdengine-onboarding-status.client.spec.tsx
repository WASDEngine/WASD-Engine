// @vitest-environment jsdom
/**
 * WASD Engine's line on work that goes on during the Desktop introduction (fork-owned drift spec; `wasdengine/FORK.md`
 * lists the fork changes): the occupant of `settings.account.onboarding.status` shows on the row under every page,
 * outside the part of the introduction that changes with the steps, so it stays mounted from one step to the next, and
 * at the last step under the sign-in dialog's button. Both places give it their class, the dialog alone asks it to last,
 * and without an occupant neither shows anything.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { createDocumentPortal } from '@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountView } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import type { DesktopOnboardingState } from '../src/client/onboarding-contract.ts'
import { en } from '../src/client/locales.ts'
import { SignInDialog } from '../src/client/SignInDialog.tsx'
import { withWasdengineMessages } from '../src/client/wasdengine-copy.ts'
import { WasdengineDesktopOnboardingEntry } from '../src/client/wasdengine-onboarding-agents.tsx'
import type { OnboardingAreasOwner } from '../src/client/wasdengine-onboarding-areas.ts'
import type { OnboardingEnginesOwner } from '../src/client/wasdengine-onboarding-engines.ts'
import { STATUS_SLOT, type OnboardingStatusOwner } from '../src/client/wasdengine-onboarding-status.ts'
import fork from '../src/client/wasdengine-onboarding.module.css'
import dialogCss from '../src/client/wasdengine-sign-in.module.css'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const copy = withWasdengineMessages({ en }).en
const t = makeTranslate(copy)
type Step = DesktopOnboardingState['progress']['step']

function accountAs(status: AccountView['status']): AccountSnapshot {
  return { view: { status, attempt: null, links: { usageUrl: '', topUpUrl: '' } }, details: {}, avatar: undefined, failed: false }
}

/** The introduction of a signed-out user from a saved step, with stand-ins for the steps and the line of other plugins. */
function mount(step: Step, occupied = true) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const account = accountAs('signed-out')
  const renderSlot = (key: string, owner: object): ReactNode => {
    switch (key) {
      case STATUS_SLOT: {
        const { className, lasting } = owner as OnboardingStatusOwner
        return occupied ? <p className={className} data-line data-lasting={lasting}>Downloading</p> : null
      }
      case 'settings.account.onboarding.areas': return <button type="button" onClick={(owner as OnboardingAreasOwner).next}>Pages seen</button>
      case 'settings.account.onboarding.engines': return <button type="button" onClick={(owner as OnboardingEnginesOwner).next}>Engines chosen</button>
      default: return null
    }
  }
  function App() {
    const [state, setState] = useState<DesktopOnboardingState>({
      status: 'ready', visible: true, error: null, creditFunded: false,
      progress: { version: 1, step, purpose: null, process: null, workflow: null, assetLibrary: null, completion: null, usage: 'compact', developerTools: false },
    })
    return <WasdengineDesktopOnboardingEntry
      {...({ ...responsiveHooks({ portal: createDocumentPortal(document) }), ...themeHooks() } as GlobalStandardProps)}
      useOnboarding={select => select(state)} useAccount={select => select(account)} setVisible={vi.fn()}
      update={async (change) => {
        setState(current => ({ ...current, progress: { ...current.progress, ...change } }))
        return true
      }}
      complete={async () => true} retry={async () => true}
      agentsStep={() => false} agentLogos={() => false} areasStep={() => true} enginesStep={() => true}
      start={vi.fn(async () => {})} cancel={vi.fn(async () => {})} showLogin={vi.fn()} useLibraryOffer={select => select({ status: 'none' })} useLibraryPictures={select => select(undefined)}
      renderSlot={renderSlot as never} t={t} />
  }
  render(<App />)
}

const lines = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-line]')]
const shownStep = (): string | null | undefined => document.querySelector('[data-desktop-onboarding]')?.getAttribute('data-desktop-onboarding')
const click = async (role: 'button' | 'radio', name: string | RegExp): Promise<void> => {
  await act(async () => { fireEvent.click(screen.getByRole(role, { name })) })
}

describe('the introduction\'s line on work that goes on meanwhile', () => {
  it('stays on the row under the pages while the steps change', async () => {
    mount('welcome')
    const [line] = lines()
    const seen: unknown[] = []
    const look = (): void => {
      expect(lines()).toEqual([line])
      expect(line!.closest('[data-desktop-onboarding]')).toBeNull()
      seen.push(shownStep())
    }
    expect(line!.className).toBe(fork.status)
    expect(line!.dataset.lasting).toBe('false')
    look()
    await click('button', copy.onboardingStart)
    look()
    await click('button', 'Pages seen')
    look()
    await click('button', 'Engines chosen')
    look()
    expect(seen).toEqual(['welcome', 'areas', 'engines', 'purpose'])
  })

  it('is in the sign-in dialog at the last step, under its button', () => {
    mount('signin')
    const dialog = screen.getByRole('dialog')
    const [line, ...others] = lines()
    expect(others).toEqual([])
    expect(line!.className).toBe(dialogCss.status)
    expect(line!.dataset.lasting).toBe('true')
    expect(dialog.contains(line!)).toBe(true)
    const button = screen.getByRole('button', { name: copy.signIn })
    expect(button.compareDocumentPosition(line!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it.each<Step>(['welcome', 'signin'])('shows nothing at the %s step without an occupant', (step) => {
    mount(step, false)
    expect(document.querySelector(`.${fork.status}, .${dialogCss.status}`)).toBeNull()
  })

  it('is in no sign-in dialog outside the introduction', () => {
    render(<SignInDialog account={accountAs('signed-out')} colorScheme="light" start={vi.fn(async () => {})} cancel={vi.fn(async () => {})}
      close={vi.fn()} t={key => copy[key]} />)
    expect(screen.getByRole('dialog').querySelector(`.${dialogCss.status}`)).toBeNull()
  })
})
