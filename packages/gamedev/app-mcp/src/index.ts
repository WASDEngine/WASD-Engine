/**
 * Shared runtime of headless application MCP servers, such as Blender's, and
 * of other plugins that hand package files to external applications. A Host
 * plugin spreads the shared `AppMcpConfig` fields into its Config and
 * registers a stdio MCP server with the MCP manager (`registerAppMcpPlugin`,
 * or `registerAppMcpServer` for a custom entry). The server entry calls
 * `runAppMcpServer`, which decodes the options (`decodeServerOptions`) and
 * serves the tools (`serveAppMcp`); the tools run methods of one long-lived
 * application worker through a `WorkerSupervisor`, which starts the worker as
 * a `JsonLineWorker` on the first call. A `WorkerPool` keeps one such worker
 * per calling Session, which the Host's MCP client names in each call, as many as `processLimit` allows the
 * computer's memory and processors, and starts none while the computer has too little memory available
 * (`memoryShortage`), for which a `MemoryCheck` waits a while. The setup host and tool helpers carry
 * what the application servers share; `readShippedRuntime` reads a runtime inside a plugin package, and
 * `installRuntimeArchive` installs one that a plugin downloaded under its data folder, where `readInstalledRuntime`
 * finds it. `materializePayload` copies a shipped
 * file, possibly inside `app.asar`, to a real path. This is a library: it
 * exports no plugin.
 *
 * @module @deepseek-ai/dsh-app-mcp
 */

import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'

/**
 * Config fields that every app MCP plugin shares. A plugin's `Config`
 * extends this interface and spreads `AppMcpConfig.dict` into its own object
 * schema, beside its `dataRoot` and `startupTimeoutMs`.
 */
export interface AppMcpConfig {
  /**
   * Budget of one tool call, including a worker start and its first-use setup; a worker request,
   * including an `execute_python` timeout, may use it less 30 s, and ends at least 5 s before this
   * has passed since the call reached the worker pool, however long the wait for a worker and its
   * start took.
   */
  toolCallTimeoutMs: number
  /**
   * Default budget of one worker request, at least 30 s less than `toolCallTimeoutMs`; on expiry
   * the worker stops, its state is lost, and the next call starts a fresh worker.
   */
  requestTimeoutMs: number
  /** Grace period between asking a worker to stop and terminating it. */
  graceMs: number
  /** Most bytes of recent worker output, and of setup command output, kept for error messages. */
  maxLogBytes: number
  /**
   * Most application workers that run at once on any computer. Each calling Session gets its own worker; when as many
   * run as the computer allows, a new Session's calls wait until one of them stops.
   */
  maxWorkers: number
  /**
   * Bytes of the computer's physical memory for each worker: at most the computer's memory divided by this, rounded to
   * the nearest whole number, run at once; 0 leaves memory out of the limit.
   */
  workerMemoryBytes: number
  /**
   * Logical processors for each worker: at most the computer's logical processors divided by this, rounded down, run
   * at once; 0 leaves processors out of the limit.
   */
  workerCores: number
  /**
   * Bytes of memory that the computer must have available to start a worker. A start that finds less first stops the
   * least recently used idle workers of other Sessions, then waits for `memoryWaitMs`; 0 turns the check off.
   */
  minAvailableMemoryBytes: number
  /** Milliseconds that a start waits for `minAvailableMemoryBytes` to be available before it fails; 0 makes it fail at once. */
  memoryWaitMs: number
  /** Milliseconds between two checks of the memory available while a start waits for it. */
  memoryRecheckMs: number
  /**
   * Milliseconds without a call after which a Session's worker stops. An application that can save its workers' state
   * saves it first, and the Session's next call finds it in a fresh worker. Otherwise it is lost: the Session's next
   * calls of tools that need none of that state run in a fresh worker, and the others fail without running until it is told.
   */
  workerIdleTimeoutMs: number
  /**
   * Milliseconds without a call after which a call of another Session that waits for a worker may take a Session's
   * worker, which stops as after `workerIdleTimeoutMs`.
   */
  workerReclaimIdleMs: number
  /**
   * Most bytes under `dataRoot` of the states that stopped workers saved, which wait for their Sessions' next calls;
   * beyond them the oldest are deleted, and so lost. 0 keeps none.
   */
  keptStateMaxBytes: number
  /**
   * Milliseconds that a worker may take to save its state before it stops, and a new worker to load it, before the
   * state counts as lost; a call of another Session that waits for the worker's place waits for the save.
   */
  keptStateTimeoutMs: number
}

/** Validates the shared fields when the plugin loads. */
export const AppMcpConfig: z<Partial<AppMcpConfig>, AppMcpConfig> = z.object({
  toolCallTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(900_000),
  requestTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(600_000),
  graceMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(3000),
  maxLogBytes: z.natural().min(1).default(64 * 1024),
  maxWorkers: z.natural().min(1).max(16).default(4),
  workerMemoryBytes: z.natural().default(8 * 1024 ** 3),
  workerCores: z.natural().default(4),
  minAvailableMemoryBytes: z.natural().default(512 * 1024 ** 2),
  memoryWaitMs: z.natural().max(MAX_TIMER_DELAY_MS).default(60_000),
  memoryRecheckMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(1000),
  workerIdleTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(1_800_000),
  workerReclaimIdleMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(120_000),
  keptStateMaxBytes: z.natural().default(4 * 1024 ** 3),
  keptStateTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(60_000),
})

export { lowMemoryMessage, memoryShortage, nodeMachine, processLimit } from './machine.ts'
export type { MachineResources, MemoryShortage, ProcessLimitOptions } from './machine.ts'
export { MemoryCheck } from './memory-check.ts'
export type { LastingShortage, MemoryCheckOptions } from './memory-check.ts'
export { materializePayload } from './materialize.ts'
export { listFolderFiles } from './folder-files.ts'
export type { FolderFiles } from './folder-files.ts'
export { JsonLineWorker, WorkerError, abortError, signalProcessGroup } from './json-line-worker.ts'
export type {
  JsonLineWorkerSpec, WorkerErrorCode, WorkerErrorDetails, WorkerExit, WorkerReady, WorkerRequestOptions,
} from './json-line-worker.ts'
export type { KeptState, KeptStateOwner, SavedState, StateKeeping, WorkerRequest } from './kept-state.ts'
export { LostState, WorkerSupervisor, untilTurn } from './supervisor.ts'
export { SHARED_SCOPE, WorkerPool } from './pool.ts'
export type { AppWorkerScope, KeepStateOptions, WorkerPoolFiles, WorkerPoolOptions } from './pool.ts'
export { FAILURE_CODE_META_KEY, SCRIPT_ERROR } from './failure-code.ts'
export { SESSION_SCOPE_CAPABILITY, SESSION_SCOPE_META_KEY, sessionOf } from './session-scope.ts'
export type { AfterLostState, WorkerCallOptions, WorkerSupervisorOptions } from './supervisor.ts'
export { AGENT_IMAGE_MAX_BYTES, AGENT_IMAGE_MAX_EDGE, serveAppMcp } from './mcp-server.ts'
export type { AppMcpProcess, AppMcpServerOptions, AppTool, AppToolImage, AppToolResult } from './mcp-server.ts'
export { runAppMcpServer } from './app-server.ts'
export type { AppMcpServerDefinition, AppWorkerDependencies, AppWorkers } from './app-server.ts'
export { registerAppMcpServer } from './register.ts'
export type { AppMcpServerRegistration } from './register.ts'
export type { AppGameMcpIdentity, AppPathArguments } from './game-mcp.ts'
export type { AppToolCall, AppToolMaker, AppToolMakers } from './makers.ts'
export type { AppToolsReady } from './ready.ts'
export { registerAppMcpPlugin } from './plugin.ts'
export type { AppMcpPlugin, AppMcpPluginConfig } from './plugin.ts'
export { AppServerOptionFields, TOOL_CALL_RESERVE_MS, decodeServerOptions, encodeServerOptions, parseAppServerOptions } from './options.ts'
export type { AppServerOptions } from './options.ts'
export { firstExecutable, newestFirst, nodeSetupHost, runCommand } from './setup-host.ts'
export type { CommandArgv, CommandOptions, CommandResult, SetupHost } from './setup-host.ts'
export {
  ShippedRuntimeFields, ShippedRuntimePath, findOnPath, findTar, installedRuntimeDirectory, installRuntimeArchive, moveIntoPlace,
  nodeRuntimeUnpackHost, nodeShippedRuntimeHost, readInstalledRuntime, readShippedRuntime, removeLeftover, renameHeldFolder,
  shippedRuntimeRoot, unpackedFolder,
} from './shipped-runtime.ts'
export type {
  RuntimeInstallFailures, RuntimeKind, RuntimeUnpackHost, ShippedRuntime, ShippedRuntimeHost,
} from './shipped-runtime.ts'
export {
  WorkerReplyError, defineAppTool, executePythonTool, formatBytes, replyParser, timeoutSecondsArgument, withSetupNotes,
} from './tools.ts'
export type { AppToolDependencies, ExecutePythonText } from './tools.ts'
export type { JsonObject, JsonValue } from './types.ts'
