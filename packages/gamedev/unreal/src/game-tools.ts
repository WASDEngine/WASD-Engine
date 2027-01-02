/**
 * The tools that make a project and run, test, and stop its game: `unreal_project`, `unreal_run`, `unreal_play`,
 * `unreal_logs`, and `unreal_stop`.
 * @module @deepseek-ai/dsh-unreal/src/game-tools
 */
import { resolve } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { errorMessage, HarnessError } from '@deepseek-ai/dsh-error'
import type { GodotRunPhase, GodotSession } from '@deepseek-ai/dsh-godot'
import { ATTACHED_IMAGE_SCHEMA, clamp, takesOtherForms, type OtherNames } from '@deepseek-ai/dsh-game-mcp/kit'
import { defineTool, ToolContextUnavailableError, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { UnrealEditors } from './editor.ts'
import { argumentError } from './errors.ts'
import { gameFailure, playedGame, startGame, STARTS, unrealGame, type GameRuns } from './game.ts'
import type { ReadyUnreal } from './installation.ts'
import { checkGameArgs, checkPictureSize } from './launch.ts'
import { attachShots, imageBlocks, takeShot, type AttachedImage, type PictureSurface } from './pictures.ts'
import {
  checkSteps, describeLeftOut, describeWait, passTime, pictureSize, plannedSeconds, playSteps, STEP_RESULT_SCHEMA, STEP_SCHEMA,
  WAITED_SCHEMA, type StepResult, type Waited,
} from './play.ts'
import { checkMap, localPath, projectMaps, readProject, type UnrealProject } from './project.ts'
import { clip, formatGameIssues, GAME_ISSUES_SCHEMA, takeIssues } from './report.ts'
import { createProject, TEMPLATES, type TemplateName } from './templates.ts'
import type { WorkFolders } from './work-folders.ts'

/** The operations of the plugin that the tools call. */
export interface UnrealHost {
  /** Runs the games. */
  readonly runs: GameRuns
  /** The windowless editors. */
  readonly editors: UnrealEditors
  /** The folders in which new projects come together. */
  readonly workFolders: WorkFolders
  /**
   * The engine and WASD Engine's plugin for it.
   * @param signal - cancellation of the wait.
   * @returns both, once they are ready.
   */
  readonly require: (signal: AbortSignal) => Promise<ReadyUnreal>
  /**
   * The folder that a Session's relative paths start at.
   * @param agent - the Session's live Agent.
   * @param signal - cancellation.
   * @returns the absolute folder.
   */
  readonly folder: (agent: Agent, signal: AbortSignal) => Promise<string>
  /**
   * Find the project that a call names.
   * @param agent - the Session's live Agent.
   * @param requested - the `project` argument.
   * @param signal - cancellation.
   * @returns the project.
   */
  readonly project: (agent: Agent, requested: string | undefined, signal: AbortSignal) => Promise<UnrealProject>
  /**
   * Refuse a project that no editor opens, before long work for it or a question to the user about it.
   * @param project - the project.
   * @param signal - cancellation.
   * @returns once nothing speaks against the project; without an installed engine only its C++ code would. Rejects with
   *   `UNREAL_PROJECT` that says what the project needs.
   */
  readonly check: (project: UnrealProject, signal: AbortSignal) => Promise<void>
  /**
   * Get a project ready for a call that saves its assets, which only the running Unreal Engine or a newer one opens then.
   * @param project - the project.
   * @param convert - whether the user agreed to convert a project of an older Unreal Engine.
   * @param signal - cancellation.
   * @returns once the call may start the project's editor; rejects with `UNREAL_PROJECT` for a project of an older Unreal
   *   Engine before the user agreed.
   */
  readonly allowChanges: (project: UnrealProject, convert: boolean, signal: AbortSignal) => Promise<void>
  /**
   * Package a project's game for this computer's system.
   * @param project - the project.
   * @param options - the configuration, and the folder for the game; undefined puts it beside the project's.
   * @param signal - cancellation.
   * @returns the absolute app or program that starts the game.
   */
  readonly package: (
    project: UnrealProject, options: { readonly configuration: 'shipping' | 'development'; readonly folder: string | undefined }, signal: AbortSignal,
  ) => Promise<string>
}

/** The `project` argument of every tool. */
export const PROJECT = {
  type: 'string',
  description: 'Folder that holds the .uproject file, relative to the working directory. Default: the nearest one.',
} as const

/** Seconds that the steps of a play call may take. */
const PLAY_SECONDS = { fallback: 120, min: 5, max: 600 } as const

/** Real seconds that the steps of a call without a time limit of its own may take besides their waits. */
const SPARE_SECONDS = 60

/** Most log entries of one read. */
const LOG_ENTRIES = { fallback: 50, max: 500 } as const

/** Most characters of one log entry. */
const ENTRY_CHARS = 1000

/** Most changed files that a result names. */
const CHANGED_LISTED = 5

/** The phases of a game's run, in words. */
const PHASES = {
  preparing: 'is getting ready',
  importing: 'is getting ready',
  starting: 'is starting',
  running: 'is running',
  paused: 'is paused',
  exited: 'has ended',
  crashed: 'has crashed',
  failed: 'did not start',
} as const satisfies Record<GodotRunPhase, string>

/** Why a play call started the game, in words. */
const STARTED = {
  no_game: 'Started the game.',
  ended: 'Started the game again, since it had ended.',
  asked: 'Restarted the game.',
  changed: 'Restarted the game',
} as const

/**
 * What a call did to get the game that it uses.
 * @param started - why it started the game, if it did.
 * @param changed - the project's files that changed since the game started.
 * @returns a line on the start or on the changes that the game runs without; empty for a game that went on as it is.
 */
export function describeStart(started: keyof typeof STARTED | undefined, changed: readonly string[]): string[] {
  if (started === 'changed') return [`${STARTED.changed}: ${changedList(changed)} changed since it started.`]
  if (started !== undefined) return [STARTED[started]]
  return changed.length === 0 ? [] : [`The game still runs without the changes to ${changedList(changed)}.`]
}

/** How a step went, in words. */
function stepState({ error, waited }: StepResult): string {
  if (error !== undefined) return 'failed'
  return waited?.timedOut === true ? 'timed out' : 'done'
}

/**
 * The live Agent of a call.
 * @param exec - the call.
 * @returns the Agent.
 * @throws {ToolContextUnavailableError} for a call without one.
 */
export function agentOf(exec: ToolRunContext): Agent {
  if (exec.agent === undefined) throw new ToolContextUnavailableError('The Unreal tools need a Session.')
  return exec.agent
}

/**
 * Join the parts of a result that say something.
 * @param parts - the parts; an empty one is left out.
 * @returns one text block, with an empty line between the parts.
 */
export function textBlock(...parts: readonly string[]): { type: 'text'; text: string }[] {
  return [{ type: 'text', text: parts.filter(part => part !== '').join('\n\n') }]
}

/** Run a call on the Session's game, and add the new errors and warnings to the message of one that fails. */
async function onGame<T>(host: UnrealHost, exec: ToolRunContext, body: (agent: Agent, session: GodotSession) => Promise<T>): Promise<T> {
  const agent = agentOf(exec)
  const session = host.runs.session(agent)
  try {
    return await body(agent, session)
  } catch (error) {
    exec.signal.throwIfAborted()
    const issues = formatGameIssues(takeIssues(session))
    if (issues === '') throw error
    const message = `${errorMessage(error)}\n\n${issues}`
    throw error instanceof HarnessError ? new HarnessError(message, error.code, { cause: error }) : new Error(message, { cause: error })
  }
}

/**
 * Count things in words.
 * @param count - how many.
 * @param one - the words for one.
 * @param more - the words for any other number.
 * @returns the number and the words.
 */
function counted(count: number, one: string, more: string): string {
  return `${count} ${count === 1 ? one : more}`
}

/**
 * Say how many calls or steps a failed one before them kept from running.
 * @param left - how many.
 * @param noun - what they are, such as `step`.
 * @returns one line, or none when all ran.
 */
export function notRun(left: number, noun: string): string[] {
  return left === 0 ? [] : [`${counted(left, noun, `${noun}s`)} did not run.`]
}

function changedList(files: readonly string[]): string {
  const more = files.length - CHANGED_LISTED
  return `${files.slice(0, CHANGED_LISTED).join(', ')}${more > 0 ? `, and ${more} more` : ''}`
}

/** What agents also call arguments of these tools, by the tool's name. */
const OTHER_NAMES: Readonly<Record<string, OtherNames>> = {
  unreal_project: { name: ['project_name', 'title'] },
  unreal_play: { steps: ['actions', 'events'] },
}

/**
 * The tools that make a project and run, test, and stop its game.
 * @param host - plugin operations.
 * @param surface - how the callers receive pictures.
 * @returns the definitions, in catalog order.
 */
export function gameTools(host: UnrealHost, surface: PictureSurface): ToolDefinition[] {
  return [
    defineTool({
      name: 'unreal_project',
      description: 'Create an Unreal Engine project, made with Blueprints and without C++ code, from one of Epic\'s templates, with its playable level, characters, '
        + 'and input already set up. Start every new Unreal game this way, then change it with unreal_edit and unreal_python.',
      parameters: {
        name: { type: 'string', required: true, description: 'Project name: a letter, then letters, digits, or _, at most 20 characters.' },
        template: {
          type: 'string',
          required: true,
          enum: Object.keys(TEMPLATES) as TemplateName[],
          description: 'What the game starts from: first_person and third_person have a character with a camera, top_down a character that walks where the '
            + 'player clicks, vehicle a car, and blank an empty open world.',
        },
        variant: {
          type: 'string',
          description: 'A genre for the template, whose level the game then opens: ArenaShooter or SurvivalHorror for first_person; Combat, Platforming, or '
            + 'SideScroller for third_person; Strategy or TwinStick for top_down; Timetrial or Offroad for vehicle. Default: none.',
        },
        project: { type: 'string', description: 'Folder for the project, which holds no project yet, relative to the working directory. Default: the working directory.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            file: { type: 'string', required: true, description: 'The absolute .uproject file.' },
            map: { type: 'string', description: 'The map that the game opens.' },
            others: { type: 'array', required: true, items: { type: 'string' }, description: 'The project\'s other maps.' },
          },
        },
        render: (_args, { file, map, others }) => textBlock([
          `Created ${file}.`,
          ...map === undefined ? [] : [`Its game opens ${map}.`],
          ...others.length === 0 ? [] : [`Its other maps: ${others.join(', ')}.`],
          'Run it with unreal_run.',
        ].join(' ')),
      },
      async execute(args, exec) {
        const folder = resolve(await host.folder(agentOf(exec), exec.signal), localPath(args.project ?? '.', 'project'))
        const { engine } = await host.require(exec.signal)
        const { name, template, variant } = args
        const file = await createProject(engine, { name, template, variant, folder }, host.workFolders, exec.signal)
        const { dir, map } = await readProject(file)
        const others = (await projectMaps(dir, exec.signal)).filter(other => other !== map)
        return { file, ...map === undefined ? {} : { map }, others }
      },
    }),
    defineTool({
      name: 'unreal_run',
      description: 'Start the Unreal project\'s game, or restart it, in the Game tab, where the user watches and plays it. '
        + 'The first start of a project takes minutes while Unreal compiles shaders; later ones take seconds. Test with unreal_play afterwards.',
      parameters: {
        project: PROJECT,
        map: { type: 'string', description: 'Map to open instead of the project\'s default, such as /Game/Maps/Level1.' },
        width: { type: 'integer', description: 'Width of the game\'s picture in pixels, at most 7680x4320 together; give height too. Default: 1280.' },
        height: { type: 'integer', description: 'Height of the picture. Default: 720.' },
        muted: { type: 'boolean', description: 'Run without sound. Default: usually true; false lets the user hear the game.' },
        args: { type: 'array', items: { type: 'string' }, description: 'Command-line options for the game, such as -ExecCmds=stat fps.' },
        wait: { type: 'number', description: 'Seconds of game time to let pass before the picture.' },
        shot: { type: 'boolean', description: 'Take a picture once the game runs, after wait.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            project: { type: 'string', required: true },
            map: { type: 'string' },
            width: { type: 'integer', required: true },
            height: { type: 'integer', required: true },
            engine: { type: 'string', required: true },
            muted: { type: 'boolean', required: true },
            waited: WAITED_SCHEMA,
            image: ATTACHED_IMAGE_SCHEMA,
            ...GAME_ISSUES_SCHEMA,
          },
        },
        render: (_args, value) => [
          ...textBlock(
            `${value.project} runs in ${value.engine}${value.map === undefined ? '' : `, map ${value.map}`}, at ${value.width}x${value.height}${value.muted ? ', muted' : ''}.`,
            ...describeWait(value.waited),
            formatGameIssues(value),
          ),
          ...imageBlocks(value.image),
        ],
      },
      async execute(args, exec) {
        const { wait = 0, width, height } = args
        checkPictureSize(width, height)
        if (!(wait >= 0 && wait <= PLAY_SECONDS.fallback)) throw argumentError(`wait must be from 0 to ${PLAY_SECONDS.fallback} seconds.`)
        checkGameArgs(args.args ?? [])
        const map = args.map === undefined ? undefined : checkMap(args.map)
        return await onGame(host, exec, async (agent, session) => {
          const project = await host.project(agent, args.project, exec.signal)
          const keep = args.shot === true ? await surface.pictures(exec) : undefined
          const run = await startGame(host.runs, agent, {
            project: project.dir,
            ...map === undefined ? {} : { scene: map },
            ...width === undefined ? {} : { width },
            ...height === undefined ? {} : { height },
            ...args.muted === undefined ? {} : { muted: args.muted },
            ...args.args === undefined ? {} : { args: args.args },
          }, exec.signal)
          let waited: Waited | undefined
          let image: AttachedImage | undefined
          try {
            if (wait > 0) waited = await passTime(run, wait, exec.signal)
            if (keep !== undefined) image = await attachShots([await takeShot(run, pictureSize(run), 1, exec.signal)], keep)
          } catch (error) {
            exec.signal.throwIfAborted()
            throw await gameFailure(run, error)
          }
          const view = run.view()
          const version = run.godotVersion as string
          return {
            project: project.name,
            ...view.scene === undefined ? {} : { map: view.scene },
            ...pictureSize(run),
            engine: run.engineLaunch?.formatVersion?.(version) ?? version,
            muted: view.muted,
            ...waited === undefined ? {} : { waited },
            ...image === undefined ? {} : { image },
            ...takeIssues(session),
          }
        })
      },
    }),
    defineTool({
      name: 'unreal_play',
      description: 'Test the Unreal game in one call: start it, or restart it when the project\'s files changed, run steps in order as a player and as code, '
        + 'and return each step\'s value, the new errors and warnings, and one picture of all shots as numbered tiles. A failed step ends the call. '
        + 'Test a whole feature per call: set up a state with python, act with events, wait, and take a shot.',
      parameters: {
        project: PROJECT,
        steps: { type: 'array', required: true, items: STEP_SCHEMA, description: 'Steps in order; each does events, python, or console, then waits, then takes its shot. Several of them in one step run in the order given, its wait included.' },
        restart: { type: 'boolean', description: 'true restarts the game first, and false keeps it. Default: restart when files changed.' },
        timeout_seconds: { type: 'number', description: `Real seconds for all steps, at most ${PLAY_SECONDS.max}. Default: ${PLAY_SECONDS.fallback}, or more when the steps' waits need it.` },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            started: { type: 'string', enum: STARTS, description: 'Why the call started the game; absent when it went on.' },
            changed: { type: 'array', required: true, items: { type: 'string' }, description: 'Project files that changed since the game started.' },
            steps: { type: 'array', required: true, items: STEP_RESULT_SCHEMA },
            leftOut: { type: 'array', items: { type: 'string' }, description: 'Names of the fields that no step has, which the call left out.' },
            left: { type: 'integer', required: true, description: 'Steps that did not run.' },
            image: ATTACHED_IMAGE_SCHEMA,
            ...GAME_ISSUES_SCHEMA,
          },
        },
        render: (_args, value) => [
          ...textBlock(
            [
              ...describeStart(value.started, value.changed),
              ...value.steps.map((step, index) => [
                `${index + 1}. ${step.label ?? 'Step'}: ${stepState(step)}${step.shot === undefined ? '' : `, shot ${step.shot}`}`,
                ...step.value === undefined ? [] : [`   value ${step.value}`],
                ...step.printed.map(line => `   | ${line}`),
                ...describeWait(step.waited).map(line => `   ${line}`),
                ...step.error === undefined ? [] : [step.error.replace(/^/gmu, '   ')],
              ].join('\n')),
              ...notRun(value.left, 'step'),
              ...describeLeftOut(value.leftOut),
            ].join('\n'),
            formatGameIssues(value) || 'No new errors or warnings.',
          ),
          ...imageBlocks(value.image),
        ],
      },
      async execute(args, exec) {
        const { steps, leftOut } = checkSteps(args.steps)
        const asked = args.timeout_seconds ?? Math.max(PLAY_SECONDS.fallback, plannedSeconds(steps) + SPARE_SECONDS)
        const seconds = clamp(asked, PLAY_SECONDS.min, PLAY_SECONDS.max)
        return await onGame(host, exec, async (agent, session) => {
          const project = await host.project(agent, args.project, exec.signal)
          const keep = await surface.pictures(exec)
          const { run, started, changed } = await playedGame(host.runs, agent, project, args.restart, exec.signal)
          const play = { run, pictures: keep !== undefined, deadline: Date.now() + seconds * 1000, cancelled: exec.signal }
          const { results, shots } = await playSteps(play, steps)
          const [first, ...rest] = shots
          const image = first === undefined || keep === undefined ? undefined : await attachShots([first, ...rest], keep)
          return {
            ...started === undefined ? {} : { started },
            changed: [...changed],
            steps: results,
            ...leftOut.length === 0 ? {} : { leftOut: [...leftOut] },
            left: steps.length - results.length,
            ...image === undefined ? {} : { image },
            ...takeIssues(session),
          }
        })
      },
    }),
    defineTool({
      name: 'unreal_logs',
      description: 'Read the log of the Unreal game: what Blueprints and the project\'s own code printed, errors, and warnings. unreal_run and unreal_play already '
        + 'report new errors and warnings. Without since, returns the entries after the ones you last read.',
      parameters: {
        since: { type: 'integer', description: 'Return the entries after this cursor, which an earlier read returned as next; 0 starts at the beginning.' },
        level: { type: 'string', enum: ['all', 'warning', 'error'], description: 'Least severity. Default: all.' },
        limit: { type: 'integer', description: `Most entries, at most ${LOG_ENTRIES.max}. Default: ${LOG_ENTRIES.fallback}.` },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            entries: {
              type: 'array',
              required: true,
              items: {
                type: 'object', additionalProperties: false, properties: { level: { type: 'string', required: true }, message: { type: 'string', required: true } },
              },
            },
            next: { type: 'integer', required: true },
            state: { type: 'string', enum: Object.keys(PHASES) as GodotRunPhase[], description: 'The game\'s state; absent when this Session has run none.' },
          },
        },
        render: (_args, value) => {
          if (value.state === undefined) return textBlock('No Unreal game has run in this Session yet, so there is no log.')
          const lines = value.entries.map(({ level, message }) => `${level === 'stdout' ? 'printed' : level}: ${message}`)
          return textBlock(
            lines.length === 0 ? 'No new entries.' : lines.join('\n'),
            `The game ${PHASES[value.state]}. Read on with since ${value.next}.`,
          )
        },
      },
      execute(args, exec) {
        const session = host.runs.session(agentOf(exec))
        const run = unrealGame(session)
        if (run === undefined) return Promise.resolve({ entries: [], next: 0 })
        const { level = 'all' } = args
        const limit = clamp(args.limit ?? LOG_ENTRIES.fallback, 1, LOG_ENTRIES.max)
        const { entries, next } = run.logs.after(args.since ?? session.logCursor, limit, ({ level: entry }) =>
          level === 'all' || (entry !== 'stdout' && entry !== 'stderr' && (level === 'warning' || entry !== 'warning')))
        session.logCursor = next
        return Promise.resolve({
          entries: entries.map(entry => ({ level: entry.level, message: clip(entry.message, ENTRY_CHARS) })),
          next,
          state: run.view().phase,
        })
      },
    }),
    defineTool({
      name: 'unreal_stop',
      description: 'Stop the running Unreal game, and with editor true also the windowless editor that unreal_edit and unreal_python keep for the next call.',
      parameters: {
        project: PROJECT,
        editor: { type: 'boolean', description: 'Also end the project\'s windowless editor, such as before the user opens the project in Unreal Editor. Default: false.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { game: { type: 'boolean', required: true }, editor: { type: 'boolean', required: true } },
        },
        render: (_args, value) => {
          const stopped = [...value.game ? ['the game'] : [], ...value.editor ? ['the editor'] : []]
          return textBlock(stopped.length === 0 ? 'Nothing was running.' : `Stopped ${stopped.join(' and ')}.`)
        },
      },
      async execute(args, exec) {
        const agent = agentOf(exec)
        // A project that cannot be found fails before anything stops.
        const project = args.editor === true ? await host.project(agent, args.project, exec.signal) : undefined
        const game = unrealGame(host.runs.session(agent))?.terminal === false
        if (game) await host.runs.stopGame(agent)
        const editor = project !== undefined && await host.editors.stop(project.file)
        return { game, editor }
      },
    }),
  ].map(definition => takesOtherForms(definition, OTHER_NAMES[definition.name]))
}
