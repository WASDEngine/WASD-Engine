/**
 * Whether the library is open to the account: the tools, their prompt section, and the window's view come and go with
 * the site's answer, at each change of the account, and leave nothing behind once the plugin stops.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LibraryAvailability } from '../src/availability.ts'
import { AssetLibraryError } from '../src/errors.ts'
import type { LibraryCatalog, LibraryView } from '../src/types.ts'
import { callTool, compose, failure, offered, TOOLS, type Composition } from './composition.ts'
import { TOKEN } from './fixtures.ts'

const CATALOG: LibraryCatalog = { kinds: ['model'], categories: [], styles: {}, themes: {}, colors: [], levels: [], reasons: [] }

let composition: Composition | undefined

afterEach(async () => {
  await composition?.cleanup()
  composition = undefined
})

/** The library's section of the system prompt, if it has one. */
async function section(current: Composition): Promise<string | undefined> {
  const prompt = await current.ctx.systemPrompt.assemble(current.agent)
  return /# Asset Library\n[^\n]*/u.exec(JSON.stringify(prompt).replaceAll('\\n', '\n'))?.[0]
}

describe('the library in a composition', () => {
  it('offers its tools and its prompt section while the site says that the account may use it', async () => {
    const current = composition = await compose({ open: false, config: { refreshMs: 20 } })
    await vi.waitFor(() => { expect(current.fake.to('').length).toBeGreaterThan(1) })
    expect(offered(current.ctx)).toEqual([])
    expect(await section(current)).toBeUndefined()
    current.fake.open = true
    await vi.waitFor(() => { expect(offered(current.ctx)).toEqual([...TOOLS]) })
    expect(await section(current)).toContain('The library_* tools find game assets that other people made with WASD Engine')
    current.fake.open = false
    await vi.waitFor(() => { expect(offered(current.ctx)).toEqual([]) })
    expect(await section(current)).toBeUndefined()
  })

  it('asks again when the account signs in, signs out, or changes, and at once when the site refuses a call', async () => {
    const current = composition = await compose({ signedIn: false })
    const { fake, account, ctx } = current
    expect(offered(ctx)).toEqual([])
    expect(fake.requests).toEqual([])
    account.become({ origin: fake.origin, token: TOKEN, userId: 'owner' })
    await vi.waitFor(() => { expect(offered(ctx)).toEqual([...TOOLS]) })
    account.become(null)
    await vi.waitFor(() => { expect(offered(ctx)).toEqual([]) })
    account.become({ origin: fake.origin, token: TOKEN, userId: 'other' })
    await vi.waitFor(() => { expect(offered(ctx)).toEqual([...TOOLS]) })
    fake.open = false
    expect(failure(await callTool(current, 'library_search', { query: 'a' }))).toEqual({ name: 'AssetLibraryError', code: 'LIBRARY_CLOSED' })
    await vi.waitFor(() => { expect(offered(ctx)).toEqual([]) })
  })

  it('tells the window of each change, and leaves nothing behind when it stops', async () => {
    const current = composition = await compose({ config: { refreshMs: 20 } })
    const views: LibraryView[] = []
    const following = (async () => {
      for await (const view of current.library.follow(new AbortController().signal)) views.push(view)
    })()
    await vi.waitFor(() => { expect(views).toHaveLength(1) })
    expect(views[0]?.catalog).toEqual({
      kinds: ['model', 'animation', 'image', 'sound_effect', 'music'],
      // A kind and a level that this version of the app does not know are left out.
      categories: [
        { name: 'Things', kinds: ['model', 'image'], categories: ['container', 'food'] },
        { name: 'Living', kinds: ['model'], categories: ['creature'] },
      ],
      styles: { all: ['flat', 'low-poly'], image: ['flat'], model: ['low-poly'] },
      themes: { all: ['fantasy', 'pirates'], model: ['fantasy', 'pirates'] },
      colors: ['yellow', 'brown', 'gray'],
      levels: ['high', 'middle'],
      reasons: [{ id: 'faulty', name: 'It is broken or faulty' }, { id: 'other', name: 'Something else' }],
    })
    current.fake.open = false
    await vi.waitFor(() => { expect(views.at(-1)).toEqual({ catalog: null }) })
    current.fake.open = true
    await vi.waitFor(() => { expect(offered(current.ctx)).toEqual([...TOOLS]) })
    expect([...current.routes.keys()]).toEqual(['/api/asset-library.file'])
    await current.unload()
    await following
    expect(offered(current.ctx)).toEqual([])
    expect(await section(current)).toBeUndefined()
    expect(current.routes.size).toBe(0)
    // A question that was on its way may still arrive, and none may follow it.
    await vi.waitFor(async () => {
      const asked = current.fake.requests.length
      await new Promise((resolve) => { setTimeout(resolve, 100) })
      expect(current.fake.requests).toHaveLength(asked)
    })
  })
})

describe('LibraryAvailability', () => {
  /** An availability whose site answers from a script, the last answer again and again. */
  function scripted(answers: ReadonlyArray<LibraryCatalog | undefined | Error>): {
    readonly availability: LibraryAvailability
    readonly reports: string[]
    readonly seen: Array<LibraryCatalog | undefined>
    stop(): Promise<void>
    asked(): number
  } {
    let asked = 0
    const reports: string[] = []
    const seen: Array<LibraryCatalog | undefined> = []
    const availability = new LibraryAvailability({
      catalog: () => {
        const answer = answers[Math.min(asked, answers.length - 1)]
        asked += 1
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
      },
    }, { refreshMs: 5, retryMs: 5, report: (error) => { reports.push(error.message) } })
    availability.watchers.add(() => { seen.push(availability.catalog) })
    const end = new AbortController()
    const done = availability.follow({
      getPlatformSession: () => Promise.resolve(null),
      async* watch(signal: AbortSignal) {
        yield {}
        await new Promise((resolve) => { signal.addEventListener('abort', resolve) })
      },
    } as never, end.signal)
    return {
      availability, reports, seen, asked: () => asked,
      async stop() {
        end.abort()
        await done
      },
    }
  }

  it('keeps what it knew while the site cannot be reached, and reports the first failure of a run', async () => {
    const down = new AssetLibraryError('Cannot reach WASD Engine.', 'LIBRARY_REQUEST_FAILED')
    const current = scripted([CATALOG, down, down, CATALOG, down, CATALOG])
    await vi.waitFor(() => { expect(current.asked()).toBeGreaterThan(6) })
    expect(current.seen).toEqual([CATALOG])
    expect(current.reports).toEqual(['Cannot reach WASD Engine.', 'Cannot reach WASD Engine.'])
    await current.stop()
    expect(current.availability.catalog).toBeUndefined()
    expect(current.seen).toEqual([CATALOG, undefined])
  })

  it('closes the library for a sign-in that the site refuses', async () => {
    const current = scripted([CATALOG, new AssetLibraryError('The WASD Engine sign-in has expired.', 'LIBRARY_ACCOUNT')])
    await vi.waitFor(() => { expect(current.asked()).toBeGreaterThan(2) })
    expect(current.seen).toEqual([CATALOG, undefined])
    await current.stop()
  })
})
