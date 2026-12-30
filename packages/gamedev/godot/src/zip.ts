/**
 * A ZIP writer for builds of games: files stream from disk through `node:zlib` into one archive file, so a large build
 * is never held in memory. A file that may run keeps that permission, or gets it where the disk has none, and a link stays
 * a link, as the app of a Mac game needs. Already compressed formats are stored, everything else deflated. The header
 * before an entry's data holds its CRC-32 and sizes, written once the data is, since macOS's own unpacker loses its way
 * behind 4 GiB in an archive whose stored entries keep them after their data. Files and archives from 4 GiB, and archives
 * of more than 65,534 files, take the records of ZIP64.
 * @module @deepseek-ai/dsh-godot/src/zip
 */
import { createReadStream } from 'node:fs'
import { lstat, open, readlink } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createDeflateRaw, crc32 } from 'node:zlib'
import type { GameZipRequest } from './types.ts'

/** Extensions whose data is already compressed; deflating them again only costs time. */
const STORED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.ogg', '.oga', '.mp3', '.m4a', '.mp4', '.webm', '.zip', '.woff', '.woff2',
])

/** The largest value of a 32-bit field; a field that holds it refers to the entry's ZIP64 record. */
const MAX_32 = 0xffff_ffff
/** The largest value of a 16-bit field, which refers to the archive's ZIP64 record in the same way. */
const MAX_16 = 0xffff
/** A file from this size gets 64-bit sizes: data that deflating cannot shrink comes out a little larger than the file. */
const LARGE_FILE_BYTES = 0xf000_0000
/** 1980-01-01 00:00, the earliest DOS date, so an archive's bytes depend only on its files. */
const DOS_DATE = 0x0021
const DOS_TIME = 0
/** General purpose flags: names are UTF-8 (bit 11). */
const FLAGS = 0x0800
/** The versions of ZIP that a reader needs for an entry, 2.0, or 4.5 with ZIP64 records. */
const VERSION = 20
const VERSION_64 = 45
/** Made by UNIX (3 in the high byte), so the permissions of an entry are read as UNIX modes. */
const MADE_BY_UNIX = 0x0300

/** What an archive says of an entry, before its data and in the directory at its end. */
export interface ZipEntry {
  readonly name: Buffer
  readonly method: number
  readonly mode: number
  /** Whether the header before the data keeps the sizes in 64 bits. */
  readonly large: boolean
  readonly crc: number
  readonly compressedSize: number
  readonly size: number
  /** Where the header before the data starts, in bytes. */
  readonly offset: number
}

/** The ZIP64 record of an entry: its 64-bit values, in the order that the format sets. */
function extra64(values: readonly number[]): Buffer {
  if (values.length === 0) return Buffer.alloc(0)
  const extra = Buffer.alloc(4 + 8 * values.length)
  extra.writeUInt16LE(0x0001, 0)
  extra.writeUInt16LE(8 * values.length, 2)
  values.forEach((value, index) => { extra.writeBigUInt64LE(BigInt(value), 4 + 8 * index) })
  return extra
}

/** The size of the header before an entry's data, in bytes. */
function headerBytes({ name, large }: Pick<ZipEntry, 'name' | 'large'>): number {
  return 30 + name.length + (large ? 20 : 0)
}

/**
 * Write the header before an entry's data.
 * @param entry - the entry as written.
 * @returns the bytes, with a ZIP64 record of both sizes for a large file.
 */
export function entryHeader(entry: ZipEntry): Buffer {
  const extra = extra64(entry.large ? [entry.size, entry.compressedSize] : [])
  const header = Buffer.alloc(30)
  header.writeUInt32LE(0x04034b50, 0)
  header.writeUInt16LE(entry.large ? VERSION_64 : VERSION, 4)
  header.writeUInt16LE(FLAGS, 6)
  header.writeUInt16LE(entry.method, 8)
  header.writeUInt16LE(DOS_TIME, 10)
  header.writeUInt16LE(DOS_DATE, 12)
  header.writeUInt32LE(entry.crc, 14)
  header.writeUInt32LE(entry.large ? MAX_32 : entry.compressedSize, 18)
  header.writeUInt32LE(entry.large ? MAX_32 : entry.size, 22)
  header.writeUInt16LE(entry.name.length, 26)
  header.writeUInt16LE(extra.length, 28)
  return Buffer.concat([header, entry.name, extra])
}

/**
 * Write an entry's record in the archive's directory.
 * @param entry - the entry as written.
 * @returns the bytes, with a ZIP64 record of the sizes and the offset that do not fit.
 */
export function directoryRecord(entry: ZipEntry): Buffer {
  const extra = extra64([entry.size, entry.compressedSize, entry.offset].filter(value => value >= MAX_32))
  const record = Buffer.alloc(46)
  const version = entry.large || extra.length > 0 ? VERSION_64 : VERSION
  record.writeUInt32LE(0x02014b50, 0)
  record.writeUInt16LE(MADE_BY_UNIX | version, 4)
  record.writeUInt16LE(version, 6)
  record.writeUInt16LE(FLAGS, 8)
  record.writeUInt16LE(entry.method, 10)
  record.writeUInt16LE(DOS_TIME, 12)
  record.writeUInt16LE(DOS_DATE, 14)
  record.writeUInt32LE(entry.crc, 16)
  record.writeUInt32LE(Math.min(entry.compressedSize, MAX_32), 20)
  record.writeUInt32LE(Math.min(entry.size, MAX_32), 24)
  record.writeUInt16LE(entry.name.length, 28)
  record.writeUInt16LE(extra.length, 30)
  record.writeUInt32LE((entry.mode << 16) >>> 0, 38)
  record.writeUInt32LE(Math.min(entry.offset, MAX_32), 42)
  return Buffer.concat([record, entry.name, extra])
}

/**
 * Write the end of an archive.
 * @param count - how many entries it has.
 * @param start - where its directory starts, in bytes.
 * @param size - the directory's size in bytes.
 * @returns the bytes: the last record, after those of ZIP64 for a number that does not fit it.
 */
export function archiveEnd(count: number, start: number, size: number): Buffer {
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Math.min(count, MAX_16), 8)
  end.writeUInt16LE(Math.min(count, MAX_16), 10)
  end.writeUInt32LE(Math.min(size, MAX_32), 12)
  end.writeUInt32LE(Math.min(start, MAX_32), 16)
  if (count < MAX_16 && start < MAX_32 && size < MAX_32) return end
  const record = Buffer.alloc(56)
  record.writeUInt32LE(0x06064b50, 0)
  record.writeBigUInt64LE(44n, 4)
  record.writeUInt16LE(MADE_BY_UNIX | VERSION_64, 12)
  record.writeUInt16LE(VERSION_64, 14)
  record.writeBigUInt64LE(BigInt(count), 24)
  record.writeBigUInt64LE(BigInt(count), 32)
  record.writeBigUInt64LE(BigInt(size), 40)
  record.writeBigUInt64LE(BigInt(start), 48)
  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50, 0)
  locator.writeBigUInt64LE(BigInt(start + size), 8)
  locator.writeUInt32LE(1, 16)
  return Buffer.concat([record, locator, end])
}

/**
 * Write files into a new ZIP archive.
 * @param request - the files, and the archive's path.
 * @param signal - cancellation.
 * @returns the archive's size in bytes.
 * @throws when the archive exists already, when a file cannot be read, and for a cancelled or otherwise unfinished
 *   archive, which stays incomplete for the caller to delete.
 */
export async function writeZip(request: GameZipRequest, signal: AbortSignal): Promise<number> {
  const { folder, prefix = '', programs = [] } = request
  const archive = await open(request.destination, 'wx', 0o600)
  let offset = 0
  const written: ZipEntry[] = []
  const writeAt = async (chunk: Uint8Array, position: number): Promise<void> => {
    // A disk that is about to be full takes a part of a chunk, and refuses only the rest.
    for (let done = 0; done < chunk.length;) {
      done += (await archive.write(chunk, done, chunk.length - done, position + done)).bytesWritten
    }
  }
  const append = async (chunk: Uint8Array): Promise<void> => {
    await writeAt(chunk, offset)
    offset += chunk.length
  }
  try {
    for (const file of request.files) {
      signal.throwIfAborted()
      const path = join(folder, ...file.split('/'))
      const stats = await lstat(path)
      const link = stats.isSymbolicLink()
      const method = link || STORED_EXTENSIONS.has(extname(file).toLowerCase()) ? 0 : 8
      const start = { name: Buffer.from(`${prefix}${file}`, 'utf8'), large: stats.size >= LARGE_FILE_BYTES, offset }
      offset += headerBytes(start)
      let crc = 0
      let size = 0
      const measure = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          crc = crc32(chunk, crc)
          size += chunk.length
          callback(null, chunk)
        },
      })
      const dataStart = offset
      const sink = async (source: AsyncIterable<Buffer>): Promise<void> => {
        for await (const chunk of source) await append(chunk)
      }
      const input = link ? [Buffer.from((await readlink(path)).split(sep).join('/'), 'utf8')] : createReadStream(path)
      if (method === 8) await pipeline(input, measure, createDeflateRaw({ level: 6 }), sink, { signal })
      else await pipeline(input, measure, sink, { signal })
      let mode = (stats.mode & 0o111) === 0 && !programs.includes(file) ? 0o100644 : 0o100755
      if (link) mode = 0o120777
      const entry = { ...start, method, mode, crc, compressedSize: offset - dataStart, size }
      await writeAt(entryHeader(entry), entry.offset)
      written.push(entry)
    }
    const directoryStart = offset
    for (const entry of written) await append(directoryRecord(entry))
    await append(archiveEnd(written.length, directoryStart, offset - directoryStart))
    return offset
  } finally {
    await archive.close()
  }
}
