/**
 * The ad hoc signature of a Mac game's app, byte for byte as macOS 27's `codesign --sign -` writes it, for a Windows PC,
 * which has no such tool. macOS starts no program for Apple silicon without a signature, and calls a downloaded app damaged
 * whose signature does not cover its files. The signature names no developer, so macOS still asks players whether they trust
 * it.
 * @module @deepseek-ai/dsh-unreal/src/app-signature
 */
import { createHash, type Hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, writeFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { UNREAL_ERROR, UnrealError } from './errors.ts'
import { folderFiles } from './files.ts'
import { plistText } from './plist.ts'

/** The numbers with which the parts of a signature start (`cs_blobs.h` of Apple's XNU). */
const MAGIC = {
  signature: 0xfade0cc0,
  codeDirectory: 0xfade0c02,
  requirements: 0xfade0c01,
  entitlements: 0xfade7171,
  derEntitlements: 0xfade7172,
  certificates: 0xfade0b01,
} as const

/** Where a signature lists its parts, by the numbers that Apple gives them. */
const SLOT = { codeDirectory: 0, requirements: 2, entitlements: 5, derEntitlements: 7, certificates: 0x10000 } as const

/** Bytes of a program that share one hash, as a power of two: 16 KiB, the memory page of Apple silicon. */
const PAGE_BITS = 14
const PAGE_BYTES = 1 << PAGE_BITS

/** Bytes of a file that are in memory at once while they are hashed. */
const CHUNK_BYTES = 256 * PAGE_BYTES

/** The load commands of a program that a signature reads and changes (`mach-o/loader.h`). */
const LOAD_COMMAND = { segment: 0x19, signature: 0x1d } as const

/** The first bytes of a 64-bit program for Macs. */
const MACH_O_64 = 0xfeedfacf

/** The rules by which macOS decides which files of an app its signature covers: `codesign` writes these into every app. */
const RULES = `	<key>rules</key>
	<dict>
		<key>^Resources/</key>
		<true/>
		<key>^Resources/.*\\.lproj/</key>
		<dict>
			<key>optional</key>
			<true/>
			<key>weight</key>
			<real>1000</real>
		</dict>
		<key>^Resources/.*\\.lproj/locversion.plist$</key>
		<dict>
			<key>omit</key>
			<true/>
			<key>weight</key>
			<real>1100</real>
		</dict>
		<key>^Resources/Base\\.lproj/</key>
		<dict>
			<key>weight</key>
			<real>1010</real>
		</dict>
		<key>^version.plist$</key>
		<true/>
	</dict>
	<key>rules2</key>
	<dict>
		<key>.*\\.dSYM($|/)</key>
		<dict>
			<key>weight</key>
			<real>11</real>
		</dict>
		<key>^(.*/)?\\.DS_Store$</key>
		<dict>
			<key>omit</key>
			<true/>
			<key>weight</key>
			<real>2000</real>
		</dict>
		<key>^(Frameworks|SharedFrameworks|PlugIns|Plug-ins|XPCServices|Helpers|MacOS|Library/(Automator|Spotlight|LoginItems))/</key>
		<dict>
			<key>nested</key>
			<true/>
			<key>weight</key>
			<real>10</real>
		</dict>
		<key>^.*</key>
		<true/>
		<key>^Info\\.plist$</key>
		<dict>
			<key>omit</key>
			<true/>
			<key>weight</key>
			<real>20</real>
		</dict>
		<key>^PkgInfo$</key>
		<dict>
			<key>omit</key>
			<true/>
			<key>weight</key>
			<real>20</real>
		</dict>
		<key>^Resources/</key>
		<dict>
			<key>weight</key>
			<real>20</real>
		</dict>
		<key>^Resources/.*\\.lproj/</key>
		<dict>
			<key>optional</key>
			<true/>
			<key>weight</key>
			<real>1000</real>
		</dict>
		<key>^Resources/.*\\.lproj/locversion.plist$</key>
		<dict>
			<key>omit</key>
			<true/>
			<key>weight</key>
			<real>1100</real>
		</dict>
		<key>^Resources/Base\\.lproj/</key>
		<dict>
			<key>weight</key>
			<real>1010</real>
		</dict>
		<key>^[^/]+$</key>
		<dict>
			<key>nested</key>
			<true/>
			<key>weight</key>
			<real>10</real>
		</dict>
		<key>^embedded\\.provisionprofile$</key>
		<dict>
			<key>weight</key>
			<real>20</real>
		</dict>
		<key>^version\\.plist$</key>
		<dict>
			<key>weight</key>
			<real>20</real>
		</dict>
	</dict>
`

/** An app to sign. */
export interface AppToSign {
  /** The absolute `.app` folder, whose `Contents` holds no signature yet. */
  readonly app: string
  /** The name of its program in `Contents/MacOS`. */
  readonly program: string
  /** Its identifier, as its `Info.plist` has it. */
  readonly identifier: string
  /** The absolute property list of its entitlements, each of which is simply granted. */
  readonly entitlements: string
}

function sha256(data: Uint8Array): Buffer {
  return createHash('sha256').update(data).digest()
}

/** A part of a signature: its number, its length, and its data. */
function blob(magic: number, ...data: readonly Uint8Array[]): Buffer {
  const start = Buffer.alloc(8)
  const bytes = Buffer.concat([start, ...data])
  bytes.writeUInt32BE(magic, 0)
  bytes.writeUInt32BE(bytes.length, 4)
  return bytes
}

/** A value in DER, whose length takes one byte below 128. */
function der(tag: number, ...content: readonly Uint8Array[]): Buffer {
  const data = Buffer.concat(content)
  const digits = data.length.toString(16)
  const length = Buffer.from(digits.padStart(digits.length + digits.length % 2, '0'), 'hex')
  const start = data.length < 0x80 ? [Buffer.from([tag, data.length])] : [Buffer.from([tag, 0x80 + length.length]), length]
  return Buffer.concat([...start, data])
}

/**
 * Entitlements in the form that macOS checks: a dictionary of names and `true` in Apple's DER.
 * @param text - the property list.
 * @returns the bytes.
 * @throws {UnrealError} `UNREAL_BUILD` for an entitlement with any other value.
 */
function derEntitlements(text: string): Buffer {
  const granted = [...text.matchAll(/<key>([^<&]+)<\/key>\s*<true\/>/gu)].map(([, name]) => name as string)
  if (granted.length === 0 || granted.length !== text.split('<key>').length - 1) {
    throw new UnrealError('The build\'s entitlements for Mac games hold something else than names that are granted.', UNREAL_ERROR.build)
  }
  const entries = granted.sort().map(name => der(0x30, der(0x0c, Buffer.from(name)), der(0x01, Buffer.from([0xff]))))
  return der(0x70, der(0x02, Buffer.from([1])), der(0xb0, ...entries))
}

async function hashFile(path: string, hashes: readonly Hash[], signal: AbortSignal): Promise<void> {
  for await (const chunk of createReadStream(path, { highWaterMark: CHUNK_BYTES }) as AsyncIterable<Buffer>) {
    signal.throwIfAborted()
    for (const hash of hashes) hash.update(chunk)
  }
}

/** The entry of a hash in a property list, `depth` levels deep. */
function hashEntry(hash: Hash, depth: number): string {
  const indent = '\t'.repeat(depth)
  return `${indent}<data>\n${indent}${hash.digest('base64')}\n${indent}</data>\n`
}

/** List an app's files with their hashes, as `_CodeSignature/CodeResources` holds them. */
async function sealFiles(contents: string, program: string, signal: AbortSignal): Promise<Buffer> {
  // The signature in the program covers these three itself, and macOS writes .DS_Store files into the folders that it shows.
  const covered = new Set(['Info.plist', 'PkgInfo', `MacOS/${program}`])
  const resources: string[] = []
  const all: string[] = []
  for (const file of await folderFiles(contents)) {
    if (covered.has(file) || /(?:^|\/)\.DS_Store$/u.test(file)) continue
    const [sha1, sha2] = [createHash('sha1'), createHash('sha256')]
    // Earlier versions of macOS look at the resources alone, by their SHA-1.
    const resource = file.startsWith('Resources/')
    await hashFile(join(contents, ...file.split('/')), resource ? [sha1, sha2] : [sha2], signal)
    const key = `\t\t<key>${plistText(file)}</key>\n`
    if (resource) resources.push(`${key}${hashEntry(sha1, 2)}`)
    all.push(`${key}\t\t<dict>\n\t\t\t<key>hash2</key>\n${hashEntry(sha2, 3)}\t\t</dict>\n`)
  }
  return Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    + `<plist version="1.0">\n<dict>\n\t<key>files</key>\n\t<dict>\n${resources.join('')}\t</dict>\n\t<key>files2</key>\n\t<dict>\n${all.join('')}\t</dict>\n${RULES}</dict>\n</plist>\n`)
}

/** What a signature reads of a program and changes in it. */
interface Program {
  /** The start of the file with all load commands. */
  readonly header: Buffer
  /** Where the program's code and data end, and its signature starts. */
  readonly codeBytes: number
  /** The size of the segment with the code, which the signature names. */
  readonly textBytes: number
  /** Where the header has the command for the signature, and the one for the segment around it. */
  readonly signatureCommand: number
  readonly linkCommand: number
}

/**
 * Read the header of the game program, which Apple's linker signed when it made it, so that it has a place for a signature
 * at its end.
 */
async function readProgram(file: FileHandle): Promise<Program> {
  const { size } = await file.stat()
  const start = Buffer.alloc(32)
  await file.read(start, 0, start.length, 0)
  if (start.readUInt32LE(0) === MACH_O_64) {
    const header = Buffer.alloc(start.length + start.readUInt32LE(20))
    await file.read(header, 0, header.length, 0)
    let signatureCommand: number | undefined
    let linkCommand: number | undefined
    let textBytes: number | undefined
    for (let at = start.length, left = start.readUInt32LE(16); left > 0; left--, at += header.readUInt32LE(at + 4)) {
      const command = header.readUInt32LE(at)
      if (command === LOAD_COMMAND.signature) signatureCommand = at
      if (command !== LOAD_COMMAND.segment) continue
      const name = header.toString('latin1', at + 8, at + 24).replace(/\0+$/u, '')
      if (name === '__LINKEDIT') linkCommand = at
      if (name === '__TEXT') textBytes = Number(header.readBigUInt64LE(at + 48))
    }
    if (signatureCommand !== undefined && linkCommand !== undefined && textBytes !== undefined) {
      const codeBytes = header.readUInt32LE(signatureCommand + 8)
      const signatureBytes = header.readUInt32LE(signatureCommand + 12)
      if (codeBytes + signatureBytes === size) return { header, codeBytes, textBytes, signatureCommand, linkCommand }
    }
  }
  throw new UnrealError('The build\'s game program for Macs has no signature at its end that a new one could replace.', UNREAL_ERROR.build)
}

/** Make room for a signature of a size: the header names it, and the program's last segment ends with it. */
function resizeSignature({ header, codeBytes, signatureCommand, linkCommand }: Program, signatureBytes: number): void {
  const linkBytes = BigInt(codeBytes + signatureBytes) - header.readBigUInt64LE(linkCommand + 40)
  header.writeUInt32LE(signatureBytes, signatureCommand + 12)
  header.writeBigUInt64LE(linkBytes, linkCommand + 48)
  const page = BigInt(PAGE_BYTES)
  header.writeBigUInt64LE((linkBytes + page - 1n) / page * page, linkCommand + 32)
}

/** Hash the pages of a program up to its signature. */
async function pageHashes(file: FileHandle, codeBytes: number, signal: AbortSignal): Promise<Buffer[]> {
  const hashes: Buffer[] = []
  const chunk = Buffer.alloc(CHUNK_BYTES)
  for (let at = 0; at < codeBytes;) {
    signal.throwIfAborted()
    const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, codeBytes - at), at)
    // A read may end within a page, whose rest the next one brings.
    const whole = at + bytesRead === codeBytes ? bytesRead : bytesRead - bytesRead % PAGE_BYTES
    if (whole === 0) throw new UnrealError('The game program of a Mac game ended while it was read.', UNREAL_ERROR.build)
    for (let page = 0; page < whole; page += PAGE_BYTES) {
      hashes.push(sha256(chunk.subarray(page, Math.min(page + PAGE_BYTES, whole))))
    }
    at += whole
  }
  return hashes
}

/** The part of a signature with the hashes of everything else, which macOS checks as the app starts. */
function codeDirectory(
  identifier: string, { codeBytes, textBytes }: Program, special: readonly Buffer[], pages: readonly Buffer[],
): Buffer {
  const fields = Buffer.alloc(80)
  const name = Buffer.from(`${identifier}\0`)
  const start = 8 + fields.length
  const values = [
    // Version 2.4 of the format, for an ad hoc signature.
    0x20400, 0x2,
    // Where the hashes of the pages start, after the ones of the other parts, and where the identifier does.
    start + name.length + 32 * special.length, start, special.length, pages.length, codeBytes,
  ]
  values.forEach((value, index) => { fields.writeUInt32BE(value, 4 * index) })
  // Hashes of 32 bytes, SHA-256, one for each page of 16 KiB.
  fields.set([32, 2, 0, PAGE_BITS], 28)
  fields.writeBigUInt64BE(BigInt(textBytes), 64)
  // The program is the main one of an app.
  fields.writeBigUInt64BE(1n, 72)
  return blob(MAGIC.codeDirectory, fields, name, ...special, ...pages)
}

/** Put the parts of a signature together. */
function signature(parts: ReadonlyArray<readonly [slot: number, part: Buffer]>): Buffer {
  const index = Buffer.alloc(4 + 8 * parts.length)
  index.writeUInt32BE(parts.length, 0)
  let offset = 8 + index.length
  parts.forEach(([slot, part], at) => {
    index.writeUInt32BE(slot, 4 + 8 * at)
    index.writeUInt32BE(offset, 8 + 8 * at)
    offset += part.length
  })
  return blob(MAGIC.signature, index, ...parts.map(([, part]) => part))
}

/**
 * Sign an app.
 * @param request - the app, whose files must not change any more, its program, identifier, and entitlements.
 * @param signal - cancellation, which leaves the app without a whole signature.
 * @throws {UnrealError} `UNREAL_BUILD` for a program or entitlements that this cannot sign, and the signal's reason once it
 *   aborted.
 */
export async function signApp(request: AppToSign, signal: AbortSignal): Promise<void> {
  const contents = join(request.app, 'Contents')
  const text = (await readFile(request.entitlements, 'utf8')).replaceAll('\r\n', '\n')
  const seal = await sealFiles(contents, request.program, signal)
  await mkdir(join(contents, '_CodeSignature'))
  await writeFile(join(contents, '_CodeSignature', 'CodeResources'), seal)
  const entitlements = blob(MAGIC.entitlements, Buffer.from(text))
  const granted = blob(MAGIC.derEntitlements, derEntitlements(text))
  const requirements = blob(MAGIC.requirements, Buffer.alloc(4))
  const none = Buffer.alloc(32)
  // From the seventh to the first: the entitlements twice, two that an app has none of, its files, and its Info.plist.
  const special = [granted, none, entitlements, none, seal, requirements, await readFile(join(contents, 'Info.plist'))]
    .map(part => part === none ? none : sha256(part))
  const file = await open(join(contents, 'MacOS', request.program), 'r+')
  try {
    const program = await readProgram(file)
    const make = (pages: readonly Buffer[]): Buffer => signature([
      [SLOT.codeDirectory, codeDirectory(request.identifier, program, special, pages)], [SLOT.requirements, requirements],
      [SLOT.entitlements, entitlements], [SLOT.derEntitlements, granted], [SLOT.certificates, blob(MAGIC.certificates)],
    ])
    // The header names the size of the signature, whose hashes cover the header, so the size comes first. codesign makes room
    // for 8 bytes more than it writes, in steps of 16.
    const pageCount = Math.ceil(program.codeBytes / PAGE_BYTES)
    const signatureBytes = Math.ceil((make(Array.from({ length: pageCount }, () => none)).length + 8) / 16) * 16
    resizeSignature(program, signatureBytes)
    await file.write(program.header, 0, program.header.length, 0)
    const made = make(await pageHashes(file, program.codeBytes, signal))
    await file.truncate(program.codeBytes)
    await file.write(Buffer.concat([made, Buffer.alloc(signatureBytes - made.length)]), 0, signatureBytes, program.codeBytes)
  } finally {
    await file.close()
  }
}
