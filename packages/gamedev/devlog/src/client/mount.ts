/**
 * Remote contribution and registrations of the devlog's browser half: the Create devlog button after the Export /
 * Share button of each Session header, and in the New Session row of a blank Session. The button exists while the Peer
 * may read the `devlog` Remote's project view; LiveShare keeps it for the owner. Next makes the devlog video's folder
 * through the Remote, opens a Session of the project's Workspace, a blank one that navigation reuses or a new one, and
 * sends it the prompt in the user's language, which names the `devlog-video` skill, the folder, the shape, the chosen
 * entries with their clips, and the notes.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-devlog/remote'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { DevlogEpisodeRequest, DevlogEpisodeStart } from '../types.ts'
import { CreateDevlogButton, type CreateDevlogInjected, type CreateDevlogPlacement } from './CreateDevlogButton.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh, type DevlogUiKey } from './locales.ts'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** The Create devlog button's hold on the Session it sends a devlog video's prompt to, until the prompt is queued. */
    devlogVideo: unknown
  }
}

/** Services required before the Remote contribution mounts. */
export const inject = ['remote', 'slots', 'locale', 'remoteAccess', 'sessions', 'uiWorkspace']

/**
 * Order of the Create devlog button: right after Export / Share (-9), before the game add-ons' Add-ons button (-8) in
 * the header actions, and before the branch and New worktree controls (0) in the New Session options.
 */
export const CREATE_DEVLOG_ORDER = -8.5

/** The route the Host serves the devlog's clips on, relative to the page's base URI. */
const MEDIA_ROUTE = 'api/devlog.media'

/**
 * The address of a devlog file's preview on the Host's media route.
 * @param baseUri - the page's base URI, which carries the deployment prefix or the Desktop scheme.
 * @param root - absolute project folder.
 * @param path - the file in the project folder, as the devlog view gives it.
 * @returns the address, or undefined where the route serves nothing: a page that is not served over HTTP or the
 * Desktop scheme.
 */
export function mediaUrl(baseUri: string, root: string, path: string): string | undefined {
  if (!/^https?:/u.test(baseUri) && !baseUri.startsWith('dsh-app://app/')) return undefined
  return new URL(`${MEDIA_ROUTE}?${new URLSearchParams({ root, path }).toString()}`, baseUri).href
}

/** Translate one key of the devlog's copy. */
type Translate = (key: DevlogUiKey, values?: Record<string, string>) => string

/**
 * The prompt that starts a devlog video's Session.
 * @param t - the devlog's copy in the user's language.
 * @param started - the video's folder, number, and covered entries.
 * @param request - what the dialog asked for: the shape and the notes.
 * @returns the prompt.
 */
export function devlogPrompt(t: Translate, started: DevlogEpisodeStart, request: Pick<DevlogEpisodeRequest, 'format' | 'notes'>): string {
  const values = {
    number: String(started.number),
    folder: started.folder,
    format: t(request.format === 'vertical' ? 'devlog.promptVertical' : 'devlog.promptLandscape'),
  }
  const changes = started.entries.map((entry) => {
    const clips = entry.media.length === 0 ? t('devlog.promptNoClips') : t('devlog.promptClips', { clips: entry.media.join(', ') })
    return `- ${entry.date} · ${entry.title} (${clips})`
  })
  const prompt = changes.length === 0 ? t('devlog.promptGame', values) : t('devlog.prompt', { ...values, changes: changes.join('\n') })
  return request.notes === '' ? prompt : `${prompt}\n\n${t('devlog.promptNotes', { notes: request.notes })}`
}

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'devlog: dictionaries')
  const t = ctx.locale.bind(NS)
  const remote = ctx.remote.devlog
  /** Queue the prompt in a Session, holding it until the prompt is queued; undefined once queued, else why not. */
  const send = async (sessionId: SessionId, text: string): Promise<string | undefined> => {
    try {
      await ctx.sessions.using(sessionId, { source: 'devlogVideo' }, async (reference) => {
        await reference.ready
        const conversation = ctx.sessions.scope(sessionId)?.get('conversation')
        if (conversation === undefined) throw new Error('The Session is not open.')
        await conversation.send(text)
      })
      return undefined
    } catch (error) {
      return (error as Error).message
    }
  }
  ctx.remoteAccess.whenAccess('devlog/project', function* () {
    const injected = (placement: CreateDevlogPlacement) => (): CreateDevlogInjected => ({
      placement,
      async readDevlog(projectDir) {
        const result = await remote.project(projectDir)
        return result.ok ? { view: result.value } : { error: result.error.message }
      },
      mediaUrl: (projectDir, path) => mediaUrl(document.baseURI, projectDir, path),
      async start(workspaceId, projectDir, request) {
        const started = await remote.startEpisode(projectDir, request)
        if (!started.ok) return started.error.message
        let sessionId: SessionId | undefined
        try {
          await ctx.uiWorkspace.openWorkspace(workspaceId, (id) => { sessionId = id })
        } catch (error) {
          return (error as Error).message
        }
        if (sessionId === undefined) return 'Another Session opened first; start the devlog video again.'
        return await send(sessionId, devlogPrompt(t, started.value, request))
      },
    })
    yield ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
      name: 'conversation.session.header.actions',
      id: 'devlog-create',
      order: CREATE_DEVLOG_ORDER,
      locale: NS,
      inject: injected('header'),
    }, CreateDevlogButton))
    // The header shows no actions until a Session's first prompt, so a blank Session offers Create devlog in this row.
    yield ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
      name: 'conversation.hero.options',
      id: 'devlog-create',
      order: CREATE_DEVLOG_ORDER,
      locale: NS,
      inject: injected('newSession'),
    }, CreateDevlogButton))
  })
}

/**
 * Mount the `devlog` Remote, then the UI that calls it; the UI is withdrawn before the Remote.
 * @param ctx - client plugin lifetime.
 * @param contribution - generated `devlog` Remote definitions.
 * @returns the disposer that removes both contributions.
 */
export async function mountDevlog(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.devlog', ...inject.slice(1)], registerUi)
  try {
    await ui
  } catch (error) {
    await ui.dispose()
    await unmountRemote()
    throw error
  }
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
