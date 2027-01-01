/**
 * WASD Engine's Asset Library in the app (fork-owned; `wasdengine/FORK.md` lists the fork changes): a shared library of
 * the assets that accounts generate, whose service shares what a contributing account generates from its choice on, and
 * charges that account less for its AI usage. This module holds what the introduction's page
 * (wasdengine-onboarding-library.tsx) and the dialog with the same content (wasdengine-asset-library-dialog.tsx) show,
 * the preview and the toggle with its terms, and the switch in Settings › Account. The balance read reports the
 * account's choice, null while it has made none, and what contributing takes off.
 */
import { useCallback, useId, useMemo, useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountAssetLibrary, AccountAssetLibraryPicture } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountSnapshot } from './AccountSection.tsx'
import { percentFormat } from './wasdengine-allowance.tsx'
import allowanceCss from './wasdengine-allowance.module.css'
import { previewRows } from './wasdengine-asset-library-pictures.ts'
import css from './wasdengine-asset-library.module.css'

type Translate = PropsLocale<'settings.account'>['t']

/**
 * Keep the account's choice at the account service.
 * @param contribute - whether the account contributes from now on.
 * @param unlessAnswered - whether a choice that the account made before stands.
 * @returns the choice as the service has it now, or null when the account is absent or changed.
 */
export type SetAssetLibrary = (contribute: boolean, unlessAnswered: boolean) => Promise<AccountAssetLibrary | null>

/**
 * @param snapshot - the account stream's snapshot.
 * @returns the signed-in account's choice as the last balance read reported it; undefined while signed out, before that
 * read, after a failed one, and while the service neither has a choice nor asks for one.
 */
export function signedInAssetLibrary(snapshot: AccountSnapshot): AccountAssetLibrary | undefined {
  const balance = snapshot.details?.balance
  return snapshot.view?.status === 'credential-stored' && balance?.status === 'ready' ? balance.assetLibrary : undefined
}

/**
 * The account once the service has kept a choice, until the balance is read again.
 * @param snapshot - the account stream's snapshot.
 * @param assetLibrary - the choice as the service has it now.
 * @returns the snapshot with that choice; the same one before a balance was read.
 */
export function withAssetLibrary(snapshot: AccountSnapshot, assetLibrary: AccountAssetLibrary): AccountSnapshot {
  const balance = snapshot.details?.balance
  if (balance?.status !== 'ready') return snapshot
  return { ...snapshot, details: { ...snapshot.details, balance: { ...balance, assetLibrary } } }
}

/**
 * The preview of the library: rows of pictures of its assets that move slowly in turn to the left and to the right,
 * without an end, and in which animations play by themselves. The rows stand still under the pointer, all of it does
 * while the page asks for reduced motion, and assistive technology skips it. Empty squares hold the places until the
 * account service has given its pictures.
 * @param props.pictures - the service's pictures; undefined until it answered.
 * @returns the rows, as wide as their container.
 */
export function AssetLibraryPreview({ pictures }: { readonly pictures: readonly AccountAssetLibraryPicture[] | undefined }) {
  const rows = useMemo(() => previewRows(pictures), [pictures])
  return <div className={css.preview} aria-hidden="true">
    {rows.map((row, index) => <div key={index} className={css.row}>
      {/* The second set follows on the first, so that the row looks the same once it has moved by one set. */}
      <div className={css.track}>
        {[...row, ...row].map((picture, position) => <div key={position} className={css.tile}>
          {picture !== undefined && <picture>
            {picture.loop !== undefined && <source srcSet={picture.loop} type="image/avif" media="(prefers-reduced-motion: no-preference)" />}
            <img src={picture.still} alt="" draggable={false} />
          </picture>}
        </div>)}
      </div>
    </div>)}
  </div>
}

/**
 * The toggle that offers the discount for contributing, over the terms of contributing. All of its card flips it.
 * @param props.contribute - whether the toggle is on.
 * @param props.discountPercent - what contributing takes off AI usage, in percent; at 0 the toggle promises nothing.
 * @param props.disabled - whether the toggle refuses input.
 * @param props.onChange - called with the state that the user asks for.
 * @param props.t - the account copy.
 * @returns the card and the terms.
 */
export function AssetLibraryChoice({ contribute, discountPercent, disabled, onChange, t }: {
  readonly contribute: boolean
  readonly discountPercent: number
  readonly disabled: boolean
  readonly onChange: (contribute: boolean) => void
  readonly t: Translate
}) {
  const terms = useId()
  const label = discountPercent === 0
    ? t('assetLibraryContribute') : t('assetLibraryOffer', { discount: percentFormat().format(discountPercent / 100) })
  return <div className={css.choice}>
    <label className={css.offer}>
      <span>{label}</span>
      <Switch checked={contribute} disabled={disabled} label={label} describedBy={terms} onChange={onChange} />
    </label>
    <p id={terms} className={css.terms}>{t('assetLibraryTerms')}</p>
  </div>
}

/**
 * The switch in Settings › Account that turns contributing on and off, with the discount and the terms under its name.
 * @param props.library - the account's choice and what contributing takes off.
 * @param props.setAssetLibrary - keep a new choice.
 * @param props.t - the account copy.
 * @returns the row under a divider.
 */
export function WasdengineAssetLibraryRow({ library, setAssetLibrary, t }: {
  readonly library: AccountAssetLibrary
  readonly setAssetLibrary: SetAssetLibrary
  readonly t: Translate
}) {
  const [request, setRequest] = useState<'none' | 'running' | 'failed'>('none')
  const about = useId()
  const label = t('assetLibraryContribute')
  const onChange = useCallback((contribute: boolean): void => {
    setRequest('running')
    void setAssetLibrary(contribute, false).then(() => { setRequest('none') }, (_shownInRow: unknown) => { setRequest('failed') })
  }, [setAssetLibrary])
  return <>
    <div className={allowanceCss.divider} />
    <div className={allowanceCss.recharge}>
      <div className={allowanceCss.rechargeCopy}>
        <span>{label}</span>
        <span id={about} className={allowanceCss.note}>
          {library.discountPercent === 0 ? t('assetLibrarySettingTerms')
            : t('assetLibrarySettingOffer', { discount: percentFormat().format(library.discountPercent / 100) })}
        </span>
        {request === 'failed' && <span className={allowanceCss.warning} role="alert">{t('assetLibraryError')}</span>}
      </div>
      <Switch checked={library.contributes === true} disabled={request === 'running'} label={label} describedBy={about}
        onChange={onChange} />
    </div>
  </>
}
