// @vitest-environment jsdom
/** Reading of the main view's Session while another view covers it, as WASD Engine's projects view does. */
import { Context } from '@deepseek-ai/cordis'
import type { SessionBinding, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionPendingInteraction } from '@deepseek-ai/dsh-client-ui-session/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installReadingAcknowledgements } from '../src/client/acknowledge.ts'
import { UiSessionStatus } from '../src/client/status.ts'

const TASK = SessionId('task')

let ctx: Context
/** Runs the frame that an acknowledgement waits for, if one does. */
let paint: () => void

beforeEach(() => {
  ctx = new Context()
  let frame: FrameRequestCallback | undefined
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { frame = undefined })
  paint = () => {
    const callback = frame
    frame = undefined
    callback?.(0)
  }
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})

afterEach(async () => {
  await ctx.fiber.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** The status table and its acknowledgements over a Session that the main view keeps open. */
function viewing() {
  const mark = vi.fn(async () => ({ ok: true as const, value: undefined }))
  ctx.provide('remote', { $on: () => () => {}, sessionStatus: { mark } } as never)
  const list = createSnapshotStore<SessionListState>({
    ids: [TASK], phase: 'ready', projectionsBySession: {},
    byId: { [TASK]: { id: TASK, displayTitle: 'Muse: Frame drops', running: false, retainedBy: { mainView: 1 }, blank: false, updatedAt: 1 } },
  })
  const binding = {
    sessionId: TASK,
    session: createSnapshotStore({ openState: 'open' }),
    eventSource: createSnapshotStore({ entries: [{ event: { type: 'turn/end', data: { turn: 1 } } }] }),
  }
  const sessions = { list, binding: () => binding as never as SessionBinding }
  const status = new UiSessionStatus(ctx, sessions, createSnapshotStore<ReadonlyMap<SessionId, SessionPendingInteraction>>(new Map()))
  installReadingAcknowledgements(ctx, sessions, status.reading, status.mainViewCovered)
  /** The Session's first turn fails, as the Host records it. */
  const fail = () => {
    status.reading.replace([{ sessionId: TASK, completedTurn: 1, failed: true, readTurn: 0, manualUnread: false }])
  }
  return { status, mark, fail }
}

it('keeps a completion unread while another view covers its Session, and reads it once the main view shows again', () => {
  const { status, mark, fail } = viewing()
  const uncover = status.coverMainView()
  fail()
  paint()
  expect(status.getSnapshot().get(TASK)).toMatchObject({ completionUnread: true, completionFailed: true })
  window.dispatchEvent(new Event('focus'))
  paint()
  expect(mark).not.toHaveBeenCalled()

  uncover()
  expect(status.getSnapshot().get(TASK)).toMatchObject({ completionUnread: false, completionFailed: false })
  paint()
  expect(mark).toHaveBeenCalledExactlyOnceWith(TASK, { type: 'acknowledge', throughTurn: 1 })
})

it('leaves a completion unread that a frame was about to read when a view covered its Session', () => {
  const { status, mark, fail } = viewing()
  fail()
  expect(status.getSnapshot().get(TASK)).toMatchObject({ completionUnread: false })
  status.coverMainView()
  paint()
  expect(mark).not.toHaveBeenCalled()
  expect(status.getSnapshot().get(TASK)).toMatchObject({ completionUnread: true, completionFailed: true })
})

it('shows the main view again only once its last cover ends, however often a cover is ended', () => {
  const { status } = viewing()
  const first = status.coverMainView()
  const second = status.coverMainView()
  first()
  first()
  expect(status.mainViewCovered.getSnapshot()).toBe(true)
  second()
  expect(status.mainViewCovered.getSnapshot()).toBe(false)
})
