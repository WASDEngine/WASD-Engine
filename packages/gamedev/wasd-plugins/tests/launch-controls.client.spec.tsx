// @vitest-environment jsdom
/**
 * The Launch page tab's controls, in a bar under the page: before a game's first release, the two ways to publish it,
 * whose buttons ask the Session's agent; a live game's choice between Explore and a private link, which changes only once
 * the user confirms and shows its result in the page above, and why a change did not happen, each until the page tells of
 * something newer; the latest version's builds, out of the way while the user confirms a change; and a request for a new
 * version. The choice and the request are closed while the page is the project's record or a release runs. While the
 * agent is not done with a request, the bar says that it was asked and sends no other.
 */
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { LaunchPageRead } from '../src/client/launch-view.ts'
import { en } from '../src/client/locales.ts'
import type { WasdLaunchGame, WasdLaunchPageView, WasdPublishedPage, WasdVisibilityChange } from '../src/types.ts'
import { FOLDER, GAME, LIVE, PAGE_URL, renderLaunchTab, SESSION, t } from './launch-tab-fixture.client.tsx'

afterEach(() => { cleanup() })

/** The page of {@link LIVE}'s game made private, which gives it a new link. */
const PRIVATE: WasdPublishedPage = { ...LIVE, game: { ...GAME, url: `${PAGE_URL}-k3v9q2x7m4p8`, visibility: 'private' } }

/** The page of {@link LIVE}'s game as the project recorded it, while the site cannot be read. */
const RECORDED: WasdPublishedPage = {
  ...LIVE, game: { id: 'game-1', title: 'Neon Drift', url: PAGE_URL, visibility: 'public', version: 3 }, source: { kind: 'unreachable', message: 'The site did not answer.' },
}

/** The bar of controls. */
const bar = () => within(screen.getByRole('region', { name: en['launch.controls'] }))

/** Wait until the page was read and the bar of controls shows the text. */
async function barShows(text: string): Promise<void> {
  await within(await screen.findByRole('region', { name: en['launch.controls'] })).findByText(text)
}

async function press(name: string): Promise<void> {
  await act(async () => { fireEvent.click(bar().getByRole('button', { name })) })
}

async function choose(name: string): Promise<void> {
  await act(async () => { fireEvent.click(bar().getByRole('radio', { name })) })
}

/** Something changed on this computer, so the tab reads its page again. */
async function changes(revision: SnapshotStore<number>): Promise<void> {
  await act(async () => { revision.set(revision.getSnapshot() + 1) })
}

/**
 * Make {@link LIVE}'s game private.
 * @param change - what the change comes to.
 * @param pages - the pages the tab reads after it.
 * @returns reads the next of the pages.
 */
async function makePrivate(change: WasdVisibilityChange, pages: readonly WasdPublishedPage[]): Promise<() => Promise<void>> {
  const { revision } = renderLaunchTab({ cwd: FOLDER, change, reads: [LIVE, ...pages].map(view => ({ view })) })
  await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
  await choose(en['share.isPrivate'])
  await press(en['launch.makePrivate'])
  return () => changes(revision)
}

describe('Launch page controls', () => {
  it('keeps the controls in a bar under the page, and shows none while there is nothing to publish', async () => {
    renderLaunchTab({ cwd: FOLDER })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    const page = screen.getByRole('region', { name: en['launch.tabTitle'] })
    const controls = screen.getByRole('region', { name: en['launch.controls'] })
    expect(page.compareDocumentPosition(controls) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(page.contains(controls)).toBe(false)
    cleanup()
    renderLaunchTab({ cwd: FOLDER, reads: [{ view: { state: 'no-project' } }] })
    await screen.findByText(en['launch.noProject'])
    expect(screen.queryByRole('region', { name: en['launch.controls'] })).toBeNull()
    cleanup()
    renderLaunchTab({ cwd: FOLDER, reads: [{ error: 'The Host is not reachable.' }] })
    await screen.findByText('Could not read the launch page. The Host is not reachable.')
    expect(screen.queryByRole('region', { name: en['launch.controls'] })).toBeNull()
  })

  it('offers the two ways to publish a game, and asks the Session\'s agent for the release the user chose', async () => {
    const { publish, requests } = renderLaunchTab({ cwd: FOLDER, reads: [{ view: { state: 'unpublished', title: 'Neon Drift', releasing: false } }] })
    await barShows('Publish Neon Drift')
    expect(bar().getByRole('button', { name: en['share.confirmExplore'], description: en['launch.exploreHint'] })).toBeTruthy()
    expect(bar().getByRole('button', { name: en['share.confirmPrivate'], description: en['launch.privateHint'] })).toBeTruthy()
    await press(en['share.confirmPrivate'])
    expect(publish).toHaveBeenCalledWith(SESSION, 'private', 'linked')
    expect(bar().getByText(en['launch.asked'])).toBeTruthy()
    act(() => { requests.set(new Set()) })
    await press(en['share.confirmExplore'])
    expect(publish).toHaveBeenLastCalledWith(SESSION, 'public', 'linked')
  })

  it('says why the agent was not asked, and that a release is under way', async () => {
    renderLaunchTab({ cwd: FOLDER, publish: 'The Session is not open.', reads: [{ view: { state: 'unpublished', releasing: false } }] })
    await barShows(en['launch.publishTitle'])
    await press(en['share.confirmExplore'])
    expect(bar().getByRole('alert').textContent).toBe('Could not ask the agent. The Session is not open.')
    cleanup()
    renderLaunchTab({ cwd: FOLDER, reads: [{ view: { state: 'unpublished', title: 'Neon Drift', releasing: true } }] })
    await barShows(en['launch.releasing'])
    expect(bar().queryByRole('button')).toBeNull()
  })

  it('drops why the agent was not asked once a release starts, so it does not come back after the release', async () => {
    const { revision } = renderLaunchTab({
      cwd: FOLDER, publish: 'The Session is not open.', reads: [{ view: LIVE }, { view: { ...LIVE, releasing: true } }, { view: LIVE }],
    })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await press(en['launch.releaseNew'])
    expect(bar().getByRole('alert').textContent).toBe('Could not ask the agent. The Session is not open.')
    await changes(revision)
    expect(bar().queryByRole('alert')).toBeNull()
    await changes(revision)
    expect(bar().queryByRole('alert')).toBeNull()
  })

  it('offers a new game for a game WASD Engine took down', async () => {
    const { publish } = renderLaunchTab({ cwd: FOLDER, reads: [{ view: { state: 'taken-down', title: 'Neon Drift', releasing: false } }] })
    await barShows(en['launch.takenDownNew'])
    await press(en['share.confirmExplore'])
    expect(publish).toHaveBeenCalledWith(SESSION, 'public', 'new')
    cleanup()
    // While that release runs, a second press would publish a second new game.
    renderLaunchTab({ cwd: FOLDER, reads: [{ view: { state: 'taken-down', title: 'Neon Drift', releasing: true } }] })
    await barShows(en['launch.releasing'])
    expect(bar().queryByRole('button')).toBeNull()
  })

  it.each<{ page: string; view: WasdLaunchPageView; button: string }>([
    { page: 'a game WASD Engine took down', view: { state: 'taken-down', title: 'Neon Drift', releasing: false }, button: en['share.confirmExplore'] },
    { page: 'a live game', view: LIVE, button: en['launch.releaseNew'] },
  ])('asks for no second release of $page until the agent is done with the request', async ({ view, button }) => {
    const { publish, requests } = renderLaunchTab({ cwd: FOLDER, reads: [{ view }] })
    await barShows(button)
    const closed = () => bar().getByRole<HTMLButtonElement>('button', { name: button }).disabled
    expect(closed()).toBe(false)
    await press(button)
    expect(closed()).toBe(true)
    await press(button)
    expect(publish).toHaveBeenCalledOnce()
    // An agent that is done without a release can be asked again.
    act(() => { requests.set(new Set()) })
    expect(closed()).toBe(false)
    await press(button)
    expect(publish).toHaveBeenCalledTimes(2)
  })

  it('shows who can find a live game and its latest version\'s builds, and asks for a new version', async () => {
    const { publish } = renderLaunchTab({ cwd: FOLDER })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    expect(bar().getByRole('radiogroup', { name: en['launch.visibility'] })).toBeTruthy()
    expect(bar().getByRole('radio', { name: en['share.onExplore'], checked: true })).toBeTruthy()
    expect(bar().getByText(en['launch.exploreHint'])).toBeTruthy()
    expect(bar().getByText('Version 3')).toBeTruthy()
    const builds = within(bar().getByRole('list', { name: en['launch.latest'] }))
    expect(builds.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      `${en['share.web']}${en['launch.web']}`,
      `${en['desktop.windows']}${en['launch.downloadClean']}`,
      `${en['desktop.macos']}${en['launch.downloadPending']}`,
    ])
    await press(en['launch.releaseNew'])
    // Without who can find it: the user may change that before the agent releases.
    expect(publish).toHaveBeenCalledExactlyOnceWith(SESSION, undefined, 'linked')
    expect(bar().getByText(en['launch.askedUpdate'])).toBeTruthy()
  })

  it('leaves out Plays in the browser when the latest version is desktop only', async () => {
    const desktop: WasdLaunchGame = { ...GAME, version: 2, releases: [{ version: 2, web: false, releasedAt: '2026-11-20T10:00:00Z' }] }
    renderLaunchTab({ cwd: FOLDER, reads: [{ view: { ...LIVE, game: desktop } }] })
    await barShows('Version 2')
    expect(bar().queryByText(en['launch.web'])).toBeNull()
  })

  it('makes a game private once the user confirms, and shows its new link in the page', async () => {
    const privateUrl = `${PAGE_URL}-k3v9q2x7m4p8`
    const { readPage, setVisibility } = renderLaunchTab({
      cwd: FOLDER,
      change: { ok: true, view: { ...LIVE, game: { ...GAME, url: privateUrl, visibility: 'private' } } },
    })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await choose(en['share.isPrivate'])
    expect(bar().getByText(t('launch.confirmPrivate', { title: 'Neon Drift' }))).toBeTruthy()
    // The confirmation takes the builds' line, so the bar stays short.
    expect(bar().queryByRole('list', { name: en['launch.latest'] })).toBeNull()
    await press(en['share.cancel'])
    expect(bar().queryByText(t('launch.confirmPrivate', { title: 'Neon Drift' }))).toBeNull()
    expect(bar().getByRole('list', { name: en['launch.latest'] })).toBeTruthy()
    expect(bar().getByRole('radio', { name: en['share.onExplore'], checked: true })).toBeTruthy()
    expect(setVisibility).not.toHaveBeenCalled()
    await choose(en['share.isPrivate'])
    await press(en['launch.makePrivate'])
    expect(setVisibility).toHaveBeenCalledWith(FOLDER, 'game-1', 'private')
    expect(bar().getByText(t('launch.nowPrivate', { title: 'Neon Drift' }))).toBeTruthy()
    expect(bar().getByRole('radio', { name: en['share.isPrivate'], checked: true })).toBeTruthy()
    // The page above shows the change at once: the new link and the private label.
    expect(screen.getByTitle(privateUrl)).toBeTruthy()
    expect(within(screen.getByRole('region', { name: en['launch.tabTitle'] })).getByText(en['launch.site.privateLink'])).toBeTruthy()
    // The Host read the game again after the change, so the tab does not.
    expect(readPage).toHaveBeenCalledOnce()
  })

  it('reads the page again after a change whose page the Host could not read again, which offers no Play until then', async () => {
    const releases = (GAME.releases ?? []).map(({ playUrl: _playUrl, ...release }) => release)
    const unread: WasdPublishedPage = { ...PRIVATE, game: { ...PRIVATE.game, releases } }
    const { readPage } = renderLaunchTab({ cwd: FOLDER, change: { ok: true, view: unread, partial: true } })
    await screen.findByRole('button', { name: 'Play Neon Drift' })
    const reading = Promise.withResolvers<LaunchPageRead>()
    readPage.mockReturnValueOnce(reading.promise)
    await choose(en['share.isPrivate'])
    await press(en['launch.makePrivate'])
    expect(screen.queryByRole('button', { name: 'Play Neon Drift' })).toBeNull()
    expect(readPage).toHaveBeenCalledTimes(2)
    await act(async () => { reading.resolve({ view: PRIVATE }) })
    expect(screen.getByRole('button', { name: 'Play Neon Drift' })).toBeTruthy()
    expect(bar().getByText(t('launch.nowPrivate', { title: 'Neon Drift' }))).toBeTruthy()
  })

  it('lets a read that the change\'s own count started go on, since it reads the page as it is after the change', async () => {
    const { readPage, setVisibility, revision } = renderLaunchTab({ cwd: FOLDER })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    const changing = Promise.withResolvers<WasdVisibilityChange>()
    setVisibility.mockReturnValueOnce(changing.promise)
    await choose(en['share.isPrivate'])
    await press(en['launch.makePrivate'])
    // The Host counts the change before it answers, so the tab reads the page again meanwhile.
    const reading = Promise.withResolvers<LaunchPageRead>()
    readPage.mockReturnValueOnce(reading.promise)
    await changes(revision)
    expect(readPage).toHaveBeenCalledTimes(2)
    await act(async () => { changing.resolve({ ok: true, view: PRIVATE }) })
    expect(screen.getByTitle(PRIVATE.game.url)).toBeTruthy()
    await act(async () => { reading.resolve({ view: { ...PRIVATE, game: { ...PRIVATE.game, description: 'Now with rain.' } } }) })
    expect(screen.getByText('Now with rain.')).toBeTruthy()
    expect(bar().getByText(t('launch.nowPrivate', { title: 'Neon Drift' }))).toBeTruthy()
  })

  it('asks before putting a private game on Explore', async () => {
    const { setVisibility } = renderLaunchTab({
      cwd: FOLDER,
      reads: [{ view: { ...LIVE, game: { ...GAME, visibility: 'private' } } }],
      change: { ok: true, view: LIVE },
    })
    await barShows(en['launch.privateLiveHint'])
    await choose(en['share.onExplore'])
    expect(bar().getByText(t('launch.confirmPublic', { title: 'Neon Drift' }))).toBeTruthy()
    await press(en['share.confirmExplore'])
    expect(setVisibility).toHaveBeenCalledWith(FOLDER, 'game-1', 'public')
    expect(bar().getByText(t('launch.nowPublic', { title: 'Neon Drift' }))).toBeTruthy()
  })

  it('says why who can find the game did not change', async () => {
    const choosePrivate = async () => {
      await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
      await choose(en['share.isPrivate'])
      await press(en['launch.makePrivate'])
    }
    renderLaunchTab({ cwd: FOLDER, change: { ok: false, reason: 'releasing' } })
    await choosePrivate()
    expect(bar().getByRole('alert').textContent).toBe(en['launch.refusedReleasing'])
    expect(bar().getByRole('radio', { name: en['share.onExplore'], checked: true })).toBeTruthy()
    cleanup()
    renderLaunchTab({ cwd: FOLDER, change: { ok: false, reason: 'failed', message: 'WASD Engine could not change who can find the game: Too often today.' } })
    await choosePrivate()
    expect(bar().getByRole('alert').textContent).toBe('Nothing changed. WASD Engine could not change who can find the game: Too often today.')
    cleanup()
    // A change that the site may have made does not say that nothing changed.
    renderLaunchTab({ cwd: FOLDER, change: { ok: false, reason: 'unknown', message: 'The connection broke off.' } })
    await choosePrivate()
    expect(bar().getByRole('alert').textContent).toBe('Could not confirm the change, so it may have gone through. Reload to check. The connection broke off.')
  })

  it('says that a game is private now also when its project could not record it, and what that means', async () => {
    renderLaunchTab({
      cwd: FOLDER,
      change: { ok: true, view: { ...LIVE, game: { ...GAME, url: `${PAGE_URL}-k3v9q2x7m4p8`, visibility: 'private' } }, unrecorded: 'EACCES: permission denied' },
    })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await choose(en['share.isPrivate'])
    await press(en['launch.makePrivate'])
    expect(bar().getByRole('status').textContent).toBe(t('launch.nowPrivate', { title: 'Neon Drift' }))
    expect(bar().getByRole('alert').textContent)
      .toBe('This could not be saved in the project folder, so Export / Share shows the game as it was until the next release. EACCES: permission denied')
  })

  it('says that the agent was asked until it is done with the request, also after another release of the project', async () => {
    const closed = () => bar().getByRole<HTMLButtonElement>('button', { name: en['launch.releaseNew'] }).disabled
    const { requests, revision } = renderLaunchTab({
      cwd: FOLDER, reads: [{ view: LIVE }, { view: { ...LIVE, releasing: true } }, { view: { ...LIVE, game: { ...GAME, version: 4 } } }],
    })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await press(en['launch.releaseNew'])
    expect(bar().getByText(en['launch.askedUpdate'])).toBeTruthy()
    await changes(revision)
    expect(bar().getByText(en['launch.releasingUpdate'])).toBeTruthy()
    expect(bar().queryByText(en['launch.askedUpdate'])).toBeNull()
    await changes(revision)
    expect(bar().getByText('Version 4')).toBeTruthy()
    expect(bar().getByText(en['launch.askedUpdate'])).toBeTruthy()
    expect(closed()).toBe(true)
    act(() => { requests.set(new Set()) })
    expect(bar().getByText(en['launch.exploreHint'])).toBeTruthy()
    expect(closed()).toBe(false)
    cleanup()
    // Before the first release, also after one that failed.
    const draft = { state: 'unpublished', title: 'Neon Drift', releasing: false } as const
    const before = renderLaunchTab({ cwd: FOLDER, reads: [{ view: draft }, { view: { ...draft, releasing: true } }, { view: draft }] })
    await barShows('Publish Neon Drift')
    await press(en['share.confirmExplore'])
    await changes(before.revision)
    expect(bar().queryByText(en['launch.asked'])).toBeNull()
    await changes(before.revision)
    expect(bar().getByText(en['launch.asked'])).toBeTruthy()
    for (const button of bar().getAllByRole<HTMLButtonElement>('button')) expect(button.disabled).toBe(true)
    act(() => { before.requests.set(new Set()) })
    expect(bar().queryByText(en['launch.asked'])).toBeNull()
  })

  it('says that the game is private now until it is public again', async () => {
    const line = t('launch.nowPrivate', { title: 'Neon Drift' })
    const readNext = await makePrivate({ ok: true, view: PRIVATE }, [{ ...PRIVATE }, { ...PRIVATE }, LIVE])
    expect(bar().getByText(line)).toBeTruthy()
    await readNext()
    await readNext()
    expect(bar().getByText(line)).toBeTruthy()
    await readNext()
    expect(bar().queryByText(line)).toBeNull()
  })

  it('drops what a change came to once a release starts, so it does not come back after the release', async () => {
    const made = await makePrivate({ ok: true, view: PRIVATE }, [{ ...PRIVATE, releasing: true }, { ...PRIVATE }])
    await made()
    await made()
    expect(bar().queryByText(t('launch.nowPrivate', { title: 'Neon Drift' }))).toBeNull()
    cleanup()
    const refused = await makePrivate({ ok: false, reason: 'releasing' }, [{ ...LIVE, releasing: true }, { ...LIVE }])
    expect(bar().getByRole('alert').textContent).toBe(en['launch.refusedReleasing'])
    await refused()
    expect(bar().queryByRole('alert')).toBeNull()
    expect(bar().getByText(en['launch.releasingUpdate'])).toBeTruthy()
    await refused()
    expect(bar().queryByRole('alert')).toBeNull()
  })

  it('drops a refusal once its reason is over, and keeps it while the site cannot be read', async () => {
    const alert = () => bar().queryByRole('alert')?.textContent
    const failed = { ok: false, reason: 'failed', message: 'The site did not answer.' } as const
    // The page read after every try shows the game as it was; the next one tells that the site answers again.
    const readNext = await makePrivate(failed, [{ ...LIVE }, { ...LIVE }])
    await readNext()
    expect(alert()).toBe('Nothing changed. The site did not answer.')
    await readNext()
    expect(alert()).toBeUndefined()
    cleanup()
    const without = await makePrivate(failed, [RECORDED, { ...RECORDED }, { ...LIVE }])
    await without()
    await without()
    expect(alert()).toBe('Nothing changed. The site did not answer.')
    await without()
    expect(alert()).toBeUndefined()
    cleanup()
    // It is not said over a game that did change after all, and the site's page settles a change that was not confirmed.
    const late = await makePrivate(failed, [PRIVATE])
    await late()
    expect(alert()).toBeUndefined()
    for (const playing of [false, true]) {
      cleanup()
      // A game that plays keeps its page while the site cannot be read, which settles nothing either.
      const unsure = await makePrivate({ ok: false, reason: 'unknown', message: 'The connection broke off.' }, [RECORDED, { ...LIVE }])
      if (playing) await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Play Neon Drift' })) })
      await unsure()
      expect(alert()).toContain('Could not confirm the change')
      await unsure()
      expect(alert()).toBeUndefined()
    }
  })

  it('leaves the page in place that was read since a change whose controls are gone', async () => {
    const { revision, setVisibility } = renderLaunchTab({
      cwd: FOLDER, reads: [{ view: LIVE }, { view: { state: 'taken-down', title: 'Neon Drift', releasing: false } }],
    })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    const changing = Promise.withResolvers<WasdVisibilityChange>()
    setVisibility.mockReturnValueOnce(changing.promise)
    await choose(en['share.isPrivate'])
    await press(en['launch.makePrivate'])
    await changes(revision)
    expect(bar().getByText(en['launch.takenDownNew'])).toBeTruthy()
    await act(async () => { changing.resolve({ ok: true, view: PRIVATE }) })
    expect(bar().getByText(en['launch.takenDownNew'])).toBeTruthy()
  })

  it('changes the game that shows, and says that nothing changed when the project\'s game is another by then, also over its page', async () => {
    const other: WasdPublishedPage = { ...LIVE, game: { ...GAME, id: 'game-2', title: 'Star Drift', url: 'https://site.test/games/star-drift-cd34' } }
    const { revision, setVisibility } = renderLaunchTab({
      cwd: FOLDER, change: { ok: false, reason: 'other-game' }, reads: [LIVE, other, { ...other }].map(view => ({ view })),
    })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await choose(en['share.isPrivate'])
    await press(en['launch.makePrivate'])
    expect(setVisibility).toHaveBeenCalledExactlyOnceWith(FOLDER, 'game-1', 'private')
    expect(bar().getByRole('alert').textContent).toBe(en['launch.refusedOtherGame'])
    // The page read after the change shows the project's game, and the reason stays over it.
    await changes(revision)
    expect(screen.getByRole('heading', { level: 1, name: 'Star Drift' })).toBeTruthy()
    expect(bar().getByRole('alert').textContent).toBe(en['launch.refusedOtherGame'])
    await changes(revision)
    expect(bar().queryByRole('alert')).toBeNull()
  })

  it('asks again when another account\'s game shows in place of the one the user chose for', async () => {
    const { revision, setVisibility } = renderLaunchTab({
      cwd: FOLDER, reads: [{ view: LIVE }, { view: { ...LIVE } }, { view: { ...LIVE, game: { ...GAME, url: `${PAGE_URL}-2` } } }],
    })
    await screen.findByRole('heading', { level: 1, name: 'Neon Drift' })
    await choose(en['share.isPrivate'])
    await changes(revision)
    expect(bar().getByRole('button', { name: en['launch.makePrivate'] })).toBeTruthy()
    await changes(revision)
    expect(bar().queryByRole('button', { name: en['launch.makePrivate'] })).toBeNull()
    expect(bar().getByRole('radio', { name: en['share.onExplore'], checked: true })).toBeTruthy()
    expect(setVisibility).not.toHaveBeenCalled()
  })

  it('closes the choice and Release a new version while the page is the project\'s record or a release runs', async () => {
    const recorded: WasdLaunchGame = { id: 'game-1', title: 'Neon Drift', url: PAGE_URL, visibility: 'private', version: 3 }
    const { publish } = renderLaunchTab({
      cwd: FOLDER, reads: [{ view: { state: 'published', game: recorded, source: { kind: 'signed-out' }, releasing: false } }],
    })
    await screen.findByText(en['launch.signedOut'])
    expect(bar().getByRole('radio', { name: en['share.isPrivate'], checked: true })).toBeTruthy()
    for (const radio of bar().getAllByRole('radio')) expect(radio.hasAttribute('disabled')).toBe(true)
    expect(bar().queryByRole('list', { name: en['launch.latest'] })).toBeNull()
    // The record may be another account's game, which a release by the account signed in later would not go to.
    await press(en['launch.releaseNew'])
    expect(bar().getByRole('button', { name: en['launch.releaseNew'] }).hasAttribute('disabled')).toBe(true)
    expect(publish).not.toHaveBeenCalled()
    cleanup()
    for (const source of [{ kind: 'expired' }, RECORDED.source] as const) {
      renderLaunchTab({ cwd: FOLDER, reads: [{ view: { ...RECORDED, source } }] })
      await barShows(en['launch.exploreHint'])
      expect(bar().getByRole('button', { name: en['launch.releaseNew'] }).hasAttribute('disabled')).toBe(true)
      cleanup()
    }
    renderLaunchTab({ cwd: FOLDER, reads: [{ view: { ...LIVE, releasing: true } }] })
    await barShows(en['launch.releasingUpdate'])
    for (const radio of bar().getAllByRole('radio')) expect(radio.hasAttribute('disabled')).toBe(true)
    expect(bar().getByRole('button', { name: en['launch.releaseNew'] }).hasAttribute('disabled')).toBe(true)
  })
})
