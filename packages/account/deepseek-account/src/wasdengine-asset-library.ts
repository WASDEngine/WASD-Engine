/**
 * WASD Engine's Asset Library (fork-owned; `wasdengine/FORK.md` lists the fork changes): the shared library of the
 * assets that accounts generate. An account that contributes shares those it makes from then on and pays less for its AI
 * usage. The WASD Engine account service reports the account's choice beside the wallets, takes a new one, and says
 * without a sign-in what contributing takes off and gives small pictures of shared assets, so that the introduction can
 * ask before the account signs in and show what is in the library. A malformed report beside the wallets is dropped, so
 * it never fails the wallet read; a malformed reply to a request fails that request.
 */
import { z } from 'zod'
import type { AccountAssetLibrary, AccountAssetLibraryOffer, AccountAssetLibraryPicture } from './types.ts'
import { PlatformAuthError } from './protocol.ts'

const percent = z.number().min(0).max(100)
const choice = z.object({ contributes: z.boolean().nullable(), discount_percent: percent })
const offer = z.object({ discount_percent: percent.nullable() })
const file = z.string().max(200_000)
/** At most 60 pictures; the service sends 33 of about 8,000 characters, at most 10 of them with a loop of about 40,000. */
const pictures = z.object({
  pictures: z.array(z.object({
    still: file.regex(/^data:image\/webp;base64,[\d+/A-Za-z]+={0,2}$/),
    loop: file.regex(/^data:image\/avif;base64,[\d+/A-Za-z]+={0,2}$/).exactOptional(),
  })).max(60),
})

/** The `asset_library` of a user summary; a malformed one parses as absent. */
export const assetLibrary = choice.optional().catch(undefined)

/**
 * Project a parsed `asset_library` for account UI consumers.
 * @param reported - the parsed report.
 * @returns the account's choice and what contributing takes off.
 */
export function projectAssetLibrary(reported: z.infer<typeof choice>): AccountAssetLibrary {
  return { contributes: reported.contributes, discountPercent: reported.discount_percent }
}

/**
 * Validate the reply of `set_asset_library`.
 * @param value - the reply's business payload.
 * @returns the account's choice as the service keeps it now.
 * @throws PlatformAuthError with code `protocol` for a malformed reply.
 */
export function assetLibraryChoice(value: unknown): AccountAssetLibrary {
  const parsed = choice.safeParse(value)
  if (!parsed.success) throw new PlatformAuthError('protocol')
  return projectAssetLibrary(parsed.data)
}

/**
 * Validate the reply of `asset_library`, which the service gives without a sign-in.
 * @param value - the reply's business payload.
 * @returns what contributing takes off, or null while the service asks no account to contribute.
 * @throws PlatformAuthError with code `protocol` for a malformed reply.
 */
export function assetLibraryOffer(value: unknown): AccountAssetLibraryOffer | null {
  const parsed = offer.safeParse(value)
  if (!parsed.success) throw new PlatformAuthError('protocol')
  return parsed.data.discount_percent === null ? null : { discountPercent: parsed.data.discount_percent }
}

/**
 * Validate the reply of `asset_library/pictures`, which the service gives without a sign-in.
 * @param value - the reply's business payload.
 * @returns the pictures, those of animations with a loop, in the service's order; empty while accounts share none.
 * @throws PlatformAuthError with code `protocol` for a malformed reply.
 */
export function assetLibraryPictures(value: unknown): readonly AccountAssetLibraryPicture[] {
  const parsed = pictures.safeParse(value)
  if (!parsed.success) throw new PlatformAuthError('protocol')
  return parsed.data.pictures
}
