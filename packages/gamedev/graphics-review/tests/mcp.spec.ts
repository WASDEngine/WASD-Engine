/**
 * The graphics review for agents connected through WASD Engine's MCP server: the provider `graphics` in the server's
 * catalog, with its description in the instructions' overview and its tool, which takes only an absolute image path
 * and ends its result with which review of the work it was.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'
import { GameToolCatalog } from '@deepseek-ai/dsh-game-mcp/src/catalog.ts'
import type { GameMcpCall } from '@deepseek-ai/dsh-game-mcp'
import { sessionFiles } from '@deepseek-ai/dsh-game-mcp/kit'
import { argumentError } from '../src/errors.ts'
import { graphicsReviewMcpProvider, MCP_PROVIDER_ID } from '../src/mcp.ts'
import { MCP_DESCRIPTION, MCP_INSTRUCTIONS } from '../src/prompt.ts'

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
  projects: [],
  tasks: {
    open: () => Promise.reject(new Error('the review gives no task')),
    find: () => Promise.reject(new Error('the review gives no task')),
  },
}

describe('graphicsReviewMcpProvider', () => {
  const reviewed: string[] = []
  const provider = graphicsReviewMcpProvider({
    limits: { maxBytes: 1024 * 1024, maxEdge: 1568, maxPixels: 1_150_000, minPixels: 544 * 544 },
    timeoutMs: 60_000,
    memoryMs: 60_000,
    now: () => 0,
    image: sessionFiles({ workingDirectory: { ensure: () => Promise.reject(new Error('the review needs no Session')) } }, argumentError, 'image'),
    review: (request) => {
      reviewed.push(request.subject)
      return Promise.resolve('**Fix first:** Raise the title\'s contrast against the sky.')
    },
  })

  it('offers graphics_review under the graphics prefix, read-only, with its description in the server instructions and its guide in a search of the plugin', async () => {
    expect(provider).toMatchObject({ id: MCP_PROVIDER_ID, title: 'Graphics review', description: MCP_DESCRIPTION, instructions: MCP_INSTRUCTIONS })
    // The review needs no application, so the provider is always ready.
    await expect(provider.status(new AbortController().signal)).resolves.toEqual({ state: 'ready' })
    const [tool] = provider.tools()
    expect(tool).toMatchObject({ name: 'graphics_review', readOnly: true })
    const catalog = new GameToolCatalog(() => [provider], () => {})
    expect(catalog.instructions()).toContain(`\n- graphics: ${MCP_DESCRIPTION}\n`)
    expect(catalog.instructions()).not.toContain(MCP_INSTRUCTIONS)
    expect(await catalog.search('', MCP_PROVIDER_ID, new AbortController().signal))
      .toContain(`Graphics review guide (where it names one of the tools below without the graphics_ prefix, add the prefix):\n\n${MCP_INSTRUCTIONS}\n\n`)
  })

  it('reviews an image at an absolute path or at one from the agent\'s game project, and refuses a path that starts from no known folder', async () => {
    folder = await mkdtemp(join(tmpdir(), 'dsh-graphics-review-mcp-'))
    const image = join(folder, 'shot.png')
    await writeFile(image, await sharp({ create: { width: 64, height: 64, channels: 3, background: '#336699' } }).png().toBuffer())
    const catalog = new GameToolCatalog(() => [provider], () => {})
    const [entry] = catalog.tools()
    const done = await catalog.run(entry!, { image, kind: 'batch', work: 'title screen', subject: 'the title screen' }, call)
    expect(done).toEqual({
      content: [{
        type: 'text',
        text: `Graphics review of ${image}:\n\n**Fix first:** Raise the title's contrast against the sky.\n\nReview 1 of 3 of "title screen". Make `
          + 'its Fix first changes in one pass, then review this work again with a new image of all of it, the same work, and previous with what '
          + 'you changed and which notes you left and why.',
      }],
    })
    expect(reviewed).toEqual(['the title screen'])
    const relative = { image: 'shot.png', kind: 'batch', work: 'title screen', subject: 'the title screen' }
    const inProject = await catalog.run(entry!, relative, { ...call, projects: [folder] })
    expect(inProject.content).toMatchObject([{ text: expect.stringContaining(`Graphics review of ${image}:`) as string }])
    const { image: path, ...others } = relative
    const underAnotherName = await catalog.run(entry!, { ...others, path }, { ...call, projects: [folder] })
    expect(underAnotherName.content).toMatchObject([{ text: expect.stringContaining(`Graphics review of ${image}:`) as string }])
    const refused = await catalog.run(entry!, relative, call)
    expect(refused).toEqual({ isError: true, content: [{ type: 'text', text: 'WASD Engine cannot tell which folder image starts from. Pass its absolute path.' }] })
  })

  it('refuses a Windows network path, which would connect to another computer with the user\'s credentials, on any system', async () => {
    const catalog = new GameToolCatalog(() => [provider], () => {})
    const [entry] = catalog.tools()
    for (const image of ['//fileserver/share/shot.png', '\\\\fileserver\\share\\shot.png']) {
      const refused = await catalog.run(entry!, { image, kind: 'batch', work: 'menu', subject: 'the menu' }, call)
      expect(refused).toEqual({ isError: true, content: [{ type: 'text', text: `${image} is a network path; pass an image on this computer.` }] })
    }
    expect(reviewed).not.toContain('the menu')
  })
})
