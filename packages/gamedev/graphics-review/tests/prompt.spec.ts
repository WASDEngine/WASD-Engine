/**
 * What the agents read about the graphics review: a specialized graphics expert reviewer model to use two to four
 * times for each piece of graphics the agent makes itself, never for downloaded assets, on Godot captures saved where
 * no export carries them, with no word of its cost or of the model behind it in the section, the MCP guide, or the
 * tool's declaration; what the reviewer reads, which asks for notes and the tools and add-ons to consider and no
 * rating; and the Session's section in a composed Host.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type SystemPromptService from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { MCP_WORDING } from '../src/mcp.ts'
import { MCP_DESCRIPTION, MCP_INSTRUCTIONS, reviewerPrompt, sessionPrompt } from '../src/prompt.ts'
import { graphicsReviewToolDefinition, SESSION_WORDING } from '../src/tools.ts'
import { compose, type Composition } from './composition.ts'

let current: Composition | undefined

/**
 * An agent scope that cannot see the named tools, as an agent of a Session whose plugins are off sees them.
 * @param ctx - the composed Host context.
 * @param deny - the tool names the scope hides.
 * @returns the agent.
 */
async function restrictedAgent(ctx: Context, deny: string[]): Promise<Agent> {
  const agent = { id: brandString<SessionId>('restricted') } as Agent
  let scope!: Scope
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, agent) }, { inject: ['tools', 'systemPrompt'] }))
  scope.ctx.tools.restrict({ deny })
  return agent
}

afterEach(async () => {
  await current?.cleanup()
  current = undefined
})

const WHAT = 'graphics_review sends an image to a specialized graphics expert reviewer model, which critiques it as a game art director and '
  + 'technical artist would and gives notes on how to make it look better, naming the WASD Engine tools and add-ons to consider.'
const WHEN = 'Use it only for graphics you make yourself, such as a model, texture, sprite, animation, UI, lighting, effect, or level that '
  + 'you build, draw, or generate, and never for assets you download, such as from Poly Haven, ambientCG, or the web, or for work that only adds them '
  + 'to the game. Review each piece of graphics work at least twice and at most four times: capture the result, pass it to graphics_review, '
  + 'act on the review, and repeat with a new capture until that work has had four reviews, passing previous with what you changed and '
  + 'which notes you left and why. When the second or third review has nothing useful for that work, such as notes that repeat the last '
  + 'review\'s or ask for what you cannot change, you may stop there. Act on the fourth review and move on without a fifth.'
const AFTER = 'Pass subject, what the image shows and what it is for, and goal, the look the game is going for, such as the user\'s request or '
  + 'the style of its references. To act on a review, make the changes its notes ask for with the tools and add-ons it names. A call that '
  + 'fails does not count as a review. This is very important: never finish graphics you made with fewer than two reviews, never review a '
  + 'piece of it more than four times, and never review downloaded assets.'

const SAVE = 'with save set to true, which keeps the capture out of the game and its exports, and pass the file its result names'

/** One tool of each WASD Engine plugin that the reviewer may name, by the names a Session calls them. */
const EVERY_TOOL = [
  'polyhaven_search', 'ambientcg_search', 'image_generate', 'mcp__wasd_blender__execute_python', 'mcp__wasd_gimp__open_image', 'reference_search',
  'game_addons',
]

/** A host for building the tool's declaration, which these specs read and never call. */
const HOST = {
  limits: { maxBytes: 1, maxEdge: 1, maxPixels: 1, minPixels: 0 }, timeoutMs: 1000,
  image: () => Promise.resolve(''), review: () => Promise.resolve(''),
}

describe('the graphics review in the agents\' instructions', () => {
  it('asks the Session\'s agent to review each piece of its own graphics two to four times and downloads never, saving Godot captures where no export carries them when it has Godot', () => {
    expect(sessionPrompt(true)).toBe(`# Graphics review\n\n${WHAT} ${WHEN} Capture a game screenshot with godot_screenshot, or a closer look `
      + `with godot_view, ${SAVE}; give path instead only to save the image somewhere else. Or pass a render, an image you generated, a texture, `
      + `or a sprite sheet. ${AFTER}`)
    expect(sessionPrompt(false)).toBe(`# Graphics review\n\n${WHAT} ${WHEN} Pass a render, an image you generated, a texture, or a sprite sheet. ${AFTER}`)
  })

  it('tells connected agents the same in the overview and the guide, with absolute paths', () => {
    expect(MCP_DESCRIPTION).toBe('A specialized graphics expert reviewer model for graphics you make, not downloads. '
      + 'Review each piece two to four times with new images, acting on its notes; stop early when one has nothing useful.')
    expect(MCP_INSTRUCTIONS).toBe(`${WHAT} ${WHEN} Pass image, an absolute path of a PNG, JPEG, or WebP file: capture a game screenshot with `
      + `godot_screenshot, or a closer look with godot_view, ${SAVE} (give path instead only to save the image somewhere else); or pass a Blender `
      + `render, an image from image_generate, a texture, or a sprite sheet. ${AFTER}`)
  })

  it('names Godot captures saved where no export carries them in the tool\'s image parameter', () => {
    expect(SESSION_WORDING.image).toBe('Path of the PNG, JPEG, or WebP image to review, relative to the working directory or absolute: a game '
      + 'screenshot that godot_screenshot or godot_view saved with save set to true, a render, a generated image, a texture, or a sprite sheet.')
    expect(MCP_WORDING.image).toBe('Absolute path of the PNG, JPEG, or WebP image to review: a game screenshot that godot_screenshot or '
      + 'godot_view saved with save set to true, a Blender render, an image from image_generate, a texture, or a sprite sheet.')
  })

  it('asks in the tool\'s description, on both surfaces, for two to four reviews of each piece of the agent\'s own graphics and none of downloads', () => {
    for (const wording of [SESSION_WORDING, MCP_WORDING]) {
      const tool = graphicsReviewToolDefinition(HOST, wording)
      expect(tool.description).toContain('Use it only for graphics you build, draw, or generate, never '
        + 'for assets you download, such as from Poly Haven, ambientCG, or the web, or for work that only adds them to the game. Call it at least twice and '
        + 'at most four times for each piece of graphics work, each time with a new image of the result: after the work, then after acting on '
        + 'each review, up to four reviews, passing previous with what you changed and which notes you left; when the second or third review '
        + 'has nothing useful for that work, such as notes that repeat the last review\'s or ask for what you cannot change, you may stop '
        + 'there. Act on the fourth review too, then move on.')
      expect(JSON.stringify(tool.parameters)).toContain('For a second, third, or fourth review of the same work:')
    }
  })

  it('never mentions a cost, a model name, or a provider, in the instructions or the tool\'s declaration', () => {
    const declarations = [SESSION_WORDING, MCP_WORDING].map((wording) => {
      const tool = graphicsReviewToolDefinition(HOST, wording)
      expect(JSON.stringify(tool.parameters)).toContain(JSON.stringify(wording.image))
      return JSON.stringify({ description: tool.description, parameters: tool.parameters })
    })
    for (const text of [sessionPrompt(true), sessionPrompt(false), MCP_DESCRIPTION, MCP_INSTRUCTIONS, ...declarations]) {
      expect(text).not.toMatch(/cost|credit|charge|usage|price|DeepSeek|deepseek|same model|LLM/u)
      // Godot keeps the captures where its tools say; these texts name no folder for them.
      expect(text).not.toMatch(/screenshots/u)
    }
  })

  it('gives the reviewer the tools in the agents\' order of preference, the add-ons by id, and a reply of notes and tools with no rating', () => {
    const prompt = reviewerPrompt([{ id: 'sky3d', host: 'godot', cue: 'day and night sky' }], EVERY_TOOL)
    expect(prompt).toContain('each game is a Godot 4.7 project, and the agent also has a headless Blender, a headless GIMP, image generation, '
      + 'and a catalog of tested add-ons. The agent sends you one image')
    expect(prompt).toContain('- Blender: model, sculpt, bevel, UV-unwrap, texture, rig, and animate 3D assets')
    expect(prompt).toContain('preferring an asset to download when one suits the game\'s art style, then generated 2D art over art drawn by hand or in code')
    expect(prompt).toContain('- ambientcg_* (ambientCG): more than 2,000 free CC0 PBR materials, with decals, leaf atlases, and HDRI skies, for surfaces that Poly Haven lacks.')
    expect(prompt).toContain('Prefer it to painting 2D art in GIMP or drawing it in code.')
    expect(prompt).toContain('- reference_search: references for a style or subject before redoing art.')
    const order = ['- polyhaven_* (Poly Haven):', '- ambientcg_* (ambientCG):', '- image_generate (Nano Banana):', '- Blender:', '- GIMP:'].map(item => prompt.indexOf(item))
    expect(order.every((at, index) => at > 0 && (index === 0 || at > (order[index - 1] ?? 0)))).toBe(true)
    expect(prompt).toContain('- game_addons installs tested add-ons, by id:\n  - sky3d (Godot): day and night sky')
    expect(prompt).toContain('When the agent says what it changed since an earlier review of the same work, judge whether those changes '
      + 'worked, and do not repeat a note it says it cannot act on, such as the face of a stock character it cannot remodel; repeat an earlier '
      + 'note only when the image still clearly suffers from it and the agent can change it.')
    expect(prompt).toContain('Reply in Markdown, in at most 600 words, with only these two parts:\n'
      + '**How to make it better:** only the notes that would make a clear, visible difference, the most important first, at most eight and '
      + 'fewer when the work is close; for each, what to change, where in the image, and how.\n'
      + '**Tools and add-ons to consider:** each WASD Engine tool or add-on that would help, with what to do with it.\n'
      + 'Give no rating of any kind: no score, such as 6/10, no grade, and no verdict, such as pass or fail. Leave out praise and what already '
      + 'works; give only notes on how to do better.')
    expect(reviewerPrompt([], EVERY_TOOL)).not.toContain('game_addons installs')
  })

  it('names only the tools the agent has, so a plugin switched off is never suggested', () => {
    const bare = reviewerPrompt([], ['graphics_review', 'read', 'godot_screenshot'])
    expect(bare).toContain('each game is a Godot 4.7 project. The agent sends you one image')
    expect(bare).toContain('For each note, say how to make the change with WASD Engine\'s tools:\n- Godot: WorldEnvironment')
    expect(bare).not.toMatch(/polyhaven|ambientcg|image_generate|Blender|GIMP|reference_search|preferring|game_addons/u)
    // Without Poly Haven, ambientCG comes first, and without GIMP the image tool's line names no GIMP.
    const some = reviewerPrompt([], ['ambientcg_search', 'ambientcg_download', 'image_generate'])
    expect(some).toContain('each game is a Godot 4.7 project, and the agent also has image generation. The agent sends you')
    expect(some).toContain('For each note, say how to make the change with WASD Engine\'s tools, preferring an asset to download when one suits '
      + 'the game\'s art style, then generated 2D art over art drawn by hand or in code:\n- ambientcg_* (ambientCG): more than 2,000 free CC0 PBR '
      + 'materials, with decals, leaf atlases, and HDRI skies, the first choice when one suits the game\'s art style.\n- image_generate (Nano Banana): '
      + 'concept art, sprites, textures, UI pieces, icons, and backgrounds, made from references. Prefer it to painting 2D art or drawing it in code.\n- Godot:')
    expect(some).not.toMatch(/polyhaven|Poly Haven lacks|Blender|GIMP|reference_search/u)
    // Image generation alone sets the only preference; Blender and GIMP count by the names a Session calls their MCP tools.
    expect(reviewerPrompt([], ['image_generate'])).toContain('WASD Engine\'s tools, preferring generated 2D art over art drawn by hand or in code:\n')
    const apps = reviewerPrompt([{ id: 'sky3d', host: 'godot', cue: 'day and night sky' }], ['mcp__wasd_blender__execute_python', 'mcp__wasd_gimp__open_image', 'game_addons'])
    expect(apps).toContain('the agent also has a headless Blender, a headless GIMP, and a catalog of tested add-ons.')
    expect(apps).toContain('WASD Engine\'s tools:\n- Blender: model')
    expect(apps).toContain('\n- GIMP: edit, recolor')
  })

  it('names the catalog add-ons only while the agent has game_addons, and Blender\'s only while it has the Blender tools', () => {
    const addons = [{ id: 'sky3d', host: 'godot', cue: 'day and night sky' }, { id: 'sapling-tree-gen', host: 'blender', cue: 'parametric trees' }] as const
    const withoutInstaller = reviewerPrompt(addons, ['mcp__wasd_blender__execute_python'])
    expect(withoutInstaller).toContain('the agent also has a headless Blender. The agent sends you')
    expect(withoutInstaller).not.toMatch(/catalog|game_addons|sky3d|sapling-tree-gen/u)
    const godotOnly = reviewerPrompt(addons, ['game_addons'])
    expect(godotOnly).toContain('each game is a Godot 4.7 project, and the agent also has a catalog of tested add-ons. The agent sends you')
    expect(godotOnly).toContain('- game_addons installs tested add-ons, by id:\n  - sky3d (Godot): day and night sky\nName the tool')
    expect(godotOnly).not.toContain('sapling-tree-gen')
    expect(reviewerPrompt(addons, ['game_addons', 'mcp__wasd_blender__execute_python']))
      .toContain('  - sky3d (Godot): day and night sky\n  - sapling-tree-gen (Blender): parametric trees\nName the tool')
    // A catalog whose add-ons are all Blender's names nothing to an agent without Blender.
    expect(reviewerPrompt([addons[1]], ['game_addons'])).not.toMatch(/catalog|game_addons installs/u)
  })

  it('puts the section in the Session\'s system prompt while the tool is registered, without the Godot capture sentence when Godot is absent', async () => {
    current = await compose()
    const section = (await current.ctx.systemPrompt.assemble()).sections.find(entry => entry.name === 'graphics-review')?.text
    expect(section).toBe(sessionPrompt(false))
  })

  it('names the Godot captures while the Session has godot_screenshot, and says nothing to an agent without graphics_review', async () => {
    current = await compose()
    const section = async (context: Parameters<SystemPromptService['assemble']>[0] = {}): Promise<string> =>
      (await current!.ctx.systemPrompt.assemble(context)).sections.find(entry => entry.name === 'graphics-review')?.text ?? ''
    current.ctx.tools.register(defineTool({
      name: 'godot_screenshot', description: 'fixture', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: () => Promise.resolve('done'),
    }))
    expect(await section()).toBe(sessionPrompt(true))
    expect(await section({ scope: await restrictedAgent(current.ctx, ['graphics_review']) })).toBe('')
  })

  it('withdraws its tool, its section, and its provider from the game MCP server when unloaded', async () => {
    current = await compose()
    expect(current.ctx.tools.get('graphics_review')).toBeDefined()
    expect(current.providers.map(provider => provider.id)).toEqual(['graphics'])
    await current.unload()
    expect(current.ctx.tools.get('graphics_review')).toBeUndefined()
    expect(current.providers).toEqual([])
    expect((await current.ctx.systemPrompt.assemble()).sections.map(entry => entry.name)).not.toContain('graphics-review')
  })
})
