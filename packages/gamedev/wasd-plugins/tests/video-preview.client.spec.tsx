// @vitest-environment jsdom
/**
 * The right Sidebar's video preview: its registration for MP4, M4V, MOV, and WebM files, the address of the Host's
 * route, which keeps the deployment prefix or the Desktop scheme and is none on any other page, and the body, which
 * plays the version of the file the content revision started with, reports the revision loaded with that version once
 * the metadata arrives and failed when the element cannot play the video, offers Retry, which starts a new revision,
 * says when the page reaches no Host route, waits for the file's details, and pauses the video when its tab is hidden.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceFileStat } from '@deepseek-ai/dsh-api-workspace-files/types'
import { makeTranslate, RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import type { DocumentContent } from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client'
import { en } from '../src/client/locales.ts'
import { VIDEO_PREVIEW_ID, videoPreviewDefinition, videoUrl } from '../src/client/video.ts'
import { VideoPreview, type VideoPreviewProps } from '../src/client/VideoPreview.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const t = makeTranslate(en)
const ADDRESS = 'dsh-resource://file/session/session-1/clips/jump.mp4'
const PATH = '/games/neon/clips/jump.mp4'

/**
 * A body over a file the test changes, in a tab the test shows and hides, with an owner whose Retry starts a new revision.
 * @param url - the registration's address for a file version.
 */
function body(url: VideoPreviewProps['videoUrl'] = (path, version) => `http://host/api/wasd-plugins.video?path=${path}&v=${version}`) {
  const state = {
    revision: 1,
    visible: true,
    file: { status: 'live', value: { absolutePath: PATH, version: 'v1' }, failure: undefined } as ResourceSnapshot<WorkspaceFileStat>,
  }
  const loaded = vi.fn<(version: string) => void>()
  const failed = vi.fn<() => void>()
  const reload = vi.fn(() => { state.revision++ })
  const props = (content?: DocumentContent): VideoPreviewProps => ({
    ...({} as VideoPreviewProps),
    content: content ?? { kind: 'renderer', revision: state.revision, loaded, failed, reload },
    resourceAddress: ADDRESS,
    t,
    videoUrl: url,
    useResource: (() => state.file) as VideoPreviewProps['useResource'],
    useTabInfo: (() => ({ tab: { visible: state.visible } })) as VideoPreviewProps['useTabInfo'],
  })
  const view = render(<VideoPreview {...props()} />)
  return {
    state, loaded, failed, reload, view,
    rerender: (content?: DocumentContent) => { view.rerender(<VideoPreview {...props(content)} />) },
    video: () => view.container.querySelector('video'),
  }
}

describe('video preview registration', () => {
  it('plays MP4, M4V, MOV, and WebM files with the product\'s own previews, loading the content itself', () => {
    expect(videoPreviewDefinition(() => 'Video')).toMatchObject({
      id: VIDEO_PREVIEW_ID,
      extensions: ['mp4', 'm4v', 'mov', 'webm'],
      binaryExtensions: ['mp4', 'm4v', 'mov', 'webm'],
      priority: 'builtin',
      loading: 'renderer',
      wrap: false,
    })
  })

  it('addresses the Host\'s route under the page\'s prefix or the Desktop scheme, and nowhere else', () => {
    expect(videoUrl('https://host/dsh/', '/games/a b.mp4', 'v 1'))
      .toBe('https://host/dsh/api/wasd-plugins.video?path=%2Fgames%2Fa+b.mp4&v=v+1')
    expect(videoUrl('dsh-app://app/index.html', 'C:\\Games\\a.mp4', '7'))
      .toBe('dsh-app://app/api/wasd-plugins.video?path=C%3A%5CGames%5Ca.mp4&v=7')
    expect(videoUrl('file:///Applications/index.html', '/games/a.mp4', '1')).toBeUndefined()
    expect(videoUrl('dsh-app://shell/', '/games/a.mp4', '1')).toBeUndefined()
  })
})

describe('video preview body', () => {
  it('plays the file\'s version from the route and reports it loaded once the metadata arrives', () => {
    const b = body()
    const video = b.video()
    expect([video?.getAttribute('src'), video?.hasAttribute('controls'), video?.getAttribute('preload')])
      .toEqual([`http://host/api/wasd-plugins.video?path=${PATH}&v=v1`, true, 'metadata'])
    expect(screen.getByRole('status', { name: en['video.loading'] })).toBeTruthy()
    fireEvent.loadedMetadata(video!)
    expect(b.loaded).toHaveBeenCalledExactlyOnceWith('v1')
    expect(screen.queryByRole('status')).toBeNull()
    expect(b.failed).not.toHaveBeenCalled()
  })

  it('keeps the revision\'s version through a change of the file, and plays the new one from the next revision', () => {
    const b = body()
    const first = b.video()
    fireEvent.loadedMetadata(first!)
    b.state.file = { status: 'live', value: { absolutePath: PATH, version: 'v2' }, failure: undefined }
    b.rerender()
    expect(b.video()).toBe(first)
    expect(first?.getAttribute('src')).toContain('&v=v1')
    b.state.revision = 2
    b.rerender()
    const second = b.video()
    expect(second).not.toBe(first)
    expect(second?.getAttribute('src')).toContain('&v=v2')
    fireEvent.loadedMetadata(second!)
    expect(b.loaded.mock.calls).toEqual([['v1'], ['v2']])
  })

  it('says a video the element cannot play, with Retry, which starts a new revision', () => {
    const b = body()
    fireEvent.error(b.video()!)
    expect(b.failed).toHaveBeenCalledTimes(1)
    expect(b.video()).toBeNull()
    expect(screen.getByText(en['video.unplayable'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['video.retry'] }))
    expect(b.reload).toHaveBeenCalledTimes(1)
    b.rerender()
    expect(b.video()?.getAttribute('src')).toContain('&v=v1')
    expect(screen.queryByText(en['video.unplayable'])).toBeNull()
  })

  it('says that the window cannot play videos where the page reaches no Host route, without Retry', () => {
    const b = body(() => undefined)
    expect(b.video()).toBeNull()
    expect(screen.getByText(en['video.unreachable'])).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(b.failed).toHaveBeenCalled()
    expect(b.loaded).not.toHaveBeenCalled()
  })

  it('waits for the file\'s details, and leaves a failed read to the document preview\'s own line', () => {
    const b = body()
    b.state.file = { status: 'loading', value: undefined, failure: undefined }
    b.state.revision = 2
    b.rerender()
    expect(screen.getByRole('status', { name: en['video.loading'] })).toBeTruthy()
    expect(b.video()).toBeNull()
    b.state.file = { status: 'failed', value: undefined, failure: new RemoteError('workspace-file/not-found', 'Missing file', { path: PATH }) }
    b.rerender()
    expect(b.view.container.innerHTML).toBe('')
  })

  it('draws nothing for content it does not load', () => {
    const b = body()
    b.rerender({ kind: 'bytes', data: new Uint8Array() })
    expect(b.view.container.innerHTML).toBe('')
  })

  it('pauses the video when its tab is hidden', () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const b = body()
    expect(pause).not.toHaveBeenCalled()
    b.state.visible = false
    b.rerender()
    expect(pause).toHaveBeenCalledTimes(1)
  })
})
