// @vitest-environment jsdom
/**
 * WASD Engine's Asset Library in the app (fork-owned drift spec; `wasdengine/FORK.md` lists the fork changes): the
 * preview, the toggle with its terms, the switch in Settings › Account, and the dialog that asks an account from before
 * the introduction's page. The preview shows the account service's pictures of shared assets, empty squares until they
 * are there, and the app's own pictures in the places that the service leaves. The dialog asks every signed-in account
 * whose balance read reports no choice, once the introduction is over and has no choice of its own on the way, with the
 * toggle on; only Continue keeps a choice and closes it, and a choice that the service did not take can be tried again or
 * left for later. The switch shows what the service has, waits for its answer, and says when it did not take the change.
 * Every language has the words, and none promises a discount while there is none.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ok } from '@deepseek-ai/dsh-remote-mock'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  AccountAssetLibrary, AccountAssetLibraryPicture, AccountDetails, AccountUserId, AccountView,
} from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { WASDENGINE_ASSET_LIBRARY_MESSAGES } from '../src/client/locales/wasdengine-asset-library.ts'
import { brandAccountDictionaries } from '../src/client/wasdengine-copy.ts'
import {
  AssetLibraryChoice, AssetLibraryPreview, WasdengineAssetLibraryRow, withAssetLibrary, type SetAssetLibrary,
} from '../src/client/wasdengine-asset-library.tsx'
import {
  ASSET_LIBRARY_ID, createAssetLibraryDialog, wasdengineAssetLibrary, WasdengineAssetLibraryDialog,
  type AssetLibraryQuestion, type WasdengineAssetLibraryInjected,
} from '../src/client/wasdengine-asset-library-dialog.tsx'
import { createAssetLibraryPictures } from '../src/client/wasdengine-asset-library-pictures.ts'
import { ASSET_LIBRARY_ROWS } from '../src/client/wasdengine-asset-library-tiles.ts'
import css from '../src/client/wasdengine-asset-library.module.css'

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const branded = brandAccountDictionaries({ en, zh, ja, es, fr, de, ru, pt })
const copy = branded.en
type Language = keyof typeof branded
const languages = Object.keys(branded) as Language[]

const stored: AccountView = {
  status: 'credential-stored', attempt: null,
  links: { usageUrl: 'https://wasdengine.example/usage', topUpUrl: 'https://wasdengine.example/top_up' },
}
const signedOut: AccountView = { ...stored, status: 'signed-out' }

/** An account that the service asks, without a choice of its own. */
const asked: AccountAssetLibrary = { contributes: null, discountPercent: 20 }

/** @param assetLibrary - what the service reports; absent for nothing. @returns a balance read that carries it. */
function ready(assetLibrary?: AccountAssetLibrary): AccountDetails['balance'] {
  return { status: 'ready', value: [], bonusWallets: [], ...assetLibrary === undefined ? {} : { assetLibrary } }
}

/** @param balance - the balance read; absent while it loads. @returns the account stream's snapshot. */
function account(balance?: AccountDetails['balance'], view: AccountView = stored): AccountSnapshot {
  return { view, details: balance === undefined ? {} : { balance }, avatar: undefined, failed: false }
}

/** @param id - the account's id. @param balance - as for {@link account}. @returns the snapshot of the account with that id. */
function accountOf(id: string, balance?: AccountDetails['balance']): AccountSnapshot {
  const profile = { status: 'ready' as const, value: { id: id as AccountUserId, name: null, contact: null } }
  const snapshot = account(balance)
  return { ...snapshot, details: { ...snapshot.details, profile } }
}

/** The account service, whose answers the test gives. */
function service() {
  const running: { resolve: (answer: AccountAssetLibrary | null) => void; reject: () => void }[] = []
  const set = vi.fn<SetAssetLibrary>(() => new Promise((resolve, reject) => {
    running.push({ resolve, reject: () => { reject(new Error('disconnected')) } })
  }))
  return {
    set,
    answer: (answer: AccountAssetLibrary | null) => act(async () => { running.shift()!.resolve(answer) }),
    fail: () => act(async () => { running.shift()!.reject() }),
  }
}

/**
 * Follow an account with the dialog.
 * @param initial - the account stream's snapshot.
 * @param choice - the introduction's choice on its way to the service; absent in a client without the introduction.
 */
function follow(initial: AccountSnapshot, choice?: boolean | null) {
  const stream = createSnapshotStore<AccountSnapshot>(initial)
  const introduction = createSnapshotStore<{ readonly choice: boolean | null }>({ choice: choice ?? null })
  const remote = service()
  const loadPictures = vi.fn()
  const dialog = createAssetLibraryDialog(stream, remote.set, loadPictures, choice === undefined ? undefined : {
    getSnapshot: () => introduction.getSnapshot().choice, subscribe: listener => introduction.subscribe(listener),
  })
  return {
    ...remote, dialog, loadPictures, unfollow: dialog.follow(),
    account: (next: AccountSnapshot) => { stream.set(next) },
    introduction: (next: boolean | null) => { introduction.set({ choice: next }) },
    question: () => dialog.question.getSnapshot(),
  }
}

const question: AssetLibraryQuestion = { account: undefined, discountPercent: 20, contribute: true, request: 'none' }

/** The service's pictures of shared assets, as many as the preview shows, every fourth of an animation. */
const shared = Array.from({ length: 33 }, (_, index): AccountAssetLibraryPicture => ({
  still: `data:image/webp;base64,${btoa(`asset ${index}`)}`,
  ...index % 4 === 0 ? { loop: `data:image/avif;base64,${btoa(`moving asset ${index}`)}` } : {},
}))

describe('WASD Engine Asset Library dialog state', () => {
  it('asks a signed-in account once the service reports that it has made no choice, with the toggle on', () => {
    const f = follow({ view: undefined, details: undefined, avatar: undefined, failed: false })
    for (const snapshot of [
      account(), account({ status: 'failed' }), account(ready()), account(ready(asked), signedOut),
      account(ready({ contributes: true, discountPercent: 20 })), account(ready({ contributes: false, discountPercent: 20 })),
    ]) {
      f.account(snapshot)
      expect(f.question()).toBeNull()
    }
    expect(f.loadPictures).not.toHaveBeenCalled()
    f.account(account(ready(asked)))
    expect(f.question()).toEqual(question)
    expect(f.loadPictures).toHaveBeenCalledOnce()
    expect(f.set).not.toHaveBeenCalled()
  })

  it('waits until the introduction is over and its choice has reached the service', () => {
    const f = follow({ ...account(ready(asked)), desktopOnboardingVisible: true }, null)
    expect(f.question()).toBeNull()
    f.introduction(true)
    f.account({ ...account(ready(asked)), desktopOnboardingVisible: false })
    expect(f.question()).toBeNull()
    f.introduction(null)
    expect(f.question()).toEqual(question)
  })

  it.each([true, false])('keeps the choice as the user left the toggle, and closes once the service has it: %s', async (contribute) => {
    const f = follow(account(ready(asked)))
    f.dialog.choose(!contribute)
    f.dialog.choose(contribute)
    expect(f.question()).toEqual({ ...question, contribute })
    const kept = f.dialog.confirm()
    expect(f.question()).toEqual({ ...question, contribute, request: 'running' })
    // Neither a second press nor a flip of the toggle changes the choice that is on its way.
    await f.dialog.confirm()
    f.dialog.choose(!contribute)
    expect(f.set).toHaveBeenCalledExactlyOnceWith(contribute, false)
    // The balance that the answer published arrives before the request settles.
    f.account(account(ready({ contributes: contribute, discountPercent: 20 })))
    expect(f.question()?.request).toBe('running')
    await f.answer({ contributes: contribute, discountPercent: 20 })
    await kept
    expect(f.question()).toBeNull()
  })

  it('stays open after a failure, to try again or to leave for the next sign-in', async () => {
    const f = follow(accountOf('first', ready(asked)))
    f.dialog.later()
    expect(f.question()).not.toBeNull()
    f.dialog.choose(false)
    void f.dialog.confirm()
    await f.fail()
    const failed = { account: 'first', discountPercent: 20, contribute: false, request: 'failed' }
    expect(f.question()).toEqual(failed)
    void f.dialog.confirm()
    await f.fail()
    expect(f.set.mock.calls).toEqual([[false, false], [false, false]])
    f.dialog.later()
    expect(f.question()).toBeNull()
    // Every later balance read of the same account leaves it alone, also one that arrives before its profile.
    f.account(account(ready(asked)))
    f.account(accountOf('first', ready(asked)))
    expect(f.question()).toBeNull()
    f.account(accountOf('second', ready(asked)))
    expect(f.question()).toMatchObject({ account: 'second', contribute: true, request: 'none' })
    f.account(account(undefined, signedOut))
    f.account(accountOf('first', ready(asked)))
    expect(f.question()).toMatchObject({ account: 'first', contribute: true, request: 'none' })
  })

  it('names the discount of the latest balance read, and closes once the choice was made elsewhere', async () => {
    const f = follow(account(ready(asked)))
    f.dialog.choose(false)
    f.account(account(ready({ contributes: null, discountPercent: 35 })))
    expect(f.question()).toEqual({ ...question, discountPercent: 35, contribute: false })
    // A read that failed or still runs says nothing about the choice.
    f.account(account({ status: 'failed' }))
    f.account(account())
    expect(f.question()).not.toBeNull()
    f.account(account(ready({ contributes: true, discountPercent: 35 })))
    expect(f.question()).toBeNull()
  })

  it('closes with the account that it asks, and drops the answer to its request', async () => {
    const f = follow(accountOf('first', ready(asked)))
    f.account(accountOf('second', ready({ contributes: false, discountPercent: 20 })))
    expect(f.question()).toBeNull()
    f.account(accountOf('second', ready(asked)))
    const kept = f.dialog.confirm()
    f.account(account(undefined, signedOut))
    expect(f.question()).toBeNull()
    f.account(accountOf('third', ready(asked)))
    await f.fail()
    await kept
    expect(f.question()).toMatchObject({ account: 'third', request: 'none' })
  })

  it('does nothing while it is closed', async () => {
    const f = follow(account(ready({ contributes: true, discountPercent: 20 })))
    f.dialog.choose(false)
    f.dialog.later()
    await f.dialog.confirm()
    expect(f.question()).toBeNull()
    expect(f.set).not.toHaveBeenCalled()
  })

  it('registers the dialog in the shell overlay, and closes it as it is withdrawn', () => {
    const registrations: {
      options: { name: string; id?: string; locale?: string; inject?: () => WasdengineAssetLibraryInjected }
      component: unknown
      disposed: boolean
    }[] = []
    const ctx = {
      slots: {
        inject: (name: string, install: () => () => void) => {
          expect(name).toBe('shell.overlay')
          return install()
        },
        register: (options: (typeof registrations)[number]['options'], component: unknown) => {
          const registration = { options, component, disposed: false }
          registrations.push(registration)
          return () => { registration.disposed = true }
        },
      },
    }
    const stream = createSnapshotStore<AccountSnapshot>(account(ready(asked)))
    const remote = service()
    const { pictures, load } = createAssetLibraryPictures(async () => [])
    const dialog = createAssetLibraryDialog(stream, remote.set, load)
    const withdraw = wasdengineAssetLibrary(ctx as never, dialog, pictures)
    const [registration] = registrations
    expect(registration!.options).toMatchObject({ name: 'shell.overlay', id: ASSET_LIBRARY_ID, locale: 'settings.account' })
    expect(ASSET_LIBRARY_ID).toBe('wasdengine-asset-library')
    expect(registration!.component).toBe(WasdengineAssetLibraryDialog)
    const injected = registration!.options.inject!()
    expect(injected.hooks).toEqual({ question: dialog.question, pictures })
    expect(dialog.question.getSnapshot()).toEqual(question)
    injected.choose(false)
    injected.confirm()
    expect(remote.set).toHaveBeenCalledExactlyOnceWith(false, false)
    withdraw()
    expect(registration!.disposed).toBe(true)
    expect(dialog.question.getSnapshot()).toBeNull()
    // Nothing follows the account any more.
    stream.set(account(ready({ contributes: null, discountPercent: 30 })))
    expect(dialog.question.getSnapshot()).toBeNull()
  })
})

/**
 * Mount the dialog as the overlay renders it.
 * @param shown - the question to show.
 * @param language - the page language.
 * @returns what the user does with it.
 */
function mount(shown: Partial<AssetLibraryQuestion> | null = {}, language: Language = 'en') {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const actions = { choose: vi.fn(), confirm: vi.fn(), later: vi.fn() }
  render(<WasdengineAssetLibraryDialog {...({} as GlobalStandardProps)} {...actions}
    useQuestion={selector => selector(shown === null ? null : { ...question, ...shown })} usePictures={selector => selector(shared)}
    t={makeTranslate(branded[language])} />)
  return actions
}

describe('WASD Engine Asset Library dialog', () => {
  it('shows the preview and the toggle with the discount, and keeps the choice only by Continue', () => {
    mount(null)
    expect(screen.queryByRole('dialog')).toBeNull()
    const actions = mount()
    const dialog = screen.getByRole('dialog', { name: copy.assetLibraryTitle })
    const preview = dialog.getElementsByClassName(css.preview as string)
    expect([...preview].map(rows => new Set([...rows.querySelectorAll('img')].map(image => image.src)))).toEqual([new Set(shared.map(({ still }) => still))])
    expect(within(dialog).getByText(copy.assetLibraryIntroduction)).toBeTruthy()
    const toggle = within(dialog).getByRole('switch', { name: 'Contribute to Asset Library and get 20% off your WASD Engine usage.' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(within(dialog).getByText(copy.assetLibraryTerms).id).toBe(toggle.getAttribute('aria-describedby'))
    // The first focus is on the title, so a key that was meant for the composer neither flips the toggle nor continues.
    expect(document.activeElement).toBe(within(dialog).getByRole('heading', { name: copy.assetLibraryTitle }))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(dialog.parentElement!.firstElementChild!)
    expect(within(dialog).getAllByRole('button').map(button => button.textContent)).toEqual([copy.onboardingContinue])
    expect([actions.choose, actions.confirm, actions.later].map(action => action.mock.calls.length)).toEqual([0, 0, 0])
    fireEvent.click(toggle)
    expect(actions.choose).toHaveBeenCalledExactlyOnceWith(false)
    fireEvent.click(within(dialog).getByRole('button', { name: copy.onboardingContinue }))
    expect(actions.confirm).toHaveBeenCalledOnce()
  })

  it('takes the focus back from the composer behind it, which focuses itself as the app starts, until it closes', () => {
    const composer = document.body.appendChild(document.createElement('textarea'))
    onTestFinished(() => { composer.remove() })
    mount()
    const dialog = screen.getByRole('dialog')
    const title = within(dialog).getByRole('heading', { name: copy.assetLibraryTitle })
    act(() => { composer.focus() })
    expect(document.activeElement).toBe(title)
    const toggle = within(dialog).getByRole('switch')
    act(() => { toggle.focus() })
    expect(document.activeElement).toBe(toggle)
    cleanup()
    composer.focus()
    expect(document.activeElement).toBe(composer)
  })

  it('shows a spinner while the choice is being kept, and the failure with a way out when it was not', () => {
    mount({ request: 'running' })
    const button = screen.getByRole<HTMLButtonElement>('button', { name: copy.onboardingContinue })
    expect([button.getAttribute('aria-disabled'), button.getAttribute('aria-busy'), button.disabled]).toEqual(['true', 'true', false])
    expect(button.querySelector('[data-icon="dsw-icon-loading-outline-regular"]')).not.toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('switch').disabled).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
    cleanup()
    const actions = mount({ request: 'failed', contribute: false })
    expect(screen.getByRole('alert').textContent).toBe(copy.assetLibraryError)
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('button', { name: copy.onboardingContinue }).querySelector('[data-icon]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: copy.assetLibraryLater }))
    expect([actions.later.mock.calls.length, actions.confirm.mock.calls.length]).toEqual([1, 0])
  })
})

describe('WASD Engine Asset Library preview and toggle', () => {
  /** Draw the preview. @param pictures - the service's. @returns its rows, each with what is in its places: a picture, or null. */
  const drawn = (pictures: readonly AccountAssetLibraryPicture[] | undefined): (AccountAssetLibraryPicture | null)[][] => {
    cleanup()
    render(<AssetLibraryPreview pictures={pictures} />)
    const preview = document.getElementsByClassName(css.preview as string)[0]!
    expect(preview.getAttribute('aria-hidden')).toBe('true')
    return [...preview.children].map(row => [...row.getElementsByClassName(css.tile as string)].map((tile) => {
      const still = tile.querySelector('picture > img')?.getAttribute('src')
      if (typeof still !== 'string') return null
      const source = tile.querySelector('picture > source')
      if (source === null) return { still }
      // Reduced motion leaves the still picture, as does a browser that cannot show the loop.
      expect([source.getAttribute('media'), source.getAttribute('type')]).toEqual(['(prefers-reduced-motion: no-preference)', 'image/avif'])
      return { still, loop: source.getAttribute('srcset')! }
    }))
  }
  const twice = <T,>(row: readonly T[]): T[] => [...row, ...row]

  it('draws the shared assets in three rows, each twice for a row without an end, and nothing of the app\'s own', () => {
    const row = (first: number) => shared.filter((_, index) => index % 3 === first)
    expect(drawn(shared)).toEqual([twice(row(0)), twice(row(1)), twice(row(2))])
    // A service that gives more than there are places for changes no row's length, which its movement goes by.
    expect(drawn([...shared, { still: 'data:image/webp;base64,bW9yZQ==' }])).toEqual(drawn(shared))
  })

  it('fills the places that shared assets leave with the app\'s own pictures, after them, and all of them without any', () => {
    // The sheet makes the preview as wide as one set of a row at most, whose number of pictures it names.
    expect(ASSET_LIBRARY_ROWS.map(row => row.length)).toEqual([11, 11, 11])
    expect(new Set(ASSET_LIBRARY_ROWS.flat()).size).toBe(33)
    const own = ASSET_LIBRARY_ROWS.map(row => row.map(still => ({ still })))
    expect(drawn([])).toEqual(own.map(twice))
    const [top, middle, bottom] = own
    expect(drawn(shared.slice(0, 4))).toEqual([
      twice([shared[0], shared[3], ...top!.slice(0, 9)]), twice([shared[1], ...middle!.slice(0, 10)]),
      twice([shared[2], ...bottom!.slice(0, 10)]),
    ])
  })

  it('holds the places with empty squares until the service answered', () => {
    expect(drawn(undefined)).toEqual(ASSET_LIBRARY_ROWS.map(row => twice(row.map(() => null))))
  })

  it('asks the service once, and again for the next preview when it did not answer', async () => {
    const answers = [Promise.withResolvers<typeof shared>(), Promise.withResolvers<typeof shared>()]
    const read = vi.fn(() => answers[read.mock.calls.length - 1]!.promise)
    const { pictures, load } = createAssetLibraryPictures(read)
    expect([read.mock.calls.length, pictures.getSnapshot()]).toEqual([0, undefined])
    load()
    load()
    expect([read.mock.calls.length, pictures.getSnapshot()]).toEqual([1, undefined])
    answers[0]!.reject(new Error('disconnected'))
    await vi.waitFor(() => { expect(pictures.getSnapshot()).toEqual([]) })
    load()
    answers[1]!.resolve(shared)
    await vi.waitFor(() => { expect(pictures.getSnapshot()).toBe(shared) })
    load()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('flips from anywhere on its card, and promises nothing while there is no discount', () => {
    const onChange = vi.fn()
    const t = makeTranslate(copy)
    const view = render(<AssetLibraryChoice contribute discountPercent={0} disabled={false} onChange={onChange} t={t} />)
    const toggle = screen.getByRole('switch', { name: copy.assetLibraryContribute })
    expect(document.body.textContent).not.toMatch(/%|off your/u)
    fireEvent.click(screen.getByText(copy.assetLibraryContribute))
    expect(onChange).toHaveBeenCalledExactlyOnceWith(false)
    view.rerender(<AssetLibraryChoice contribute={false} discountPercent={0} disabled onChange={onChange} t={t} />)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(screen.getByText(copy.assetLibraryContribute))
    expect(onChange).toHaveBeenCalledOnce()
  })
})

/** Mount the switch of Settings › Account. */
function row(library: AccountAssetLibrary, language: Language = 'en') {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language
  const remote = service()
  const element = (next: AccountAssetLibrary) =>
    <WasdengineAssetLibraryRow library={next} setAssetLibrary={remote.set} t={makeTranslate(branded[language])} />
  const view = render(element(library))
  return { ...remote, show: (next: AccountAssetLibrary) => { view.rerender(element(next)) } }
}

describe('WASD Engine Asset Library switch in Settings', () => {
  it('keeps each press at the service, also over an earlier choice, and waits for the answer', async () => {
    const f = row({ contributes: false, discountPercent: 20 })
    const toggle = screen.getByRole<HTMLButtonElement>('switch', { name: copy.assetLibraryContribute })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent)
      .toBe('While this is on, you get 20% off your WASD Engine usage, and the 3D models, animations, images, music, and sound effects you generate go '
        + 'into the library with their prompts, for other WASD Engine users to use. They stay there after you turn this off.')
    fireEvent.click(toggle)
    expect(f.set).toHaveBeenCalledExactlyOnceWith(true, false)
    expect(toggle.disabled).toBe(true)
    fireEvent.click(toggle)
    expect(f.set).toHaveBeenCalledOnce()
    f.show({ contributes: true, discountPercent: 20 })
    await f.answer({ contributes: true, discountPercent: 20 })
    expect([toggle.disabled, toggle.getAttribute('aria-checked')]).toEqual([false, 'true'])
    fireEvent.click(toggle)
    expect(f.set).toHaveBeenLastCalledWith(false, false)
  })

  it('is off before a choice, promises nothing without a discount, and says when the service did not take a change', async () => {
    const f = row({ contributes: null, discountPercent: 0 })
    const toggle = screen.getByRole<HTMLButtonElement>('switch')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toBe(copy.assetLibrarySettingTerms)
    fireEvent.click(toggle)
    await f.fail()
    expect(screen.getByRole('alert').textContent).toBe(copy.assetLibraryError)
    expect([toggle.disabled, toggle.getAttribute('aria-checked')]).toEqual([false, 'false'])
    fireEvent.click(toggle)
    expect(screen.queryByRole('alert')).toBeNull()
    await f.answer({ contributes: true, discountPercent: 0 })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('WASD Engine Asset Library words', () => {
  /** How each language writes 20 percent: German, French, Spanish, and Russian with a space that does not break. */
  const twenty: Record<Language, RegExp> = {
    en: /20%/u, zh: /20%/u, ja: /20%/u, es: /20\u00a0%/u, fr: /20[\u00a0\u202f]%/u, de: /20\u00a0%/u, ru: /20\u00a0%/u, pt: /20%/u,
  }

  it.each(languages)('has every message in %s, and names the discount only while there is one', (language) => {
    const keys = Object.keys(WASDENGINE_ASSET_LIBRARY_MESSAGES[language]!).sort()
    expect(keys).toEqual(Object.keys(WASDENGINE_ASSET_LIBRARY_MESSAGES.en).sort())
    mount({}, language)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('switch').getAttribute('aria-label')).toMatch(twenty[language])
    expect(dialog.textContent).toContain('WASD Engine')
    expect(dialog.textContent).not.toMatch(/[{}$¥]|undefined/u)
    cleanup()
    row({ contributes: true, discountPercent: 20 }, language)
    expect(document.body.textContent).toMatch(twenty[language])
    expect(document.body.textContent).not.toMatch(/[{}$¥]|undefined/u)
    cleanup()
    mount({ discountPercent: 0 }, language)
    row({ contributes: true, discountPercent: 0 }, language)
    expect(document.body.textContent).not.toMatch(/[%{}]/u)
  })
})

it('keeps the choice in a snapshot only once a balance was read', () => {
  const library: AccountAssetLibrary = { contributes: true, discountPercent: 20 }
  for (const snapshot of [account(), account({ status: 'failed' })]) expect(withAssetLibrary(snapshot, library)).toBe(snapshot)
  expect(withAssetLibrary(account(ready(asked)), library)).toEqual(account(ready(library)))
})

const assembled = createClientTest({ roster: webApp }, { mount: true })

assembled('asks in the shipped Web client, keeps the choice, and changes it in Settings', async ({ start }) => {
  vi.stubEnv('DSH_CLIENT_VERSION', '0.0.0-test')
  // Settings scrolls the section that takes the focus into view, which jsdom cannot.
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  onTestFinished(() => { Reflect.deleteProperty(Element.prototype, 'scrollIntoView') })
  const c = await start()
  const { getAssetLibraryOffer, getAssetLibraryPictures, getBalance, setAssetLibrary } = c.mock.remote.account
  getAssetLibraryPictures.mockResolvedValue(ok(shared))
  let library = asked
  getBalance.mockImplementation(async () => ok(ready(library)))
  const request = Promise.withResolvers<Awaited<ReturnType<typeof setAssetLibrary>>>()
  setAssetLibrary.mockReturnValueOnce(request.promise)
  c.mock.streams.push('account/watch', { type: 'snapshot', state: stored })
  const dialog = await screen.findByRole('dialog', { name: copy.assetLibraryTitle })
  // A web client has no introduction, so it asks the service for no offer.
  expect(getAssetLibraryOffer).not.toHaveBeenCalled()
  expect(getAssetLibraryPictures).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ version: '0.0.0-test' }))
  await waitFor(() => { expect(dialog.querySelector('img')?.getAttribute('src')).toBe(shared[0]!.still) })
  fireEvent.click(within(dialog).getByRole('switch'))
  await waitFor(() => { expect(within(dialog).getByRole('switch').getAttribute('aria-checked')).toBe('false') })
  fireEvent.click(within(dialog).getByRole('button', { name: copy.onboardingContinue }))
  await waitFor(() => { expect(setAssetLibrary).toHaveBeenCalledExactlyOnceWith(false, false, expect.objectContaining({ version: '0.0.0-test' })) })
  expect(screen.getByRole('dialog', { name: copy.assetLibraryTitle })).toBe(dialog)
  // The answer closes the dialog, however long the balance read after it takes.
  const slow = Promise.withResolvers<Awaited<ReturnType<typeof getBalance>>>()
  getBalance.mockReturnValueOnce(slow.promise)
  library = { contributes: false, discountPercent: 20 }
  await act(async () => { request.resolve(ok(library)) })
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: copy.assetLibraryTitle })).toBeNull() })

  fireEvent.click(screen.getByRole('button', { name: 'Account menu' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }))
  const page = await screen.findByRole('region', { name: 'Account' })
  const toggle = within(page).getByRole<HTMLButtonElement>('switch', { name: copy.assetLibraryContribute })
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  await act(async () => { slow.resolve(ok(ready(library))) })
  // A refusal reaches the switch as a failure, and the account stays as it was.
  setAssetLibrary.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'offline', {}) })
  fireEvent.click(toggle)
  expect((await within(page).findByRole('alert')).textContent).toBe(copy.assetLibraryError)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  library = { contributes: true, discountPercent: 20 }
  setAssetLibrary.mockResolvedValueOnce(ok(library))
  fireEvent.click(toggle)
  await waitFor(() => { expect(toggle.getAttribute('aria-checked')).toBe('true') })
  expect(setAssetLibrary).toHaveBeenLastCalledWith(true, false, expect.anything())
  // An account that signed out during the request has nothing to keep.
  setAssetLibrary.mockResolvedValueOnce(ok(null))
  fireEvent.click(toggle)
  await waitFor(() => { expect(toggle.disabled).toBe(false) })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
}, 60_000)
