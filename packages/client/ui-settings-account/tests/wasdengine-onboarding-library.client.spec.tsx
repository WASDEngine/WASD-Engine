// @vitest-environment jsdom
/**
 * The Asset Library's page of the Desktop introduction (fork-owned drift spec; `wasdengine/FORK.md` lists the fork
 * changes): it follows the last choice of every path and leads to the sign-in, or ends a signed-in user's introduction,
 * with the toggle on until the user turns it off and no Skip. The page shows only while the service asks for
 * contributions, and a saved page without an offer moves on without a choice. The introduction keeps a choice that
 * Continue confirmed until the account that signs in has it: a yes never undoes a choice that the account made before,
 * a no always counts, a failed request is made again after the next balance read, and a choice that no account waits for
 * any more is dropped.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useCallback, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { makeTranslate, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createDocumentPortal } from '@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AccountAssetLibrary, AccountAssetLibraryOffer, AccountAssetLibraryPicture, AccountView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ChatSettingsSchema } from '../../ui-chat/src/chat-settings.ts'
import { DeveloperToolsSettingsSchema } from '../../ui-settings/src/developer-tools-settings.ts'
import { Config } from '../src/config.ts'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { DesktopOnboarding } from '../src/client/DesktopOnboarding.tsx'
import type { DesktopOnboardingState, OnboardingChange } from '../src/client/onboarding-contract.ts'
import { en } from '../src/client/locales.ts'
import { brandAccountDictionaries, withWasdengineMessages } from '../src/client/wasdengine-copy.ts'
import { WasdengineDesktopOnboardingEntry } from '../src/client/wasdengine-onboarding-agents.tsx'
import {
  createLibraryOffer, followIntroductionChoice, OnboardingLibraryStep, type OnboardingLibraryOffer,
} from '../src/client/wasdengine-onboarding-library.tsx'
import { OnboardingWorkflowStep } from '../src/client/wasdengine-onboarding-workflow.tsx'
import type { SetAssetLibrary } from '../src/client/wasdengine-asset-library.tsx'
import fork from '../src/client/wasdengine-onboarding.module.css'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

const copy = withWasdengineMessages({ en }).en
const t = makeTranslate(copy)
const OFFER = 'Contribute to Asset Library and get 20% off your WASD Engine usage.'
type Progress = DesktopOnboardingState['progress']

const links = { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' }
const stored: AccountView = { status: 'credential-stored', attempt: null, links }
const signedOut: AccountView = { status: 'signed-out', attempt: null, links }

/**
 * @param view - the sign-in; absent before the account stream's first frame.
 * @param library - what the balance read reports; absent before one, null for nothing.
 */
function account(view?: AccountView, library?: AccountAssetLibrary | null): AccountSnapshot {
  const reported = library === undefined || library === null ? {} : { assetLibrary: library }
  return {
    view, avatar: undefined, failed: false,
    details: library === undefined ? {} : { balance: { status: 'ready', value: [], bonusWallets: [], ...reported } },
  }
}

/** @param step - the saved step. @param choices - what the user has chosen. @returns the introduction's progress. */
function progressAt(step: Progress['step'], choices: Partial<Progress> = {}): Progress {
  return {
    version: 1, step, purpose: null, process: null, workflow: null, assetLibrary: null, completion: null, usage: 'compact',
    developerTools: false, ...choices,
  }
}

/** @param progress - the saved progress. @param visible - whether the introduction shows. @returns the introduction's state. */
function introductionAt(progress: Progress, visible = progress.step !== 'done'): DesktopOnboardingState {
  return { status: 'ready', visible, error: null, creditFunded: false, progress }
}

/** The introduction with the Asset Library's page, which `offer` withholds, and a stand-in for the setup of another agent. */
function mount(step: Progress['step'], options: {
  signedIn?: boolean
  agents?: boolean
  offer?: boolean
  saves?: boolean
  progress?: Partial<Progress>
  forwardInNavigation?: boolean
} = {}) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const { signedIn = false, agents = true, offer = true, saves = true, forwardInNavigation = true } = options
  const complete = vi.fn(async (_reason: 'completed' | 'skipped') => true)
  const update = vi.fn(async (_change: OnboardingChange) => saves)
  const retry = async (): Promise<boolean> => true
  function App() {
    const [state, setState] = useState(introductionAt(progressAt(step, options.progress)))
    const save = useCallback(async (change: OnboardingChange): Promise<boolean> => {
      const saved = await update(change)
      setState(current => ({ ...current, progress: saved ? { ...current.progress, ...change } : current.progress }))
      return saved
    }, [])
    return <DesktopOnboarding locale="en" colorScheme="light" reducedMotion={false} state={state} t={t} complete={complete}
      retry={retry} account={account(signedIn ? stored : signedOut)} forwardInNavigation={forwardInNavigation}
      renderAgents={agents ? owner => <div>
        <h1 id={owner.headingId} ref={owner.heading} tabIndex={-1}>Set up with another agent</h1>
        {owner.next !== undefined && <button type="button" onClick={owner.next}>Done setting up</button>}
      </div> : undefined}
      renderWorkflow={owner => <OnboardingWorkflowStep {...owner} t={t} />}
      renderLibrary={offer ? owner => <OnboardingLibraryStep {...owner} offer={{ discountPercent: 20 }} pictures={[]} t={t} /> : undefined}
      renderSignIn={() => <div data-sign-in-step />} update={save} />
  }
  render(<App />)
  return { complete, update }
}

const click = (name: string): Promise<void> => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const shownStep = (): string | null | undefined => document.querySelector('[data-desktop-onboarding]')?.getAttribute('data-desktop-onboarding')
const standalone = { workflow: 'standalone', purpose: 'development', process: 'standard' } as const

describe('the introduction\'s way to the Asset Library and back', () => {
  it.each([
    ['process', standalone, 'process'],
    ['purpose', { workflow: 'standalone', purpose: 'office' }, 'purpose'],
    ['agents', { workflow: 'agent' }, 'agents'],
  ] as const)('leads from the last choice to the library, and back to it: %s', async (step, progress, back) => {
    const operations = mount(step, { progress })
    await click(copy.onboardingContinue)
    expect(operations.update).toHaveBeenLastCalledWith({ step: 'library' })
    const heading = screen.getByRole('heading', { level: 1, name: copy.assetLibraryTitle })
    expect(document.activeElement).toBe(heading)
    expect(document.querySelector('[data-desktop-onboarding="library"]')?.getAttribute('aria-labelledby')).toBe(heading.id)
    expect(screen.queryByRole('button', { name: copy.onboardingSkip })).toBeNull()
    await click(copy.onboardingBack)
    expect(operations.update).toHaveBeenLastCalledWith({ step: back })
    expect(operations.complete).not.toHaveBeenCalled()
  })

  it('goes back to the workflow\'s path without the setup of another agent once its plugin is gone', async () => {
    const operations = mount('library', { agents: false, progress: { workflow: 'agent' } })
    await click(copy.onboardingBack)
    expect(operations.update).toHaveBeenLastCalledWith({ step: 'purpose' })
  })

  it.each([[true, null], [true, true], [false, false]] as const)('leads a signed-out user on to the sign-in with the choice %s', async (choice, saved) => {
    const operations = mount('library', { progress: { ...standalone, assetLibrary: saved } })
    const toggle = screen.getByRole('switch', { name: OFFER })
    expect(toggle.getAttribute('aria-checked')).toBe(String(choice))
    await click(copy.onboardingContinue)
    expect(operations.update).toHaveBeenCalledExactlyOnceWith({ step: 'signin', assetLibrary: choice })
    expect(shownStep()).toBe('signin')
    expect(operations.complete).not.toHaveBeenCalled()
  })

  it('saves each press of the toggle, and ends a signed-in user\'s introduction once the choice is saved', async () => {
    const operations = mount('library', { signedIn: true, progress: standalone })
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: OFFER })) })
    expect(operations.update).toHaveBeenLastCalledWith({ assetLibrary: false })
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
    await click(copy.onboardingContinue)
    expect(operations.update).toHaveBeenLastCalledWith({ assetLibrary: false })
    expect(operations.complete).toHaveBeenCalledExactlyOnceWith('completed')
  })

  it('stays on the page when the choice was not saved', async () => {
    const operations = mount('library', { signedIn: true, saves: false, progress: standalone })
    await click(copy.onboardingContinue)
    expect(operations.update).toHaveBeenCalledExactlyOnceWith({ assetLibrary: true })
    expect(operations.complete).not.toHaveBeenCalled()
    expect(shownStep()).toBe('library')
  })

  it('shows its action beside Back with forwardInNavigation, and under the page without', () => {
    mount('library', { progress: standalone })
    const row = (): Element | undefined => document.getElementsByClassName(fork.forward as string)[0]
    expect(row()?.querySelector('button')).toBe(screen.getByRole('button', { name: copy.onboardingContinue }))
    cleanup()
    mount('library', { progress: standalone, forwardInNavigation: false })
    expect(row()).toBeUndefined()
    expect(screen.getByRole('button', { name: copy.onboardingContinue })).toBeTruthy()
    expect(screen.queryByRole('button', { name: copy.onboardingSkip })).toBeNull()
  })

  it('goes on without the page while the service asks for nothing, and leaves a saved one without its choice', async () => {
    const process = mount('process', { offer: false, progress: standalone })
    await click(copy.onboardingEnter)
    expect(process.update).toHaveBeenLastCalledWith({ step: 'signin' })
    cleanup()
    const out = mount('library', { offer: false, progress: { ...standalone, assetLibrary: true } })
    await waitFor(() => { expect(out.update).toHaveBeenCalledExactlyOnceWith({ step: 'signin', assetLibrary: null }) })
    cleanup()
    const signedIn = mount('library', { offer: false, signedIn: true, progress: { ...standalone, assetLibrary: true } })
    await waitFor(() => { expect(signedIn.complete).toHaveBeenCalledExactlyOnceWith('completed') })
    expect(signedIn.update).toHaveBeenCalledExactlyOnceWith({ assetLibrary: null })
  })
})

describe('the page', () => {
  const owner = { heading: { current: null }, contribute: true, forward: undefined }

  it('waits while the introduction saves', () => {
    const actions = { onChange: vi.fn(), onContinue: vi.fn() }
    const element = (busy: boolean) =>
      <OnboardingLibraryStep {...owner} {...actions} busy={busy} offer={{ discountPercent: 20 }} pictures={[]} t={t} />
    const view = render(element(true))
    const press = (): void => {
      fireEvent.click(screen.getByRole('switch'))
      fireEvent.click(screen.getByRole('button', { name: copy.onboardingContinue }))
    }
    expect(screen.getByRole('button').getAttribute('aria-disabled')).toBe('true')
    press()
    expect([actions.onChange.mock.calls, actions.onContinue.mock.calls]).toEqual([[], []])
    view.rerender(element(false))
    press()
    expect([actions.onChange.mock.calls, actions.onContinue.mock.calls]).toEqual([[[false]], [[]]])
  })

  it('has neither the toggle nor Continue until the offer was read', () => {
    render(<OnboardingLibraryStep {...owner} busy={false} onChange={vi.fn()} onContinue={vi.fn()} offer={undefined}
      pictures={undefined} t={t} />)
    expect(screen.getByRole('status').textContent).toBe(copy.onboardingLoading)
    expect(screen.getByRole('heading', { level: 1, name: copy.assetLibraryTitle })).toBeTruthy()
    expect([screen.queryByRole('switch'), screen.queryByRole('button')]).toEqual([null, null])
  })
})

it('hands the introduction the page while the service asks, and until it said so only to one that stopped there', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  let offer: OnboardingLibraryOffer = { status: 'reading' }
  let pictures: readonly AccountAssetLibraryPicture[] | undefined
  let state = introductionAt(progressAt('process', standalone))
  const update = vi.fn(async () => true)
  const element = () => <WasdengineDesktopOnboardingEntry
    {...({ ...responsiveHooks({ portal: createDocumentPortal(document) }), ...themeHooks() } as GlobalStandardProps)}
    useOnboarding={select => select(state)} useAccount={select => select(account(signedOut))} useLibraryOffer={select => select(offer)}
    useLibraryPictures={select => select(pictures)}
    setVisible={vi.fn()} update={update} complete={async () => true} retry={async () => true}
    agentsStep={() => false} agentLogos={() => false} areasStep={() => false} enginesStep={() => false}
    start={vi.fn(async () => {})} cancel={vi.fn(async () => {})} showLogin={vi.fn()} renderSlot={(() => null) as never} t={t} />
  const view = render(element())
  const show = (next: OnboardingLibraryOffer, step: Progress['step'], given?: readonly AccountAssetLibraryPicture[]): void => {
    offer = next
    pictures = given
    state = introductionAt(progressAt(step, standalone))
    view.rerender(element())
  }
  expect(screen.getByRole('button', { name: copy.onboardingEnter })).toBeTruthy()
  show({ status: 'offered', discountPercent: 20 }, 'process')
  expect(screen.getByRole('button', { name: copy.onboardingContinue })).toBeTruthy()
  show({ status: 'offered', discountPercent: 20 }, 'library')
  expect(screen.getByRole('switch', { name: OFFER })).toBeTruthy()
  // The page takes the library's pictures as they arrive.
  expect(document.querySelector('[aria-hidden] img')).toBeNull()
  const picture = { still: 'data:image/webp;base64,QUJD', loop: 'data:image/avif;base64,REVG' }
  show({ status: 'offered', discountPercent: 20 }, 'library', [picture])
  expect(document.querySelector('[aria-hidden] img')?.getAttribute('src')).toBe(picture.still)
  expect(document.querySelector('[aria-hidden] source')?.getAttribute('srcset')).toBe(picture.loop)
  show({ status: 'reading' }, 'library')
  expect(screen.getByRole('status').textContent).toBe(copy.onboardingLoading)
  expect(update).not.toHaveBeenCalled()
  show({ status: 'none' }, 'library')
  expect(update).toHaveBeenCalledExactlyOnceWith({ step: 'signin', assetLibrary: null })
})

/** Follow the offer of an introduction, whose read the test answers. */
function offerOf(initial: AccountSnapshot, introduction: DesktopOnboardingState) {
  const accounts = createSnapshotStore(initial)
  const introductions = createSnapshotStore(introduction)
  const answer = Promise.withResolvers<AccountAssetLibraryOffer | null>()
  const read = vi.fn(() => answer.promise)
  const loadPictures = vi.fn()
  const { offer, follow } = createLibraryOffer(accounts, introductions, read, loadPictures)
  return { offer: () => offer.getSnapshot(), read, answer, loadPictures, unfollow: follow(), accounts, introductions }
}

describe('what the introduction offers', () => {
  const welcome = introductionAt(progressAt('welcome'))

  it('asks the service once for a signed-out user, as soon as the introduction shows', async () => {
    const f = offerOf(account(signedOut), { ...welcome, visible: false, status: 'loading' })
    f.introductions.set({ ...welcome, status: 'loading' })
    expect(f.read).not.toHaveBeenCalled()
    f.introductions.set(welcome)
    f.introductions.set(introductionAt(progressAt('workflow')))
    expect(f.read).toHaveBeenCalledOnce()
    expect(f.offer()).toEqual({ status: 'reading' })
    expect(f.loadPictures).not.toHaveBeenCalled()
    f.answer.resolve({ discountPercent: 20 })
    await vi.waitFor(() => { expect(f.offer()).toEqual({ status: 'offered', discountPercent: 20 }) })
    // The pictures are asked for here, pages before the one that shows them.
    expect(f.loadPictures).toHaveBeenCalled()
  })

  it.each([['asks nobody', null], ['cannot be reached', undefined]] as const)('offers nothing while the service %s', async (_name, answer) => {
    const f = offerOf(account(signedOut), welcome)
    if (answer === undefined) f.answer.reject(new Error('disconnected'))
    else f.answer.resolve(answer)
    await vi.waitFor(() => { expect(f.offer()).toEqual({ status: 'none' }) })
    expect(f.read).toHaveBeenCalledOnce()
    expect(f.loadPictures).not.toHaveBeenCalled()
  })

  it('goes by the balance of a signed-in account, which it asks only without a choice', () => {
    const f = offerOf(account(stored), welcome)
    expect(f.offer()).toEqual({ status: 'reading' })
    f.accounts.set(account(stored, { contributes: null, discountPercent: 35 }))
    expect(f.offer()).toEqual({ status: 'offered', discountPercent: 35 })
    for (const library of [{ contributes: true, discountPercent: 35 }, { contributes: false, discountPercent: 35 }, null]) {
      f.accounts.set(account(stored, library))
      expect(f.offer()).toEqual({ status: 'none' })
    }
    f.accounts.set({ ...account(stored), details: { balance: { status: 'failed' } } })
    expect(f.offer()).toEqual({ status: 'none' })
    expect(f.read).not.toHaveBeenCalled()
  })

  it('keeps the offer while the introduction fades out, and stops with its disposer', () => {
    const f = offerOf(account(stored, { contributes: null, discountPercent: 20 }), welcome)
    f.introductions.set(introductionAt(progressAt('done', { completion: 'completed' })))
    f.accounts.set(account(stored, { contributes: true, discountPercent: 20 }))
    expect(f.offer()).toEqual({ status: 'offered', discountPercent: 20 })
    f.unfollow()
    f.introductions.set(welcome)
    expect(f.offer()).toEqual({ status: 'offered', discountPercent: 20 })
  })
})

/** Follow a choice of the introduction to the service, whose answers the test gives. */
function handOver(initial: AccountSnapshot, progress: Progress) {
  const accounts = createSnapshotStore(initial)
  const introductions = createSnapshotStore(introductionAt(progress))
  const answers: { resolve: (answer: AccountAssetLibrary | null) => void; reject: () => void }[] = []
  const set = vi.fn<SetAssetLibrary>(() => new Promise((resolve, reject) => {
    answers.push({ resolve, reject: () => { reject(new Error('disconnected')) } })
  }))
  const forget = vi.fn(async () => {
    introductions.set(introductionAt({ ...introductions.getSnapshot().progress, assetLibrary: null }))
    return true
  })
  const unfollow = followIntroductionChoice(accounts, { state: introductions, forgetAssetLibrary: forget }, set)
  return {
    set, forget, unfollow,
    account: (next: AccountSnapshot) => { accounts.set(next) },
    progress: (next: Progress) => { introductions.set(introductionAt(next)) },
    choice: () => introductions.getSnapshot().progress.assetLibrary,
    settle: async (answer?: AccountAssetLibrary | null) => {
      const running = answers.shift()!
      if (answer === undefined) running.reject()
      else running.resolve(answer)
      await new Promise((resolve) => { setTimeout(resolve, 0) })
    },
  }
}

describe('the choice\'s way to the account', () => {
  const asked: AccountAssetLibrary = { contributes: null, discountPercent: 20 }

  it.each([true, false])('gives the choice to the account that signs in, and then forgets it: %s', async (choice) => {
    const f = handOver(account(signedOut), progressAt('library', { assetLibrary: choice }))
    // The page's toggle saves each press; only Continue confirms the choice.
    f.account(account(stored, asked))
    expect(f.set).not.toHaveBeenCalled()
    f.account(account(signedOut))
    f.progress(progressAt('signin', { assetLibrary: choice }))
    f.account(account(stored))
    expect(f.set).not.toHaveBeenCalled()
    f.account(account(stored, asked))
    f.progress(progressAt('done', { assetLibrary: choice, completion: 'completed' }))
    expect(f.set).toHaveBeenCalledExactlyOnceWith(choice, choice)
    expect(f.choice()).toBe(choice)
    await f.settle({ contributes: choice, discountPercent: 20 })
    expect(f.choice()).toBeNull()
    expect(f.forget).toHaveBeenCalledOnce()
    expect(f.set).toHaveBeenCalledOnce()
  })

  it.each([
    [true, true, false], [true, false, false], [false, false, false], [false, true, true],
  ])('a choice %s for an account that chose %s before makes a request: %s', async (choice, before, request) => {
    const f = handOver(account(stored, { contributes: before, discountPercent: 20 }), progressAt('done', { assetLibrary: choice, completion: 'completed' }))
    expect(f.set.mock.calls).toEqual(request ? [[choice, choice]] : [])
    if (request) await f.settle({ contributes: choice, discountPercent: 20 })
    await vi.waitFor(() => { expect(f.choice()).toBeNull() })
  })

  it('makes a failed request again after the next balance read, also after a restart of the app', async () => {
    const f = handOver(account(stored, asked), progressAt('done', { assetLibrary: true, completion: 'completed' }))
    await f.settle()
    // The introduction's own changes and the same balance start no other request.
    f.progress(progressAt('done', { assetLibrary: true, completion: 'completed', usage: 'detailed' }))
    expect(f.set).toHaveBeenCalledOnce()
    expect(f.choice()).toBe(true)
    f.account(account(stored, { ...asked }))
    expect(f.set).toHaveBeenCalledTimes(2)
    // The account signed out during the request, so the service has nothing.
    await f.settle(null)
    expect(f.choice()).toBe(true)
    f.account(account(stored, { ...asked }))
    await f.settle({ contributes: true, discountPercent: 20 })
    expect(f.choice()).toBeNull()
  })

  it('only forgets a choice that the service has, however often its settings refuse to', async () => {
    const f = handOver(account(stored, asked), progressAt('done', { assetLibrary: false, completion: 'completed' }))
    f.forget.mockRejectedValueOnce(new Error('settings are gone'))
    await f.settle({ contributes: false, discountPercent: 20 })
    expect(f.choice()).toBe(false)
    // The user turned it on in Settings since, which the introduction's choice leaves alone.
    f.account(account(stored, { contributes: true, discountPercent: 20 }))
    await vi.waitFor(() => { expect(f.choice()).toBeNull() })
    expect(f.set).toHaveBeenCalledOnce()
  })

  it.each([
    ['the introduction was skipped', progressAt('done', { assetLibrary: true, completion: 'skipped' }), account(stored, asked)],
    ['an API key ended the introduction', progressAt('done', { assetLibrary: true, completion: 'api-key' }), account(signedOut)],
    ['the user signed out before the service had it', progressAt('done', { assetLibrary: true, completion: 'completed' }), account(signedOut)],
  ])('drops a choice without a request when %s', async (_name, progress, snapshot) => {
    const f = handOver(snapshot, progress)
    await vi.waitFor(() => { expect(f.choice()).toBeNull() })
    expect(f.set).not.toHaveBeenCalled()
  })

  it('keeps the choice until the account is known, and does nothing after its disposer', async () => {
    const f = handOver(account(), progressAt('done', { assetLibrary: true, completion: 'completed' }))
    f.account(account(stored))
    expect([f.forget.mock.calls.length, f.choice()]).toEqual([0, true])
    f.unfollow()
    f.account(account(stored, asked))
    f.account(account(signedOut))
    expect([f.set.mock.calls.length, f.forget.mock.calls.length]).toEqual([0, 0])
  })
})

const SELF = '@deepseek-ai/dsh-client-ui-settings-account'
const shipped = createClientTest({ roster: webApp.closure([SELF]) }, { mount: true })

describe('in the shipped Desktop client', () => {
  beforeEach(() => {
    vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
    vi.stubGlobal('dshDesktop', {})
  })

  shipped('asks a signed-out user after the choices, and gives the choice to the account that signs in', async ({ start, mock }) => {
    const schemas = { 'ui-settings-account': Config, 'ui-chat': ChatSettingsSchema, 'ui-settings': DeveloperToolsSettingsSchema }
    const values: Record<string, Record<string, unknown>> = {
      'ui-settings-account': { ...progressAt('process', standalone) },
      'ui-chat': { transcriptView: 'compact', performanceUsage: 'detailed', linkOpening: 'sidebar' },
      'ui-settings': { enabled: false },
    }
    const namespace = (ns: keyof typeof schemas) => ({
      ns, autoGenerate: false, schema: JSON.parse(JSON.stringify(schemas[ns].toJSON())) as JsonValue,
      value: { ...values[ns] } as JsonValue, applies: 'live' as const, secrets: [], revision: 0,
    })
    mock.remote.settings.describe.mockImplementation(async () => ok({
      writable: true, hasDocument: true, namespaces: (Object.keys(schemas) as (keyof typeof schemas)[]).map(namespace),
    }))
    mock.remote.settings.mutate.mockImplementation(async (ns, ops) => {
      const key = ns as keyof typeof schemas
      for (const op of ops) if (op.op === 'set') values[key]![String(op.path[0])] = op.value
      return ok(namespace(key))
    })
    const progress = values['ui-settings-account']!
    mock.remote.account.getAssetLibraryOffer.mockResolvedValue(ok({ discountPercent: 20 }))
    const picture = { still: 'data:image/webp;base64,QUJD', loop: 'data:image/avif;base64,REVG' }
    mock.remote.account.getAssetLibraryPictures.mockResolvedValue(ok([picture]))
    let library: AccountAssetLibrary = { contributes: null, discountPercent: 20 }
    mock.remote.account.getBalance.mockImplementation(async () => ok({ status: 'ready' as const, value: [], bonusWallets: [], assetLibrary: library }))
    const request = Promise.withResolvers<undefined>()
    mock.remote.account.setAssetLibrary.mockImplementation(async (contributes) => {
      await request.promise
      library = { contributes, discountPercent: 20 }
      return ok(library)
    })
    await start()
    const press = async (role: 'button' | 'switch', name: string): Promise<void> => {
      const control = await screen.findByRole(role, { name })
      await act(async () => { fireEvent.click(control) })
    }
    await press('button', copy.onboardingContinue)
    expect(mock.remote.account.getAssetLibraryOffer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ version: '0.0.0-test' }))
    await press('switch', OFFER)
    expect(mock.remote.account.getAssetLibraryPictures).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ version: '0.0.0-test' }))
    expect(document.querySelector('[data-desktop-onboarding="library"] [aria-hidden] img')?.getAttribute('src')).toBe(picture.still)
    expect(document.querySelector('[data-desktop-onboarding="library"] [aria-hidden] source')?.getAttribute('srcset')).toBe(picture.loop)
    await waitFor(() => { expect(progress).toMatchObject({ step: 'library', assetLibrary: false }) })
    await press('button', copy.onboardingContinue)
    await waitFor(() => { expect(progress).toMatchObject({ step: 'signin', assetLibrary: false }) })
    expect(mock.remote.account.setAssetLibrary).not.toHaveBeenCalled()
    mock.streams.push('account/watch', { type: 'snapshot', state: stored })
    await waitFor(() => { expect(progress).toMatchObject({ step: 'done', completion: 'completed' }) })
    await waitFor(() => { expect(mock.remote.account.setAssetLibrary).toHaveBeenCalledExactlyOnceWith(false, false, expect.anything()) })
    // The dialog with the same question leaves the account alone while the introduction's choice is on its way, and after.
    const title = brandAccountDictionaries({ en }).en.assetLibraryTitle
    await waitFor(() => { expect(shownStep()).toBeUndefined() })
    expect(screen.queryByRole('dialog', { name: title })).toBeNull()
    await act(async () => { request.resolve(undefined) })
    await waitFor(() => { expect(progress.assetLibrary).toBeNull() })
    expect(screen.queryByRole('dialog', { name: title })).toBeNull()
  }, 60_000)
})
