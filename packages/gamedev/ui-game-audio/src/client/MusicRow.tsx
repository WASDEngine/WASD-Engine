/**
 * The transcript row of the ElevenLabs plugin's `elevenlabs_music` calls. It looks like the generic tool row: its icon
 * and title, the tool name and the prompt's first line as the summary, a failure's first line in its place, and the
 * call's input and output when expanded. When the result's metadata says that ACE Music composed the music, the row adds
 * a link to ACE Music beside the summary, outside the disclosure target, as ACE Music's license asks of every interface
 * that shows music it made.
 */
import { useMemo, type MouseEvent, type ReactNode } from 'react'
import {
  DisclosureRow, IconSparkleRegular, InspectButton, TextShimmer, useMarkdownDelegate,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ToolCallOwnerProps, ToolCallPhaseProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { GameAudioLocaleKey, NS } from './locales.ts'
import css from './MusicRow.module.css'

/** The tool whose calls the row renders. */
export const MUSIC_TOOL = 'elevenlabs_music'

/** The id of ACE Music v1 Flash in the `model` of a music result's metadata (`MusicResultMeta` of `@deepseek-ai/dsh-elevenlabs`). */
const ACE_MUSIC_MODEL = 'ace-music-v1-flash'

/** ACE Music's address, which the credit links to. */
const ACE_MUSIC_URL = 'https://acemusic.ai'

/** Props the row reads: the tool view's owner share and the copy. */
export type MusicRowProps = ToolCallOwnerProps & PropsLocale<typeof NS>

/** Call state, as the generic tool row names it. */
export type MusicRowState = 'preparing' | 'running' | 'ok' | 'error' | 'stopped'

/** What the row shows of one call. */
export interface MusicRowModel {
  readonly state: MusicRowState
  /** The tool name, then the prompt's first line once the arguments are complete. */
  readonly summary: string
  /** The call's argument text; null before the arguments are complete, or without any. */
  readonly input: string | null
  /** The result's text; null before the result, or when it has none. */
  readonly output: string | null
  /** Whether the result says that ACE Music composed the music. */
  readonly aceMusic: boolean
}

/** A settled call. */
type MusicResult = Extract<ToolCallPhaseProps, { readonly phase: 'result' }>['block']

/** The visually hidden copy beside each state's color and motion; a finished call has none. */
const STATUS_KEYS: Readonly<Record<MusicRowState, GameAudioLocaleKey | undefined>> = {
  preparing: 'musicRow.preparing',
  running: 'musicRow.running',
  ok: undefined,
  error: 'musicRow.failed',
  stopped: 'musicRow.stopped',
}

const ICON = <IconSparkleRegular size={14} />

function firstLine(text: string): string {
  const newline = text.indexOf('\n')
  return newline === -1 ? text : text.slice(0, newline)
}

function parsed(argsRaw: string): unknown {
  try {
    return JSON.parse(argsRaw)
  } catch (_partial) {
    // Text that is not JSON, such as a call the model cut short, shows as it is.
    return undefined
  }
}

/** The call's `prompt` argument; undefined for arguments that are not JSON or hold no prompt text. */
function promptOf(argsRaw: string): string | undefined {
  const args = parsed(argsRaw)
  const prompt = typeof args === 'object' && args !== null && 'prompt' in args ? args.prompt : undefined
  return typeof prompt === 'string' && prompt !== '' ? prompt : undefined
}

/** The generic row's summary: the tool name, then the prompt's first line, or the call id without arguments. */
function summaryOf(argsRaw: string, callId: string): string {
  const detail = argsRaw === '' ? callId : firstLine(promptOf(argsRaw) ?? argsRaw)
  return detail === '' ? MUSIC_TOOL : `${MUSIC_TOOL} · ${detail}`
}

/** The result's blocks as the generic row joins them: text as it is, other blocks as JSON, each on its own line. */
function outputOf(block: MusicResult): string | null {
  const parts = block.content.map(part => part.type === 'text' ? part.text : JSON.stringify(part, null, 2))
  if (parts.length === 0 && block.error !== undefined) parts.push(`${block.error.name}: ${block.error.code}`)
  const text = parts.reduce((joined, part, index) => joined + (index === 0 || joined.endsWith('\n') ? '' : '\n') + part, '')
  return text === '' ? null : text
}

/** A settled call's state: stopped when interrupted, otherwise failed or done. */
function resultState(block: MusicResult): MusicRowState {
  if (block.error?.code === 'interrupted') return 'stopped'
  return block.isError ? 'error' : 'ok'
}

/** Whether a result's metadata, as the Session log kept it, names ACE Music v1 Flash. */
function composedByAceMusic(meta: unknown): boolean {
  return typeof meta === 'object' && meta !== null && 'model' in meta && meta.model === ACE_MUSIC_MODEL
}

/**
 * Derive what the row shows from the call's phase data. The result and its metadata come from the Session log, so the
 * metadata is read without trusting its type.
 * @param view - the call phase and its block.
 * @returns the row model.
 */
export function musicRowModel(view: ToolCallPhaseProps): MusicRowModel {
  if (view.phase === 'preparing') return { state: 'preparing', summary: MUSIC_TOOL, input: null, output: null, aceMusic: false }
  if (view.phase === 'start') {
    const { argsRaw, callId } = view.block
    return { state: 'running', summary: summaryOf(argsRaw, callId), input: argsRaw === '' ? null : argsRaw, output: null, aceMusic: false }
  }
  const { block } = view
  const argsRaw = block.call?.argsRaw ?? ''
  const state = resultState(block)
  return {
    state,
    summary: summaryOf(argsRaw, block.callId),
    input: argsRaw === '' ? null : argsRaw,
    output: outputOf(block),
    aceMusic: state === 'ok' && composedByAceMusic(block.meta),
  }
}

/** The arguments as the generic row's IN section shows them: indented JSON, or the text as it is. */
function formatInput(argsRaw: string): string {
  const args = parsed(argsRaw)
  return args === undefined ? argsRaw : JSON.stringify(args, null, 2)
}

function summaryClass(state: MusicRowState): string | undefined {
  if (state === 'error') return `${css.summary} ${css.errorSummary}`
  return state === 'stopped' ? `${css.summary} ${css.stoppedSummary}` : css.summary
}

/**
 * The link to ACE Music: a dot as between the row's other parts, then the licensor's name in the link color. An
 * unmodified primary click goes to the nearest Markdown owner's `openExternalLink`, as a message link does, so the Chat
 * opens it where its link preference says; other clicks, and clicks outside an owner, keep the anchor's own behavior.
 */
function AceMusicCredit({ name }: { readonly name: string }): ReactNode {
  const { openExternalLink } = useMarkdownDelegate()
  const open = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (openExternalLink === undefined || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    openExternalLink(ACE_MUSIC_URL)
  }
  return (
    <span className={css.credit}>
      <span className={css.creditSep} aria-hidden />
      <a className={css.creditLink} href={ACE_MUSIC_URL} target="_blank" rel="noopener noreferrer" onClick={open}>{name}</a>
    </span>
  )
}

/**
 * Render one `elevenlabs_music` call as the generic tool row, with the ACE Music credit when ACE Music composed it.
 * @param props - the tool call, the disclosure hook, the Inspect action, and copy.
 * @returns the row.
 */
export function MusicRow(props: MusicRowProps): ReactNode {
  const { t, inspect, useDisclosure } = props
  const { expanded, toggle } = useDisclosure()
  const model = musicRowModel(props)
  const expandable = model.state !== 'preparing' && (model.input !== null || model.output !== null)
  const open = expanded && expandable
  const input = useMemo(() => open && model.input !== null ? formatInput(model.input) : null, [open, model.input])
  const status = STATUS_KEYS[model.state]
  const summary = model.state === 'error' && model.output !== null ? firstLine(model.output) : model.summary
  return (
    <div className={css.root} data-inspect-scope data-tool={MUSIC_TOOL} data-state={model.state}>
      {status !== undefined && <span className={css.visuallyHidden}>{t(status)}</span>}
      <DisclosureRow
        icon={ICON}
        title={t('musicRow.title')}
        leadingClassName={css.leading}
        titleClassName={css.title}
        running={model.state === 'preparing' || model.state === 'running'}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggle}
        collapsedContent={summary === '' ? undefined : (
          <>
            <span className={css.sep} data-shimmer-decoration aria-hidden />
            <span className={summaryClass(model.state)}><TextShimmer>{summary}</TextShimmer></span>
          </>
        )}
        headerAccessory={model.aceMusic ? <AceMusicCredit name={t('musicRow.credit')} /> : undefined}
      >
        <div className={css.body}>
          {(input !== null || model.output !== null) && (
            <div className={css.ioCard}>
              {input !== null && (
                <div className={css.ioSection}>
                  <span className={css.ioLabel}>{t('musicRow.input')}</span>
                  <span className={css.ioText}>{input}</span>
                </div>
              )}
              {input !== null && model.output !== null && <span className={css.ioDivider} aria-hidden />}
              {model.output !== null && (
                <div className={css.ioSection}>
                  <span className={css.ioLabel}>{t('musicRow.output')}</span>
                  <span className={css.ioText} data-error={model.state === 'error' || undefined}>{model.output}</span>
                </div>
              )}
            </div>
          )}
          {inspect !== undefined && <InspectButton label={t('musicRow.inspect')} onClick={inspect} />}
        </div>
      </DisclosureRow>
    </div>
  )
}
