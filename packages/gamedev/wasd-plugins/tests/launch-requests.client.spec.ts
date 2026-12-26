/**
 * A Session's agent gets one request for a release at a time: the request is open from the press until the Host says that
 * its message no longer waits and the agent is done, whatever became of the message.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionFace, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createLaunchRequests, type LaunchRequestServices } from '../src/client/launch-requests.ts'

const SESSION = brandString<SessionId>('session-1')
const TEXT = 'Release the game.'

type Prompted = Awaited<ReturnType<SessionFace['prompt']>>
type HostState = Awaited<ReturnType<LaunchRequestServices['readState']>>

/**
 * The requests of a window with {@link SESSION} open, whose agent does nothing at first.
 * @returns the requests, what the window knows of the Session, and what the Host answers.
 */
function setUp() {
  const list = createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })
  /** Set whether the window sees the agent run, and which requests' messages it sees wait, undefined while it knows none. */
  const shows = (running: boolean, waiting?: readonly string[]) => {
    const inbox = {
      'next-turn': [{ source: { kind: 'schedule' } }],
      'next-step': (waiting ?? []).map(rpcId => ({ source: { kind: 'user', rpcId } })),
    }
    list.set({
      ids: [SESSION],
      byId: { [SESSION]: { id: SESSION, displayTitle: 'Neon', running, retainedBy: {}, blank: false, updatedAt: 0 } },
      phase: 'ready',
      projectionsBySession: { [SESSION]: { state: 'ready', error: null, values: waiting === undefined ? {} : { inbox } } },
    })
  }
  shows(false, [])
  const gone = () => { list.set({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }) }
  const readState = vi.fn<LaunchRequestServices['readState']>(() => Promise.resolve(undefined))
  /** Set what the Host answers from now on; undefined for a read that fails. */
  const host = (running: boolean, waiting: readonly string[] | null = []) => {
    const queue = waiting?.map(rpcId => ({
      id: brandString<MessageId>(`message-${rpcId}`), placement: 'queued', rpcId: brandString<SessionRequestId>(rpcId), content: [],
    }) as const) ?? null
    readState.mockImplementation(() => Promise.resolve({ running, queue }))
  }
  // Each prompt waits for the spec to answer it, and names its request `request-1`, `request-2`, and so on.
  const prompts: { readonly accept: () => void; readonly answer: (result: Prompted) => void }[] = []
  const answers: PromiseWithResolvers<Prompted>[] = []
  const beginSubmission = vi.fn<SessionFace['beginSubmission']>((input) => {
    const answer = Promise.withResolvers<Prompted>()
    answers.push(answer)
    prompts.push({ accept: () => { input.onAccept?.() }, answer: answer.resolve })
    return { requestId: brandString<SessionRequestId>(`request-${String(prompts.length)}`), abandon: () => {} }
  })
  const prompt = vi.fn<SessionFace['prompt']>(() => answers.at(-1)!.promise)
  const binding = vi.fn<LaunchRequestServices['sessions']['binding']>(id => id === SESSION ? { session: { beginSubmission, prompt } } as never : undefined)
  const requests = createLaunchRequests({ sessions: { binding, list }, readState })
  const isOpen = () => requests.open.getSnapshot().has(SESSION)
  /** Ask with a prompt that is ready; its message is on the way once {@link answered} returns. */
  const send = (id: SessionId) => requests.ask(id, () => Promise.resolve(TEXT))
  /** Ask, and have the Host take the message. */
  const ask = async () => {
    const asked = send(SESSION)
    await answered()
    prompts.at(-1)!.accept()
    prompts.at(-1)!.answer({ ok: true, value: { accepted: true } })
    expect(await asked).toBeUndefined()
  }
  return { ...requests, ask, send, request: requests.ask, isOpen, shows, gone, host, readState, prompt, prompts }
}

/** Let the prompts and the reads that are under way answer. */
const answered = () => new Promise<void>((resolve) => { setTimeout(resolve, 0) })

describe('createLaunchRequests', () => {
  it('sends no second request from the press until the agent is done with the first', async () => {
    const { send, isOpen, shows, host, prompt, prompts } = setUp()
    const first = send(SESSION)
    expect(isOpen()).toBe(true)
    expect(await send(SESSION)).toBeUndefined()
    // The agent takes the message before the window hears that the Host has it.
    host(true)
    await answered()
    prompts[0]?.accept()
    prompts[0]?.answer({ ok: true, value: { accepted: true } })
    expect(await first).toBeUndefined()
    shows(true, [])
    await answered()
    expect(isOpen()).toBe(true)
    expect(prompt).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text: TEXT }], 'queue', undefined, 'request-1')
    // The turn ends without a release.
    host(false)
    shows(false, [])
    await vi.waitFor(() => { expect(isOpen()).toBe(false) })
    void send(SESSION)
    await answered()
    expect(prompt).toHaveBeenCalledTimes(2)
  })

  it('is open while its prompt comes together, and sends nothing for a Session that went meanwhile', async () => {
    const { request, isOpen, gone, prompt } = setUp()
    const text = Promise.withResolvers<string>()
    const asked = request(SESSION, () => text.promise)
    expect(isOpen()).toBe(true)
    gone()
    expect(isOpen()).toBe(false)
    text.resolve(TEXT)
    expect(await asked).toBe('The Session is not open.')
    expect(prompt).not.toHaveBeenCalled()
  })

  it('ends a request whose prompt did not come together', async () => {
    const { request, isOpen } = setUp()
    await expect(request(SESSION, () => Promise.reject(new Error('No prompt.')))).rejects.toThrow('No prompt.')
    expect(isOpen()).toBe(false)
  })

  it('ends a request that the agent is done with before the window heard of it', async () => {
    const { ask, isOpen, host } = setUp()
    host(false)
    await ask()
    await vi.waitFor(() => { expect(isOpen()).toBe(false) })
  })

  it('keeps a request whose message waits for an agent that does nothing, as while it shortens the conversation', async () => {
    const { ask, isOpen, shows, host, readState } = setUp()
    host(false, ['request-0', 'request-1'])
    await ask()
    await answered()
    expect(isOpen()).toBe(true)
    // What the window knows is enough to see that the message waits.
    readState.mockClear()
    shows(false, ['request-0', 'request-1'])
    shows(false, ['request-1'])
    await answered()
    expect(readState).not.toHaveBeenCalled()
    expect(isOpen()).toBe(true)
    // The user deletes the message.
    host(false)
    shows(false, [])
    await vi.waitFor(() => { expect(isOpen()).toBe(false) })
  })

  it('ends a request with the release that the Session\'s agent made for it, not with one that an earlier turn made', async () => {
    const { ask, isOpen, shows, host, released, readState, prompts, send } = setUp()
    const sent = send(SESSION)
    await answered()
    released(SESSION)
    expect(readState).not.toHaveBeenCalled()
    prompts[0]?.accept()
    prompts[0]?.answer({ ok: true, value: { accepted: true } })
    await sent
    shows(true, ['request-1'])
    host(true, ['request-1'])
    released(SESSION)
    await answered()
    expect(isOpen()).toBe(true)
    // The next turn takes the message, releases the game, and goes on.
    shows(true, [])
    host(true)
    released(SESSION)
    await vi.waitFor(() => { expect(isOpen()).toBe(false) })
    readState.mockClear()
    released(SESSION)
    expect(readState).not.toHaveBeenCalled()
    await ask()
    expect(isOpen()).toBe(true)
  })

  it('ends a request that was not sent, and says why', async () => {
    const { send, isOpen, prompts, prompt, open } = setUp()
    const asked = send(SESSION)
    await answered()
    prompts[0]?.answer({ ok: false, error: { message: 'The Host is not reachable.' } as never })
    expect(await asked).toBe('The Host is not reachable.')
    expect(isOpen()).toBe(false)
    expect(await send(brandString<SessionId>('session-2'))).toBe('The Session is not open.')
    expect(open.getSnapshot().size).toBe(0)
    expect(prompt).toHaveBeenCalledOnce()
  })

  it('keeps a request whose message the Host has although the answer was lost', async () => {
    const { send, isOpen, shows, host, prompts } = setUp()
    const asked = send(SESSION)
    await answered()
    shows(false, ['request-1'])
    prompts[0]?.accept()
    prompts[0]?.answer({ ok: false, error: { message: 'The connection broke off.' } as never })
    expect(await asked).toBeUndefined()
    expect(isOpen()).toBe(true)
    host(false)
    shows(false, [])
    await vi.waitFor(() => { expect(isOpen()).toBe(false) })
  })

  it('asks the Host again after a read that failed', async () => {
    const { ask, isOpen, shows, host, readState } = setUp()
    await ask()
    await answered()
    expect(readState).toHaveBeenCalledOnce()
    expect(isOpen()).toBe(true)
    host(false)
    shows(false, [])
    await vi.waitFor(() => { expect(isOpen()).toBe(false) })
  })

  it('keeps a request whose message still waits once the Host started again, which names none before the agent did', async () => {
    const { ask, isOpen, shows, host } = setUp()
    host(true, ['request-1'])
    await ask()
    host(false, null)
    shows(false)
    shows(false, ['request-1'])
    await answered()
    expect(isOpen()).toBe(true)
    shows(false, [])
    await vi.waitFor(() => { expect(isOpen()).toBe(false) })
  })

  it('ends a request with its Session, and no later one for an answer about it', async () => {
    const { ask, isOpen, shows, gone, host, readState } = setUp()
    host(true)
    await ask()
    await answered()
    const late = Promise.withResolvers<HostState>()
    readState.mockReturnValueOnce(late.promise)
    shows(false, [])
    gone()
    expect(isOpen()).toBe(false)
    shows(false, [])
    await ask()
    late.resolve({ running: false, queue: [] })
    await answered()
    expect(isOpen()).toBe(true)
  })

  it('stops following on dispose', async () => {
    const { ask, shows, dispose, host, readState } = setUp()
    host(true)
    await ask()
    await answered()
    readState.mockClear()
    dispose()
    shows(false, [])
    expect(readState).not.toHaveBeenCalled()
  })
})
