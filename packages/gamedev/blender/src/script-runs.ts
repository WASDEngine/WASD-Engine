/**
 * Packaged scripts that the Blender plugin runs for other game tools, such as the one that builds a person: through the
 * same queue and runtime as run_script, each in a fresh process, so the caller's current Blender scene is untouched.
 * @module
 */
import { constants } from 'node:fs'
import { copyFile, link } from 'node:fs/promises'
import type { Context, Events } from '@deepseek-ai/cordis'
import type { AppToolsReady } from '@deepseek-ai/dsh-app-mcp'
import type {} from '@deepseek-ai/dsh-game-mcp'
import { BLENDER_SERVER_NAME } from './instructions.ts'

/** Lets builds begin in the order in which they came, as long as those that run fit into the memory; one always does. */
class BuildQueue {
  private held = 0
  private readonly waiting: { readonly bytes: number; readonly begin: () => void }[] = []

  /** @param limit - the memory in bytes for all builds that run. */
  constructor(private readonly limit: number) {}

  /**
   * Build once the memory is free.
   * @param bytes - the memory that the build takes.
   * @param signal - ends the wait.
   * @param build - the build.
   * @returns what the build returns.
   */
  async run<T>(bytes: number, signal: AbortSignal, build: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    const turn = Promise.withResolvers<void>()
    const waiter = { bytes, begin: turn.resolve }
    const leave = (): void => {
      const place = this.waiting.indexOf(waiter)
      if (place === -1) return
      this.waiting.splice(place, 1)
      turn.reject(signal.reason)
      this.next()
    }
    signal.addEventListener('abort', leave, { once: true })
    this.waiting.push(waiter)
    this.next()
    try {
      await turn.promise
    } finally {
      signal.removeEventListener('abort', leave)
    }
    try {
      return await build()
    } finally {
      this.held -= bytes
      this.next()
    }
  }

  private next(): void {
    for (let first = this.waiting[0]; first !== undefined; first = this.waiting[0]) {
      if (this.held > 0 && this.held + first.bytes > this.limit) return
      this.waiting.shift()
      this.held += first.bytes
      first.begin()
    }
  }
}

/**
 * Runs a Python file once, as the run_script tool does, and fails as it does.
 * @param script - absolute path of the file.
 * @param args - its arguments.
 */
export type RunScript = (script: string, args: readonly string[]) => Promise<void>

/** The script runs of this plugin for other game tools, which share the memory and end with the plugin. */
export class ScriptRuns {
  private readonly stop = new AbortController()
  private readonly calls = new Set<Promise<unknown>>()
  private readonly builds: BuildQueue

  /**
   * @param ctx - Blender plugin context with the MCP server manager.
   * @param prepared - same runtime setup as the Blender tools.
   * @param memoryBytes - the memory for all builds that run at once; one that takes more runs alone.
   * @param limitMs - the time that one script may take, in milliseconds.
   */
  constructor(
    private readonly ctx: Context, private readonly prepared: AppToolsReady, memoryBytes: number, private readonly limitMs: number,
  ) {
    this.builds = new BuildQueue(memoryBytes)
    ctx.effect(() => async () => {
      this.stop.abort()
      await Promise.allSettled(this.calls)
    }, 'blender: builds for other tools')
  }

  /**
   * Answer a call of another tool, which the plugin waits for when it stops.
   * @param signal - the call's cancellation.
   * @param answer - the work, whose signal also aborts when the plugin stops.
   * @returns what the work returns.
   */
  async call<T>(signal: AbortSignal, answer: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const call = answer(AbortSignal.any([this.stop.signal, signal]))
    this.calls.add(call)
    try {
      return await call
    } finally {
      this.calls.delete(call)
    }
  }

  /**
   * Wait for the setup and for the server's connection.
   * @param signal - ends the wait.
   * @returns whether scripts can run; false when the server is off or failed.
   */
  async ready(signal: AbortSignal): Promise<boolean> {
    return await this.tool(signal) !== undefined
  }

  /**
   * Get ready to run scripts for a tool call, which waits as {@link ready} does.
   * @param exec - the call.
   * @param signal - ends the wait and the scripts.
   * @returns what runs them; undefined when the server is off or failed.
   */
  async runner(exec: Parameters<Events['game-mcp/make-human']>[3], signal: AbortSignal): Promise<RunScript | undefined> {
    const tool = await this.tool(signal)
    if (tool === undefined) return undefined
    return async (script, args) => {
      signal.throwIfAborted()
      await tool.execute({ script, args: [...args], timeout_seconds: Math.floor(this.limitMs / 1000) }, { ...exec, signal })
      signal.throwIfAborted()
    }
  }

  /**
   * Build once the memory that builds which came earlier hold is free.
   * @param bytes - the memory that the build takes.
   * @param signal - ends the wait.
   * @param build - the build.
   * @returns what the build returns.
   */
  async build<T>(bytes: number, signal: AbortSignal, build: () => Promise<T>): Promise<T> {
    return await this.builds.run(bytes, signal, build)
  }

  private async tool(signal: AbortSignal) {
    signal.throwIfAborted()
    await this.prepared(signal)
    for await (const servers of this.ctx.mcpManager.watch(signal)) {
      const server = servers.find(item => item.name === BLENDER_SERVER_NAME)
      if (server?.status.state === 'connecting') continue
      if (server?.status.state !== 'connected') return undefined
      break
    }
    signal.throwIfAborted()
    return this.ctx.get('tools')?.get(`mcp__${BLENDER_SERVER_NAME}__run_script`)
  }
}

/**
 * Publish a complete file without replacing one created during the build, even on volumes without hard links.
 * @param source - the finished file.
 * @param target - its place in the project, on the same volume.
 * @throws the file system's `EEXIST` when something is there.
 */
export async function publish(source: string, target: string): Promise<void> {
  try {
    await link(source, target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ''
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'].includes(code)) throw error
    await copyFile(source, target, constants.COPYFILE_EXCL)
  }
}
