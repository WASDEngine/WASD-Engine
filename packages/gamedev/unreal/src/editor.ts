/**
 * The windowless Unreal editors that run the editor tools: one per project, started on first use and kept for the next
 * call, since a start takes a while. An editor keeps what it read in memory and saves over what is on disk, so a call
 * that finds the project changed behind its back starts it again. So does one that finds another engine in the place of the
 * editor's own, unless the editor holds unsaved changes. An editor that nobody used for a while ends.
 * @module @deepseek-ai/dsh-unreal/src/editor
 */
import { randomBytes } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { SubprocessHandle, SubprocessOutputReader } from '@deepseek-ai/dsh-subprocess'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { untilAborted, type CommandHost } from './command.ts'
import { EditorConnection, type EditorHello, type EditorLogEntry, type EditorMessage } from './connection.ts'
import type { UnrealEngine } from './engine.ts'
import { EditorRefusal, UNREAL_ERROR, UnrealError, UnsavedChangesError } from './errors.ts'
import type { ReadyUnreal } from './installation.ts'
import { failureLines } from './log.ts'
import { changedFiles, editorFiles, isBelow, readProject, type FilesOnDisk, type UnrealProject } from './project.ts'

/** The limits of the editors. */
export interface EditorLimits {
  /** Deadline from the start of an editor until it takes calls, in milliseconds. */
  readonly startTimeoutMs: number
  /** Deadline of one call, in milliseconds. */
  readonly callTimeoutMs: number
  /** How long an unused editor stays, in milliseconds. */
  readonly idleMs: number
  /** Most editors at once. */
  readonly maxEditors: number
}

/** How an editor starts: the engine that runs it, whose compiled plugin no other build of an engine has, and the command. */
export interface EditorCommand extends ReadyUnreal {
  /**
   * The command.
   * @param port - loopback port that WASD Engine's plugin connects to.
   * @param token - token that the plugin presents.
   * @returns the argv.
   */
  readonly argv: (port: number, token: string) => readonly string[]
  /** Changes to the environment of the Host. */
  readonly env: Readonly<Record<string, string | undefined>>
}

/** What the editors need from the plugin. */
export interface EditorsOptions extends EditorLimits {
  /** Runs the processes. */
  readonly commands: CommandHost
  /**
   * Get a project ready for its editor: find the engine and compile the project's code.
   * @param project - the project.
   * @param signal - cancellation.
   * @returns how the editor starts.
   */
  readonly prepare: (project: UnrealProject, signal: AbortSignal) => Promise<EditorCommand>
  /**
   * The engine that would run an editor now, without a new look at the installation.
   * @returns the engine and its plugin, or undefined while none is ready.
   */
  readonly ready: () => ReadyUnreal | undefined
}

/** Most lines that the failure of an editor quotes from its log. */
const FAILURE_LINES = 12

/** Most errors and warnings of the editor that wait for the next report. */
const MAX_LOG_ENTRIES = 200

/** Whether a program that is told to end may still quit by itself: on Windows it ends at once. */
const SIGNAL_ASKS = process.platform !== 'win32'

/** Most characters that Unreal keeps of a project's name. */
const PROJECT_NAME_LENGTH = 63

/** Whether the editor holds changes that are not on disk. */
const UNSAVED = 'bool(unreal.EditorLoadingAndSavingUtils.get_dirty_map_packages() or unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages())'

const ToolResult = z.object({ value: z.string() })

const PythonResult = z.object({
  value: z.object({
    value: z.json(),
    output: z.array(z.string()),
    /** How many lines came after those of output, which holds the first 400; absent when none did. */
    droppedOutput: z.number().int().optional(),
    error: z.string().optional(),
  }),
})

/** What a Python script returned. */
export type PythonReply = z.infer<typeof PythonResult>['value']

const ToolList = z.object({
  toolsets: z.array(z.object({
    name: z.string(),
    description: z.string().default(''),
    tools: z.array(z.object({
      name: z.string(),
      description: z.string().default(''),
      inputSchema: z.record(z.string(), z.json()).default({}),
      outputSchema: z.record(z.string(), z.json()).optional(),
    })).default([]),
  })),
})

/** A group of the editor's tools, as the editor describes it. */
export type EditorToolset = z.infer<typeof ToolList>['toolsets'][number]

/** One of the editor's tools, as the editor describes it. */
export type EditorTool = EditorToolset['tools'][number]

type ResultMessage = Extract<EditorMessage, { readonly type: 'result' }>

/** The failure of an editor without a process. */
function couldNotStart(error: unknown): string {
  return `The Unreal editor could not start: ${(error as Error).message}`
}

/**
 * What to add to the failure of an editor that said nothing: its connection may be one that ended for lack of room, and
 * such an editor quits by itself.
 */
function lackOfRoom(connection: EditorConnection | undefined): string {
  if (connection?.turnedAway !== true) return ''
  return ' Other programs on this computer held every connection that may wait for the editor, so WASD Engine may have refused the editor\'s own. Try again.'
}

/** The one path that the system has for a file, whatever links and letter case lead to it; one that is gone has only its own. */
async function systemPath(file: string): Promise<string> {
  return await realpath(file).catch(() => resolve(file))
}

/** Whether an editor opened a project, whose file its hello names unless its plugin names the project alone. */
async function openedProject({ project, projectFile }: EditorHello, own: UnrealProject): Promise<boolean> {
  if (projectFile === undefined) return project === own.name.slice(0, PROJECT_NAME_LENGTH)
  return await systemPath(projectFile) === await systemPath(own.file)
}

/** A running windowless editor. */
export class UnrealEditor {
  private readonly started = Promise.withResolvers<undefined>()
  private readonly ended = Promise.withResolvers<undefined>()
  private readonly replies = new Map<number, PromiseWithResolvers<ResultMessage | Error>>()
  private log: EditorLogEntry[] = []
  private nextId = 1
  private connection: EditorConnection | undefined
  /** Settles once the project that the editor opened was looked at; another one than its own ended the editor by then. */
  private opened: Promise<void> | undefined
  /** The process from its start until it ended. */
  private process: SubprocessHandle | undefined
  private failure: UnrealError | undefined
  private tools: Promise<readonly EditorToolset[]> | undefined

  /**
   * @param project - the project it edits.
   * @param command - the engine that runs it, the command for a port and a token, and its environment.
   * @param commands - runs the process.
   * @param limits - the deadlines.
   * @param extraArgs - additional startup switches required by the first call, empty for an ordinary editor.
   */
  constructor(
    readonly project: UnrealProject, private readonly command: EditorCommand, private readonly commands: CommandHost,
    private readonly limits: EditorLimits, readonly extraArgs: readonly string[] = [],
  ) {
    // The caller of `start` hears of a failed start; later calls find it in `failure`.
    this.started.promise.catch(() => {})
  }

  /**
   * The engine that runs the editor, also once another one took that one's place.
   * @returns the engine.
   */
  get engine(): UnrealEngine {
    return this.command.engine
  }

  /**
   * Whether an engine is the one that runs the editor.
   * @param ready - the engine and WASD Engine's plugin, which is compiled for one build of an engine into a folder of its own.
   * @returns whether it is.
   */
  runsWith(ready: ReadyUnreal): boolean {
    return ready.plugin === this.command.plugin
  }

  /**
   * Whether the editor can still be used.
   * @returns true once it ended or is ending.
   */
  get over(): boolean {
    return this.failure !== undefined
  }

  /**
   * Whether the editor's process is there, which holds its memory also while it ends.
   * @returns true from the process's start until it ended.
   */
  get running(): boolean {
    return this.process !== undefined
  }

  /**
   * Start the process.
   * @returns once the editor takes calls.
   * @throws {UnrealError} `UNREAL_EDITOR` when it could not start, ended, opened another project, or did not get ready
   *   in time.
   */
  async start(): Promise<void> {
    try {
      await this.launch()
    } catch (error) {
      // No process ends to say so and to have the connection closed.
      this.end(couldNotStart(error))
      this.ended.resolve(undefined)
    }
    const deadline = setTimeout(() => {
      this.end(`The Unreal editor of ${this.project.name} did not get ready within ${Math.round(this.limits.startTimeoutMs / 1000)} seconds.${lackOfRoom(this.connection)}`)
    }, this.limits.startTimeoutMs)
    try {
      await this.started.promise
    } finally {
      clearTimeout(deadline)
    }
  }

  /** Listen for the plugin and run the process, unless the editor was stopped before there was one to end. */
  private async launch(): Promise<void> {
    const { command } = this
    const token = randomBytes(24).toString('hex')
    this.connection = await EditorConnection.listen(token, {
      opened: (hello) => { this.opened = this.checkProject(hello) },
      message: (message) => { this.receive(message) },
      closed: () => { this.end('The Unreal editor closed its connection.', true) },
    })
    if (this.failure !== undefined) throw this.failure
    const output = { maxBytes: this.commands.outputBytes }
    this.process = this.commands.subprocess.spawn({
      argv: [...command.argv(this.connection.port, token), ...this.extraArgs],
      cwd: this.project.dir,
      stdio: { stdin: 'ignore', stdout: output, stderr: output },
      graceMs: this.commands.graceMs,
      env: command.env,
    })
    this.process.done.then(
      (outcome) => {
        const code = outcome.exitCode === null ? '' : ` with exit code ${outcome.exitCode}`
        this.end(`The Unreal editor of ${this.project.name} ended${code}.${lackOfRoom(this.connection)}`, true)
      },
      (error: unknown) => { this.end(couldNotStart(error), true) },
    ).finally(() => {
      this.process = undefined
      this.ended.resolve(undefined)
    })
  }

  /**
   * List the editor's tools; the editor answers once, and later calls get the same list.
   * @param signal - cancellation of the wait.
   * @returns the tools by their groups.
   */
  async listTools(signal: AbortSignal): Promise<readonly EditorToolset[]> {
    this.tools ??= this.request('tools', {}).then(reply => ToolList.parse(reply).toolsets)
    return await untilAborted(this.tools, signal)
  }

  /**
   * Run one of the editor's tools.
   * @param tool - the tool's full name.
   * @param input - its arguments.
   * @param signal - cancellation; the editor finishes a call that it received.
   * @returns the tool's result, as JSON text.
   * @throws {UnrealError} `UNREAL_EDITOR` with the tool's own message.
   */
  async callTool(tool: string, input: object, signal: AbortSignal): Promise<string> {
    return ToolResult.parse(await this.ask('tool', { tool, input: JSON.stringify(input) }, signal)).value
  }

  /**
   * Run Python code in the editor.
   * @param code - the code; its last expression is its value.
   * @param signal - cancellation; the editor finishes code that it received.
   * @param options - `levelChanges: false` for code that changes no actor of the open levels, such as the save of what
   *   other code changed: the editor then skips its look at each actor before and after the code, which marks the levels
   *   whose actors the code changed as changed. `timeoutMs` replaces the ordinary call deadline for a long operation.
   * @returns the value, what the code printed, and the error that ended it.
   */
  async python(
    code: string, signal: AbortSignal, options: { readonly levelChanges?: boolean; readonly timeoutMs?: number } = {},
  ): Promise<PythonReply> {
    const { timeoutMs, ...fields } = options
    return PythonResult.parse(await this.ask('eval', { code, ...fields }, signal, timeoutMs)).value
  }

  /**
   * Whether the editor's end would lose changes that calls made and did not save.
   * @param signal - cancellation of the wait.
   * @returns false for an editor that no call has used yet; true also for one that cannot tell.
   */
  async unsaved(signal: AbortSignal): Promise<boolean> {
    if (this.nextId === 1) return false
    const { value, error } = await this.python(UNSAVED, signal, { levelChanges: false })
    return error !== undefined || value !== false
  }

  /**
   * Take what the editor reported.
   * @returns the errors and warnings that it logged since the last call of this.
   */
  takeLog(): readonly EditorLogEntry[] {
    const { log } = this
    this.log = []
    return log
  }

  /**
   * Wait until the editor is done with everything that it was asked, also where the caller is gone.
   * @returns once it answered all of it or ended.
   */
  async finished(): Promise<void> {
    await Promise.all([...this.replies.values()].map(({ promise }) => promise))
  }

  /**
   * End the editor; its unsaved changes are lost.
   * @returns once the process ended.
   */
  async stop(): Promise<void> {
    this.end('The Unreal editor was stopped.')
    if (this.process !== undefined) await this.ended.promise
  }

  /** Send what may change the project, unless the caller is gone already, and wait for the reply as long as the caller does. */
  private async ask(type: string, fields: object, signal: AbortSignal, timeoutMs?: number): Promise<ResultMessage> {
    signal.throwIfAborted()
    return await untilAborted(this.request(type, fields, timeoutMs), signal)
  }

  private async request(type: string, fields: object, timeoutMs = this.limits.callTimeoutMs): Promise<ResultMessage> {
    const id = this.nextId++
    const reply = Promise.withResolvers<ResultMessage | Error>()
    this.replies.set(id, reply)
    if (this.failure === undefined) this.connection?.send({ type, id, ...fields })
    else reply.resolve(this.failure)
    const deadline = setTimeout(() => {
      this.end(`The Unreal editor did not answer within ${Math.round(timeoutMs / 1000)} seconds, so WASD Engine ended it. The next call starts it again.`)
    }, timeoutMs)
    try {
      const result = await reply.promise
      if (result instanceof Error) throw result
      if (!result.ok) throw new UnrealError(result.error ?? 'The Unreal editor refused the call.', UNREAL_ERROR.editor)
      return result
    } finally {
      clearTimeout(deadline)
      this.replies.delete(id)
    }
  }

  /** End an editor that opened another project than its own, such as the user's last one, which Unreal opens when it can read no path. */
  private async checkProject(hello: EditorHello): Promise<void> {
    if (await openedProject(hello, this.project)) return
    const { projectFile, project } = hello
    const opened = projectFile ?? (project === '' || project === 'None' ? 'no project' : project)
    this.end(`The Unreal editor opened ${opened} instead of ${this.project.file}, so WASD Engine ended it before it changed anything. Unreal may misread `
      + 'the path: ask the user to give the project\'s folders plain names, and try again.')
  }

  private receive(message: EditorMessage): void {
    switch (message.type) {
      case 'status':
        if (message.ready) void this.opened?.then(() => { this.started.resolve(undefined) })
        break
      case 'logs':
        this.log = [...this.log, ...message.entries].slice(-MAX_LOG_ENTRIES)
        break
      case 'result':
        this.replies.get(message.id)?.resolve(message)
        break
      case 'busy':
      case 'exit':
        break
      default:
        assertNever(message, 'EditorMessage')
    }
  }

  /**
   * Fail everything that waits for the editor, and end its process: one that was asked to quit, or that `leaves` by
   * itself, after a while, and at once one that would not read the request, because it has no connection yet or is busy
   * with a call.
   */
  private end(reason: string, leaves = false): void {
    if (this.failure !== undefined) return
    const { process } = this
    const quote = (stream: 'stdout' | 'stderr'): string =>
      process === undefined ? '' : failureLines((process.collected[stream] as SubprocessOutputReader).readFrom(0).text, FAILURE_LINES)
    const lines = quote('stdout') || quote('stderr')
    this.failure = new UnrealError(lines === '' ? reason : `${reason} Its log ends with:\n${lines}`, UNREAL_ERROR.editor)
    this.started.reject(this.failure)
    // A busy editor could use up the grace of the request and then that of the signal, at which Unreal quits as it does
    // when asked.
    const busy = SIGNAL_ASKS && this.replies.size > 0
    for (const reply of this.replies.values()) reply.resolve(this.failure)
    const asked = !busy && this.connection?.send({ type: 'quit', id: 0, exitCode: 0 }) === true
    const force = asked || leaves ? setTimeout(() => { process?.terminate() }, this.commands.graceMs) : undefined
    if (force === undefined) process?.terminate()
    void this.ended.promise.then(() => {
      clearTimeout(force)
      this.connection?.close()
    })
  }
}

/** The editor of one project and who uses it. */
interface Desk {
  editor?: UnrealEditor
  /** The calls of the project, one after another. */
  queue: Promise<unknown>
  /** Calls that run or wait. */
  calls: number
  /** Whether a call is about to start the editor, which counts as running. */
  starting: boolean
  /** What the call whose turn it is does until it has its editor, such as compiling the project; a stop ends it. */
  start?: { readonly stop: AbortController; readonly ended: Promise<unknown> } | undefined
  /** The project's C++ code just before what the editor runs was compiled. */
  code: FilesOnDisk
  /** When the last call that used the editor ended or was cancelled, in milliseconds since the epoch. */
  usedAt: number
  /** The files that the editor writes itself, as that call left them; undefined when one changed since or cannot be read. */
  data?: FilesOnDisk | undefined
  /** Ends the unused editor. */
  idle?: NodeJS.Timeout
  /** Aborts while the editor goes on with work whose caller is gone, for which no call waits; see {@link LeftWork}. */
  left: AbortController
}

/** Long work that an editor finishes although its caller is gone, because its end would lose changes of other calls. */
export interface LeftWork {
  /** The work in words that follow "is still", such as `importing Ari`. */
  readonly work: string
  /** The folder that it writes, relative to the project's with `/` separators, such as `Content/People/Ari`. */
  readonly folder: string
}

/**
 * What a call does with its editor. Before an operation goes on with work whose caller is gone, `leave` tells the calls that
 * would wait for it.
 */
type Operation<T> = (editor: UnrealEditor, leave: (left: LeftWork) => void) => Promise<T>

const NO_FILES: FilesOnDisk = { states: new Map(), writtenAt: 0 }

/**
 * Preparation in the project's queue, optionally requesting additional command-line switches for the editor. `running` is
 * the project's editor when there is one that can still be used.
 */
type BeforeEditor = (signal: AbortSignal, running: UnrealEditor | undefined) => Promise<void | readonly string[]>

/** Every windowless editor of this app. */
export class UnrealEditors {
  /** The desks by the real paths of their project files. */
  private readonly desks = new Map<string, Desk>()
  /** The last look for the real path of each project file that a call named; the next one waits for it, so that calls keep their order. */
  private readonly paths = new Map<string, Promise<string>>()
  /** Aborts when the editors are disposed. */
  private readonly lifetime = new AbortController()

  /** Aborts as WASD Engine closes, after which the answer of a call may reach nobody. */
  readonly closing: AbortSignal = this.lifetime.signal

  /** @param options - the limits, and how to start an editor. */
  constructor(private readonly options: EditorsOptions) {}

  /**
   * Use a project's editor, which starts when it does not run; calls for one project wait for each other.
   * @param file - the absolute project file.
   * @param signal - cancellation; the next call still waits until the editor finished what this one asked of it, unless
   *   the operation ended the editor or told that it left the work.
   * @param operation - what to do with the editor.
   * @param before - runs at the call's turn, before the editor starts or is looked at, such as to change the project's own
   *   file, for which a running editor then starts again. It can request extra startup switches, which also require a
   *   restart if missing. Its failure ends the call.
   * @returns the operation's result.
   * @throws {UnrealError} `UNREAL_EDITOR` when the editor cannot start or is busy with work that a stopped call left, or
   *   the error of `before` or of the preparation.
   */
  async use<T>(file: string, signal: AbortSignal, operation: Operation<T>, before?: BeforeEditor): Promise<T> {
    const path = await untilAborted(this.realPath(file), signal)
    const desk: Desk = this.desks.get(path)
      ?? { queue: Promise.resolve(), calls: 0, starting: false, code: NO_FILES, usedAt: 0, left: new AbortController() }
    this.desks.set(path, desk)
    clearTimeout(desk.idle)
    desk.calls++
    return await this.inTurn(desk, signal, async turn => await this.run(desk, file, turn, operation, before))
  }

  /**
   * End a project's editor when the project changed behind its back, after the calls that run or wait. The next call
   * starts it again anyway, and Windows lets no build replace the libraries of a running editor.
   * @param project - the project.
   * @param signal - cancellation of the wait.
   * @returns once no outdated editor runs.
   * @throws {UnrealError} `UNREAL_EDITOR` while the editor is busy with work that a stopped call left.
   */
  async endOutdated(project: UnrealProject, signal: AbortSignal): Promise<void> {
    const desk = this.desks.get(await untilAborted(this.realPath(project.file), signal))
    if (desk === undefined) return
    await this.inTurn(desk, signal, async (turn) => {
      turn.throwIfAborted()
      await this.upToDate(desk, project, turn)
    })
  }

  /**
   * End a project's editor, also one that a call is about to start, such as while the project compiles or before the call
   * has converted it, whose call fails, and wait for one that is ending already, which has the project open until its
   * process is gone.
   * @param file - the absolute project file.
   * @returns whether one ran or was starting, once its process is gone.
   */
  async stop(file: string): Promise<boolean> {
    const desk = this.desks.get(await this.realPath(file))
    if (desk === undefined) return false
    const { start } = desk
    if (start !== undefined) {
      start.stop.abort(new EditorRefusal('The Unreal editor was stopped before it started.'))
      await start.ended
    }
    const { editor } = desk
    const ran = start !== undefined || editor?.running === true
    await editor?.stop()
    return ran
  }

  /**
   * End every editor; calls that run, wait, or come later fail.
   * @returns once all ended.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort(new EditorRefusal('WASD Engine is closing, so no Unreal editor starts.'))
    await Promise.all([...this.desks.values()].map(async (desk) => {
      clearTimeout(desk.idle)
      await desk.editor?.stop()
      await desk.queue
    }))
  }

  /** The real path of a project file, looked for after the earlier look of the same file. */
  private async realPath(file: string): Promise<string> {
    const path = Promise.resolve(this.paths.get(file)).then(() => systemPath(file))
    this.paths.set(file, path)
    return await path
  }

  /**
   * Do a call's step after those of the calls before it. Its wait ends with its caller, and as soon as the editor goes on
   * with work that a stopped call left; a step that has begun is no longer one that waits.
   */
  private async inTurn<T>(desk: Desk, signal: AbortSignal, step: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const turn = new AbortController()
    const { signal: left } = desk.left
    const refuse = (): void => { turn.abort(left.reason) }
    if (left.aborted) refuse()
    left.addEventListener('abort', refuse, { once: true })
    const waiting = AbortSignal.any([signal, turn.signal])
    const call = desk.queue.then(async () => {
      left.removeEventListener('abort', refuse)
      return await step(AbortSignal.any([waiting, this.lifetime.signal]))
    })
    // The caller receives the failure; the queue only orders the calls.
    desk.queue = call.catch(() => {})
    return await untilAborted(call, waiting)
  }

  /** Run a call whose turn it is; a cancelled one ends once the editor finished what it was asked. */
  private async run<T>(
    desk: Desk, file: string, signal: AbortSignal, operation: Operation<T>, before: BeforeEditor | undefined,
  ): Promise<T> {
    try {
      signal.throwIfAborted()
      const editor = await this.untilStopped(desk, signal, async (signal) => {
        const extraArgs = await before?.(signal, desk.editor?.over === false ? desk.editor : undefined)
        return await this.open(desk, file, signal, extraArgs ?? [])
      })
      const { project } = editor
      const lefts: { readonly folder: string; readonly others: Promise<FilesOnDisk | undefined> }[] = []
      try {
        return await operation(editor, ({ work, folder }) => {
          desk.left.abort(new EditorRefusal(`The Unreal editor of ${project.name} is still ${work} for a call that was stopped, and holds changes of other calls `
            + 'that are not saved. Try again once it is done. An agent can end it with unreal_stop and editor: true, which loses them.'))
          // The caller may change the project from now on, and the editor writes into this folder.
          lefts.push({ folder, others: this.lookAtData(project, Date.now(), AbortSignal.abort(), folder) })
          // The work ends with its editor too, and then calls wait for their turn again.
          void editor.finished().then(() => { desk.left = new AbortController() })
        })
      } finally {
        desk.usedAt = Date.now()
        ;[desk.data] = await Promise.all([this.lookAtData(project, desk.usedAt, signal), editor.finished()])
        for (const { folder, others } of lefts) desk.data = await this.withFolder(await others, project, folder)
      }
    } finally {
      desk.calls--
      if (desk.calls === 0 && !this.lifetime.signal.aborted) {
        desk.idle = setTimeout(() => { void desk.editor?.stop() }, this.options.idleMs).unref()
      }
    }
  }

  /** Do what gives a call its editor, which {@link stop} ends. */
  private async untilStopped(desk: Desk, signal: AbortSignal, open: (signal: AbortSignal) => Promise<UnrealEditor>): Promise<UnrealEditor> {
    const stop = new AbortController()
    const opened = open(AbortSignal.any([signal, stop.signal]))
    desk.start = { stop, ended: opened.catch(() => {}) }
    try {
      return await opened
    } finally {
      desk.start = undefined
    }
  }

  /**
   * The files that an editor writes itself, as a call left them; undefined when they cannot be read, or when one changed
   * after a cancelled call, whose caller may act before this look, such as taking a file away again. Other callers wait
   * for the look, so what it finds is the call's, also where a network drive's clock is a little ahead of this one.
   * `without` names a folder of the project that the look leaves out, since the editor is writing into it.
   */
  private async lookAtData(
    project: UnrealProject, usedAt: number, signal: AbortSignal, without?: string,
  ): Promise<FilesOnDisk | undefined> {
    try {
      const { data } = await editorFiles(project, this.lifetime.signal, without)
      return signal.aborted && data.writtenAt > usedAt ? undefined : data
    } catch (_unreadable) {
      // What an unread file holds counts as changed, so the next call starts the editor again.
      return undefined
    }
  }

  /**
   * The files as a cancelled call left them, with those that are now in the one folder that the editor went on to write,
   * so that the next call finds nothing changed behind the editor's back unless something else was.
   */
  private async withFolder(others: FilesOnDisk | undefined, project: UnrealProject, folder: string): Promise<FilesOnDisk | undefined> {
    const now = await this.lookAtData(project, Date.now(), this.lifetime.signal)
    if (others === undefined || now === undefined) return undefined
    return { ...others, states: new Map([...others.states, ...[...now.states].filter(([path]) => isBelow(folder, path))]) }
  }

  /** The project's running editor; one behind whose back the project changed ends instead. */
  private async upToDate(desk: Desk, project: UnrealProject, signal: AbortSignal): Promise<UnrealEditor | undefined> {
    const { editor } = desk
    if (editor?.over === false && await this.knows(desk, project, signal)) return editor
    // Also one that is ending already must be gone before a build or the next start.
    await editor?.stop()
    return undefined
  }

  /** Whether nothing changed a project behind its editor's back. */
  private async knows(desk: Desk, project: UnrealProject, signal: AbortSignal): Promise<boolean> {
    if (desk.data === undefined) return false
    const now = await editorFiles(project, signal)
    return changedFiles(desk.data, now.data).length === 0 && changedFiles(desk.code, now.code).length === 0
  }

  /** The project's running editor, or a new one. */
  private async open(desk: Desk, file: string, signal: AbortSignal, extraArgs: readonly string[]): Promise<UnrealEditor> {
    signal.throwIfAborted()
    const project = await readProject(file)
    const running = await this.upToDate(desk, project, signal)
    if (running !== undefined) {
      const switched = extraArgs.every(arg => running.extraArgs.includes(arg))
      const ready = this.options.ready()
      if (switched && (ready === undefined || running.runsWith(ready))) return running
      // Restarting solely for a new switch or another engine must not discard another tool's unsaved work.
      if (await running.unsaved(signal)) {
        // The editor still has its engine, with which calls go on until one of them finds the changes saved.
        if (switched) return running
        throw new UnsavedChangesError()
      }
      await running.stop()
    }
    await this.takePlace(desk, signal)
    try {
      return await this.start(desk, project, signal, extraArgs)
    } finally {
      desk.starting = false
    }
  }

  /** Get a project ready and start its editor. */
  private async start(desk: Desk, project: UnrealProject, signal: AbortSignal, extraArgs: readonly string[]): Promise<UnrealEditor> {
    desk.code = (await editorFiles(project, signal)).code
    const command = await this.options.prepare(project, signal)
    signal.throwIfAborted()
    const editor = new UnrealEditor(project, command, this.options.commands, this.options, extraArgs)
    desk.editor = editor
    // Cancelling the call that starts the editor leaves no half-started one behind.
    const cancel = (): void => { void editor.stop() }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      await editor.start()
    } catch (error) {
      signal.throwIfAborted()
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
    return editor
  }

  /**
   * Take one of the places for running editors. While others have all of them, wait for an editor that is ending, or end
   * the one that nobody used for longest.
   */
  private async takePlace(own: Desk, signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted()
      const taken = [...this.desks.values()].filter(desk => desk !== own && (desk.starting || desk.editor?.running === true))
      if (taken.length < this.options.maxEditors) break
      const free = taken.find(({ starting, editor }) => !starting && editor?.over === true)
        ?? taken.filter(({ calls }) => calls === 0).sort((left, right) => left.usedAt - right.usedAt)[0]
      if (free === undefined) {
        throw new EditorRefusal(`${taken.length} Unreal editors are at work for other projects, as many as this computer runs at once. Try again once one is done.`)
      }
      await free.editor?.stop()
    }
    own.starting = true
  }
}
