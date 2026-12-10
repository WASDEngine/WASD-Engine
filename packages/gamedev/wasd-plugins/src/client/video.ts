/**
 * The right Sidebar's preview of MP4, M4V, MOV, and WebM files: a document preview implementation whose body plays the
 * file in a `<video>` element from the Host's `GET /api/wasd-plugins.video` route, which streams it by byte ranges, so
 * that a video of any size plays and seeks. The implementation ranks with the product's own: a renderer an installed
 * extension registers for these extensions comes first.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { DocumentPreviewDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client'
import { NS } from './locales.ts'
import { VideoPreview, type VideoPreviewInjected } from './VideoPreview.tsx'

/** Implementation name of the video preview, also its key in the document body slot. */
export const VIDEO_PREVIEW_ID = '@deepseek-ai/dsh-wasd-plugins/video'

/** File extensions the video preview plays: the videos the Host's route serves. */
export const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mov', 'webm'] as const

/** The Host's video route, relative to the page's base URI. */
const VIDEO_ROUTE = 'api/wasd-plugins.video'

/**
 * The address a video plays from on the Host's video route.
 * @param baseUri - the page's base URI, which carries the deployment prefix or the Desktop scheme.
 * @param path - the video's absolute path in the Host's filesystem.
 * @param version - the file's version, which gives each version of the file its own address.
 * @returns the address, or undefined where the route serves nothing: a page that is not served over HTTP or the
 * Desktop scheme.
 */
export function videoUrl(baseUri: string, path: string, version: string): string | undefined {
  if (!/^https?:/u.test(baseUri) && !baseUri.startsWith('dsh-app://app/')) return undefined
  return new URL(`${VIDEO_ROUTE}?${new URLSearchParams({ path, v: version }).toString()}`, baseUri).href
}

/**
 * The video preview's registration in the document preview registry.
 * @param title - the implementation's localized name.
 * @returns the definition.
 */
export function videoPreviewDefinition(title: () => string): DocumentPreviewDefinition {
  return {
    id: VIDEO_PREVIEW_ID,
    extensions: VIDEO_EXTENSIONS,
    binaryExtensions: VIDEO_EXTENSIONS,
    priority: 'builtin',
    title,
    loading: 'renderer',
    wrap: false,
  }
}

/**
 * Register the video preview's definition and its body in the document body slot, each with a reversible effect.
 * @param ctx - a scope with the document preview registry, the slots, and WASD Engine Plugins' dictionaries.
 * @param title - the implementation's localized name.
 */
export function registerVideoPreview(ctx: Context, title: () => string): void {
  ctx.effect(() => ctx.documentPreviews.register(videoPreviewDefinition(title)), 'wasd-plugins: video preview')
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
    name: 'sidebar.right.tab.document', key: VIDEO_PREVIEW_ID, locale: NS,
    inject: (): VideoPreviewInjected => ({ videoUrl: (path, version) => videoUrl(document.baseURI, path, version) }),
  }, VideoPreview)), 'wasd-plugins: video preview body')
}
