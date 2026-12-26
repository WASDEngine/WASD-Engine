// @vitest-environment jsdom
/**
 * What the player sees of the choice of game engines: each engine's status with the step that only the player can take,
 * the introduction's cards, either or both of which they pick, the switches in Settings › General, of which one stays
 * on, and the cards in the dialogs for a new game, of which they pick one and which install it.
 */
import { createRef, useCallback, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { NewGameEngine, StartEngine, type NewGameEngineProps, type StartEngineProps } from '../src/client/EngineCards.tsx'
import { EngineStatus, engineStatusText, NEEDS } from '../src/client/EngineStatus.tsx'
import { EnginesRow, type EnginesRowProps } from '../src/client/EnginesRow.tsx'
import { EnginesStep, type EnginesStepProps } from '../src/client/EnginesStep.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import type { EnginesSnapshot } from '../src/client/model.ts'
import type { GameEngineId, GameEngineInstallProgress, GameEngineOwnBuild, GameEngineView } from '../src/types.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(en)
const GODOT: GameEngineView = { id: 'godot', state: 'missing' }
const TERMS = { version: '2026-12-10', url: 'https://www.unrealengine.com/en-US/eula/unreal' }
const AGREEMENT: GameEngineView = { id: 'unreal', state: 'missing', needs: 'agreement', terms: TERMS }
const UNREAL: GameEngineView = { id: 'unreal', state: 'missing', version: '5.9', needs: 'engine' }
/** An engine from Epic Games that is ready, beside which the Host offers WASD Engine's own build. */
const EPIC = (ownBuild: GameEngineOwnBuild): GameEngineView => ({ id: 'unreal', state: 'ready', version: '5.9.0', metaHumanCoreData: 'missing', ownBuild })

/** A snapshot of the Host's choice over two engines. */
function chosen(
  engines: readonly GameEngineId[] | null, extra: Partial<EnginesSnapshot> = {}, views: readonly GameEngineView[] = [GODOT, UNREAL],
): EnginesSnapshot {
  return { view: { chosen: engines, engines: views }, picked: null, saveFailed: false, refused: null, unavailable: false, ...extra }
}

/** The snapshot before the Host's first view. */
const UNREAD: EnginesSnapshot = { view: null, picked: null, saveFailed: false, refused: null, unavailable: false }

describe('an engine\'s status', () => {
  const progress = (value: GameEngineInstallProgress): GameEngineView => ({ id: 'godot', state: 'installing', progress: value })

  it.each<[string, GameEngineView]>([
    ['Not available on this computer yet', { id: 'unreal', state: 'unsupported' }],
    ['Installs when you pick it', GODOT],
    ['Install version 5.9 from Epic Games. WASD Engine finds it by itself.', UNREAL],
    ['Install Xcode from the App Store and open it once.', { id: 'unreal', state: 'missing', needs: 'xcode' }],
    [
      'Install or update Visual Studio with the workloads for C++ desktop apps, C++ games, and .NET desktop apps, and the individual component MSVC Build Tools v14.50 for x64/x86.',
      { id: 'unreal', state: 'missing', needs: 'visualStudio' },
    ],
    ['Installing…', { id: 'godot', state: 'installing' }],
    ['Installing…', progress({ phase: 'downloading' })],
    ['Installing…', progress({ phase: 'downloading', receivedBytes: 5, totalBytes: 0 })],
    ['Downloading… 0%', progress({ phase: 'downloading', totalBytes: 200 })],
    ['Downloading… 33%', progress({ phase: 'downloading', receivedBytes: 67, totalBytes: 200 })],
    ['Downloading… 100%', progress({ phase: 'downloading', receivedBytes: 201, totalBytes: 200 })],
    ['Checking the download…', progress({ phase: 'verifying' })],
    ['Unpacking…', progress({ phase: 'extracting' })],
    ['Epic Games is installing it…', progress({ phase: 'external' })],
    ['Getting it ready for WASD Engine…', progress({ phase: 'preparing' })],
    ['Installed', { id: 'godot', state: 'ready' }],
    ['Version 4.8 installed', { id: 'godot', state: 'ready', version: '4.8' }],
    ['Could not be installed: No space left.', { id: 'godot', state: 'failed', message: 'No space left.' }],
    [
      'Could not be installed: The file on its server is not the one that this version of WASD Engine expects. An update brings the right one.',
      { id: 'godot', state: 'failed', message: 'The download has 5 bytes instead of 8.', wrongFile: true },
    ],
    [
      'WASD Engine maintains this Unreal Engine fork independently of Epic Games. Games you export contain Unreal Engine technology. By accepting, you agree to Epic’s license for this build and those games, including any royalties due.',
      { id: 'unreal', state: 'missing', needs: 'agreement', terms: TERMS },
    ],
    [
      'WASD Engine maintains this Unreal Engine fork independently of Epic Games. Games you export contain Unreal Engine technology. By accepting, you agree to Epic’s license for this build and those games, including any royalties due. You’ll download about 5 GB.',
      { id: 'unreal', state: 'missing', needs: 'agreement', terms: TERMS, downloadBytes: 4_100_000_000 },
    ],
    [
      'Version 5.9.0 installed: WASD Engine\'s own build, a fork of Unreal Engine maintained independently of Epic Games.',
      { id: 'unreal', state: 'ready', version: '5.9.0', terms: TERMS },
    ],
  ])('reads "%s"', (text, engine) => {
    expect(engineStatusText(engine, t)).toBe(text)
  })

  it('names no version and no reason that the Host left out', () => {
    expect(engineStatusText({ id: 'unreal', state: 'missing', needs: 'engine' }, t)).toBe('Install version  from Epic Games. WASD Engine finds it by itself.')
    expect(engineStatusText({ id: 'godot', state: 'failed' }, t)).toBe('Could not be installed: ')
  })

  it('draws the progress of a download whose size is known, and of nothing else', () => {
    const bar = (engine: GameEngineView): string | undefined => {
      cleanup()
      const { container } = render(<EngineStatus engine={engine} chosen refusal={undefined} install={vi.fn()} accept={vi.fn()} t={t} />)
      return container.querySelector<HTMLElement>('[aria-hidden="true"] > span')?.style.width
    }
    expect(bar(progress({ phase: 'downloading', receivedBytes: 50, totalBytes: 200 }))).toBe('25%')
    expect(bar(progress({ phase: 'downloading', receivedBytes: 50 }))).toBeUndefined()
    expect(bar(progress({ phase: 'extracting', receivedBytes: 50, totalBytes: 200 }))).toBeUndefined()
    expect(bar(GODOT)).toBeUndefined()
  })

  it('offers what only the player can do, and only for an engine they chose', () => {
    const install = vi.fn()
    const show = (engine: GameEngineView, isChosen: boolean): HTMLElement => {
      cleanup()
      const status = <EngineStatus engine={engine} chosen={isChosen} refusal={undefined} install={install} accept={vi.fn()} t={t} />
      return render(status).container
    }
    const failed: GameEngineView = { id: 'godot', state: 'failed', message: 'No space left.\nFree some.' }
    const xcode: GameEngineView = { id: 'unreal', state: 'missing', needs: 'xcode' }
    const visualStudio: GameEngineView = { id: 'unreal', state: 'missing', needs: 'visualStudio' }
    for (const engine of [failed, UNREAL, xcode, visualStudio]) expect(show(engine, false).querySelector('a, button')).toBeNull()

    show(failed, true)
    // The line is cut after its first lines; the hover text holds all of it.
    expect(screen.getByRole('alert').title).toBe('No space left.\nFree some.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(install).toHaveBeenCalledExactlyOnceWith('godot')

    show(UNREAL, true)
    expect(screen.getByRole('status').hasAttribute('title')).toBe(false)
    const links = [screen.getByRole('link', { name: 'Get it from Epic Games' })]
    show(xcode, true)
    links.push(screen.getByRole('link', { name: 'Get Xcode' }))
    show(visualStudio, true)
    links.push(screen.getByRole('link', { name: 'Get Visual Studio' }))
    expect(links.map(link => [link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')])).toEqual(
      [NEEDS.engine, NEEDS.xcode, NEEDS.visualStudio].map(({ url }) => [url, '_blank', 'noreferrer noopener']),
    )
  })

  it('links Epic\'s license of WASD Engine\'s own build, and accepts it only for the user who chose the engine', () => {
    const accept = vi.fn()
    const show = (engine: GameEngineView, isChosen: boolean): void => {
      cleanup()
      render(<EngineStatus engine={engine} chosen={isChosen} refusal={undefined} install={vi.fn()} accept={accept} t={t} />)
    }
    const agreement: GameEngineView = { id: 'unreal', state: 'missing', needs: 'agreement', terms: TERMS }
    show(agreement, false)
    expect(screen.getByRole('link', { name: 'Read Epic\'s license' }).getAttribute('href')).toBe(TERMS.url)
    expect(screen.queryByRole('button')).toBeNull()
    show(agreement, true)
    fireEvent.click(screen.getByRole('button', { name: 'Accept and install' }))
    expect(accept).toHaveBeenCalledExactlyOnceWith('unreal', '2026-12-10')
    // Once installed, the build keeps its license's link.
    show({ id: 'unreal', state: 'ready', version: '5.9.0', terms: TERMS }, true)
    expect(screen.getByRole('link', { name: 'Read Epic\'s license' }).getAttribute('href')).toBe(TERMS.url)
    expect(screen.queryByRole('button')).toBeNull()
  })

  describe('beside an engine from Epic Games', () => {
    function show(ownBuild: GameEngineOwnBuild, props: { readonly chosen?: boolean; readonly refusal?: string } = {}) {
      const operations = { install: vi.fn(), accept: vi.fn() }
      const { chosen = true, refusal } = props
      const view = render(<EngineStatus engine={EPIC(ownBuild)} chosen={chosen} refusal={refusal} t={t} {...operations} />)
      return { ...view, ...operations, offer: () => screen.queryByRole('group', { name: 'WASD Engine\'s own build' }) }
    }

    it('offers WASD Engine\'s own build with what it changes, its size, and its license, to the user who chose the engine', () => {
      const { offer, accept, install } = show({ state: 'missing', terms: TERMS, downloadBytes: 4_100_000_000 })
      expect(screen.getAllByRole('status').map(status => status.textContent)).toEqual(['Version 5.9.0 installed', en['status.needsAgreementSize'].replace('{size}', '5')])
      const own = within(offer()!)
      expect(own.getByText('Includes MetaHuman Creator. Once installed, it runs all your games instead of the engine from Epic Games. '
        + 'It cannot open C++ projects: for those, you have to set WASD Engine back to Epic\'s engine.')).toBeTruthy()
      // The offer says that the build includes MetaHuman Creator, so the engine's line does not add that the engine lacks it.
      expect(screen.queryByText(en['status.coreDataMissing'])).toBeNull()
      expect(screen.getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([['Read Epic\'s license', TERMS.url]])
      expect(accept).not.toHaveBeenCalled()
      fireEvent.click(own.getByRole('button', { name: 'Accept and install' }))
      expect(accept).toHaveBeenCalledExactlyOnceWith('unreal', '2026-12-10')
      expect(install).not.toHaveBeenCalled()
      cleanup()
      show({ state: 'missing', terms: TERMS }, { chosen: false })
      expect(screen.queryByRole('group')).toBeNull()
      expect(screen.queryByRole('link')).toBeNull()
      expect(screen.getByRole('status').textContent).toBe('Version 5.9.0 installed')
      expect(screen.getByText(en['status.coreDataMissing'])).toBeTruthy()
      cleanup()
      const engine: GameEngineView = { ...EPIC({ state: 'missing', terms: TERMS }), metaHumanCoreData: 'included' }
      render(<EngineStatus engine={engine} chosen refusal={undefined} install={vi.fn()} accept={vi.fn()} t={t} />)
      expect(screen.getByText(en['status.coreDataInstalled'])).toBeTruthy()
    })

    it.each([true, false])('shows how the own build\'s download goes while the engine stays ready, chosen: %s', (isChosen) => {
      const { container, offer } = show({ state: 'installing', terms: TERMS, progress: { phase: 'downloading', receivedBytes: 50, totalBytes: 200 } }, { chosen: isChosen })
      expect(screen.getAllByRole('status').map(status => status.textContent)).toEqual(['Version 5.9.0 installed', 'Downloading… 25%'])
      expect(container.querySelector<HTMLElement>('[aria-hidden="true"] > span')?.style.width).toBe('25%')
      expect(within(offer()!).queryByText(en['ownBuild.description'])).toBeNull()
      expect(screen.getByText(en['status.coreDataMissing'])).toBeTruthy()
      expect(screen.queryByRole('button')).toBeNull()
    })

    it('says why the own build could not be installed or its license accepted, with the engine still ready', () => {
      const failed = show({ state: 'failed', terms: TERMS, message: 'No space left.' })
      expect(within(failed.offer()!).getByRole('alert').textContent).toBe('Could not be installed: No space left.')
      expect(screen.getByRole('status').textContent).toBe('Version 5.9.0 installed')
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(failed.install).toHaveBeenCalledExactlyOnceWith('unreal', true)
      cleanup()
      const refused = show({ state: 'missing', terms: TERMS }, { refusal: 'Reload the page.' })
      expect(within(refused.offer()!).getByRole('alert').textContent).toBe('Could not be installed: Reload the page.')
      expect(screen.getAllByRole('alert')).toHaveLength(1)
      expect(screen.getByRole('button', { name: 'Accept and install' })).toBeTruthy()
    })
  })
})

describe('the introduction\'s step', () => {
  const classNames: EnginesStepProps['classNames'] = {
    content: 'content', copy: 'copy', subtitle: 'subtitle', cards: 'cards', card: 'card', selected: 'selected', cardTop: 'cardTop',
    cardCheckbox: 'cardCheckbox', indicator: 'indicator', cardTitle: 'cardTitle', cardDescription: 'cardDescription',
    primaryAction: 'primaryAction', action: 'action',
  }

  function step(snapshot: EnginesSnapshot, props: Partial<Pick<EnginesStepProps, 'busy' | 'classNames'>> = {}) {
    const store = createSnapshotStore(snapshot)
    const operations = { next: vi.fn(), toggle: vi.fn(), install: vi.fn(), accept: vi.fn() }
    const heading = createRef<HTMLHeadingElement>()
    const element = (busy: boolean) => <EnginesStep {...{} as EnginesStepProps} heading={heading} headingId="title" classNames={classNames} {...props}
      busy={busy} useEngines={bindSnapshotSelector(store)} t={t} {...operations} />
    const view = render(element(props.busy ?? false))
    return { ...view, ...operations, heading, card: (id: GameEngineId) => view.container.querySelector<HTMLElement>(`[data-engine="${id}"]`)! }
  }

  it('shows a card for each engine, with its words and status, under the introduction\'s heading', () => {
    const { heading, card, container } = step(chosen(['unreal']))
    expect(heading.current).toBe(screen.getByRole('heading', { level: 1, name: 'Choose your game engine' }))
    expect(heading.current?.id).toBe('title')
    expect([...container.querySelectorAll('.cards > .card')].map(element => element.querySelector('.cardTitle')?.textContent)).toEqual(['Godot', 'Unreal Engine'])
    expect(within(card('godot')).getByRole('status').textContent).toBe('Installs when you pick it')
    expect(within(card('unreal')).getByRole('link', { name: 'Get it from Epic Games' })).not.toBeNull()
    expect([card('godot'), card('unreal')].map(element => element.classList.contains('selected'))).toEqual([false, true])
    expect(screen.getAllByRole('checkbox').map(box => [box.getAttribute('aria-label'), (box as HTMLInputElement).checked])).toEqual([
      ['Godot', false], ['Unreal Engine', true],
    ])
  })

  it('draws Epic\'s Unreal Engine icon with Epic\'s trademark notice in Epic\'s English, and no notice without that card', () => {
    const { card, container } = step(chosen(null))
    expect(card('unreal').querySelector('img')?.getAttribute('src')).toMatch(/unreal-engine\.png$/u)
    const notice = container.querySelector('p[lang="en"]')
    expect(notice?.textContent).toBe('Unreal®, Unreal Engine®, and the Unreal Engine® logo are trademarks or registered trademarks of Epic Games, Inc. in the United States of America and elsewhere. Other brands or product names are the trademarks of their respective owners.')
    expect([zh, ja, es, fr, de, ru, pt].map(copy => copy['unreal.notice'])).toEqual(Array(7).fill(en['unreal.notice']))
    cleanup()
    expect(step(chosen(null, {}, [GODOT])).container.querySelector('p[lang="en"]')).toBeNull()
    cleanup()
    expect(step(UNREAD).container.querySelector('p[lang="en"]')).toBeNull()
  })

  it('turns an engine on and off with its checkbox, and offers Continue once one is picked', () => {
    const none = step(chosen(null))
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Unreal Engine' }))
    expect(none.toggle).toHaveBeenCalledExactlyOnceWith('unreal')
    cleanup()
    // The pick shows before the Host confirms it.
    const picked = step(chosen(null, { picked: ['godot', 'unreal'] }))
    expect(screen.getAllByRole<HTMLInputElement>('checkbox').map(box => box.checked)).toEqual([true, true])
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(picked.next).toHaveBeenCalledOnce()
    cleanup()
    step(chosen(['godot'], { picked: [] }))
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
  })

  it('puts Continue in the row under the page when the introduction passes one', () => {
    const own = step(chosen(['godot']))
    expect(own.container.querySelector('.primaryAction button')?.textContent).toBe('Continue')
    cleanup()
    const row = step(chosen(['godot']), { classNames: { ...classNames, forward: 'forward' } })
    expect(row.container.querySelector('.forward button')?.textContent).toBe('Continue')
    expect(row.container.querySelector('.primaryAction')).toBeNull()
  })

  it('waits while the introduction saves', () => {
    const { next, toggle } = step(chosen(['godot']), { busy: true })
    const forward = screen.getByRole('button', { name: 'Continue' })
    expect(forward.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(forward)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Unreal Engine' }))
    expect(next).not.toHaveBeenCalled()
    expect(toggle).not.toHaveBeenCalled()
  })

  it('offers no checkbox for an engine that does not run here, and goes on without a pick where none does', () => {
    const windows: GameEngineView = { id: 'unreal', state: 'unsupported' }
    const one = step(chosen(null, {}, [GODOT, windows]))
    expect(screen.getAllByRole('checkbox').map(box => box.getAttribute('aria-label'))).toEqual(['Godot'])
    expect(one.card('unreal').hasAttribute('data-unsupported')).toBe(true)
    expect(one.card('godot').hasAttribute('data-unsupported')).toBe(false)
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
    cleanup()
    const none = step(chosen(null, {}, [{ id: 'godot', state: 'unsupported' }, windows]))
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(none.next).toHaveBeenCalledOnce()
  })

  it('says on the engine\'s card why its license could not be accepted, and still offers to accept it', () => {
    const agreement: GameEngineView = { id: 'unreal', state: 'missing', needs: 'agreement', terms: TERMS }
    const { accept, card } = step(chosen(['unreal'], { refused: { engine: 'unreal', message: 'No space left.' } }, [GODOT, agreement]))
    expect(within(card('unreal')).getByRole('alert').textContent).toBe('Could not be installed: No space left.')
    expect(within(card('godot')).queryByRole('alert')).toBeNull()
    fireEvent.click(within(card('unreal')).getByRole('button', { name: 'Accept and install' }))
    expect(accept).toHaveBeenCalledExactlyOnceWith('unreal', '2026-12-10')
  })

  it('includes Creator data in the same background install and waits for a single acceptance', () => {
    const offer: GameEngineView = { ...AGREEMENT, metaHumanCoreData: 'included', downloadBytes: 9_150_000_000 }
    const { card, install, accept } = step(chosen(['unreal'], {}, [GODOT, offer]))
    expect(within(card('unreal')).getByRole('status').textContent).toContain('about 10 GB')
    expect(within(card('unreal')).getByText('The background download includes MetaHuman Creator Core Data.')).toBeTruthy()
    expect(within(card('unreal')).getByText(en['cloud.tip'])).toBeTruthy()
    expect(within(card('godot')).queryByText(/MetaHuman/u)).toBeNull()
    expect(accept).not.toHaveBeenCalled()
    const buttons = within(card('unreal')).getAllByRole('button')
    expect(buttons.map(button => button.textContent)).toEqual(['Accept and install'])
    fireEvent.click(buttons[0]!)
    expect(accept).toHaveBeenCalledExactlyOnceWith('unreal', TERMS.version)
    expect(install).not.toHaveBeenCalled()
  })

  it('offers WASD Engine\'s own build on the card of an engine from Epic Games, and goes on without it', () => {
    const { card, accept, next } = step(chosen(['unreal'], {}, [GODOT, EPIC({ state: 'missing', terms: TERMS, downloadBytes: 9_150_000_000 })]))
    expect(within(card('unreal')).getAllByRole('status')[1]?.textContent).toContain('about 10 GB')
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(next).toHaveBeenCalledOnce()
    expect(accept).not.toHaveBeenCalled()
    fireEvent.click(within(card('unreal')).getByRole('button', { name: 'Accept and install' }))
    expect(accept).toHaveBeenCalledExactlyOnceWith('unreal', TERMS.version)
  })

  it('leaves Epic sign-in to Settings and lets the player continue with Unreal alone', () => {
    const ready: GameEngineView = { id: 'unreal', state: 'ready', metaHumanCoreData: 'included', metaHumanCloud: 'off' }
    step(chosen(['godot'], {}, [GODOT, ready]))
    expect(screen.queryByText(en['cloud.tip'])).toBeNull()
    cleanup()
    const { next } = step(chosen(['unreal'], {}, [GODOT, ready]))
    expect(screen.getByText(en['cloud.tip'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['cloud.enable'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(next).toHaveBeenCalledOnce()
  })

  it('shows its heading alone before the first view, and says when a pick was not saved', () => {
    const { container } = step(UNREAD)
    expect(container.querySelectorAll('.card')).toHaveLength(0)
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    step(chosen(null, { saveFailed: true }))
    expect(screen.getByRole('alert').textContent).toBe('Your choice could not be saved. Try again.')
  })

  it('goes on without a pick while the engines cannot be read', () => {
    const { container, next } = step({ ...UNREAD, unavailable: true })
    expect(container.querySelectorAll('.card')).toHaveLength(0)
    expect(screen.getByRole('alert').textContent).toBe('The engines could not be loaded. You can go on and choose one later in Settings → General.')
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(next).toHaveBeenCalledOnce()
  })
})

describe('the row in Settings › General', () => {
  function row(snapshot: EnginesSnapshot) {
    const operations = { toggle: vi.fn(), install: vi.fn(), accept: vi.fn(), setMetaHumanCloud: vi.fn(async (_enabled: boolean) => true) }
    const store = createSnapshotStore(snapshot)
    const useEngines = bindSnapshotSelector(store)
    const view = render(<EnginesRow {...{} as EnginesRowProps} useEngines={useEngines} t={t} {...operations} />)
    return { ...view, ...operations, store }
  }
  const switches = () => screen.getAllByRole<HTMLButtonElement>('switch')
    .map(control => ({ label: control.getAttribute('aria-label'), on: control.getAttribute('aria-checked') === 'true', locked: control.disabled, title: control.title }))

  it('shows nothing before the Host\'s first view, and nothing while no plugin provides an engine', () => {
    expect(row(UNREAD).container.childElementCount).toBe(0)
    cleanup()
    expect(row(chosen(null, {}, [])).container.childElementCount).toBe(0)
  })

  it('keeps the last engine on, and turns the others on and off', () => {
    const one = row(chosen(['godot']))
    expect(switches()).toEqual([
      { label: 'Build games with Godot', on: true, locked: true, title: 'One engine stays on.' },
      { label: 'Build games with Unreal Engine', on: false, locked: false, title: '' },
    ])
    fireEvent.click(screen.getByRole('switch', { name: 'Build games with Unreal Engine' }))
    expect(one.toggle).toHaveBeenCalledExactlyOnceWith('unreal')
    cleanup()
    const both = row(chosen(['godot', 'unreal']))
    expect(switches().map(control => [control.on, control.locked])).toEqual([[true, false], [true, false]])
    fireEvent.click(screen.getByRole('switch', { name: 'Build games with Godot' }))
    expect(both.toggle).toHaveBeenCalledExactlyOnceWith('godot')
  })

  it('shows both off before a choice, and turns no engine on that does not run here, but off', () => {
    row(chosen(null))
    expect(switches().map(control => [control.on, control.locked])).toEqual([[false, false], [false, false]])
    cleanup()
    const unsupported: readonly GameEngineView[] = [{ id: 'godot', state: 'ready', version: '4.8' }, { id: 'unreal', state: 'unsupported' }]
    row(chosen(['godot'], {}, unsupported))
    expect(switches().map(control => [control.on, control.locked])).toEqual([[true, true], [false, true]])
    cleanup()
    // As after a profile moved from a Mac to another computer.
    row(chosen(['godot', 'unreal'], {}, unsupported))
    expect(switches().map(control => [control.on, control.locked])).toEqual([[true, false], [true, false]])
  })

  it('shows each engine\'s status with its step, and says when a change was not saved', () => {
    const { container, install } = row(chosen(['godot'], { saveFailed: true }, [{ id: 'godot', state: 'failed', message: 'No space left.' }, UNREAL]))
    expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toEqual(['Could not be installed: No space left.', 'Your choice could not be saved. Try again.'])
    fireEvent.click(within(container.querySelector<HTMLElement>('[data-engine="godot"]')!).getByRole('button', { name: 'Try again' }))
    expect(install).toHaveBeenCalledExactlyOnceWith('godot')
    expect(within(container.querySelector<HTMLElement>('[data-engine="unreal"]')!).queryByRole('link')).toBeNull()
    cleanup()
    row(chosen(['unreal'], { refused: { engine: 'unreal', message: 'No space left.' } }, [GODOT, { id: 'unreal', state: 'missing', needs: 'agreement', terms: TERMS }]))
    expect(screen.getByRole('alert').title).toBe('No space left.')
  })

  it('offers the managed download even when Unreal is the only engine already selected', () => {
    const { accept, install, toggle } = row(chosen(['unreal'], {}, [GODOT, { ...AGREEMENT, metaHumanCoreData: 'included' }]))
    expect(screen.getByRole<HTMLButtonElement>('switch', { name: 'Build games with Unreal Engine' }).disabled).toBe(true)
    expect(screen.getByText(en['status.coreDataDownload'])).toBeTruthy()
    expect(screen.getAllByRole('link').map(link => link.textContent)).toEqual([en['action.readTerms']])
    fireEvent.click(screen.getByRole('button', { name: 'Accept and install' }))
    expect(accept).toHaveBeenCalledExactlyOnceWith('unreal', TERMS.version)
    expect(toggle).not.toHaveBeenCalled()
    expect(install).not.toHaveBeenCalled()
  })

  it('offers WASD Engine\'s own build under an engine from Epic Games that the user builds games with', () => {
    const engines = [GODOT, EPIC({ state: 'missing', terms: TERMS })]
    const { accept, install, toggle } = row(chosen(['unreal'], {}, engines))
    fireEvent.click(within(screen.getByRole('group', { name: en['ownBuild.title'] })).getByRole('button', { name: 'Accept and install' }))
    expect(accept).toHaveBeenCalledExactlyOnceWith('unreal', TERMS.version)
    expect(toggle).not.toHaveBeenCalled()
    expect(install).not.toHaveBeenCalled()
    cleanup()
    row(chosen(['godot'], {}, engines))
    expect(screen.queryByRole('group', { name: en['ownBuild.title'] })).toBeNull()
  })

  it('keeps high-fidelity MetaHumans optional, cancellable and independent of the engine switches', async () => {
    const snapshot = (metaHumanCloud: NonNullable<GameEngineView['metaHumanCloud']>, enabled = true) =>
      chosen(enabled ? ['unreal'] : ['godot'], {}, [GODOT, { id: 'unreal', state: 'ready', metaHumanCoreData: 'included', metaHumanCloud }])
    const { setMetaHumanCloud, store, toggle, install, accept } = row(snapshot('off', false))
    expect(screen.queryByText(en['cloud.title'])).toBeNull()
    act(() => { store.set(snapshot('off')) })
    const section = within(screen.getByRole('group', { name: en['cloud.title'] }))
    expect(section.getByText(/stock MetaHumans.*Epic.*rigging.*up to 8K/u)).toBeTruthy()
    expect(section.getByText(/create characters offline/u)).toBeTruthy()
    expect(setMetaHumanCloud).not.toHaveBeenCalled()
    const press = async (name: string) => { await act(async () => { fireEvent.click(section.getByRole('button', { name })) }) }
    await press('Enable with Epic')
    expect(setMetaHumanCloud).toHaveBeenCalledExactlyOnceWith(true)
    act(() => { store.set(snapshot('connecting')) })
    expect(section.getByRole('status').textContent).toBe(en['cloud.connecting'])
    await press('Cancel')
    act(() => { store.set(snapshot('off')) })
    await press('Enable with Epic')
    act(() => { store.set(snapshot('failed')) })
    expect(section.getByRole('alert').textContent).toBe(en['cloud.failed'])
    await press('Enable with Epic')
    act(() => { store.set(snapshot('on')) })
    expect(section.queryByRole('alert')).toBeNull()
    expect(section.getByRole('status').textContent).toBe(en['cloud.on'])
    await press('Turn off')
    expect(setMetaHumanCloud.mock.calls).toEqual([[true], [false], [true], [true], [false]])
    expect(toggle).not.toHaveBeenCalled()
    expect(install).not.toHaveBeenCalled()
    expect(accept).not.toHaveBeenCalled()
  })

  it('shows a refused change without claiming Epic sign-in or changing the saved setting', async () => {
    const { setMetaHumanCloud } = row(chosen(['unreal'], {}, [{ id: 'unreal', state: 'ready', metaHumanCloud: 'on' }]))
    const request = Promise.withResolvers<boolean>()
    setMetaHumanCloud.mockReturnValueOnce(request.promise)
    const button = screen.getByRole<HTMLButtonElement>('button', { name: en['cloud.disable'] })
    fireEvent.click(button)
    expect(button.disabled).toBe(true)
    await act(async () => { request.resolve(false) })
    expect(screen.getByRole('alert').textContent).toBe(en['save.failed'])
    expect(button.disabled).toBe(false)
    await act(async () => { fireEvent.click(button) })
    expect(setMetaHumanCloud.mock.calls).toEqual([[false], [false]])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the same automatic fallback for every ready build without Creator data', () => {
    const ready: GameEngineView = { id: 'unreal', state: 'ready', version: '5.9.0' }
    const show = (engine: GameEngineView) => {
      cleanup()
      row(chosen(['unreal'], {}, [GODOT, engine]))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByRole('button')).toBeNull()
    }
    show(ready)
    expect(screen.queryByText(/MetaHuman/u)).toBeNull()
    for (const engine of [ready, { ...ready, terms: TERMS }]) {
      show({ ...engine, metaHumanCoreData: 'missing' })
      expect(screen.getByText(/Version 5\.9\.0 installed/u)).toBeTruthy()
      expect(screen.getByText('MetaHuman is unavailable. WASD Engine uses MakeHuman automatically.')).toBeTruthy()
      expect(screen.queryByText(/Epic Games Launcher/u)).toBeNull()
      show({ ...engine, metaHumanCoreData: 'included' })
      expect(screen.getByText('MetaHuman Creator Core Data installed')).toBeTruthy()
      expect(screen.queryByText(/MakeHuman/u)).toBeNull()
    }
  })
})

/** Each engine card in order: its name, what it says under it, whether it is the picked one, and whether it is locked. */
const engineCards = () => screen.getAllByRole<HTMLInputElement>('radio').map((radio) => {
  const text = (attribute: string): string | null | undefined => document.getElementById(radio.getAttribute(attribute) ?? '')?.textContent
  return [text('aria-labelledby'), text('aria-describedby'), radio.checked, radio.matches(':disabled')]
})
describe('the engine of a project that the user creates', () => {
  function create(snapshot: EnginesSnapshot, props: Partial<Pick<NewGameEngineProps, 'engine' | 'busy'>> = {}) {
    const operations = { pick: vi.fn(), install: vi.fn(), accept: vi.fn() }
    const useEngines = bindSnapshotSelector(createSnapshotStore(snapshot))
    const view = render(<NewGameEngine {...{} as NewGameEngineProps} engine={undefined} busy={false} {...props}
      useEngines={useEngines} t={t} {...operations} />)
    return { ...view, ...operations }
  }

  it('is at first the one that the user builds games with, which installs with the project when it is missing', () => {
    create(chosen(null))
    expect(screen.getByRole('group', { name: 'Game engine' })).toBeTruthy()
    expect(engineCards()).toEqual([['Godot', 'Installs when you create the project', true, false], ['Unreal Engine', 'Not installed', false, false]])
    cleanup()
    create(chosen(['unreal'], {}, [{ id: 'godot', state: 'ready', version: '4.8' }, { id: 'unreal', state: 'ready' }]))
    expect(engineCards()).toEqual([['Godot', 'Version 4.8 installed', false, false], ['Unreal Engine', 'Installed', true, false]])
  })

  it.each<[GameEngineView['state'], number]>([['missing', 1], ['failed', 1], ['installing', 0], ['ready', 0]])(
    'installs at once when the user picks one that is %s (%i installations)', (state, installations) => {
      const { pick, install } = create(chosen(['unreal'], {}, [{ id: 'godot', state }, { id: 'unreal', state: 'ready' }]))
      fireEvent.click(screen.getByRole('radio', { name: 'Godot' }))
      expect(pick).toHaveBeenCalledExactlyOnceWith('godot')
      expect(install.mock.calls).toEqual(Array(installations).fill(['godot']))
    })

  it('says on the picked card how its installation goes', () => {
    const says = (godot: GameEngineView): unknown => {
      cleanup()
      create(chosen(['unreal'], {}, [godot, { id: 'unreal', state: 'ready' }]), { engine: 'godot' })
      return engineCards()[0]?.[1]
    }
    // The Host has yet to say that the installation began.
    expect(says(GODOT)).toBe('Installing…')
    expect(says({ id: 'godot', state: 'installing', progress: { phase: 'downloading', receivedBytes: 50, totalBytes: 200 } })).toBe('Downloading… 25%')
    expect(says({ id: 'godot', state: 'ready', version: '4.8' })).toBe('Version 4.8 installed')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows under the cards what only the user can do for the picked engine, and nothing for the other one', () => {
    create(chosen(['godot'], {}, [GODOT, UNREAL]))
    expect(screen.queryByRole('link')).toBeNull()
    cleanup()
    create(chosen(['godot'], {}, [GODOT, UNREAL]), { engine: 'unreal' })
    expect(engineCards()).toEqual([['Godot', 'Installs when you pick it', false, false], ['Unreal Engine', 'Not installed', true, false]])
    expect(screen.getByRole('status').textContent).toBe('Install version 5.9 from Epic Games. WASD Engine finds it by itself.')
    expect(screen.getByRole('link', { name: 'Get it from Epic Games' }).getAttribute('href')).toBe(NEEDS.engine.url)
    cleanup()
    // The pick accepts no license by itself.
    const { accept } = create(chosen(['godot'], { refused: { engine: 'unreal', message: 'No space left.' } }, [GODOT, AGREEMENT]), { engine: 'unreal' })
    expect(screen.getByRole('link', { name: 'Read Epic\'s license' }).getAttribute('href')).toBe(TERMS.url)
    expect(screen.getByRole('alert').textContent).toBe('Could not be installed: No space left.')
    expect(accept).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Accept and install' }))
    expect(accept).toHaveBeenCalledExactlyOnceWith('unreal', '2026-12-10')
  })

  it('offers no other build of a picked engine that runs, and offers it once the engine does not', () => {
    const ownBuild: GameEngineOwnBuild = { state: 'missing', terms: TERMS }
    create(chosen(['unreal'], {}, [GODOT, EPIC(ownBuild)]))
    expect(engineCards()[1]).toEqual(['Unreal Engine', 'Version 5.9.0 installed', true, false])
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    const { accept } = create(chosen(['unreal'], {}, [GODOT, { id: 'unreal', state: 'failed', message: 'It did not compile.', ownBuild }]))
    expect(screen.getByRole('alert').textContent).toBe('Could not be installed: It did not compile.')
    fireEvent.click(screen.getByRole('button', { name: 'Accept and install' }))
    expect(accept).toHaveBeenCalledExactlyOnceWith('unreal', TERMS.version)
  })

  it('says why the picked engine could not be installed, and tries it again', () => {
    const { install } = create(chosen(['godot'], {}, [{ id: 'godot', state: 'failed', message: 'No space left.' }, UNREAL]))
    expect(engineCards()[0]).toEqual(['Godot', 'Could not be installed', true, false])
    expect(screen.getByRole('alert').textContent).toBe('Could not be installed: No space left.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(install).toHaveBeenCalledExactlyOnceWith('godot')
  })

  it('shows each engine\'s logo, with Epic\'s trademark notice under the cards', () => {
    const { container } = create(chosen(['godot']))
    const [godot, unreal] = [...container.querySelectorAll('[data-engine] img')].map(logo => logo.getAttribute('src') ?? '')
    // The test bundle inlines the small SVG file, whose comment names the logo.
    expect(atob(godot?.replace('data:image/svg+xml;base64,', '') ?? '')).toContain('the Godot Engine logo')
    expect(unreal).toMatch(/unreal-engine\.png$/u)
    // The cards' names say which engine they stand for.
    expect(screen.queryAllByRole('img')).toEqual([])
    expect(container.querySelector('p[lang="en"]')?.textContent).toBe(en['unreal.notice'])
  })

  it('is locked while the project is created', () => {
    create(chosen(['godot']), { busy: true })
    expect(engineCards().map(card => card[3])).toEqual([true, true])
  })

  it('is no choice before the Host\'s first view, and where fewer than two engines run', () => {
    expect(create(UNREAD).container.childElementCount).toBe(0)
    cleanup()
    expect(create(chosen(['godot'], {}, [GODOT, { id: 'unreal', state: 'unsupported' }])).container.childElementCount).toBe(0)
  })
})

describe('the engine of a project whose game the user starts', () => {
  /** The choice in a stand-in for Start developing's dialog, which shows each engine that the choice asks it to show. */
  function start(saved?: GameEngineId, save: StartEngineProps['pickForProject'] = async () => true) {
    const operations = { reread: vi.fn(), pickForProject: vi.fn(save), install: vi.fn(), accept: vi.fn() }
    const shows: (string | undefined)[] = []
    const useEngines = bindSnapshotSelector(createSnapshotStore(chosen(['godot'], {}, [{ id: 'godot', state: 'ready' }, { id: 'unreal', state: 'missing' }])))
    const props = { ...{} as StartEngineProps, projectDir: '/games/Racer', useEngines, t, ...operations }
    function Dialog() {
      const [picked, setPicked] = useState<string>()
      const show = useCallback((engine: string | undefined): void => {
        shows.push(engine)
        setPicked(engine)
      }, [])
      return <StartEngine {...props} engine={picked ?? saved} show={show} />
    }
    return { ...render(<Dialog />), ...operations, shows }
  }
  const picked = () => screen.getAllByRole<HTMLInputElement>('radio').map(radio => radio.checked)
  const pick = (name: string): void => { fireEvent.click(screen.getByRole('radio', { name })) }
  const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) }) }

  it('is the one that the dialog shows, and none without one', () => {
    start()
    expect(picked()).toEqual([false, false])
    cleanup()
    start('unreal')
    expect(picked()).toEqual([false, true])
  })

  it('has the dialog show a pick at once, saves it with the project, which installs it, and then the project is read again', async () => {
    const saving = Promise.withResolvers<boolean>()
    const { pickForProject, reread, shows } = start('godot', () => saving.promise)
    pick('Unreal Engine')
    expect(shows).toEqual(['unreal'])
    expect(pickForProject).toHaveBeenCalledExactlyOnceWith('/games/Racer', 'unreal')
    expect(engineCards()[1]).toEqual(['Unreal Engine', 'Installing…', true, false])
    expect(reread).not.toHaveBeenCalled()
    saving.resolve(true)
    await settle()
    expect(reread).toHaveBeenCalledOnce()
    expect(picked()).toEqual([false, true])
  })

  it('has the dialog show the project\'s engine again when the pick could not be saved, which it says until the next pick', async () => {
    const { pickForProject, reread, shows } = start('godot', async () => false)
    pick('Unreal Engine')
    await settle()
    expect(shows).toEqual(['unreal', undefined])
    expect(picked()).toEqual([true, false])
    expect(screen.getByRole('alert').textContent).toBe('Your choice could not be saved. Try again.')
    expect(reread).not.toHaveBeenCalled()
    pickForProject.mockResolvedValue(true)
    pick('Unreal Engine')
    expect(screen.queryByRole('alert')).toBeNull()
    await settle()
    expect(picked()).toEqual([false, true])
  })

  it('stays the newer pick when an older one could not be saved', async () => {
    const first = Promise.withResolvers<boolean>()
    const { pickForProject, shows } = start(undefined)
    pickForProject.mockImplementationOnce(() => first.promise)
    pick('Unreal Engine')
    pick('Godot')
    first.resolve(false)
    await settle()
    expect(shows).toEqual(['unreal', 'godot'])
    expect(picked()).toEqual([true, false])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('leaves the dialog alone once it closed, also when a pick could not be saved after that', async () => {
    const saving = Promise.withResolvers<boolean>()
    const { reread, shows, unmount } = start('godot', () => saving.promise)
    pick('Unreal Engine')
    unmount()
    saving.resolve(false)
    await settle()
    expect(shows).toEqual(['unreal'])
    expect(reread).not.toHaveBeenCalled()
  })
})

describe('the copy', () => {
  it('keeps the export disclosure when the download size arrives in each language', () => {
    for (const dictionary of [en, zh, ja, es, fr, de, ru, pt]) {
      expect(dictionary['status.needsAgreementSize']).toContain(dictionary['status.needsAgreement'])
    }
  })

  it('has every key in every language with the same placeholders', () => {
    const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/gu)].map(match => match[1] as string).sort()
    for (const dictionary of [zh, ja, es, fr, de, ru, pt]) {
      expect(Object.keys(dictionary).sort()).toEqual(Object.keys(en).sort())
      for (const [key, text] of Object.entries(en)) {
        expect(placeholders(dictionary[key as keyof typeof en]), key).toEqual(placeholders(text))
      }
    }
  })
})
