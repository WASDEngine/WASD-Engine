// @vitest-environment jsdom
/**
 * The Launch page tab's page: a live game's page as the site shows it, under a bar with Reload, the page's address, and
 * Open launch page; the game's Web build playing in the site's frame, from the latest version or an earlier one, started
 * only by Play, and kept while the tab is hidden or the site cannot be read; the page before the first release; the
 * site's page for a game taken down; the project's record while the site cannot be read; and a new read on Reload, bound
 * to the tab's refresh command, after each change, when the tab shows again, and while a build waits for its malware scan.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dateText, launchFolder, sizeText, type LaunchPageRead } from '../src/client/launch-view.ts'
import { LaunchPageTabTitle } from '../src/client/LaunchPageTab.tsx'
import { en } from '../src/client/locales.ts'
import { artHue } from '../src/client/SitePage.tsx'
import type { WasdLaunchGame, WasdPublishedPage, WasdVisibilityChange } from '../src/types.ts'
import { FOLDER, GAME, LIVE, PAGE_URL, renderLaunchTab, SESSION, t } from './launch-tab-fixture.client.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const preview = renderLaunchTab

/**
 * The sandbox the site gives every game's frame, without its dialogs, which would hold the app's window; a game served
 * from an origin of its own also keeps that origin.
 */
const SANDBOX = 'allow-scripts allow-pointer-lock allow-popups allow-popups-to-escape-sandbox allow-forms allow-downloads allow-orientation-lock allow-presentation'

/** The page as the site shows it, without the controls under it. */
const page = () => within(screen.getByRole('region', { name: en['launch.tabTitle'] }))

async function press(name: string): Promise<void> {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
}

const frame = (): HTMLIFrameElement | null => document.querySelector('iframe')

describe('Launch page tab', () => {
  it('says so when the Session has no folder', () => {
    preview()
    expect(screen.getByText(en['launch.noFolder'])).toBeTruthy()
  })

  it('reads the Workspace\'s folder when the Session names none', async () => {
    const { readPage } = preview({ workspace: FOLDER })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    expect(readPage).toHaveBeenCalledWith(FOLDER)
    expect(launchFolder('/games/a', '/games/b')).toBe('/games/a')
    expect(launchFolder(undefined, '/games/b')).toBe('/games/b')
    expect(launchFolder(undefined, undefined)).toBeUndefined()
  })

  it('reads and changes the game of the folder the Session works in, such as its own Git worktree, not of the one it started in', async () => {
    const worktree = `${FOLDER}/.worktrees/faster-cars`
    const { readPage, setVisibility } = preview({ cwd: FOLDER, workingDirectory: worktree })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    expect(readPage.mock.calls).toEqual([[worktree]])
    fireEvent.click(screen.getByRole('radio', { name: en['share.isPrivate'] }))
    await press(en['launch.makePrivate'])
    expect(setVisibility).toHaveBeenCalledExactlyOnceWith(worktree, 'game-1', 'private')
  })

  it('shows a live game\'s page as the site does, and copies and opens its link', async () => {
    const { copyText, openPage } = preview({ cwd: FOLDER })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    expect(document.body.textContent).toContain('Explore / A game by you')
    expect(screen.getByText(GAME.description ?? '')).toBeTruthy()
    expect(page().queryByText(en['launch.site.privateLink'])).toBeNull()
    // The address as a browser's bar shows it.
    expect(screen.getByTitle(PAGE_URL).textContent).toBe('site.test/games/neon-drift-ab12')
    // The player with the game's picture, the latest version under it, and its Web build's size.
    expect(document.querySelector(`img[src="${GAME.imageUrl}"]`)).toBeTruthy()
    expect(document.querySelector(`img[src="${GAME.animationUrl}"]`)).toBeTruthy()
    expect(screen.getByText('Version 3 · Dec 3, 2026')).toBeTruthy()
    expect(screen.getByText('42.3 MB')).toBeTruthy()
    // Install with the builds that passed the malware scan.
    expect(screen.getByText(en['launch.site.install'])).toBeTruthy()
    expect(page().getByText(en['desktop.windows'])).toBeTruthy()
    expect(screen.getByText('78.0 MB')).toBeTruthy()
    expect(page().queryByText(en['desktop.macos'])).toBeNull()
    expect(screen.getByRole('heading', { name: '4 comments' })).toBeTruthy()
    // The releases, newest first, with their labels and notes.
    expect(screen.getByText('3 versions')).toBeTruthy()
    expect(screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual(['Version 3', 'Version 2', 'Version 1'])
    expect(screen.getByText('03 / Dec 3, 2026')).toBeTruthy()
    expect(screen.getByText('01 / Nov 9, 2026')).toBeTruthy()
    expect(screen.getByText(en['launch.site.latest'])).toBeTruthy()
    expect(screen.getByText(en['launch.site.desktopOnly'])).toBeTruthy()
    expect(screen.getByText('Faster cars at night.')).toBeTruthy()
    await press(en['launch.site.copyLink'])
    expect(copyText).toHaveBeenCalledWith(PAGE_URL)
    expect(screen.getByRole('button', { name: en['launch.copied'] })).toBeTruthy()
    await press(en['launch.openPage'])
    expect(openPage).toHaveBeenCalledWith(SESSION, PAGE_URL)
  })

  it('says for two seconds whether the link was copied', async () => {
    vi.useFakeTimers()
    const { copyText } = preview({ cwd: FOLDER })
    const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
    await pass(0)
    for (const [copied, label] of [[false, 'launch.copyFailed'], [true, 'launch.copied']] as const) {
      copyText.mockResolvedValueOnce(copied)
      await press(en['launch.site.copyLink'])
      await pass(1999)
      expect(screen.getByRole('button', { name: en[label] })).toBeTruthy()
      await pass(1)
      expect(screen.getByRole('button', { name: en['launch.site.copyLink'] })).toBeTruthy()
    }
  })

  it('shows a game\'s preview over its picture once it has loaded, and its title when the picture fails', async () => {
    preview({ cwd: FOLDER })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    const picture = (url: string | undefined) => document.querySelector(`img[src="${url}"]`)!
    expect(picture(GAME.animationUrl).hasAttribute('data-loaded')).toBe(false)
    fireEvent.load(picture(GAME.animationUrl))
    expect(picture(GAME.animationUrl).hasAttribute('data-loaded')).toBe(true)
    expect(document.querySelector('[data-hue]')).toBeNull()
    fireEvent.error(picture(GAME.imageUrl))
    expect(document.querySelector('[data-hue]')?.textContent).toBe('Neon Drift')
  })

  it('plays the latest Web build in the site\'s frame, an earlier version from its row, and stops', async () => {
    preview({ cwd: FOLDER })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await press('Play Neon Drift')
    expect(frame()?.getAttribute('src')).toBe('https://games.test/neon/3/index.html')
    expect(frame()?.getAttribute('sandbox')).toBe(`${SANDBOX} allow-same-origin`)
    expect(frame()?.getAttribute('allow')).toBe('fullscreen; autoplay; gamepad; clipboard-write; screen-wake-lock; xr-spatial-tracking')
    expect(frame()?.title).toBe('Neon Drift')
    expect(screen.getByText(en['launch.site.playing'])).toBeTruthy()
    // The desktop-only version has no Play.
    expect(screen.queryByRole('button', { name: 'Play version 2' })).toBeNull()
    await press('Play version 1')
    expect(frame()?.getAttribute('src')).toBe('https://games.test/neon/1/index.html')
    expect(screen.getByText('Version 1 · Nov 9, 2026')).toBeTruthy()
    expect(screen.getByText('28.6 MB')).toBeTruthy()
    await press(en['launch.site.stop'])
    expect(frame()).toBeNull()
    expect(screen.getByRole('button', { name: 'Play Neon Drift, version 1' })).toBeTruthy()
  })

  it('asks for full screen for the game, which goes on in the tab when the window refuses', async () => {
    preview({ cwd: FOLDER })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await press('Play Neon Drift')
    const playing = frame()!
    const requestFullscreen = vi.fn(() => Promise.reject(new TypeError('Permissions check failed')))
    Object.assign(playing, { requestFullscreen })
    await press(en['launch.site.fullScreen'])
    expect(requestFullscreen).toHaveBeenCalledOnce()
    expect(frame()).toBe(playing)
  })

  it('keeps the keyboard with the game as the site\'s player does, unless the user is busy outside the player', async () => {
    preview({ cwd: FOLDER })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await press('Play Neon Drift')
    const playing = frame()!
    const game = playing.contentWindow!
    const focus = vi.spyOn(game, 'focus').mockImplementation(() => {})
    const posted = vi.spyOn(game, 'postMessage').mockImplementation(() => {})
    // A game that loads while the user works outside the player leaves the focus there.
    screen.getByRole('button', { name: en['launch.reload'] }).focus()
    fireEvent.load(playing)
    expect(focus).not.toHaveBeenCalled()
    // The Play that the user pressed left the page, so the game's page takes the focus once it loads, through its window.
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.load(playing)
    expect(focus).toHaveBeenCalledOnce()
    // Filling the screen gives the game's page the focus too.
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => playing })
    try {
      fireEvent(document, new Event('fullscreenchange'))
    } finally {
      Reflect.deleteProperty(document, 'fullscreenElement')
    }
    expect(focus).toHaveBeenCalledTimes(2)
    // A press on the frame element that reaches the tab gives the focus to the game's page, not to the element.
    expect(fireEvent.mouseDown(playing)).toBe(false)
    expect(focus).toHaveBeenCalledTimes(3)
    // A key that reaches the tab while the element holds the focus goes to the game, and Space does not scroll the tab.
    playing.focus()
    expect(document.activeElement).toBe(playing)
    expect(fireEvent.keyDown(playing, { key: ' ', code: 'Space' })).toBe(false)
    const key = { type: 'wasd-engine:key', event: 'keydown', key: ' ', code: 'Space', repeat: false, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }
    expect(posted).toHaveBeenLastCalledWith(key, 'https://games.test')
    expect(focus).toHaveBeenCalledTimes(4)
    expect(fireEvent.keyUp(playing, { key: ' ', code: 'Space' })).toBe(true)
    expect(posted).toHaveBeenLastCalledWith({ ...key, event: 'keyup' }, 'https://games.test')
    // Shortcuts with Command or Control, and Tab, stay the app's.
    for (const init of [{ key: 'r', metaKey: true }, { key: 'r', ctrlKey: true }, { key: 'Tab' }]) fireEvent.keyDown(playing, init)
    expect(posted).toHaveBeenCalledTimes(2)
    // A key elsewhere in the tab is none of the game's.
    fireEvent.keyDown(screen.getByRole('button', { name: en['launch.reload'] }), { key: ' ' })
    expect(posted).toHaveBeenCalledTimes(2)
    // A stopped game hears no more keys.
    await press(en['launch.site.stop'])
    fireEvent.keyDown(playing, { key: 'ArrowUp' })
    expect(posted).toHaveBeenCalledTimes(2)
  })

  it('addresses keys to a game served from the app\'s own origin, which has an origin of none, as any origin', async () => {
    const playUrl = `${window.location.origin}/games/neon/3/index.html`
    preview({ cwd: FOLDER, reads: [{ view: { ...LIVE, game: { ...GAME, releases: [{ version: 3, web: true, playUrl }] } } }] })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await press('Play Neon Drift')
    const playing = frame()!
    vi.spyOn(playing.contentWindow!, 'focus').mockImplementation(() => {})
    const posted = vi.spyOn(playing.contentWindow!, 'postMessage').mockImplementation(() => {})
    playing.focus()
    fireEvent.keyDown(playing, { key: 'ArrowLeft', code: 'ArrowLeft' })
    expect(posted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: 'ArrowLeft' }), '*')
  })

  it('plays a version that is pressed as soon as its page shows', async () => {
    preview({ cwd: FOLDER })
    // Runs right after the page is in the document, before React runs the effects of that render.
    await waitFor(() => { fireEvent.click(screen.getByRole('button', { name: 'Play Neon Drift' })) })
    expect(frame()).not.toBeNull()
  })

  it('starts over at the latest version once the game has a new version or another link', async () => {
    const next: WasdLaunchGame = {
      ...GAME, version: 4, releases: [{ version: 4, web: true, playUrl: 'https://games.test/neon/4/index.html' }, ...GAME.releases ?? []],
    }
    const moved: WasdLaunchGame = { ...next, url: `${PAGE_URL}-k3v9q2x7m4p8`, visibility: 'private' }
    const { revision } = preview({ cwd: FOLDER, reads: [LIVE.game, next, moved].map(game => ({ view: { ...LIVE, game } })) })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    for (const news of ['version', 'link']) {
      await press('Play version 1')
      expect(frame()?.getAttribute('src'), news).toBe('https://games.test/neon/1/index.html')
      await act(async () => { revision.set(revision.getSnapshot() + 1) })
      expect(frame(), news).toBeNull()
      await press('Play Neon Drift')
      expect(frame()?.getAttribute('src'), news).toBe('https://games.test/neon/4/index.html')
    }
  })

  it('plays a game served from the app\'s own origin without that origin, so it cannot reach the app\'s page', async () => {
    // An address without an origin loads from the app's too.
    for (const playUrl of [`${window.location.origin}/games/neon/3/index.html`, '/games/neon/3/index.html']) {
      const game: WasdLaunchGame = { ...GAME, releases: [{ version: 3, web: true, playUrl }] }
      preview({ cwd: FOLDER, reads: [{ view: { ...LIVE, game } }] })
      await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
      await press('Play Neon Drift')
      expect(frame()?.getAttribute('src')).toBe(playUrl)
      expect(frame()?.getAttribute('sandbox')).toBe(SANDBOX)
      cleanup()
    }
  })

  it('shows a private game\'s label, and its title on the site\'s gradient without a picture', async () => {
    const bare: WasdLaunchGame = { id: 'game-1', title: 'Neon Drift', url: PAGE_URL, visibility: 'private', version: 3, releases: GAME.releases ?? [] }
    preview({ cwd: FOLDER, reads: [{ view: { state: 'published', game: bare, source: { kind: 'site' }, releasing: false } }] })
    await page().findByText(en['launch.site.privateLink'])
    // The site picks the gradient from the CRC-32 of the title's UTF-8 bytes, as Python's zlib.crc32 computes it.
    expect(document.querySelector('[data-hue]')?.getAttribute('data-hue')).toBe('2')
    expect([artHue('Neon Drift'), artHue('霓虹漂移'), artHue('A')]).toEqual([2, 0, 3])
    expect(screen.queryByText(en['launch.site.install'])).toBeNull()
    expect(screen.getByRole('heading', { name: en['launch.site.comments'] })).toBeTruthy()
  })

  it('credits ACE Music with its link under the player of a game that credits it, also while the game plays', async () => {
    const credit = (): Element | null => document.querySelector('[data-ace-music-credit="launch"]')
    preview({ cwd: FOLDER })
    await screen.findByText(en['launch.site.install'])
    expect(credit()).toBeNull()
    cleanup()
    preview({ cwd: FOLDER, reads: [{ view: { ...LIVE, game: { ...GAME, aceMusic: true } } }] })
    await screen.findByText(en['launch.site.install'])
    expect(credit()?.textContent).toBe('Music may be composed with ACE Music')
    expect(page().getByRole('link', { name: 'ACE Music' }).getAttribute('href')).toBe('https://acemusic.ai')
    await press('Play Neon Drift')
    expect(document.querySelector('iframe')).toBeTruthy()
    expect(credit()?.textContent).toBe('Music may be composed with ACE Music')
  })

  it('says that a page has no comments only when the site counted none, and before the first release', async () => {
    const { comments: _comments, ...uncounted } = GAME
    preview({ cwd: FOLDER, reads: [{ view: { ...LIVE, game: uncounted } }] })
    await screen.findByText(en['launch.site.commentsOnSite'])
    expect(screen.getByRole('heading', { name: en['launch.site.comments'] })).toBeTruthy()
    expect(screen.queryByText(en['launch.site.noComments'])).toBeNull()
    cleanup()
    preview({ cwd: FOLDER, reads: [{ view: { ...LIVE, game: { ...GAME, comments: 0 } } }] })
    await screen.findByText(en['launch.site.noComments'])
    expect(screen.queryByText(en['launch.site.commentsOnSite'])).toBeNull()
    cleanup()
    preview({ cwd: FOLDER, reads: [{ view: { state: 'unpublished', title: 'Neon Drift', releasing: false } }] })
    await screen.findByText(en['launch.site.noComments'])
  })

  it('shows how the page will look before the first release, and that the game left the site before', async () => {
    preview({ cwd: FOLDER, reads: [{ view: { state: 'unpublished', title: 'Neon Drift', releasing: false } }] })
    await screen.findByText(en['launch.previewDraft'])
    expect(screen.getByRole('heading', { level: 1, name: 'Neon Drift' })).toBeTruthy()
    expect(screen.getByText(en['launch.site.noReleases'])).toBeTruthy()
    expect(screen.getByText(en['launch.noAddress'])).toBeTruthy()
    expect(screen.getByRole('button', { name: en['launch.openPage'] }).hasAttribute('disabled')).toBe(true)
    expect(screen.queryByRole('button', { name: en['launch.site.copyLink'] })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Play Neon Drift' })).toBeNull()
    cleanup()
    preview({ cwd: FOLDER, reads: [{ view: { state: 'unpublished', removed: 'Neon Drift', releasing: true } }] })
    await page().findByText(t('launch.removed', { title: 'Neon Drift' }))
    expect(screen.getByRole('heading', { level: 1, name: en['launch.site.untitled'] })).toBeTruthy()
  })

  it('shows the site\'s page for a game WASD Engine took down', async () => {
    preview({ cwd: FOLDER, reads: [{ view: { state: 'taken-down', title: 'Neon Drift', releasing: false } }] })
    await screen.findByText(t('launch.takenDown', { title: 'Neon Drift' }))
    expect(screen.getByRole('heading', { level: 1, name: en['launch.site.takenDownTitle'] })).toBeTruthy()
    expect(screen.getByText(en['launch.site.lookingTitle'])).toBeTruthy()
  })

  it('says when the page shows the project\'s record', async () => {
    const recorded: WasdLaunchGame = { id: 'game-1', title: 'Neon Drift', url: PAGE_URL, visibility: 'private', version: 3 }
    preview({ cwd: FOLDER, reads: [{ view: { state: 'published', game: recorded, source: { kind: 'signed-out' }, releasing: false } }] })
    await screen.findByText(en['launch.signedOut'])
    expect(screen.getByText('Version 3 is live.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Play Neon Drift' })).toBeNull()
    cleanup()
    const source = { kind: 'unreachable', message: 'The site did not answer.' } as const
    preview({ cwd: FOLDER, reads: [{ view: { state: 'published', game: recorded, source, releasing: false } }] })
    await screen.findByText(t('launch.unreachable', { message: 'The site did not answer.' }))
  })

  it('says why the project\'s link to its game cannot be read, and shows a link that is no address as it is', async () => {
    preview({ cwd: FOLDER, reads: [{ view: { state: 'unreadable', message: 'The file is damaged.' } }] })
    expect((await screen.findByRole('alert')).textContent).toBe(t('launch.unreadable', { message: 'The file is damaged.' }))
    cleanup()
    preview({ cwd: FOLDER, reads: [{ view: { ...LIVE, game: { ...GAME, url: 'neon-drift-ab12' } } }] })
    expect((await screen.findByTitle('neon-drift-ab12')).textContent).toBe('neon-drift-ab12')
  })

  it('reads the page again on Reload, after each launch page change, and after a failed read on Try again', async () => {
    const { readPage, refresh, revision, bindCommands } = preview({
      cwd: FOLDER,
      reads: [{ error: 'The Host is not reachable.' }, { view: { state: 'unpublished', releasing: true } }, { view: LIVE }],
    })
    await screen.findByText('Could not read the launch page. The Host is not reachable.')
    await press(en['launch.retry'])
    await screen.findByText(en['launch.releasing'])
    act(() => { revision.set(revision.getSnapshot() + 1) })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await press(en['launch.reload'])
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => { expect(readPage).toHaveBeenCalledTimes(4) })
    // The tab's refresh command reads the page again, as Reload does.
    expect(bindCommands).toHaveBeenCalledWith({ refresh })
  })

  /** The page as the project recorded it, while the site cannot be read. */
  const RECORDED: WasdPublishedPage = {
    state: 'published', game: { id: 'game-1', title: 'Neon Drift', url: PAGE_URL, visibility: 'public', version: 3 },
    source: { kind: 'unreachable', message: 'The site did not answer.' }, releasing: false,
  }
  const UNREACHABLE: LaunchPageRead = { view: RECORDED }

  it('keeps a game that plays while the tab is hidden, reads nothing then, and reads the page again when it shows', async () => {
    const { readPage, revision, setVisible } = preview({
      cwd: FOLDER, reads: [{ view: LIVE }, { view: { ...LIVE, game: { ...GAME, comments: 5 } } }, UNREACHABLE, { error: 'The Host is not reachable.' }, UNREACHABLE],
    })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await press('Play Neon Drift')
    const playing = frame()
    expect(playing).not.toBeNull()
    const shown = async () => { await act(async () => { setVisible(true) }) }
    setVisible(false)
    act(() => { revision.set(revision.getSnapshot() + 1) })
    expect(readPage).toHaveBeenCalledTimes(1)
    expect(frame()).toBe(playing)
    await shown()
    expect(readPage).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('heading', { name: '5 comments' })).toBeTruthy()
    expect(frame()).toBe(playing)
    // Nothing changed meanwhile: a read that learns nothing newer leaves the page and the game as they are.
    for (const reads of [3, 4]) {
      setVisible(false)
      await shown()
      expect(readPage).toHaveBeenCalledTimes(reads)
      expect(screen.getByRole('heading', { name: '5 comments' })).toBeTruthy()
      expect(frame()).toBe(playing)
    }
    // After a change, the page shows what the read found, once no game plays in it.
    setVisible(false)
    act(() => { revision.set(revision.getSnapshot() + 1) })
    await shown()
    expect(frame()).toBe(playing)
    await press(en['launch.site.stop'])
    setVisible(false)
    await shown()
    expect(screen.getByText(t('launch.unreachable', { message: 'The site did not answer.' }))).toBeTruthy()
  })

  it.each(['the answer', 'the Host\'s news'])('goes on with a game through a change of who can find it and reads that are cut off, when %s comes first', async (first) => {
    const own: WasdPublishedPage = { ...LIVE, game: { ...GAME, visibility: 'private' } }
    const { revision, setVisibility, setVisible } = preview({ cwd: FOLDER, reads: [{ view: own }, UNREACHABLE] })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await press('Play Neon Drift')
    const playing = frame()
    const changing = Promise.withResolvers<WasdVisibilityChange>()
    setVisibility.mockReturnValueOnce(changing.promise)
    fireEvent.click(screen.getByRole('radio', { name: en['share.onExplore'] }))
    await press(en['share.confirmExplore'])
    const answer = () => { changing.resolve({ ok: true, view: LIVE }) }
    const news = () => { revision.set(revision.getSnapshot() + 1) }
    for (const happens of first === 'the answer' ? [answer, news] : [news, answer]) {
      await act(async () => { happens() })
      expect(frame()).toBe(playing)
    }
    expect(screen.getByText(t('launch.nowPublic', { title: 'Neon Drift' }))).toBeTruthy()
    setVisible(false)
    await act(async () => { setVisible(true) })
    expect(frame()).toBe(playing)
  })

  it('tells of a release that starts and ends while the site cannot be read, beside a game that plays', async () => {
    const releasing: LaunchPageRead = { view: { ...RECORDED, releasing: true } }
    const { revision } = preview({ cwd: FOLDER, reads: [{ view: LIVE }, releasing, UNREACHABLE] })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await press('Play Neon Drift')
    const playing = frame()
    for (const runs of [true, false]) {
      await act(async () => { revision.set(revision.getSnapshot() + 1) })
      expect(screen.queryByText(en['launch.releasingUpdate']) !== null).toBe(runs)
      expect(frame()).toBe(playing)
    }
  })

  it('ends a game with the page that it plays in, as on signing out, and starts it again only with Play', async () => {
    const { revision } = preview({ cwd: FOLDER, reads: [{ view: LIVE }, { view: { ...RECORDED, source: { kind: 'signed-out' } } }, { view: LIVE }] })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await press('Play Neon Drift')
    expect(frame()).not.toBeNull()
    await act(async () => { revision.set(revision.getSnapshot() + 1) })
    expect(screen.getByText(en['launch.signedOut'])).toBeTruthy()
    expect(frame()).toBeNull()
    await act(async () => { revision.set(revision.getSnapshot() + 1) })
    expect(frame()).toBeNull()
    await press('Play Neon Drift')
    expect(frame()).not.toBeNull()
  })

  it('reads the page every 30 s while a build waits for its malware scan and the tab shows, and keeps the page when a read fails', async () => {
    vi.useFakeTimers()
    const clean: WasdLaunchGame = { ...GAME, downloads: [{ platform: 'windows', status: 'clean' }, { platform: 'macos', status: 'clean', bytes: 90_000_000 }] }
    const { readPage, setVisible } = preview({
      cwd: FOLDER, reads: [{ view: LIVE }, UNREACHABLE, { error: 'The Host is not reachable.' }, { view: LIVE }, { view: LIVE }, { view: { ...LIVE, game: clean } }],
    })
    const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
    await pass(0)
    expect(page().queryByText(en['desktop.macos'])).toBeNull()
    await pass(29_999)
    expect(readPage).toHaveBeenCalledTimes(1)
    await pass(1)
    expect(readPage).toHaveBeenCalledTimes(2)
    expect(page().getByText(en['desktop.windows'])).toBeTruthy()
    await pass(30_000)
    expect(readPage).toHaveBeenCalledTimes(3)
    await pass(30_000)
    expect(readPage).toHaveBeenCalledTimes(4)
    expect(page().getByText(en['desktop.windows'])).toBeTruthy()
    // A hidden tab waits; it reads when it shows, then every 30 s again until the scan is done.
    setVisible(false)
    await pass(120_000)
    expect(readPage).toHaveBeenCalledTimes(4)
    setVisible(true)
    await pass(0)
    expect(readPage).toHaveBeenCalledTimes(5)
    await pass(30_000)
    expect(readPage).toHaveBeenCalledTimes(6)
    expect(page().getByText(en['desktop.macos'])).toBeTruthy()
    await pass(120_000)
    expect(readPage).toHaveBeenCalledTimes(6)
  })

  it('writes sizes and dates as the site does', () => {
    expect(sizeText(512, t)).toBe('1 KB')
    expect(sizeText(740 * 1024, t)).toBe('740 KB')
    expect(sizeText(1023.6 * 1024, t)).toBe('1.0 MB')
    expect(sizeText(99.96 * 1024 * 1024, t)).toBe('100 MB')
    expect(sizeText(310 * 1024 * 1024, t)).toBe('310 MB')
    expect(sizeText(999.6 * 1024 * 1024, t)).toBe('1.0 GB')
    expect(sizeText(1.1 * 1024 ** 3, t)).toBe('1.1 GB')
    expect(dateText('2026-11-09T10:00:00Z', t)).toBe('Nov 9, 2026')
    // The site counts days in UTC, wherever the computer is.
    expect(dateText('2026-11-09T00:30:00Z', t)).toBe('Nov 9, 2026')
    expect(dateText('2026-11-09T23:30:00Z', t)).toBe('Nov 9, 2026')
    expect(dateText('soon', t)).toBeUndefined()
  })

  it('names the tab in its chip', () => {
    render(<LaunchPageTabTitle t={t} />)
    expect(screen.getByText(en['launch.tabTitle'])).toBeTruthy()
  })
})
