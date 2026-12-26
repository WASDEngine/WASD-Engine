/** Small Windows programs, made for the specs, in the place of Epic's launcher and game programs. */
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'

/** The language of the resources that Epic's programs hold, United States English. */
const LANGUAGE = 1033

/**
 * Make a Windows program without code.
 * @param options - its raw resources, as text by their ids, and its icon, as a byte that fills the picture.
 * @returns the bytes of the program.
 */
export function windowsProgram(options: { readonly texts?: Readonly<Record<number, string>>; readonly icon?: number } = {}): Uint8Array {
  const program = NtExecutable.createEmpty(false, false)
  const resources = NtExecutableResource.from(program)
  for (const [id, text] of Object.entries(options.texts ?? {})) {
    resources.entries.push({ type: 10, id: Number(id), lang: LANGUAGE, codepage: 0, bin: new Uint8Array(Buffer.from(`${text}\0`, 'utf16le')).buffer })
  }
  if (options.icon !== undefined) Resource.IconGroupEntry.replaceIconsForResource(resources.entries, 1, LANGUAGE, [picture(options.icon)])
  resources.outputResource(program)
  return new Uint8Array(program.generate())
}

/**
 * Make an icon file of one picture.
 * @param fill - the byte that fills it.
 * @returns the bytes of the `.ico` file.
 */
export function iconFile(fill: number): Uint8Array {
  const file = new Data.IconFile()
  file.icons.push({ width: 256, height: 256, colors: 0, planes: 1, bitCount: 32, data: picture(fill) })
  return new Uint8Array(file.generate())
}

/** The resources of a Windows program. */
export interface ProgramResources {
  /** The raw resources as text, by their ids. */
  readonly texts: Readonly<Record<string, string>>
  /** The pictures of each icon in hexadecimal digits, by the icons' ids. */
  readonly icons: Readonly<Record<string, readonly string[]>>
}

/**
 * Read a Windows program's resources.
 * @param program - its bytes.
 * @returns the resources.
 */
export function readProgram(program: Uint8Array): ProgramResources {
  const { entries } = NtExecutableResource.from(NtExecutable.from(program))
  return {
    texts: Object.fromEntries(entries.filter(({ type }) => type === 10).map(({ id, bin }) => [id, Buffer.from(bin).toString('utf16le')])),
    icons: Object.fromEntries(Resource.IconGroupEntry.fromEntries(entries).map(group => [
      group.id, group.getIconItemsFromEntries(entries).map(item => Buffer.from(item.isRaw() ? item.bin : item.generate()).toString('hex')),
    ])),
  }
}

/** A picture whose bytes stand for a PNG file, as large icons hold. */
function picture(fill: number): Data.RawIconItem {
  return Data.RawIconItem.from(new Uint8Array(16).fill(fill).buffer, 256, 256, 32)
}
