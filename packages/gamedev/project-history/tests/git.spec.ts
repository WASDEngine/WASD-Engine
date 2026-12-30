/**
 * The end of a store's Git commands: one that its signal ends goes together with the programs it started, which would
 * keep its output open, also those that ignore SIGTERM, and fails in time while one that no signal reaches keeps it open;
 * once the app closes no command starts, while one without a signal runs to its end.
 */
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findSystemGit } from '@deepseek-ai/dsh-git-runtime'
import { StoreGit } from '../src/git.ts'

const git = await findSystemGit()

let root: string
let stopped: AbortController

/** A Git whose commands end as the test's app closes. */
function storeGit(timeoutMs = 60_000): StoreGit {
  if (git === undefined) throw new Error('git is required')
  return new StoreGit(git.path, root, root, { timeoutMs, outputMaxBytes: 1024 * 1024, bigFileBytes: 1024 * 1024 }, stopped.signal)
}

/** A shell command that takes some seconds: Node waits, since the Git that WASD Engine ships for Windows has no `sleep`. */
function wait(seconds: number): string {
  return `"${process.execPath.replaceAll('\\', '/')}" -e "setTimeout(() => {}, ${String(seconds * 1000)})"`
}

/** The arguments of a Git command that starts a shell, which says that it runs and then takes some seconds. */
function slow(seconds: number): string[] {
  return ['-c', `alias.slow=!echo running > running.txt; ${wait(seconds)}; echo done`, 'slow']
}

/**
 * The arguments of a Git command whose shell starts another that says that it runs, outlives the first signal to end,
 * and runs until a later one. The `:` keeps the first shell from replacing itself with the second, which would then get
 * a second signal at once from Git, which passes the signal on to its child.
 */
function stubborn(): string[] {
  return ['-c', `alias.slow=!sh -c 'trap "trap - TERM" TERM; echo running > running.txt; while :; do ${wait(1)} & wait; done'; :`, 'slow']
}

/**
 * The arguments of a Git command whose shell starts another that writes its process ID and ignores every SIGTERM, as do
 * the programs it starts.
 */
function deaf(): string[] {
  return ['-c', 'alias.slow=!sh -c \'trap "" TERM; echo $$ > running.txt; while :; do sleep 1 & wait; done\'; :', 'slow']
}

/**
 * The arguments of a Git command that starts a program in a session of its own, which no signal to the command's process
 * group reaches, and which keeps the command's output open for a minute; its process ID goes to `held.txt`.
 */
function escaped(): string[] {
  const script = 'const c = require("node:child_process").spawn("sleep", ["60"], { detached: true, stdio: "inherit" });'
    + ' require("node:fs").writeFileSync("held.txt", String(c.pid)); require("node:fs").writeFileSync("running.txt", "")'
  return ['-c', `alias.slow=!"${process.execPath}" -e '${script}'; sleep 60`, 'slow']
}

/** Whether a process runs. */
function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch (_gone) {
    // ESRCH: no process has the ID.
    return false
  }
}

/** Wait until the command of {@link slow}, {@link stubborn}, {@link deaf}, or {@link escaped} runs. */
async function running(): Promise<void> {
  while (await stat(join(root, 'running.txt')).then(() => false, () => true)) await new Promise(settle => setTimeout(settle, 20))
}

/** Run a Git command, abort its signal once it runs, and expect it to fail as cancelled. */
async function cancelled(args: string[]): Promise<void> {
  const ended = new AbortController()
  const command = storeGit().run({ args, signal: ended.signal })
  const failed = expect(command).rejects.toThrow('was cancelled')
  await running()
  ended.abort()
  await failed
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-project-git-')))
  stopped = new AbortController()
  await storeGit().run({ args: ['init', '--quiet', root], outsideStore: true })
})

afterEach(async () => {
  const held = await readFile(join(root, 'held.txt'), 'utf8').then(Number, () => undefined)
  if (held !== undefined && alive(held)) process.kill(held, 'SIGKILL')
  // On Windows a program that was ended may keep its working folder open for a moment.
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe.skipIf(git === undefined)('StoreGit', () => {
  // Each test is shorter than its Git command, whose output the programs that it started would keep open.
  it('ends a command together with the programs it started when its signal aborts', async () => {
    await cancelled(slow(120))
  }, 30_000)

  // Windows has no signal that a program could outlive. taskkill would also miss the second shell: the shell that comes with
  // Git for Windows starts another in a process whose parent has ended. No command of a store starts a shell.
  it.skipIf(process.platform === 'win32')('ends a command together with the programs it started when its signal aborts, also one that outlives the first signal to end', async () => {
    await cancelled(stubborn())
  }, 30_000)

  it.skipIf(process.platform === 'win32')('ends a command together with the programs it started also when they ignore SIGTERM', async () => {
    const ended = new AbortController()
    const command = storeGit().run({ args: deaf(), signal: ended.signal })
    const failed = expect(command).rejects.toThrow('was cancelled')
    await running()
    const shell = Number(await readFile(join(root, 'running.txt'), 'utf8'))
    ended.abort()
    await failed
    expect(alive(shell)).toBe(false)
  }, 30_000)

  it.skipIf(process.platform === 'win32')('fails a command in time while a program that no signal reaches keeps its output open', async () => {
    const ended = new AbortController()
    const command = storeGit().run({ args: escaped(), signal: ended.signal })
    const failed = expect(command).rejects.toThrow('was cancelled')
    await running()
    const start = performance.now()
    ended.abort()
    await failed
    expect(performance.now() - start).toBeLessThan(20_000)
    expect(alive(Number(await readFile(join(root, 'held.txt'), 'utf8')))).toBe(true)
  }, 30_000)

  it('ends a command together with the programs it started when it runs longer than its time', async () => {
    await expect(storeGit(1_000).run({ args: slow(120) })).rejects.toThrow('ran longer than 1000 ms')
  }, 30_000)

  it('starts no command once the app closes, and lets one that takes no signal run to its end', async () => {
    const command = storeGit().run({ args: slow(1) })
    await running()
    stopped.abort()
    await expect(storeGit().text(['--version'])).rejects.toThrow('was cancelled')
    expect((await command).stdout.toString('utf8').trim()).toBe('done')
  }, 30_000)
})
