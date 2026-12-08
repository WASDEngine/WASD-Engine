/**
 * What `graphics_review` remembers of the works it reviewed: two reviews of one work at most, with the text of the last;
 * places that calls at the same time take and a failed call gives back; a work forgotten once its last review is older
 * than the memory, six hours by default, but never while a call reviews it; and the bound on the works remembered. The
 * tool for connected agents shows the same under an injected clock, with three calls of one work at once, and with calls
 * that their agent cancels or that run out of time while the reviewer works.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameToolCatalog, type McpCallResult } from '@deepseek-ai/dsh-game-mcp/src/catalog.ts'
import type { GameMcpCall } from '@deepseek-ai/dsh-game-mcp'
import { Config } from '../src/index.ts'
import { graphicsReviewMcpProvider } from '../src/mcp.ts'
import type { ReviewRequest } from '../src/review.ts'
import type { GraphicsReviewHost } from '../src/tools.ts'
import { MAX_REVIEWS, ReviewedWorks } from '../src/works.ts'

let folder: string | undefined

afterEach(async () => {
  if (folder !== undefined) await rm(folder, { recursive: true, force: true })
  folder = undefined
})

const call: GameMcpCall = {
  client: { id: 'claude-code', title: 'Claude Code' },
  signal: new AbortController().signal,
  session: () => Promise.reject(new Error('the review needs no Session')),
  reveal: () => {},
}

const LIMITS = { maxBytes: 1024 * 1024, maxEdge: 1568, maxPixels: 1_150_000, minPixels: 0 }

/** The tool's time limit for connected agents in these specs. */
const TIMEOUT_MS = 60_000

/** The closing line of a work's first review that lists something to fix first. */
const FIRST = 'Review 1 of 2 of "props". Make its Fix first changes in one pass, then move on; review this work a second time, its last, '
  + 'only when a new image leaves you unsure that a change worked: pass that image, the same work, and previous.'

/** The closing line of a work's second review. */
const LAST = 'Review 2 of 2 of "props", its last. Finish what it says is still wrong and move on.'

/** The refusal of a work's third review. */
const REFUSAL = '"props" has had 2 graphics reviews, the most one piece of work gets. Finish what the last review says is still wrong, then move on.'

/**
 * A connected agent's `graphics_review` on one image in a folder of its own.
 * @param host - the provider's host without its limits and time limit.
 * @returns a call of the tool with the given work, which the given signal cancels.
 */
async function connected(
  host: Pick<GraphicsReviewHost, 'memoryMs' | 'now' | 'review'>,
): Promise<(work: string, signal?: AbortSignal) => Promise<McpCallResult>> {
  folder = await mkdtemp(join(tmpdir(), 'dsh-graphics-review-works-'))
  const image = join(folder, 'sheet.png')
  await writeFile(image, await sharp({ create: { width: 64, height: 64, channels: 3, background: '#336699' } }).png().toBuffer())
  const catalog = new GameToolCatalog(() => [graphicsReviewMcpProvider({ limits: LIMITS, timeoutMs: TIMEOUT_MS, ...host })], () => {})
  const [entry] = catalog.tools()
  return (work, signal = call.signal) => catalog.run(entry!, { image, work, subject: 'eight props on a neutral stage' }, { ...call, signal })
}

/**
 * The text of a result.
 * @param result - the result.
 * @returns its text blocks, joined.
 */
function text(result: McpCallResult): string {
  return result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

describe('ReviewedWorks', () => {
  it('gives one work two reviews at most, and keeps the text of the last for the next', () => {
    expect(MAX_REVIEWS).toBe(2)
    const works = new ReviewedWorks(60_000, () => 0)
    const first = works.start('props')!
    expect(first.earlier).toBeUndefined()
    expect(first.given('first notes')).toBe(1)
    const second = works.start('props')!
    expect(second.earlier).toBe('first notes')
    expect(second.given('second notes')).toBe(2)
    expect(works.start('props')).toBeUndefined()
    expect(works.start('title screen')?.earlier).toBeUndefined()
  })

  it('lets calls at the same time take only the places left, and gives back the place of a call that fails', () => {
    const works = new ReviewedWorks(60_000, () => 0)
    const one = works.start('props')!
    const failed = works.start('props')!
    expect(works.start('props')).toBeUndefined()
    failed[Symbol.dispose]()
    const two = works.start('props')!
    expect(one.given('one')).toBe(1)
    expect(two.given('two')).toBe(2)
    // A place whose review was counted stays taken.
    one[Symbol.dispose]()
    expect(works.start('props')).toBeUndefined()
  })

  it('forgets a work once its last review is older than the memory, but never while a call reviews it', () => {
    let clock = 0
    const works = new ReviewedWorks(1000, () => clock)
    works.start('props')!.given('notes')
    clock = 1000
    const kept = works.start('props')!
    expect(kept.earlier).toBe('notes')
    kept[Symbol.dispose]()
    clock = 1001
    const anew = works.start('props')!
    expect(anew.earlier).toBeUndefined()
    expect(anew.given('new notes')).toBe(1)
    const reviewing = works.start('props')!
    clock = 10_000
    expect(works.start('props')).toBeUndefined()
    expect(reviewing.given('last notes')).toBe(2)
  })

  it('forgets the work reviewed longest ago past a thousand works, but never one under review', () => {
    const works = new ReviewedWorks(60_000, () => 0)
    const reviewing = works.start('reviewing')!
    for (let index = 0; index < 1000; index += 1) works.start(`work ${String(index)}`)!.given('notes')
    const oldest = works.start('work 0')!
    expect(oldest.earlier).toBeUndefined()
    oldest[Symbol.dispose]()
    const next = works.start('work 1')!
    expect(next.earlier).toBe('notes')
    next[Symbol.dispose]()
    expect(reviewing.given('late notes')).toBe(1)
  })
})

describe('graphics_review\'s count for connected agents', () => {
  it('remembers a work for six hours by default, and refuses a memory of nothing', () => {
    expect(Config({}).reviewMemoryMs).toBe(6 * 60 * 60 * 1000)
    expect(() => Config({ reviewMemoryMs: 0 })).toThrow()
  })

  it('reviews a work anew once its last review is older than the memory, without the earlier notes', async () => {
    let clock = 0
    const requests: Omit<ReviewRequest, 'addons' | 'tools'>[] = []
    const run = await connected({
      memoryMs: 60_000,
      now: () => clock,
      review: (request) => {
        requests.push(request)
        return Promise.resolve(`**Fix first:** note ${String(requests.length)}`)
      },
    })
    expect(text(await run('props'))).toContain(FIRST)
    clock = 30_000
    expect(text(await run('props'))).toContain(LAST)
    clock = 90_000
    expect(await run('props')).toMatchObject({ isError: true })
    clock = 90_001
    expect(text(await run('props'))).toContain(FIRST)
    expect(requests.map(request => request.earlier)).toEqual([undefined, '**Fix first:** note 1', undefined])
  })

  it('gives back the place of a call that its agent cancels or that runs out of time while the reviewer works', async () => {
    const started: AbortSignal[] = []
    const run = await connected({
      memoryMs: 60_000,
      now: () => 0,
      review: (_request, exec) => {
        started.push(exec.signal)
        if (started.length > 2) return Promise.resolve('**Fix first:** Bevel the crates.')
        // The first two reviews last until their call ends.
        return new Promise<string>((_resolve, reject) => {
          exec.signal.addEventListener('abort', () => { reject(exec.signal.reason as Error) }, { once: true })
        })
      },
    })
    const cancel = new AbortController()
    const cancelled = run('props', cancel.signal)
    await vi.waitFor(() => { expect(started).toHaveLength(1) })
    cancel.abort(new Error('The agent cancelled the call.'))
    expect(await cancelled).toEqual({ isError: true, content: [{ type: 'text', text: 'The agent cancelled the call.' }] })
    // The tool's time limit runs on a clock that the spec moves.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const late = run('props')
      await vi.waitFor(() => { expect(started).toHaveLength(2) })
      vi.advanceTimersByTime(TIMEOUT_MS)
      expect(await late).toEqual({ isError: true, content: [{ type: 'text', text: `tool call timed out after ${String(TIMEOUT_MS)}ms` }] })
    } finally {
      vi.useRealTimers()
    }
    expect(text(await run('props'))).toContain(FIRST)
    expect(text(await run('props'))).toContain(LAST)
    expect(await run('props')).toEqual({ isError: true, content: [{ type: 'text', text: REFUSAL }] })
    expect(started).toHaveLength(4)
  })

  it('lets three calls of one work at the same time take its two places, and refuses the third before any request', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let started = 0
    const run = await connected({
      memoryMs: 60_000,
      now: () => 0,
      review: async () => {
        started += 1
        await gate
        return '**Fix first:** Bevel the crates.'
      },
    })
    const runs = [run('props'), run('props'), run('props')]
    await vi.waitFor(() => { expect(started).toBe(2) })
    const refused = await Promise.race(runs)
    expect(refused).toEqual({ isError: true, content: [{ type: 'text', text: REFUSAL }] })
    release()
    const lines = (await Promise.all(runs)).filter(result => result.isError !== true).map(result => text(result).split('\n').at(-1))
    expect(lines.toSorted()).toEqual([FIRST, LAST])
    expect(started).toBe(2)
  })
})
