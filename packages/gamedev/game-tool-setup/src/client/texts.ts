/** The words of the set-up's progress. */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ToolSetupItem, ToolSetupState } from '../types.ts'
import type { NS } from './locales.ts'
import type { SetupSnapshot } from './progress.ts'

/** The namespace's translate function. */
export type Translate = TranslateNS<typeof NS>

/** Bytes in the units that the copy names sizes in. */
const MEGABYTE = 1e6
const GIGABYTE = 1e9

/** Size of the smallest download that the copy names in gigabytes. */
const GIGABYTES_FROM = 2 * GIGABYTE

const MINUTE_S = 60
const HOUR_MIN = 60

/**
 * What the set-up does, in a few words.
 * @param setup - the set-up.
 * @param t - localized copy.
 * @returns the words; a place that still shows the set-up once it has nothing more to tell, such as a list that the user
 * left open, goes on saying that the tools are ready.
 */
export function setupText(setup: SetupSnapshot, t: Translate): string {
  const { phase, items } = setup
  switch (phase) {
    case 'running': return t('setup.running')
    case 'failed': return failureText(items.filter(({ state }) => state === 'failed'), t)
    case 'ready':
    case 'idle': return t('setup.ready')
    /* v8 ignore next -- closed SetupPhase union exhaustiveness guard */
    default: return assertNever(phase, 'SetupSnapshot.phase')
  }
}

function failureText(failed: readonly ToolSetupItem[], t: Translate): string {
  const [first, second] = failed
  if (first === undefined || second !== undefined) return t('failed.several', { count: failed.length })
  return first.id === 'animations' ? t('failed.animations') : t('failed.tool', { tool: t(`${first.id}.name`) })
}

/**
 * What the set-up does with its percentage, for a place without room to show both.
 * @param setup - the set-up.
 * @param t - localized copy.
 * @returns the words.
 */
export function summaryText(setup: SetupSnapshot, t: Translate): string {
  return setup.percent === undefined ? setupText(setup, t) : t('setup.summary', { percent: setup.percent })
}

/**
 * How far one tool is.
 * @param state - its state, unless it failed, which the list tells by the reason.
 * @param item - the tool.
 * @param t - localized copy.
 * @returns the words.
 */
export function itemText(state: Exclude<ToolSetupState, 'failed'>, item: ToolSetupItem, t: Translate): string {
  const { receivedBytes, totalBytes } = item
  switch (state) {
    case 'waiting': {
      if (totalBytes === undefined) return t('item.next')
      return totalBytes < GIGABYTES_FROM
        ? t('item.nextMegabytes', { total: Math.round(totalBytes / MEGABYTE) })
        : t('item.nextGigabytes', { total: Math.round(totalBytes / GIGABYTE) })
    }
    case 'downloading': {
      if (totalBytes === undefined) return t('item.downloading')
      return totalBytes < GIGABYTES_FROM
        ? t('item.megabytes', { received: Math.floor(receivedBytes / MEGABYTE), total: Math.round(totalBytes / MEGABYTE) })
        : t('item.gigabytes', { received: Math.floor(receivedBytes / GIGABYTE), total: Math.round(totalBytes / GIGABYTE) })
    }
    case 'installing': return t('item.installing')
    case 'ready': return t('item.ready')
    /* v8 ignore next -- closed ToolSetupState union exhaustiveness guard */
    default: return assertNever(state, 'ToolSetupItem.state')
  }
}

/**
 * How long the downloads still take.
 * @param seconds - the estimate, or undefined while there is none.
 * @param t - localized copy.
 * @returns the words, in whole minutes or hours.
 */
export function leftText(seconds: number | undefined, t: Translate): string {
  if (seconds === undefined) return t('left.unknown')
  if (seconds < MINUTE_S) return t('left.underMinute')
  const minutes = Math.round(seconds / MINUTE_S)
  if (minutes < HOUR_MIN) return minutes === 1 ? t('left.minute') : t('left.minutes', { count: minutes })
  const hours = Math.round(minutes / HOUR_MIN)
  return hours === 1 ? t('left.hour') : t('left.hours', { count: hours })
}

/**
 * What a call of an agent waits for.
 * @param item - the tool that the call needs, which is still on its way.
 * @param t - localized copy.
 * @returns the words.
 */
export function waitText(item: ToolSetupItem, t: Translate): string {
  const { id, state } = item
  if (state === 'installing') return id === 'animations' ? t('wait.installAnimations') : t('wait.install', { tool: t(`${id}.name`) })
  return id === 'animations' ? t('wait.downloadAnimations') : t('wait.download', { tool: t(`${id}.name`) })
}
