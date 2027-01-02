/**
 * What this computer is made of, for the WASD Engine team's survey of the computers that WASD Engine runs on: its
 * processor, its graphics processors, its memory, and the disk that holds the user's home folder.
 * @module @deepseek-ai/dsh-agent-feedback/src/hardware
 */
import { execFile } from 'node:child_process'
import { statfs } from 'node:fs/promises'
import { cpus, homedir, totalmem } from 'node:os'
import { win32 } from 'node:path'
import { promisify } from 'node:util'

/** The hardware of this computer. What the operating system does not tell is absent. */
export interface Hardware {
  /** Name of the processor, such as `Apple M5 Max`. */
  readonly cpu?: string
  /** Names of the graphics processors, the one with the most memory of its own first. */
  readonly gpus?: readonly string[]
  /** Bytes of memory. */
  readonly memoryBytes?: number
  /** Bytes of the disk that holds the user's home folder. */
  readonly storageBytes?: number
  /** Bytes free on that disk; on macOS also those that it frees by itself once they are needed, as Finder counts them. */
  readonly storageFreeBytes?: number
}

/** The size of a disk and its free bytes. */
export interface Disk {
  readonly bytes: number
  readonly freeBytes: number
}

/** Where the hardware of this computer is read from. */
export interface HardwareSources {
  readonly platform: NodeJS.Platform
  /** The user's home folder. */
  readonly home: string
  /** @returns the processor's name as the operating system writes it, or undefined when it tells none. */
  cpu(): string | undefined
  /** @returns the bytes of memory. */
  memoryBytes(): number
  /**
   * Look at the disk that holds a folder.
   * @returns its size and free bytes; rejects when it cannot be read.
   */
  disk(folder: string): Promise<Disk>
  /**
   * Run one of the operating system's own programs, with no window.
   * @returns what it printed; rejects when it fails, takes too long, or `signal` ends it.
   */
  run(program: string, args: readonly string[], signal: AbortSignal): Promise<string>
}

/** How long one of the operating system's programs may take, after which what it would tell is left out. */
const READ_TIMEOUT_MS = 20_000

/**
 * The PowerShell command that prints a line for each display adapter of a Windows computer: the id of its device, `|`,
 * and its name, the one with the most memory first. It holds no double quote, which the command line would lose.
 */
const WINDOWS_ADAPTERS = 'Get-CimInstance -ClassName Win32_VideoController | Sort-Object -Property AdapterRAM -Descending '
  + '| ForEach-Object { \'{0}|{1}\' -f $_.PNPDeviceID, $_.Name }'

/** A line of {@link WINDOWS_ADAPTERS} for a graphics processor: other devices are drivers' virtual or remote displays. */
const WINDOWS_GPU = /^(?:PCI|ACPI)\\[^|]*\|(.+)$/iu

/**
 * The JXA program that prints the bytes that a folder's disk has for what the user asks for, as Finder counts them: what
 * is free and what macOS deletes to make room, such as caches and the local copies of files that iCloud keeps.
 */
const MAC_CAPACITY = `function run([folder]) {
  ObjC.import('Foundation')
  const key = $.NSURLVolumeAvailableCapacityForImportantUsageKey
  const found = $.NSURL.fileURLWithPath(folder).resourceValuesForKeysError($([key]), $())
  return found.isNil() ? '' : String(ObjC.deepUnwrap(found)[ObjC.unwrap(key)])
}`

/**
 * The operating system of this computer, whose programs may take {@link READ_TIMEOUT_MS} to answer.
 * @returns the sources of this computer.
 */
export function systemHardware(): HardwareSources {
  return {
    platform: process.platform,
    home: homedir(),
    cpu: () => cpus()[0]?.model,
    memoryBytes: totalmem,
    disk: async (folder) => {
      const { blocks, bavail, bsize } = await statfs(folder)
      return { bytes: blocks * bsize, freeBytes: bavail * bsize }
    },
    run: async (program, args, signal) => {
      const options = { encoding: 'utf8', windowsHide: true, signal, timeout: READ_TIMEOUT_MS } as const
      return (await promisify(execFile)(program, args, options)).stdout
    },
  }
}

/** Reads the hardware of this computer. It asks for the graphics processors until they are known, and then no more. */
export class HardwareReader {
  private gpus: readonly string[] | undefined

  constructor(private readonly sources: HardwareSources) {}

  /**
   * Read the hardware as it is now.
   * @param signal - ends a program of the operating system that is still running, which leaves out what it would tell.
   * @returns what the operating system tells of it.
   */
  async read(signal: AbortSignal): Promise<Hardware> {
    const { sources } = this
    const [gpus, disk] = await Promise.all([this.gpus ?? known(graphics(sources, signal)), known(storage(sources, signal))])
    this.gpus = gpus
    const cpu = sources.cpu()?.trim()
    return {
      ...cpu ? { cpu } : {},
      ...gpus === undefined ? {} : { gpus },
      memoryBytes: sources.memoryBytes(),
      ...disk === undefined ? {} : { storageBytes: disk.bytes, storageFreeBytes: disk.freeBytes },
    }
  }
}

/** What a reading gives, or undefined when it fails. */
function known<T>(reading: Promise<T>): Promise<T | undefined> {
  return reading.catch((_unreadable: unknown) => undefined)
}

/**
 * The names of the graphics processors, the one with the most memory of its own first.
 * @returns the names, or undefined on a system that WASD Engine has no app for.
 */
async function graphics(sources: HardwareSources, signal: AbortSignal): Promise<readonly string[] | undefined> {
  switch (sources.platform) {
    case 'darwin': return macGraphics(sources, signal)
    case 'win32': return windowsGraphics(sources, signal)
    default: return undefined
  }
}

async function macGraphics(sources: HardwareSources, signal: AbortSignal): Promise<readonly string[]> {
  const printed = await sources.run('/usr/sbin/system_profiler', ['SPDisplaysDataType', '-json'], signal)
  const { SPDisplaysDataType: cards } = JSON.parse(printed) as { SPDisplaysDataType: ReadonlyArray<Record<string, unknown>> }
  // A Mac with an Intel processor may have two: only the one that is a card of its own has memory of its own.
  const own = cards.filter(card => 'spdisplays_vram' in card)
  const shared = cards.filter(card => !('spdisplays_vram' in card))
  return [...own, ...shared].flatMap(({ sppci_model: model }) => typeof model === 'string' ? [model] : [])
}

async function windowsGraphics(sources: HardwareSources, signal: AbortSignal): Promise<readonly string[]> {
  const powershell = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const printed = await sources.run(powershell, ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_ADAPTERS], signal)
  return printed.split('\n').flatMap(line => WINDOWS_GPU.exec(line.trim())?.[1] ?? [])
}

/** The disk that holds the user's home folder, and on macOS its free bytes as Finder counts them. */
async function storage(sources: HardwareSources, signal: AbortSignal): Promise<Disk> {
  const found = await sources.disk(sources.home)
  if (sources.platform !== 'darwin') return found
  const capacity = Number(await known(
    sources.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_CAPACITY, sources.home], signal),
  ))
  // A reading that failed counts for nothing; one that says less than what is free does not take the free bytes away.
  return { ...found, freeBytes: Math.max(found.freeBytes, Number.isSafeInteger(capacity) ? capacity : 0) }
}
