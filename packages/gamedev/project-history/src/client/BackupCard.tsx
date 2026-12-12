/**
 * The backup card at the top of the History tab: how the game stands against the account, in words and a dot, with the
 * action each state offers: turn backups on, back up a game left out or another account's game, update to a newer
 * version, choose between two changed versions, continue a game another computer holds, restore a deleted backup, or
 * try again. Under it, a switch backs this game up or leaves it out, Delete backup moves it to the account's trash, and
 * Turn off backups stops uploads for every game; the last two ask first.
 */
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { Button, fileSizeText, Modal, StateDot, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BackupSettingsView, ProjectStatusView, SyncChoice, SyncView } from '../types.ts'
import { dateText, failureText, syncDot, type Outcome, type Translate } from './model.ts'
import type { HistoryOperations } from './operations.ts'
import css from './HistoryTab.module.css'

/** Props of {@link BackupCard}. */
export interface BackupCardProps {
  readonly status: ProjectStatusView
  /** The account's backup settings, or undefined until read. */
  readonly settings: BackupSettingsView | undefined
  readonly operations: Pick<HistoryOperations, 'refresh' | 'setBackup' | 'setProjectBackup' | 'syncNow' | 'takeOver' | 'resolve' | 'backUpAsMine' | 'trashBackup'>
  /** The account's settings changed; read them again. */
  readonly settingsChanged: () => void
  readonly t: Translate
}

/** What one of the card's buttons does. */
interface CardAction {
  readonly key: string
  readonly label: string
  readonly hint?: string
  readonly primary?: boolean
  readonly run: () => Promise<Outcome<unknown>>
}

/**
 * The sentence that says how a game stands.
 * @param sync - its backup state.
 * @param settings - the account's backup settings.
 * @param t - project history's copy.
 * @returns the sentence.
 */
export function syncText(sync: SyncView, settings: BackupSettingsView | undefined, t: Translate): string {
  const device = sync.latest?.deviceName ?? ''
  switch (sync.state) {
    case 'checking': return t('sync.checking')
    case 'off': return settings?.enabled === false ? t('sync.offAccount') : t('sync.offProject')
    case 'signed-out': return t('sync.signedOut')
    case 'other-account': return t('sync.otherAccount')
    case 'uploading': return t('sync.uploading', { size: fileSizeText(sync.waitingBytes ?? 0) })
    case 'up-to-date': return t('sync.upToDate')
    case 'newer': return t('sync.newer', { device })
    case 'diverged': return t('sync.diverged', { device })
    case 'held-elsewhere': return sync.holder === undefined ? t('sync.heldElsewhereUnnamed') : t('sync.heldElsewhere', { device: sync.holder.deviceName })
    case 'deleted': return sync.purgeAt === undefined ? t('sync.deletedPurged') : t('sync.deleted', { date: dateText(sync.purgeAt, t) })
    case 'error': return t(`sync.error.${sync.error ?? 'failed'}`)
    // A state that a newer Host adds reads as a check in progress.
    default: return t('sync.checking')
  }
}

/**
 * Render the backup card of a game.
 * @param props - the game's status, the account's settings, the operations, and copy.
 * @returns the card.
 */
export function BackupCard({ status, settings, operations, settingsChanged, t }: BackupCardProps): ReactNode {
  const [working, setWorking] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [asking, setAsking] = useState<'delete' | 'turnOff' | undefined>(undefined)
  const { directory, projectId, sync } = status
  const dot = syncDot(sync)

  const perform = useCallback((run: () => Promise<Outcome<unknown>>, combining = false): void => {
    setWorking(true)
    setFailure(undefined)
    void run().then((answer) => {
      if (!answer.ok) setFailure(failureText(answer, t, combining))
    }).finally(() => {
      setWorking(false)
      setAsking(undefined)
    })
  }, [t])
  /** Turn backups on or off for the account, then read the settings and this game's status again. */
  const setBackup = useCallback((enabled: boolean) => async (): Promise<Outcome<unknown>> => {
    const answer = await operations.setBackup(enabled)
    settingsChanged()
    operations.refresh(directory)
    return answer
  }, [directory, operations, settingsChanged])
  const actions = useMemo(() => cardActions(status, settings, operations, setBackup, t), [operations, setBackup, settings, status, t])
  const include = useCallback((included: boolean) => {
    perform(() => operations.setProjectBackup(directory, included))
  }, [directory, operations, perform])
  const askDelete = useCallback(() => { setAsking('delete') }, [])
  const askTurnOff = useCallback(() => { setAsking('turnOff') }, [])
  const closeAsking = useCallback(() => { if (!working) setAsking(undefined) }, [working])
  const confirmAsking = useCallback(() => {
    if (asking === 'delete' && projectId !== null) perform(() => operations.trashBackup(directory, projectId, true))
    else perform(setBackup(false))
  }, [asking, directory, operations, perform, projectId, setBackup])

  const accountOn = settings?.enabled === true
  const switchable = accountOn && (sync.state === 'off' || sync.state === 'uploading' || sync.state === 'up-to-date' || sync.state === 'newer'
    || sync.state === 'held-elsewhere' || sync.state === 'diverged' || sync.state === 'error' || sync.state === 'checking')
  const deletable = accountOn && projectId !== null && sync.state !== 'off' && sync.state !== 'deleted' && sync.state !== 'other-account'
    && sync.state !== 'signed-out' && sync.state !== 'checking'
  return (
    <section className={css.card}>
      <p className={css.state} role="status">
        {dot !== undefined && <StateDot state={dot} size={10} />}
        <span>{syncText(sync, settings, t)}</span>
      </p>
      {sync.state === 'error' && sync.error === 'storage-full' && settings !== undefined && (
        <p className={css.usage}>{t('sync.usage', { used: fileSizeText(settings.usedBytes), quota: fileSizeText(settings.quotaBytes) })}</p>
      )}
      {actions.length > 0 && (
        <div className={css.cardActions}>
          {actions.map(action => <CardActionButton key={action.key} action={action} working={working} perform={perform} />)}
        </div>
      )}
      {failure !== undefined && <p className={css.failure} role="alert">{failure}</p>}
      {switchable && (
        <Switch
          checked={sync.state !== 'off'}
          disabled={working}
          label={t('sync.projectSwitch')}
          onChange={include}
        />
      )}
      {accountOn && (
        <div className={css.cardFooter}>
          <span className={css.usage}>
            {t('sync.accountOn')}
            {' '}
            {t('sync.usage', { used: fileSizeText(settings.usedBytes), quota: fileSizeText(settings.quotaBytes) })}
          </span>
          <span className={css.footerActions}>
            {deletable && <Button variant="ghost" size="sm" disabled={working} onClick={askDelete}>{t('sync.deleteBackup')}</Button>}
            <Button variant="ghost" size="sm" disabled={working} onClick={askTurnOff}>{t('sync.turnOff')}</Button>
          </span>
        </div>
      )}
      {asking !== undefined && (
        <Modal
          open
          onClose={closeAsking}
          title={asking === 'delete' ? t('sync.deleteTitle') : t('sync.turnOffTitle')}
          closeLabel={t('confirm.close')}
          description={asking === 'delete' ? t('sync.deleteBody') : t('sync.turnOffBody')}
          footer={(
            <>
              <Button variant="ghost" disabled={working} onClick={closeAsking}>{t('confirm.cancel')}</Button>
              <Button
                variant="primary"
                disabled={working}
                data-modal-autofocus=""
                onClick={confirmAsking}
              >
                {asking === 'delete' ? t('sync.delete') : t('sync.turnOffConfirm')}
              </Button>
            </>
          )}
        />
      )}
    </section>
  )
}

/**
 * The buttons a game's backup state offers, in the order the card shows them.
 * @param status - the game's status.
 * @param settings - the account's backup settings, or undefined until read.
 * @param operations - the card's operations.
 * @param setBackup - makes the run that turns backups on or off for the account.
 * @param t - project history's copy.
 * @returns the actions.
 */
function cardActions(
  status: ProjectStatusView, settings: BackupSettingsView | undefined, operations: BackupCardProps['operations'],
  setBackup: (enabled: boolean) => () => Promise<Outcome<unknown>>, t: Translate,
): CardAction[] {
  const { directory, projectId, sync } = status
  const resolve = (choice: SyncChoice) => () => operations.resolve(directory, choice)
  const actions: CardAction[] = []
  switch (sync.state) {
    case 'off':
      if (settings?.enabled === false && settings.signedIn) actions.push({ key: 'on', label: t('sync.turnOn'), primary: true, run: setBackup(true) })
      break
    case 'other-account':
      actions.push({ key: 'mine', label: t('sync.backUpAsMine'), primary: true, run: () => operations.backUpAsMine(directory) })
      break
    case 'newer':
      actions.push({ key: 'update', label: t('sync.updateNow'), primary: true, run: () => operations.syncNow(directory) })
      break
    case 'diverged': {
      const device = sync.latest?.deviceName ?? ''
      actions.push({ key: 'keep-mine', label: t('sync.keepMine'), hint: t('sync.keepMineHint'), run: resolve('keep-mine') })
      actions.push({ key: 'use-latest', label: t('sync.useLatest'), hint: t('sync.useLatestHint', { device }), run: resolve('use-latest') })
      if (sync.canCombine === true) actions.push({ key: 'combine', label: t('sync.combine'), hint: t('sync.combineHint', { device }), run: resolve('combine') })
      break
    }
    case 'held-elsewhere':
      actions.push({ key: 'take', label: t('sync.takeOver'), primary: true, run: () => operations.takeOver(directory) })
      break
    case 'deleted':
      if (sync.purgeAt !== undefined && projectId !== null) {
        actions.push({ key: 'restore', label: t('sync.restoreBackup'), primary: true, run: () => operations.trashBackup(directory, projectId, false) })
      } else {
        actions.push({ key: 'again', label: t('sync.backUpAgain'), primary: true, run: () => operations.setProjectBackup(directory, true) })
      }
      break
    case 'error':
      actions.push({ key: 'retry', label: t('sync.retry'), run: () => operations.syncNow(directory) })
      break
    default:
      break
  }
  return actions
}

/**
 * One of the card's buttons, with its hint.
 * @param props - the action, whether an action runs, and the runner.
 * @returns the button.
 */
function CardActionButton({ action, working, perform }: {
  readonly action: CardAction
  readonly working: boolean
  readonly perform: (run: () => Promise<Outcome<unknown>>, combining?: boolean) => void
}): ReactNode {
  const run = useCallback(() => { perform(action.run, action.key === 'combine') }, [action, perform])
  return (
    <div className={css.cardAction}>
      <Button variant={action.primary === true ? 'primary' : 'outline'} size="sm" disabled={working} onClick={run}>
        {action.label}
      </Button>
      {action.hint !== undefined && <span className={css.hint}>{action.hint}</span>}
    </div>
  )
}
