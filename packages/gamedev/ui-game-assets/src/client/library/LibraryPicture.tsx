/** An asset's small picture, for an animation a loop that plays by itself. */
import { useCallback, useState, type ReactNode } from 'react'
import type { LibraryAsset } from '@deepseek-ai/dsh-asset-library/types'

/**
 * Render the picture. It has no text of its own, since the asset's title stands beside it.
 * @param props - the asset.
 * @returns the picture, or nothing where it does not load, as an hour after its link was given out. The link that the
 * next search gives out is tried again.
 */
export function LibraryPicture({ asset }: { readonly asset: LibraryAsset }): ReactNode {
  const { picture, loop } = asset
  const [missing, setMissing] = useState<string>()
  const miss = useCallback((): void => { setMissing(picture) }, [picture])
  if (picture === undefined || missing === picture) return null
  return (
    <picture>
      {loop !== undefined && <source srcSet={loop} type="image/avif" media="(prefers-reduced-motion: no-preference)" />}
      <img src={picture} alt="" loading="lazy" decoding="async" draggable={false} onError={miss} />
    </picture>
  )
}
