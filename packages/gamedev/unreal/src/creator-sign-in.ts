/**
 * User-initiated Epic account portal. The SDK owns credentials. WASD Engine reads only the result of this attempt.
 * @module @deepseek-ai/dsh-unreal/src/creator-sign-in
 */
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runCommand, type CommandHost } from './command.ts'
import { creatorStatus } from './creator.ts'
import { isNodeErrno, removeUnneeded } from './files.ts'
import type { ReadyUnreal } from './installation.ts'
import { signInArgv, unrealEnv } from './launch.ts'

/**
 * Run the Settings helper in a fresh folder without any user's project code. Never use the pooled editors for login.
 * @param commands - subprocess service and limits.
 * @param ready - current installation.
 * @param root - Unreal plugin data directory.
 * @param timeoutMs - editor startup and sign-in deadline.
 * @param signal - ends this attempt and its subprocess.
 * @returns true only after Epic confirmed sign-in and the helper exited normally.
 */
export async function connectMetaHuman(
  commands: CommandHost, ready: ReadyUnreal, root: string, timeoutMs: number, signal: AbortSignal,
): Promise<boolean> {
  signal.throwIfAborted()
  if (await creatorStatus(ready.engine) !== 'included') return false
  await mkdir(root, { recursive: true })
  const cwd = await mkdtemp(join(root, 'epic-'))
  try {
    const file = join(cwd, 'WasdSignIn.uproject')
    await mkdir(join(cwd, 'Saved'))
    await writeFile(file, JSON.stringify({ FileVersion: 3, Plugins: [{ Name: 'MetaHumanSDK', Enabled: true, Optional: true }] }))
    const result = await runCommand(commands, {
      argv: signInArgv(ready, file), cwd, env: unrealEnv(ready.engine, 'run'), signal, timeoutMs,
    })
    if (result.exitCode !== 0 || result.timedOut) return false
    try {
      return await readFile(join(cwd, 'Saved', 'WasdMetaHuman.result'), 'utf8') === 'connected'
    } catch (error) {
      if (isNodeErrno(error, 'ENOENT')) return false
      throw error
    }
  } finally {
    await removeUnneeded(cwd)
  }
}
