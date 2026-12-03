// @vitest-environment jsdom
/**
 * WASD Engine's workflow step and setup of another agent in the Desktop introduction (fork-owned drift spec;
 * `wasdengine/FORK.md` lists the fork changes): while another plugin occupies `settings.account.onboarding.agents`,
 * the welcome leads to the workflow step, whose With another agent leads to that plugin's step and WASD Engine on its
 * own to the purpose and detail level, which then finish a signed-in user's introduction. The setup step gets the
 * introduction's heading, classes, and a finish action, Back returns to the workflow step, and it offers no Skip.
 * Without an occupant the introduction asks nothing about another agent and finishes as upstream's does; a saved setup
 * step whose occupant is gone finishes it, and a saved workflow step without its renderer moves on to the purpose.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { DesktopOnboarding } from '../src/client/DesktopOnboarding.tsx'
import type { DesktopOnboardingProps, DesktopOnboardingState } from '../src/client/onboarding-contract.ts'
import type { OnboardingAgentsOwner } from '../src/client/wasdengine-onboarding-agents.tsx'
import { OnboardingWorkflowStep } from '../src/client/wasdengine-onboarding-workflow.tsx'
import { en } from '../src/client/locales.ts'
import { withWasdengineMessages } from '../src/client/wasdengine-copy.ts'
import fork from '../src/client/wasdengine-onboarding.module.css'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const copy = withWasdengineMessages({ en }).en

function mount(step: DesktopOnboardingState['progress']['step'], withAgents: boolean,
  choices: Partial<Pick<DesktopOnboardingState['progress'], 'purpose' | 'workflow'>> = {}) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const complete = vi.fn(async (_reason: 'completed' | 'skipped') => true)
  const update = vi.fn(async (_change: Parameters<DesktopOnboardingProps['update']>[0]) => true)
  const owners: OnboardingAgentsOwner[] = []
  const renderAgents = (owner: OnboardingAgentsOwner) => {
    owners.push(owner)
    return <div className={owner.classNames.content} data-agents-step>
      <div className={owner.classNames.copy}><h1 id={owner.headingId} ref={owner.heading} tabIndex={-1}>Set up with another agent</h1></div>
      <div className={owner.classNames.primaryAction}>
        <button type="button" className={owner.classNames.action} onClick={owner.next}>Continue</button>
      </div>
    </div>
  }
  function App() {
    const [state, setState] = useState<DesktopOnboardingState>({
      status: 'ready', visible: true, error: null, creditFunded: false,
      progress: {
        version: 1, step, purpose: choices.purpose ?? null, process: null, workflow: choices.workflow ?? null,
        completion: null, usage: 'compact', developerTools: false,
      },
    })
    return <DesktopOnboarding locale="en" colorScheme="light" reducedMotion={false} state={state} t={key => copy[key]} complete={complete} retry={async () => true}
      renderAgents={withAgents ? renderAgents : undefined}
      renderWorkflow={withAgents ? owner => <OnboardingWorkflowStep {...owner} t={key => copy[key]} /> : undefined}
      update={async (change) => {
        const saved = await update(change)
        setState(current => ({ ...current, progress: saved ? { ...current.progress, ...change } : current.progress }))
        return saved
      }}
      account={{ view: { status: 'credential-stored', attempt: null, links: { usageUrl: '', topUpUrl: '' } }, avatar: undefined, failed: false, details: {} }} />
  }
  render(<App />)
  return { complete, update, owners }
}

it('asks after the welcome how the user builds games, with Skip and Back', async () => {
  const operations = mount('welcome', true)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.onboardingStart })) })
  expect(operations.update).toHaveBeenLastCalledWith({ step: 'workflow' })
  const heading = screen.getByRole('heading', { level: 1, name: copy.onboardingWorkflow })
  expect(document.activeElement).toBe(heading)
  const radios = screen.getAllByRole('radio')
  expect(radios.map(radio => radio.textContent)).toEqual([
    `${copy.onboardingWorkflowStandalone}${copy.onboardingWorkflowStandaloneDescription}`,
    `${copy.onboardingWorkflowAgent}${copy.onboardingWorkflowAgentDescription}`,
  ])
  expect(radios.map(radio => radio.getAttribute('aria-checked'))).toEqual(['false', 'false'])
  expect(screen.queryByRole('button', { name: en.onboardingContinue })).toBeNull()
  expect(screen.getByRole('button', { name: en.onboardingSkip })).not.toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.onboardingBack })) })
  expect(operations.update).toHaveBeenLastCalledWith({ step: 'welcome' })
})

it('leads With another agent to the setup step, which finishes the introduction', async () => {
  const operations = mount('workflow', true)
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: new RegExp(copy.onboardingWorkflowAgent) })) })
  expect(operations.update).toHaveBeenLastCalledWith({ workflow: 'agent' })
  expect(screen.getByRole('radio', { name: new RegExp(copy.onboardingWorkflowAgent) }).getAttribute('aria-checked')).toBe('true')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.onboardingContinue })) })
  expect(operations.update).toHaveBeenLastCalledWith({ step: 'agents' })
  expect(operations.complete).not.toHaveBeenCalled()
  expect(document.querySelector('[data-desktop-onboarding="agents"] [data-agents-step]')).not.toBeNull()
  const heading = screen.getByRole('heading', { level: 1 })
  expect(document.activeElement).toBe(heading)
  expect(document.querySelector('[data-desktop-onboarding="agents"]')?.getAttribute('aria-labelledby')).toBe(heading.id)
  const owner = operations.owners.at(-1)!
  expect(owner.busy).toBe(false)
  expect(owner.classNames.content.split(' ')).toContain(fork.agents)
  expect(screen.queryByRole('button', { name: en.onboardingSkip })).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue' })) })
  expect(operations.complete).toHaveBeenCalledExactlyOnceWith('completed')
})

it('leads WASD Engine on its own to the purpose, whose Back returns to the workflow step', async () => {
  const operations = mount('workflow', true)
  await act(async () => { fireEvent.click(screen.getByRole('radio', { name: new RegExp(copy.onboardingWorkflowStandalone) })) })
  expect(operations.update).toHaveBeenLastCalledWith({ workflow: 'standalone' })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.onboardingContinue })) })
  expect(operations.update).toHaveBeenLastCalledWith({ step: 'purpose' })
  expect(screen.getByRole('checkbox', { name: copy.onboardingOffice })).not.toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.onboardingBack })) })
  expect(operations.update).toHaveBeenLastCalledWith({ step: 'workflow' })
})

it('moves the choice with the arrow keys', async () => {
  const operations = mount('workflow', true, { workflow: 'standalone' })
  const standalone = screen.getByRole('radio', { name: new RegExp(copy.onboardingWorkflowStandalone) })
  expect(standalone.tabIndex).toBe(0)
  await act(async () => { fireEvent.keyDown(standalone, { key: 'ArrowRight' }) })
  expect(operations.update).toHaveBeenLastCalledWith({ workflow: 'agent' })
  const agent = screen.getByRole('radio', { name: new RegExp(copy.onboardingWorkflowAgent) })
  expect(document.activeElement).toBe(agent)
  expect(agent.tabIndex).toBe(0)
})

it('finishes after the detail level and after the purpose that skips it, without the setup step', async () => {
  const fromProcess = mount('process', true, { workflow: 'standalone' })
  await act(async () => { fireEvent.click(screen.getAllByRole('radio')[0]!) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.onboardingEnter })) })
  expect(fromProcess.complete).toHaveBeenCalledExactlyOnceWith('completed')
  expect(fromProcess.update).not.toHaveBeenCalledWith({ step: 'agents' })
  cleanup()
  const fromPurpose = mount('purpose', true, { workflow: 'standalone' })
  await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: copy.onboardingOffice })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.onboardingContinue })) })
  expect(fromPurpose.complete).toHaveBeenCalledExactlyOnceWith('completed')
  expect(fromPurpose.update).not.toHaveBeenCalledWith({ step: 'agents' })
})

it('returns from the setup step to the workflow step', async () => {
  const operations = mount('agents', true, { workflow: 'agent' })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.onboardingBack })) })
  expect(operations.update).toHaveBeenLastCalledWith({ step: 'workflow' })
})

it('asks nothing about another agent and finishes after the detail level, as upstream does, without an occupant', async () => {
  const operations = mount('welcome', false)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.onboardingStart })) })
  expect(operations.update).toHaveBeenLastCalledWith({ step: 'purpose' })
  await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: copy.onboardingDevelopment })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.onboardingBack })) })
  expect(operations.update).toHaveBeenLastCalledWith({ step: 'welcome' })
  cleanup()
  const process = mount('process', false)
  await act(async () => { fireEvent.click(screen.getAllByRole('radio')[0]!) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.onboardingEnter })) })
  expect(process.complete).toHaveBeenCalledExactlyOnceWith('completed')
  expect(process.update).not.toHaveBeenCalledWith({ step: 'agents' })
})

it('finishes a saved setup step whose occupant is gone, and moves a saved workflow step on to the purpose', async () => {
  const agents = mount('agents', false, { workflow: 'agent' })
  expect(agents.complete).toHaveBeenCalledExactlyOnceWith('completed')
  cleanup()
  const workflow = mount('workflow', false)
  await act(async () => {})
  expect(workflow.update).toHaveBeenCalledExactlyOnceWith({ step: 'purpose' })
  expect(workflow.complete).not.toHaveBeenCalled()
})
