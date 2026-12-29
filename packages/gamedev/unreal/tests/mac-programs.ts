/** Small programs for Macs and their entitlements, made for the specs, in the place of the build's. */

/** What the program holds before its signature, in bytes: its code, and the data for the linker. */
export interface Sizes {
  readonly code?: number
  readonly link?: number
}

const PAGE = 0x4000

/** A load command: its number and its data, padded to 8 bytes. */
function command(number: number, data: Uint8Array): Buffer {
  const bytes = Buffer.alloc(8 + Math.ceil(data.length / 8) * 8)
  bytes.writeUInt32LE(number, 0)
  bytes.writeUInt32LE(bytes.length, 4)
  bytes.set(data, 8)
  return bytes
}

/** The command for a segment without sections. */
function segment(name: string, address: number, memory: number, offset: number, bytes: number, protection: number): Buffer {
  const data = Buffer.alloc(64)
  data.write(name, 0, 'latin1')
  ;[address, memory, offset, bytes].forEach((value, index) => { data.writeBigUInt64LE(BigInt(value), 16 + 8 * index) })
  data.writeUInt32LE(protection, 48)
  data.writeUInt32LE(protection, 52)
  return command(0x19, data)
}

function words(...values: readonly number[]): Buffer {
  const data = Buffer.alloc(4 * values.length)
  values.forEach((value, index) => { data.writeUInt32LE(value, 4 * index) })
  return data
}

/**
 * Make a program for Apple silicon without code, which has a place for a signature at its end as Apple's linker leaves it,
 * and in it what a signature starts with.
 * @param sizes - how large it is; one page of code and a little data without them.
 * @returns the bytes of the program.
 */
export function macProgram({ code = PAGE, link = 48 }: Sizes = {}): Uint8Array {
  const text = Math.ceil(code / PAGE) * PAGE
  // An empty signature: its number, its length, and no parts.
  const signature = Buffer.alloc(16)
  signature.writeUInt32BE(0xfade0cc0, 0)
  signature.writeUInt32BE(12, 4)
  const commands = [
    segment('__TEXT', 2 ** 32, text, 0, text, 5),
    segment('__LINKEDIT', 2 ** 32 + text, Math.ceil((link + signature.length) / PAGE) * PAGE, text, link + signature.length, 1),
    // Made for macOS 14 with the SDK of macOS 15, and started at its last bytes of code.
    command(0x32, words(1, 14 << 16, 15 << 16, 0)),
    command(0x80000028, words(text - 4, 0, 0, 0)),
    command(0x1d, words(text + link, signature.length)),
  ]
  const header = words(0xfeedfacf, 0x0100000c, 0, 2, commands.length, Buffer.concat(commands).length, 0x85, 0)
  const program = Buffer.alloc(text + link)
  // Pages that differ from each other.
  for (let at = 0; at < program.length; at += 4) program.writeUInt32LE(at, at)
  program.set(Buffer.concat([header, ...commands]))
  return Buffer.concat([program, signature])
}

/**
 * Write the entitlements of a program as Epic's files do, whose lines end as Windows writes them.
 * @param names - the entitlements, all of them granted.
 * @returns the property list.
 */
export function entitlements(...names: readonly string[]): string {
  const granted = names.map(name => `\t<key>${name}</key>\n\t<true/>\n`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n${granted}</dict>\n</plist>\n`.replaceAll('\n', '\r\n')
}
