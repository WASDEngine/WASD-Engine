/**
 * The model-facing tools of the Asset Library: `library_search` finds assets and shows them on one numbered sheet,
 * `library_asset` shows one closely, `library_download` saves one into a game project, and `library_report` tells the
 * library that one is broken or should not be there. One set of definitions serves one {@link PreviewSurface}: the
 * Session's own agent, whose pictures become attachments for its model, or agents that reach the tools over WASD
 * Engine's MCP server, whose pictures travel as image bytes.
 * @module @deepseek-ai/dsh-asset-library/src/tools
 */
import type { AttachmentId, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { checkedInteger, shownPreview, textBlocks, type PreviewSurface, type ShownPreview } from '@deepseek-ai/dsh-game-mcp/kit'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolArgsError, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { LibraryDownloads } from './download.ts'
import { drawAsset, drawResults, isSeen, type NumberedPicture } from './pictures.ts'
import {
  ASSET_SCHEMA, assetPageValue, assetSummary, DOWNLOAD_SCHEMA, renderAsset, renderDownload, renderSearch, REPORT_SCHEMA, SEARCH_SCHEMA,
  type SearchValue,
} from './results.ts'
import { LIBRARY_LEVELS, type LibrarySite } from './site.ts'
import type { LibraryResults } from './types.ts'

/** Results that a search lists when the call names no limit. */
const DEFAULT_LIMIT = 10

/** Most results that one search lists. */
const MAX_LIMIT = 20

/** Results past which the library lists none. */
const MAX_OFFSET = 300

/** Most words that a call adds to its query, as the library takes them. */
const MAX_WORDS = 16

/** The colors by which the library finds assets. */
const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'brown', 'beige', 'white', 'gray', 'black'] as const

/** The reasons for a report, by their ids in the library's catalog. */
const REPORT_REASONS = ['faulty', 'wrong', 'copied', 'harmful', 'other'] as const

/** Most triangles that a limit can name. */
const MAX_TRIANGLES = 1_000_000_000

/** Most assets whose search is remembered. */
const REMEMBERED_ASSETS = 2000

/** A file name without an extension: no separator, no leading dot, and nothing that a shell or a disk reads otherwise. */
const NAME_PATTERN = /^[\p{L}\p{N}_](?:[\p{L}\p{N} ._-]{0,98}[\p{L}\p{N}_-])?$/u

/** Which search last listed each asset, so that a download counts for the search that found it. */
export class SearchMemory {
  private readonly searches = new Map<string, string>()

  /**
   * Remember a search's results.
   * @param results - what it found.
   */
  remember(results: LibraryResults): void {
    const { searchId } = results
    if (searchId === undefined) return
    for (const { id } of results.assets) {
      // An asset that is listed again moves to the end, so that the oldest go first.
      this.searches.delete(id)
      this.searches.set(id, searchId)
    }
    const surplus = this.searches.size - REMEMBERED_ASSETS
    for (const id of [...this.searches.keys()].slice(0, Math.max(0, surplus))) this.searches.delete(id)
  }

  /**
   * The search that last listed an asset.
   * @param id - the asset's id.
   * @returns the search, or undefined when none did.
   */
  of(id: string): string | undefined {
    return this.searches.get(id)
  }
}

/** What the tools need from the plugin. */
export interface LibraryToolHost {
  readonly site: LibrarySite
  readonly downloads: LibraryDownloads
  readonly searches: SearchMemory
  /** Time limit of one search or asset call in milliseconds. */
  readonly requestTimeoutMs: number
  /** Time limit of one download call in milliseconds. */
  readonly downloadTimeoutMs: number
  /**
   * The download folder of one call.
   * @param requested - the folder the call names: absolute, or relative to the calling Session's working directory;
   * undefined for `assets/library` in the working directory.
   * @param exec - the call's execution.
   * @returns the absolute folder.
   */
  directory(requested: string | undefined, exec: ToolRunContext): Promise<string>
}

/** How one set of tool definitions shows pictures to its callers. */
export type LibraryToolSurface = PreviewSurface<ImageAttachmentRef>

function fail(message: string): never {
  throw new ToolArgsError([message])
}

/** The image block of a stored picture, whose id in a tool's value is the one that the attachment store returned. */
function pictureBlocks(preview: SearchValue['preview']): ContentBlock[] {
  return preview === undefined ? [] : [{ type: 'image', attachment: { ...preview, attachmentId: brandString<AttachmentId>(preview.attachmentId) } }]
}

/**
 * The file name that a call names, checked.
 * @throws ToolArgsError for a name that is not one.
 */
function fileName(name: string | undefined): string | undefined {
  if (name === undefined || NAME_PATTERN.test(name)) return name
  return fail(`name must be a file name without a folder, of at most 100 letters, digits, spaces, dots, dashes, and underscores, not ${JSON.stringify(name)}.`)
}

/**
 * Build the library's tool definitions.
 * @param host - plugin operations the tools call.
 * @param surface - how the definitions show pictures.
 * @returns the definitions, not registered.
 */
export function libraryToolDefinitions(host: LibraryToolHost, surface: LibraryToolSurface): ToolDefinition[] {
  return [defineTool({
    name: 'library_search',
    description: 'Search the Asset Library: 3D models, animated 3D models, images, sound effects, and music that other people made with WASD Engine, which any game may use. Say what you need by its name or by its purpose, such as "wooden barrel" or "something a blacksmith owns", and add the other words that a fitting asset\'s description would use. Lists the closest assets with their facts and shows their pictures on one numbered sheet. It lists the closest ones also when none fits, so look before you take one.',
    parameters: {
      query: { type: 'string', required: true, description: 'What to find, in a few words. Quote words that have to appear as they stand.' },
      words: { type: 'array', items: { type: 'string' }, description: `Up to ${String(MAX_WORDS)} single words that the title or description of a fitting asset would use: other names for it, its parts, its material, its use, and English words when query is in another language, such as ["keg", "cask", "storage", "tavern"] for a barrel. Always pass some, since the search compares words.` },
      kind: { type: 'string', enum: ['model', 'animation', 'image', 'sound_effect', 'music'], description: 'Only this kind: model for 3D models, animation for 3D models that move, image for 2D art and textures, sound_effect, or music. Default: all.' },
      style: { type: 'string', description: 'Only assets in this style, to match the game\'s other art, such as low-poly, realistic, stylized, or hand-painted; the results name theirs.' },
      color: { type: 'string', enum: COLORS, description: 'Only assets with this main color.' },
      level: { type: 'string', enum: LIBRARY_LEVELS, description: 'Only assets that an AI model of this level made.' },
      max_triangles: { type: 'integer', description: 'Only 3D models, animated ones included, with at most this many triangles.' },
      transparent: { type: 'boolean', description: 'Only images that are cut out (true), or everything else (false).' },
      looping: { type: 'boolean', description: 'Only sounds and animations that repeat without a seam (true), or everything else (false).' },
      tiling: { type: 'boolean', description: 'Only textures that repeat without a seam (true), or everything else (false).' },
      quality: { type: 'string', enum: ['featured', 'good', 'rough'], description: 'The lowest quality to list: featured for assets that a person picked, good for those without a known fault, or rough for those with one too, which the list names. Default: good.' },
      limit: { type: 'integer', description: `Most results, from 1 to ${String(MAX_LIMIT)}. Default: ${String(DEFAULT_LIMIT)}.` },
      offset: { type: 'integer', description: 'Results to skip, to list more. Default: 0.' },
    },
    output: {
      schema: SEARCH_SCHEMA,
      render: (_args, value) => [...textBlocks(renderSearch(value)), ...pictureBlocks(value.preview)],
    },
    timeoutMs: host.requestTimeoutMs,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const limit = checkedInteger(args.limit, DEFAULT_LIMIT, 'limit', 1, MAX_LIMIT, fail)
      const offset = checkedInteger(args.offset, 0, 'offset', 0, MAX_OFFSET, fail)
      const maxTriangles = args.max_triangles === undefined
        ? undefined
        : checkedInteger(args.max_triangles, MAX_TRIANGLES, 'max_triangles', 1, MAX_TRIANGLES, fail)
      const query = args.query.trim()
      const found = await host.site.search({
        text: query,
        kinds: args.kind === undefined ? [] : [args.kind],
        ...args.style === undefined ? {} : { style: args.style },
        ...args.color === undefined ? {} : { color: args.color },
        ...args.level === undefined ? {} : { level: args.level },
        shelf: args.quality ?? 'good',
        words: args.words?.slice(0, MAX_WORDS) ?? [],
        limit,
        offset,
      }, { maxTriangles, transparent: args.transparent, looping: args.looping, tiling: args.tiling }, true, exec.signal)
      host.searches.remember(found)
      const pictures = found.assets.flatMap((asset, index): NumberedPicture[] =>
        asset.picture !== undefined && isSeen(asset) ? [{ number: offset + index + 1, url: asset.picture }] : [])
      const sheet = { drawn: false }
      const shown: ShownPreview<ImageAttachmentRef> = pictures.length === 0 ? {} : await shownPreview(surface, exec, async (signal) => {
        const image = await drawResults(await host.site.files(), pictures, signal)
        sheet.drawn = true
        return image
      }, 'asset-library-search')
      return {
        query,
        ...args.kind === undefined ? {} : { kind: args.kind },
        total: found.total,
        offset,
        assets: found.assets.map(assetSummary),
        pictured: sheet.drawn && shown.previewError === undefined,
        ...shown,
      }
    },
  }), defineTool({
    name: 'library_asset',
    description: 'Show one asset of the Asset Library closely: what it is good for, all that is known of it, its picture, for a 3D model from several sides, and others that were made for the same game, which may match it.',
    parameters: {
      id: { type: 'string', required: true, description: 'Asset id, as library_search lists it.' },
      preview: { type: 'boolean', description: 'Show the picture. Default: true.' },
    },
    output: {
      schema: ASSET_SCHEMA,
      render: (_args, value) => [...textBlocks(renderAsset(value)), ...pictureBlocks(value.preview)],
    },
    timeoutMs: host.requestTimeoutMs,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const asset = await host.site.open(args.id.trim(), exec.signal)
      const shown = args.preview !== false && isSeen(asset)
        ? await shownPreview(surface, exec, async signal => await drawAsset(await host.site.files(), asset, signal), 'asset-library-asset')
        : {}
      return { ...assetPageValue(asset), ...shown }
    },
  }), defineTool({
    name: 'library_download',
    description: 'Save one asset of the Asset Library into the project, as the .glb, .png, .jpg, .webp, .wav, or .mp3 file that it is, and record it with the game\'s other library assets. The same file that is already in place stays as it is.',
    parameters: {
      id: { type: 'string', required: true, description: 'Asset id, as library_search lists it.' },
      directory: { type: 'string', description: 'Folder to save into, relative to the working directory. Default: assets/library.' },
      name: { type: 'string', description: 'File name without its extension, such as the one that your plan gives the asset. Default: from the asset\'s title, with a number after it when another file has that name.' },
      replace: { type: 'boolean', description: 'Overwrite another file that has the name. Default: false.' },
    },
    output: {
      schema: DOWNLOAD_SCHEMA,
      render: (_args, value) => textBlocks(renderDownload(value)),
    },
    timeoutMs: host.downloadTimeoutMs,
    async execute(args, exec) {
      const id = args.id.trim()
      const name = fileName(args.name?.trim())
      const directory = await host.directory(args.directory, exec)
      const { asset, path, bytes, status, fileType, recorded } = await host.downloads.save(
        { id, directory, name, replace: args.replace === true, asker: { byAgent: true, searchId: host.searches.of(id) } }, exec.signal,
      )
      return { ...assetSummary(asset), path, fileType, bytes, status, recorded }
    },
  }), defineTool({
    name: 'library_report',
    description: 'Tell WASD Engine that an asset of the Asset Library is broken, wrongly described, or should not be there, so that a person looks at it. Report only what you saw in its picture or its file. Not for an asset that only does not suit your game, nor for a fault that the library already names.',
    parameters: {
      id: { type: 'string', required: true, description: 'Asset id, as library_search lists it.' },
      reason: { type: 'string', required: true, enum: REPORT_REASONS, description: 'faulty: broken or damaged; wrong: its title or description does not fit it; copied: it shows a known character, a brand, or someone else\'s work; harmful: sexual, hateful, or harmful; other: anything else.' },
      note: { type: 'string', required: true, description: 'What you saw, in one sentence, such as "The lid is missing and the inside is hollow."' },
    },
    output: {
      schema: REPORT_SCHEMA,
      render: (_args, value) => textBlocks(`Reported asset ${value.id}. A person looks at it; until then choose another one, or make the asset.`),
    },
    timeoutMs: host.requestTimeoutMs,
    async execute(args, exec) {
      const id = args.id.trim()
      await host.site.report(id, { reason: args.reason, note: args.note, byAgent: true }, exec.signal)
      return { id, reason: args.reason }
    },
  })]
}
