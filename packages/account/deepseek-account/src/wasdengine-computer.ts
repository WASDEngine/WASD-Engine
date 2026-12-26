/**
 * WASDEngine fork (`wasdengine/FORK.md`): the names of this computer at the WASD Engine account service, which gives its
 * free AI credits and its offer of Pro once per computer, whichever of the accounts signed in on it gets them. While the
 * account row's `reportComputer` is on, the start and the end of a sign-in and every balance read carry them: the random
 * id of the installation, which each sign-in ends with anyway, and an id of the computer that outlives the app's files.
 * That one is a digest of the operating system's own id, which never leaves the computer and cannot be read back from
 * the digest.
 */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import type { CredentialKey, CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { z } from 'zod'

/** The ids of this computer as members of a sign-in request; one that could not be read is absent. */
export interface ComputerIds {
  /** Random UUID of the installation, which the app keeps beside its credentials, also after signing out. */
  readonly device_id?: string
  /** SHA-256 digest of the operating system's id of the computer, in hexadecimal digits. */
  readonly machine_id?: string
}

/** Where the operating system's id of this computer is read from. */
export interface ComputerSources {
  readonly platform: NodeJS.Platform
  /**
   * Run one of the operating system's own programs, with no window.
   * @returns what it printed; rejects when it fails or takes too long.
   */
  run: (program: string, args: readonly string[]) => Promise<string>
  /**
   * Read a text file.
   * @returns its text; rejects when it cannot be read.
   */
  read: (path: string) => Promise<string>
}

/** How long a program may take to print the id, after which the installation's id names the computer alone. */
const READ_TIMEOUT_MS = 5_000
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
/** The payload of the installation's record, as sign-in writes it. */
const installation = z.object({ id: z.uuid() })

/**
 * The operating system of this computer, whose programs may take {@link READ_TIMEOUT_MS} to answer.
 * @param lifetime - ends a program that is still running.
 * @returns the sources of this computer.
 */
export function systemSources(lifetime: AbortSignal): ComputerSources {
  return {
    platform: process.platform,
    run: async (program, args) => {
      const options = { encoding: 'utf8', windowsHide: true, signal: lifetime, timeout: READ_TIMEOUT_MS } as const
      return (await promisify(execFile)(program, args, options)).stdout
    },
    read: path => readFile(path, 'utf8'),
  }
}

/** Names this computer to the account service. It asks the operating system once, when the first request needs the id. */
export class ReportedComputer {
  private machine: Promise<string | undefined> | undefined

  /**
   * @param credentials - the store that keeps the installation's id.
   * @param record - key of the record with that id, which the end of a sign-in makes too.
   * @param sources - where the operating system's id is read from.
   */
  constructor(private readonly credentials: CredentialProvider, private readonly record: CredentialKey,
    private readonly sources: ComputerSources) {}

  /**
   * Read the ids for a sign-in request, which an id that cannot be read never fails.
   * @returns the ids as members of the request's body.
   */
  async ids(): Promise<ComputerIds> {
    this.machine ??= machineId(this.sources).catch(() => undefined)
    const [installed, machine] = await Promise.all([this.installationId().catch(() => undefined), this.machine])
    return {
      ...(installed === undefined ? {} : { device_id: installed }),
      ...(machine === undefined ? {} : { machine_id: machine }),
    }
  }

  /**
   * Read the ids for a request without a body, as {@link ids} does.
   * @returns the headers that carry them.
   */
  async headers(): Promise<Record<string, string>> {
    const { device_id: installed, machine_id: machine } = await this.ids()
    return {
      ...(installed === undefined ? {} : { 'x-wasd-device-id': installed }),
      ...(machine === undefined ? {} : { 'x-wasd-machine-id': machine }),
    }
  }

  private async installationId(): Promise<string | undefined> {
    const stored = await this.credentials.modifyRecord(this.record, current => Promise.resolve(current === undefined
      ? { kind: 'grant', payload: { id: randomUUID() } } : undefined))
    return stored?.kind === 'grant' ? installation.parse(stored.payload).id : undefined
  }
}

/**
 * Ask the operating system for its id of the computer and digest it, so that the id itself is never sent.
 * @param sources - where the operating system's id is read from.
 * @returns the digest that names the computer, or undefined when its operating system tells no id; rejects when it
 *   cannot be asked.
 */
export async function machineId(sources: ComputerSources): Promise<string | undefined> {
  const id = await systemId(sources)
  return id === undefined ? undefined : createHash('sha256').update(`wasd-engine computer ${id.toLowerCase()}`).digest('hex')
}

function systemId(sources: ComputerSources): Promise<string | undefined> {
  switch (sources.platform) {
    case 'darwin': return macId(sources)
    case 'win32': return windowsId(sources)
    default: return linuxId(sources)
  }
}

async function macId({ run }: ComputerSources): Promise<string | undefined> {
  const printed = await run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])
  return new RegExp(`"IOPlatformUUID" = "(${UUID})"`, 'iu').exec(printed)?.[1]
}

/**
 * The id that Windows got when it was installed, together with the hardware's. Neither tells computers apart alone: a
 * disk image copied to many computers copies the first, and some mainboards all have the same second.
 */
async function windowsId({ run }: ComputerSources): Promise<string | undefined> {
  const reg = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
  const query = async (key: string, name: string): Promise<string | undefined> => {
    const printed = await run(reg, ['query', key, '/v', name, '/reg:64'])
    return new RegExp(`${name}\\s+REG_SZ\\s+\\{?(${UUID})\\}?`, 'iu').exec(printed)?.[1]
  }
  const [installed, hardware] = await Promise.all([
    query('HKLM\\SOFTWARE\\Microsoft\\Cryptography', 'MachineGuid'), query('HKLM\\SYSTEM\\HardwareConfig', 'LastConfig'),
  ])
  return installed === undefined || hardware === undefined ? undefined : `${installed} ${hardware}`
}

async function linuxId({ read }: ComputerSources): Promise<string | undefined> {
  const text = await read('/etc/machine-id').catch(() => read('/var/lib/dbus/machine-id'))
  // A system image that was never started holds the word "uninitialized", or nothing.
  return /^[0-9a-f]{32}$/iu.exec(text.trim())?.[0]
}
