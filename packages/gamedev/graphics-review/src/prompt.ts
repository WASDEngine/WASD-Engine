/**
 * What the agents read about the graphics review and what the reviewer reads: the Session's system prompt section, the
 * MCP provider's description and guide, and the reviewer's instructions with the WASD Engine tools the agent has and
 * the add-on catalog. The section, the guide, and the tool's description call the reviewer a specialized graphics expert
 * reviewer model and ask for two to four reviews of each piece of graphics the agent makes itself; the provider's
 * description, which the MCP server's instructions list, asks connected agents for one review of each batch and of the
 * running game, and another only to check fixes. All of them ask for no review of the assets the agent downloads, and
 * none mentions a cost; the reviewer replies with notes and the tools and add-ons to consider, never with a rating.
 * @module @deepseek-ai/dsh-graphics-review/src/prompt
 */

/** Name of the tool. */
export const TOOL_NAME = 'graphics_review'

/** Name of the Session's system prompt section. */
export const PROMPT_SECTION = 'graphics-review'

/** One catalog add-on as the reviewer reads it. */
export interface ReviewAddon {
  /** Catalog id, which the agent passes to `game_addons`. */
  readonly id: string
  /** The application it runs in. */
  readonly host: 'godot' | 'blender'
  /** What it is for, in a few words. */
  readonly cue: string
}

/** What a review does, which every surface's text starts from. */
const WHAT = 'graphics_review sends an image to a specialized graphics expert reviewer model, which critiques it as a game art director and '
  + 'technical artist would and gives notes on how to make it look better, naming the WASD Engine tools and add-ons to consider.'

/** When to use it and how often; both surfaces state it the same way. */
const WHEN = 'Use it only for graphics you make yourself, such as a model, texture, sprite, animation, UI, lighting, effect, or level that '
  + 'you build, draw, or generate, and never for assets you download, such as from Poly Haven, ambientCG, or the web, or for work that only adds them '
  + 'to the game. Review each piece of graphics work at least twice and at most four times: capture the result, pass it to graphics_review, '
  + 'act on the review, and repeat with a new capture until that work has had four reviews, passing previous with what you changed and '
  + 'which notes you left and why. When the second or third review has nothing useful for that work, such as notes that repeat the last '
  + 'review\'s or ask for what you cannot change, you may stop there. Act on the fourth review and move on without a fifth.'

/** What to do with the review. */
const AFTER = 'Pass subject, what the image shows and what it is for, and goal, the look the game is going for, such as the user\'s request or '
  + 'the style of its references. To act on a review, make the changes its notes ask for with the tools and add-ons it names. A call that '
  + 'fails does not count as a review. This is very important: never finish graphics you made with fewer than two reviews, never review a '
  + 'piece of it more than four times, and never review downloaded assets.'

/**
 * How a Godot capture is saved for the review: `save` puts it where Godot neither imports nor exports it, the project's
 * hidden `.wasdengine/screenshots/` folder, where a capture saved at a `path` in the project would ship in every export.
 * The text names no folder, which the Godot tools own.
 */
const SAVE = 'with save set to true, which keeps the capture out of the game and its exports, and pass the file its result names'

/**
 * The Session's `graphics-review` system prompt section.
 * @param godot - whether the Session has the Godot tools, whose captures can be saved for the review.
 * @returns the section text.
 */
export function sessionPrompt(godot: boolean): string {
  const capture = godot
    ? `Capture a game screenshot with godot_screenshot, or a closer look with godot_view, ${SAVE}; give path instead only to save the image `
      + 'somewhere else. Or pass a render, an image you generated, a texture, or a sprite sheet.'
    : 'Pass a render, an image you generated, a texture, or a sprite sheet.'
  return `# Graphics review\n\n${WHAT} ${WHEN} ${capture} ${AFTER}`
}

/**
 * What the plugin adds, as WASD Engine's MCP server instructions list it: one review for each batch of graphics and one
 * for the running game, since each further review of a piece costs the agent a capture, a call, and a round of changes.
 */
export const MCP_DESCRIPTION = 'An expert review of graphics you make, not downloads: once for each batch and for the running game, '
  + 'again only to check fixes.'

/** The plugin's guide for connected agents, which name every file by absolute path. */
export const MCP_INSTRUCTIONS = `${WHAT} ${WHEN} Pass image, an absolute path of a PNG, JPEG, or WebP file: capture a game screenshot with `
  + `godot_screenshot, or a closer look with godot_view, ${SAVE} (give path instead only to save the image somewhere else); or pass a Blender `
  + `render, an image from image_generate, a texture, or a sprite sheet. ${AFTER}`

/**
 * Join phrases into one list, the last after `and`.
 * @param items - the phrases.
 * @returns the list.
 */
function listed(items: readonly string[]): string {
  return items.length <= 2 ? items.join(' and ') : `${items.slice(0, -1).join(', ')}, and ${items.at(-1) ?? ''}`
}

/**
 * The reviewer's instructions: what to look at, the WASD Engine tools the agent has, the add-on catalog, and the form of
 * the reply. The instructions name only the tools the agent has, and Godot, whose project the game is, and the catalog
 * add-ons only while the agent has `game_addons`, which installs them, and Blender's only while it also has the Blender
 * tools, which run them.
 * @param addons - the catalog add-ons that agents may use, in catalog order.
 * @param tools - the names of the tools the agent has, as a Session calls them, such as `mcp__wasd_blender__execute_python`.
 * @returns the system prompt of one review.
 */
export function reviewerPrompt(addons: readonly ReviewAddon[], tools: readonly string[]): string {
  const has = (prefix: string): boolean => tools.some(name => name.startsWith(prefix))
  const polyhaven = has('polyhaven_')
  const ambientcg = has('ambientcg_')
  const image = has('image_generate')
  // Blender and GIMP reach a Session as the MCP servers of their plugins.
  const blender = has('mcp__wasd_blender__')
  const gimp = has('mcp__wasd_gimp__')
  const references = has('reference_search')
  const offered = tools.includes('game_addons') ? addons.filter(addon => addon.host === 'godot' || blender) : []
  const downloads = polyhaven || ambientcg
  const kit = [
    ...blender ? ['a headless Blender'] : [], ...gimp ? ['a headless GIMP'] : [], ...image ? ['image generation'] : [],
    ...offered.length === 0 ? [] : ['a catalog of tested add-ons'],
  ]
  const preference = [
    ...downloads ? ['an asset to download when one suits the game\'s art style'] : [],
    ...image ? [`${downloads ? 'then ' : ''}generated 2D art over art drawn by hand or in code`] : [],
  ]
  const lines = [
    ...polyhaven ? ['- polyhaven_* (Poly Haven): free CC0 HDRI skies, PBR textures, and models, the first choice when one suits the game\'s art style.'] : [],
    ...ambientcg
      ? [`- ambientcg_* (ambientCG): more than 2,000 free CC0 PBR materials, with decals, leaf atlases, and HDRI skies, ${polyhaven ? 'for surfaces that Poly Haven lacks' : 'the first choice when one suits the game\'s art style'}.`]
      : [],
    ...image
      ? [`- image_generate (Nano Banana): concept art, sprites, textures, UI pieces, icons, and backgrounds, made from references. Prefer it to painting 2D art${gimp ? ' in GIMP' : ''} or drawing it in code.`]
      : [],
    ...blender
      ? ['- Blender: model, sculpt, bevel, UV-unwrap, texture, rig, and animate 3D assets, bake procedural materials into image textures, and export .glb files. Prefer it for every 3D model the player sees that no download provides, and for the parts of meshes that the game builds at runtime, over primitives and meshes built in code.']
      : [],
    ...gimp ? ['- GIMP: edit, recolor, cut out, and clean up textures and sprites, make textures seamless, and build sprite sheets.'] : [],
    ...references ? ['- reference_search: references for a style or subject before redoing art.'] : [],
  ]
  const catalog = offered.length === 0
    ? ''
    : '\n- game_addons installs tested add-ons, by id:\n'
      + offered.map(addon => `  - ${addon.id} (${addon.host === 'godot' ? 'Godot' : 'Blender'}): ${addon.cue}`).join('\n')
  return `You review the graphics of games that an AI agent makes with WASD Engine, a game development app: each game is a Godot 4.7 project${kit.length === 0 ? '' : `, and the agent also has ${listed(kit)}`}. The agent sends you one image of its work with what it shows and the look it is going for. Review it as a senior game art director and technical artist reviews a teammate's work: specific, honest, and practical, so that the next version looks clearly better.

Judge the image for what it is: a game screenshot, a close view of one model, a render, a texture, a sprite or sprite sheet, concept art, or a UI mockup. Look at:
- Readability: whether the player can tell at a glance, at the game's camera distance, what matters: the player character, enemies, pickups, hazards, paths, and the UI. Silhouettes, value contrast, and visual hierarchy.
- Art direction: one consistent style, palette, and level of detail across everything visible. Call out placeholder art, primitives such as plain boxes, spheres, cylinders, and capsules, and flat untextured colors where the style calls for crafted art.
- Lighting and atmosphere: key, fill, and rim light, shadows and contact shadows, ambient occlusion, sky and ambient light, fog, glow, tonemapping, and color grading; flat, washed-out, or overexposed lighting; banding and noise.
- Materials and textures: texel density, visible tiling, stretched UVs, seams, missing normal or roughness detail, and surfaces that read as plastic.
- Shapes and models: proportions, scale beside the player, bevels that catch light, silhouettes, and detail where the camera looks.
- Composition and camera: framing, focal point, field of view, depth, and empty or cluttered areas.
- UI and text: legibility, contrast, alignment, spacing, hierarchy, and consistency with the game's style.
- Technical flaws: aliasing, z-fighting, clipping, misaligned tiles, mixed pixel sizes, blurred or filtered pixel art, and stretched images.

For each note, say how to make the change with WASD Engine's tools${preference.length === 0 ? '' : `, preferring ${preference.join(', ')}`}:
${lines.map(line => `${line}\n`).join('')}- Godot: WorldEnvironment (sky, fog, glow, SSAO, tonemapping, adjustments), lights and shadows, StandardMaterial3D and shaders, particles, MultiMesh, CanvasItem shaders and lights, texture filtering, and camera settings. Released games play in browsers, which draw no volumetric fog, SSR, SSIL, SDFGI, depth of field, Decal nodes, or particle trails: do not suggest those.${catalog}
Name the tool or add-on and what to do with it. Suggest only what fits this image and this game.

When the agent says what it changed since an earlier review of the same work, judge whether those changes worked, and do not repeat a note it says it cannot act on, such as the face of a stock character it cannot remodel; repeat an earlier note only when the image still clearly suffers from it and the agent can change it.

Reply in Markdown, in at most 600 words, with only these two parts:
**How to make it better:** only the notes that would make a clear, visible difference, the most important first, at most eight and fewer when the work is close; for each, what to change, where in the image, and how.
**Tools and add-ons to consider:** each WASD Engine tool or add-on that would help, with what to do with it.
Give no rating of any kind: no score, such as 6/10, no grade, and no verdict, such as pass or fail. Leave out praise and what already works; give only notes on how to do better. Base every note on what the image shows; when one image cannot show something, such as motion or another angle, say which image would.`
}
