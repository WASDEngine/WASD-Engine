/**
 * One owner-enabled MCP credential for a private HTTPS proxy. Only its digest survives a restart. A listening
 * Host owns the record for its loopback port until outstanding writes finish and the listener closes.
 * @module @deepseek-ai/dsh-game-mcp/src/private-access
 */
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { ClientDirectory } from './clients.ts'
import { bearerValue, tokenFingerprint } from './token.ts'
import type { GameMcpAccessId, GameMcpPrivateAccess, GameMcpPrivateSetup } from './types.ts'

/** A DNS name only. Numeric final labels include legacy IPv4 spellings that URL parsers turn into IP literals. */
function validName(value: string): boolean {
  if (typeof value !== 'string' || value.length > 253 || !/^[a-zA-Z0-9.-]+$/u.test(value)) return false
  const labels = value.toLowerCase().split('.')
  if (/^(?:localhost|[0-9]+|0x[a-f0-9]*)$/u.test(labels.at(-1) ?? '')) return false
  return labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))
}

const Stored = z.strictObject({
  version: z.literal(1),
  local: z.string(),
  id: z.uuid(),
  hostname: z.string().refine(validName),
  digest: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
})

/**
 * Parse only a hostname and optional port, without URL normalization of extra authority or path characters.
 * @param host - the incoming Host field.
 * @returns a lower-case DNS name or loopback address, or undefined for malformed fields.
 */
export function requestHostname(host: string | null): string | undefined {
  const match = /^([a-zA-Z0-9.-]+|\[::1\])(?::([0-9]{1,5}))?$/u.exec(host ?? '')
  if (match === null || (match[2] !== undefined && (Number(match[2]) === 0 || Number(match[2]) > 65535))) return undefined
  return match[1]?.toLowerCase()
}

/** A grant owns the calls admitted with its token, including requests still reading their bodies. */
export class PrivateGrant {
  /** The hostname and grant identifier safe to display in Settings. */
  readonly access: GameMcpPrivateAccess
  /** Agents authenticated with this grant only. Revocation discards the directory. */
  readonly clients = new ClientDirectory()
  /** Revocation and shutdown abort active requests through this signal. */
  readonly lifetime = new AbortController()
  /** Fingerprint of the grant's token. */
  readonly fingerprint: string

  /**
   * @param record - the validated access record.
   * @param agentsFile - absolute path of the file that keeps the grant's agents.
   */
  constructor(private readonly record: z.infer<typeof Stored>, readonly agentsFile: string) {
    this.access = { id: brandString<GameMcpAccessId>(record.id), hostname: record.hostname.toLowerCase() }
    this.fingerprint = record.digest
  }

  /**
   * Authenticate a request for the exact private hostname.
   * @param header - the Authorization header.
   * @returns the verified bearer token, or undefined for a missing, incorrect or revoked credential.
   */
  authenticate(header: string | null): string | undefined {
    const token = bearerValue(header)
    if (this.lifetime.signal.aborted || token === undefined || !/^wasd_private_[A-Za-z0-9_-]{43}$/u.test(token)) return undefined
    return timingSafeEqual(Buffer.from(this.record.digest), Buffer.from(tokenFingerprint(token))) ? token : undefined
  }
}

/** Only the owner of the bound port may change the private connection. */
export class PrivateAccess {
  private grant: PrivateGrant | undefined
  private pending: Promise<void> | undefined
  private closed = false

  private constructor(private readonly file: string, private readonly agentsFile: string, private readonly local: string) {}

  /**
   * Restore a grant only when the local token still matches, so a change after a port conflict revokes both.
   * @param root - the server's data directory.
   * @param port - the bound loopback port.
   * @param token - the local token.
   * @returns the access manager, disabled for an absent or invalid record.
   * @throws for an unreadable record, which leaves private access unavailable.
   */
  static async open(root: string, port: number, token: string): Promise<PrivateAccess> {
    const access = new PrivateAccess(join(root, `private-${port}.json`), join(root, `private-${port}-agents.json`), tokenFingerprint(token))
    let text: string
    try {
      text = await readFile(access.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return access
      throw error
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (_malformed) {
      // A partial or damaged file enables no hostname.
      return access
    }
    const record = Stored.safeParse(parsed)
    if (record.success && record.data.local === access.local) access.grant = new PrivateGrant(record.data, access.agentsFile)
    return access
  }

  /** The grant for new calls, absent while disabled or closing. */
  get current(): PrivateGrant | undefined {
    return this.closed ? undefined : this.grant
  }

  /**
   * Issue one credential only when none is active. Concurrent attempts cannot overwrite each other.
   * @param hostname - the exact DNS name the proxy forwards in Host.
   * @returns the token once, or the reason access was not enabled.
   */
  async enable(hostname: string): Promise<GameMcpPrivateSetup> {
    if (!validName(hostname)) return { ok: false, error: 'invalid' }
    if (this.closed || this.pending !== undefined || this.grant !== undefined) return { ok: false, error: 'unavailable' }
    // A misconfigured proxy that rewrites Host to localhost must never trigger the local “paste your prompt again” hint.
    const token = `wasd_private_${randomBytes(32).toString('base64url')}`
    const record = {
      version: 1 as const, local: this.local, id: randomUUID(), hostname: hostname.toLowerCase(), digest: tokenFingerprint(token),
    }
    this.pending = writeFileAtomic(this.file, `${JSON.stringify(record)}\n`, { mode: 0o600, dirMode: 0o700 })
    try {
      await this.pending
      this.grant = new PrivateGrant(record, this.agentsFile)
      return { ok: true, access: this.grant.access, token }
    } catch (_writeFailed) {
      // Settings reports the failure without disclosing the credential or the local path.
      return { ok: false, error: 'unavailable' }
    } finally {
      this.pending = undefined
    }
  }

  /**
   * Remove the specified credential and cancel its active calls.
   * @param id - the grant shown to the owner at the time of the press.
   * @returns false if the grant changed, another edit is pending, or removal failed.
   */
  async revoke(id: GameMcpAccessId): Promise<boolean> {
    if (this.closed || this.pending !== undefined || this.grant?.access.id !== id) return false
    this.pending = rm(this.file, { force: true })
    try {
      await this.pending
      this.grant.lifetime.abort()
      this.grant = undefined
      return true
    } catch (_removeFailed) {
      // The record remains active. Settings must keep offering Revoke.
      return false
    } finally {
      this.pending = undefined
    }
  }

  /** Stop accepting edits and wait for the active write before giving up the port. */
  async close(): Promise<void> {
    this.closed = true
    this.grant?.lifetime.abort()
    await this.pending?.catch(() => { /* The edit reports its own failure. */ })
  }
}
