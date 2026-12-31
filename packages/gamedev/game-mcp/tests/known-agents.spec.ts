/** The agents that called with a token are kept with its fingerprint, and name nobody once the token changed. */
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readKnownAgents, writeKnownAgents } from '../src/known-agents.ts'
import { tokenFingerprint } from '../src/token.ts'

const TOKEN = 'a'.repeat(43)
const OWN = tokenFingerprint(TOKEN)
const CLAUDE = { id: 'claude-code', title: 'Claude Code', lastSeen: 2 }
const CODEX = { id: 'codex', title: 'Codex', lastSeen: 1 }
const NAMED = { userAgent: 'node', id: 'my-agent', title: 'My Agent' }
const NONE = { agents: [], names: [] }

const folders: string[] = []

afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

async function file(): Promise<string> {
  const created = await mkdtemp(join(tmpdir(), 'dsh-game-mcp-agents-'))
  folders.push(created)
  return join(created, 'data', 'agents.json')
}

describe('known agents', () => {
  it('keeps the agents of a token in a file only the user can read, without the token', async () => {
    const path = await file()
    expect(await readKnownAgents(path, OWN)).toEqual(NONE)
    const known = { agents: [CLAUDE, CODEX], names: [NAMED] }
    await writeKnownAgents(path, OWN, known)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect(await readFile(path, 'utf8')).not.toContain(TOKEN)
    expect(await readKnownAgents(path, OWN)).toEqual(known)
  })

  it('names no agent for another token', async () => {
    const path = await file()
    await writeKnownAgents(path, OWN, { agents: [CLAUDE], names: [NAMED] })
    expect(await readKnownAgents(path, tokenFingerprint('b'.repeat(43)))).toEqual(NONE)
  })

  it('names no agent from a file that is not JSON or of another format, and drops entries that name no agent', async () => {
    const path = await file()
    await writeKnownAgents(path, OWN, NONE)
    const record = JSON.parse(await readFile(path, 'utf8')) as { version: number; token: string }
    await writeFile(path, '{not json')
    expect(await readKnownAgents(path, OWN)).toEqual(NONE)
    await writeFile(path, 'null')
    expect(await readKnownAgents(path, OWN)).toEqual(NONE)
    await writeFile(path, JSON.stringify({ ...record, version: 2, agents: [CLAUDE], names: [NAMED] }))
    expect(await readKnownAgents(path, OWN)).toEqual(NONE)
    await writeFile(path, JSON.stringify({ ...record, agents: 'claude-code', names: { node: 'claude-code' } }))
    expect(await readKnownAgents(path, OWN)).toEqual(NONE)
    await writeFile(path, JSON.stringify({
      ...record,
      agents: [
        CLAUDE, null, 'codex', { ...CODEX, id: 'Not An Id' }, { ...CODEX, id: 'x'.repeat(65) }, { ...CODEX, title: ' ' },
        { ...CODEX, title: 't'.repeat(65) }, { ...CODEX, lastSeen: -1 }, { ...CODEX, lastSeen: '1' }, CODEX,
      ],
      names: [{ ...NAMED, id: 'Not An Id' }, { ...NAMED, userAgent: '' }, { ...NAMED, userAgent: 'x'.repeat(513) }, { ...NAMED, userAgent: 7 }, NAMED],
    }))
    expect(await readKnownAgents(path, OWN)).toEqual({ agents: [CLAUDE, CODEX], names: [NAMED] })
  })

  it('reads the agents that an earlier release kept, without names', async () => {
    const path = await file()
    await writeKnownAgents(path, OWN, NONE)
    await writeFile(path, JSON.stringify({ version: 1, token: OWN, agents: [CLAUDE] }))
    expect(await readKnownAgents(path, OWN)).toEqual({ agents: [CLAUDE], names: [] })
  })

  it('fails when the file cannot be read for a reason other than its absence', async () => {
    const path = await file()
    await writeKnownAgents(path, OWN, NONE)
    await expect(readKnownAgents(join(path, '..'), OWN)).rejects.toThrow()
  })
})
