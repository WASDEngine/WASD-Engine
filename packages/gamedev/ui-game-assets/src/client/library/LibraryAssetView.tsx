/**
 * One asset of the library by itself: its model to turn, its picture to zoom, or its sound to play, over what is known
 * about it, with others that were made for the same game. **Add to project** saves its file in the Session's project, and
 * a form reports a problem.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Button, IconCheckOutlineRegular, IconChevronLeftOutlineRegular, IconWarningOutlineRegular, StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LibraryAssetPage, LibraryCatalog } from '@deepseek-ai/dsh-asset-library/types'
import type { ViewerLimits } from '../AssetsTab.tsx'
import { formatOf } from '../formats.ts'
import { ImageView } from '../ImageView.tsx'
import { ModelView } from '../ModelView.tsx'
import type { AssetFile } from '../read.ts'
import type { AssetEntry } from '../scan.ts'
import { LibraryCredit } from './LibraryCredit.tsx'
import { LibraryGrid } from './LibraryGrid.tsx'
import { LibraryProblem, problemText } from './LibraryProblem.tsx'
import { LibraryReport } from './LibraryReport.tsx'
import { LibrarySound } from './LibrarySound.tsx'
import { faultText, levelText, nameOf, type Translate } from './names.ts'
import type { PlayerState } from './player.ts'
import type { LibraryAdding, LibraryAnswer, LibraryReporting, LibrarySource, LibraryState, OpenedAsset } from './source.ts'
import css from './LibraryAssetView.module.css'

/** What the asset's view needs from the tab. */
export interface LibraryAssetViewProps {
  readonly source: LibrarySource
  readonly opened: OpenedAsset
  /** What was added to the project, by asset. */
  readonly added: LibraryState['added']
  /** Where its report stands; undefined while there is none. */
  readonly reporting: LibraryReporting | undefined
  /** What the library has; null while the account may not use it. */
  readonly catalog: LibraryCatalog | null
  /** What plays, which may be another asset. */
  readonly playing: PlayerState
  /**
   * Read the asset's file; it does not reject.
   * @param id - the asset.
   * @param signal - cancellation.
   * @returns the file, or why it cannot be shown.
   */
  readonly read: (id: string, signal: AbortSignal) => Promise<LibraryAnswer<AssetFile>>
  /** @param path - a picture's or model's file in the project, to show in the Assets tab. */
  readonly onShow: (path: string) => void
  /** The caps of what the views read and decode. */
  readonly limits: ViewerLimits
  /** Whether the tab is on screen; a hidden view draws nothing. */
  readonly visible: boolean
  /** Whether the reader just opened the asset, which moves the focus here. */
  readonly entered: boolean
  readonly t: Translate
}

/**
 * The files that a library's model may load besides its own: what it holds itself, since its file is finished.
 * @param _path - the model.
 * @param reference - the name as the loader requested it.
 * @returns the reference when it stays inside the file.
 */
function insideFile(_path: string, reference: string): string | undefined {
  return /^(?:data|blob):/iu.test(reference) ? reference : undefined
}

/** The asset's file as the project's views know one: named after the asset. */
function entryOf(page: LibraryAssetPage): AssetEntry | undefined {
  const name = `${page.title}.${page.file.type}`
  const format = formatOf(name)
  return format === undefined ? undefined : { path: name, name, folder: '', format }
}

/** A model or picture, once its file is read. */
function FileStage({ page, read, catalog, limits, visible, t }: Pick<LibraryAssetViewProps, 'read' | 'catalog' | 'limits' | 'visible' | 't'> & {
  readonly page: LibraryAssetPage
}): ReactNode {
  const [answer, setAnswer] = useState<LibraryAnswer<AssetFile>>()
  const [attempt, setAttempt] = useState(0)
  const { id } = page
  useEffect(() => {
    const controller = new AbortController()
    setAnswer(undefined)
    void read(id, controller.signal).then((settled) => { if (!controller.signal.aborted) setAnswer(settled) })
    return () => { controller.abort() }
  }, [attempt, id, read])
  const asset = useMemo(() => entryOf(page), [page])
  const again = useCallback((): void => { setAttempt(count => count + 1) }, [])
  const failed = answer?.ok === false
  const known = useRef(catalog)
  useEffect(() => {
    // Signing in, or the library opening to the account, brings another catalog, after which a failed read may work.
    const changed = known.current !== catalog
    known.current = catalog
    if (changed && failed) again()
  }, [again, catalog, failed])
  if (answer === undefined) return <Loading name={page.title} t={t} />
  if (!answer.ok) return <LibraryProblem problem={answer.problem} onRetry={again} t={t} />
  if (asset === undefined) return <div className={css.centered} role="alert">{t('viewer.unreadable')}</div>
  return asset.format.kind === 'image'
    ? <ImageView asset={asset} file={answer.value} maxDecodedPixels={limits.maxDecodedPixels} visible={visible} t={t} />
    : (
      <ModelView
        asset={asset} file={answer.value} relatedUrl={insideFile} maxBytes={limits.maxPreviewBytes}
        maxDecodedPixels={limits.maxDecodedPixels} visible={visible} t={t}
      />
    )
}

function Loading({ name, t }: { readonly name: string; readonly t: Translate }): ReactNode {
  return <div className={css.centered} role="status" aria-label={t('library.loading', { name })}><StateDot state="ongoing" /></div>
}

/** The line under the bar on how adding the asset went. */
function Added({ adding, viewable, onShow, t }: {
  readonly adding: LibraryAdding | undefined
  readonly viewable: boolean
  readonly onShow: LibraryAssetViewProps['onShow']
  readonly t: Translate
}): ReactNode {
  const added = adding?.status === 'added' ? adding.path : undefined
  const show = useCallback((): void => { if (added !== undefined) onShow(added) }, [added, onShow])
  if (adding?.status === 'failed') {
    return <div className={css.notice} data-failed="" role="alert"><span className={css.noticeText}>{problemText(adding.problem, true, t)}</span></div>
  }
  if (adding?.status !== 'added') return null
  const { path, inPlace } = adding
  return (
    <div className={css.notice} role="status">
      <IconCheckOutlineRegular size={14} className={css.done} />
      <span className={css.noticeText}>{t(inPlace ? 'library.alreadyThere' : 'library.added', { path })}</span>
      {viewable && <Button size="sm" variant="outline" className={css.noticeAction} onClick={show}>{t('library.show')}</Button>}
    </div>
  )
}

/** How loud a sound is, as the audio tab writes it; empty for what is not heard. */
function loudnessText(loudness: number | undefined, t: Translate): string {
  return loudness === undefined ? '' : t('library.lufs', { value: loudness.toFixed(1).replace('-', '−') })
}

/** What is known about the asset, a line for each kind of thing. */
function Facts({ opened, t }: { readonly opened: OpenedAsset; readonly t: Translate }): ReactNode {
  const { asset, page } = opened
  const level = levelText(asset.level, t)
  const numbers = new Intl.NumberFormat(document.documentElement.lang || undefined)
  const facts: readonly (readonly [label: string, value: string])[] = [
    [t('library.category'), nameOf('category', asset.category, t)],
    [t('library.style'), asset.styles.join(', ')],
    [t('library.themes'), asset.themes.join(', ')],
    [t('library.colors'), asset.colors.map(color => nameOf('color', color, t)).join(', ')],
    [t('library.uses'), page?.uses.join(', ') ?? ''],
    [t('library.loudness'), loudnessText(asset.measures.loudness, t)],
    [t('library.level'), level ?? ''],
    [t('library.downloads'), asset.downloads > 0 ? numbers.format(asset.downloads) : ''],
  ]
  return (
    <dl className={css.facts}>
      {facts.filter(([, value]) => value !== '').map(([label, value]) => (
        <div key={label} className={css.fact}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Others that were made for the same game, each of which opens in this one's place. */
function MoreOfSet({ source, page, playing, added, t }: Pick<LibraryAssetViewProps, 'source' | 'playing' | 'added' | 't'> & {
  readonly page: LibraryAssetPage
}): ReactNode {
  const id = useId()
  return (
    <section className={css.set} aria-labelledby={id}>
      <h3 id={id} className={css.setTitle}>{t('library.set')}</h3>
      <p className={css.setAbout}>{t('library.set.description')}</p>
      <LibraryGrid source={source} assets={page.set} label={t('library.set')} playing={playing} added={added} t={t} />
    </section>
  )
}

/**
 * Render an asset's view.
 * @param props - the asset with its page, what was added, how its report stands, the reads, and copy.
 * @returns the bar, the asset, and what is known about it.
 */
export function LibraryAssetView({
  source, opened, added, reporting, catalog, playing, read, onShow, limits, visible, entered, t,
}: LibraryAssetViewProps): ReactNode {
  const { asset, page, problem } = opened
  const back = useRef<HTMLButtonElement>(null)
  const entering = useRef(entered)
  useEffect(() => {
    if (entering.current) back.current?.focus({ preventScroll: true })
    entering.current = false
  }, [])
  const report = useCallback((reason: string, note: string): void => { void source.report(asset.id, reason, note) }, [asset.id, source])
  const add = useCallback((): void => { void source.add(asset.id) }, [asset.id, source])
  const reopen = useCallback((): void => { source.open(asset) }, [asset, source])
  const heard = asset.kind === 'sound_effect' || asset.kind === 'music'
  const faults = asset.faults.map(fault => faultText(fault, t)).join(', ')
  const adding = added[asset.id]
  const onItsWay = adding?.status === 'adding'

  let stage: ReactNode
  if (heard) stage = <LibrarySound asset={asset} player={source.player} playing={playing} t={t} />
  else if (page !== undefined) stage = <FileStage page={page} read={read} catalog={catalog} limits={limits} visible={visible} t={t} />
  else if (problem !== undefined) stage = <LibraryProblem problem={problem} onRetry={reopen} t={t} />
  else stage = <Loading name={asset.title} t={t} />

  return (
    <>
      <div className={css.bar}>
        <button ref={back} type="button" className={css.back} aria-label={t('library.back')} title={t('library.back')} onClick={() => { source.leave() }}>
          <IconChevronLeftOutlineRegular />
        </button>
        <h2 className={css.title} title={asset.title}>{asset.title}</h2>
        <Button size="sm" variant="primary" className={css.add} disabled={onItsWay} aria-busy={onItsWay} onClick={add}>
          {t(onItsWay ? 'library.adding' : 'library.add')}
        </Button>
      </div>
      <Added adding={adding} viewable={!heard} onShow={onShow} t={t} />
      <div className={css.stage}>{stage}</div>
      <div className={css.about}>
        <p className={css.summary}>{asset.summary}</p>
        {asset.credit !== undefined && <LibraryCredit credit={asset.credit} t={t} />}
        {faults !== '' && (
          <p className={css.faults}>
            <IconWarningOutlineRegular size={14} className={css.faultGlyph} />
            <span>{t('library.faults', { faults })}</span>
          </p>
        )}
        {asset.measures.looping === true && heard && <p className={css.repeats}>{t('library.repeats')}</p>}
        {asset.measures.tiling === true && <p className={css.repeats}>{t('library.tiles')}</p>}
        <Facts opened={opened} t={t} />
        <LibraryReport reasons={catalog?.reasons ?? []} reporting={reporting} onReport={report} t={t} />
        {page !== undefined && page.set.length > 0 && <MoreOfSet source={source} page={page} playing={playing} added={added} t={t} />}
      </div>
    </>
  )
}
