/**
 * The agents that called the server with one of its tokens, kept in a file beside the token with the token's fingerprint,
 * so that after a restart the window names the agents set up with the token before they call again, and the calls of an
 * agent that stayed connected still reach the Sessions of its name. A record of another token, as after the token changed,
 * names none.
 * @module @deepseek-ai/dsh-game-mcp/src/known-agents
 */
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { MAX_USER_AGENT_CHARS, type NamedUserAgent } from './clients.ts'
import type { GameMcpClient } from './provider.ts'
import type { GameMcpClientView } from './types.ts'

/** Name of the file in the server's data folder. */
export const AGENTS_FILE = 'agents.json'

/** Version of the file's format. */
const FILE_VERSION = 1

/** Format of an agent's id, as the server derives it from the agent's name. */
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

/** Longest id and display name of an agent, as the server derives them. */
const MAX_NAME_CHARS = 64

/** The agents that called with a token. */
export interface KnownAgents {
  /** The agents that the window names, most recent first. */
  readonly agents: readonly GameMcpClientView[]
  /** The agent that each User-Agent named in `initialize`, most recent first. */
  readonly names: readonly NamedUserAgent[]
}

/** The file's contents. */
interface AgentsRecord extends KnownAgents {
  /** {@link FILE_VERSION}. */
  readonly version: number
  /** Fingerprint of the token the agents called with. */
  readonly token: string
}

const NONE: KnownAgents = { agents: [], names: [] }

/** The agent whose id and display name an entry of the file holds, or undefined for an entry without them. */
function clientOf({ id, title }: Record<string, unknown>): GameMcpClient | undefined {
  if (typeof id !== 'string' || id.length > MAX_NAME_CHARS || !ID_PATTERN.test(id)) return undefined
  if (typeof title !== 'string' || title.length > MAX_NAME_CHARS || title.trim() === '') return undefined
  return { id, title }
}

/** The entries of a list in the file that `read` can read; none when the file has no such list. */
function entriesOf<T>(list: unknown, read: (entry: Record<string, unknown>) => T | undefined): T[] {
  if (!Array.isArray(list)) return []
  return list.flatMap((entry: unknown) => {
    const value = typeof entry === 'object' && entry !== null ? read(entry as Record<string, unknown>) : undefined
    return value === undefined ? [] : [value]
  })
}

function agentOf(entry: Record<string, unknown>): GameMcpClientView | undefined {
  const client = clientOf(entry)
  const { lastSeen } = entry
  if (client === undefined || typeof lastSeen !== 'number' || !Number.isFinite(lastSeen) || lastSeen < 0) return undefined
  return { ...client, lastSeen }
}

function nameOf(entry: Record<string, unknown>): NamedUserAgent | undefined {
  const client = clientOf(entry)
  const { userAgent } = entry
  if (client === undefined || typeof userAgent !== 'string' || userAgent === '' || userAgent.length > MAX_USER_AGENT_CHARS) return undefined
  return { userAgent, ...client }
}

/**
 * Read the agents that called with a token.
 * @param file - absolute path of the agents file.
 * @param fingerprint - the fingerprint of the token.
 * @returns the agents: none when the file is missing, malformed, of another format version, or of another token, and
 *   without its entries that name no agent. A release that kept no {@link KnownAgents.names} left none.
 * @throws when the file cannot be read for a reason other than its absence.
 */
export async function readKnownAgents(file: string, fingerprint: string): Promise<KnownAgents> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return NONE
    throw error
  }
  let record: unknown
  try {
    record = JSON.parse(text)
  } catch (_malformed) {
    // A file that is not JSON names no agent; the next save replaces it.
    return NONE
  }
  if (typeof record !== 'object' || record === null) return NONE
  const { version, token, agents, names } = record as Record<string, unknown>
  if (version !== FILE_VERSION || token !== fingerprint) return NONE
  return { agents: entriesOf(agents, agentOf), names: entriesOf(names, nameOf) }
}

/**
 * Save the agents that called with a token, replacing the file whole.
 * @param file - absolute path of the agents file.
 * @param fingerprint - the fingerprint of the token they called with.
 * @param known - the agents.
 * @throws when the file cannot be written.
 */
export async function writeKnownAgents(file: string, fingerprint: string, known: KnownAgents): Promise<void> {
  const record: AgentsRecord = { version: FILE_VERSION, token: fingerprint, ...known }
  await writeFileAtomic(file, `${JSON.stringify(record)}\n`, { mode: 0o600, dirMode: 0o700 })
}
