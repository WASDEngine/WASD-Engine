/**
 * What a game tool plugin contributes to WASD Engine's MCP server through `ctx.gameMcp.provide()`: its identity, its
 * readiness, and its tools, each backed by a harness tool definition that the server runs for connected agents; the
 * `game-mcp/tool-result` event, which reports each finished call of those tools; the `game-mcp/project-created`
 * event, which reports each game project that `create_game_project` created; the `game-mcp/activity` waterfall, which
 * collects the work of the game tools that stopping the Host would interrupt; and the `game-mcp/project-engine` question,
 * which engine the user picked for a game project. The requests for people and characters let a single tool use the
 * loaded engine and Blender plugins in a Session or through MCP, and {@link GameImages} the image plugin's drawings.
 * @module @deepseek-ai/dsh-game-mcp/src/provider
 */
import type {} from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ArgumentNames } from './given-arguments.ts'

/** A JSON object, such as a tool's arguments or JSON Schema. */
export type JsonObject = { [key: string]: JsonValue }

/** An agent on this computer that calls the server, as the server identifies it from its requests. */
export interface GameMcpClient {
  /** Lowercase id, such as `claude-code`, or `agent` when the requests name no client. */
  readonly id: string
  /** Display name, such as Claude Code. */
  readonly title: string
}

/** One MCP content block of a tool result: text, or a base64 image. */
export type GameMcpContent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string }

/** How ready a provider's application is, as `search_game_tools` reports it. */
export interface GameMcpProviderStatus {
  /** `ready`: calls run; `starting`: the tools appear or the application starts soon; `unavailable`: calls fail until the user acts. */
  readonly state: 'ready' | 'starting' | 'unavailable'
  /** What the agent or the user can do, for `starting` and `unavailable`. */
  readonly message?: string
}

/** The Session of a task that the calling agent hands to WASD Engine's own agent. */
export interface GameMcpOpenedTask {
  /** The Session's live Agent. */
  readonly agent: Agent
  /** Whether the Session is a new one in place of the task's earlier one, which the user archived or deleted. */
  readonly startedOver: boolean
}

/** What a search for a task that the calling agent gave WASD Engine's own agent found. */
export interface GameMcpTaskSearch {
  /** The live Agent of the task's Session; absent when there is no such task, or the user archived or deleted its Session. */
  readonly agent?: Agent
  /** Titles of the calling agent's tasks in the same folder, the latest first, at most ten. */
  readonly titles: readonly string[]
}

/**
 * The Sessions of the tasks that the calling agent gives WASD Engine's own agent: one per task, in the same place as the
 * Sessions that {@link GameMcpCall.session} resolves and apart from them, so a task never shares a Session with a game that
 * the calling agent runs. A task is found by its title, of 1 to 40 characters, which titles that differ only in case share.
 * It works in the nearest folder, from the named one up to that place's, that is a checkout or a game of its own, such as
 * a Git worktree, and is a task of that folder alone.
 */
export interface GameMcpTasks {
  /**
   * Resolve the Agent of a task's Session, created on first use.
   * @param directory - absolute path of an existing directory.
   * @param title - the task's title.
   * @returns the Session's live Agent, and whether the task starts over in a new Session.
   * @throws when the path is not absolute or not a directory, the title is unusable, or the Host cannot create or resume
   *   the Session, or have it work in the folder.
   */
  open(directory: string, title: string): Promise<GameMcpOpenedTask>
  /**
   * Find a task's Session without creating anything: neither a Session nor a game project.
   * @param directory - absolute path of an existing directory.
   * @param title - the task's title.
   * @returns the Session's live Agent, if there is one, and the titles of the calling agent's tasks there.
   * @throws as {@link open} does.
   */
  find(directory: string, title: string): Promise<GameMcpTaskSearch>
}

/** One call from a connected agent. */
export interface GameMcpCall {
  /** The calling agent. */
  readonly client: GameMcpClient
  /** Aborts when the agent cancels the call, its request closes, or the server stops. */
  readonly signal: AbortSignal
  /**
   * Absolute folders of the game projects that the agent named in `project`, in calls that succeeded, or created since
   * the Host started, the latest first. Agents of one application share them, so with several no folder is certain.
   */
  readonly projects: readonly string[]
  /**
   * Resolve the Agent of the Session through which the calling agent works in the game project that holds
   * `directory`: the game project registration that contains it, or a new one for the directory itself, and that
   * project's Session for this agent, or for this agent and `name`, created on first use. Agents that share one
   * connection, such as the subagents of one session, give different names to work in Sessions of their own.
   * @param directory - absolute path of an existing directory.
   * @param name - Session name of 1 to 40 characters, which names that differ only in case share; undefined picks
   *   the agent's unnamed Session.
   * @returns the Session's live Agent.
   * @throws when the path is not absolute or not a directory, the name is unusable, or the Host cannot create or
   *   resume the Session.
   */
  session(directory: string, name?: string): Promise<Agent>
  /** The Sessions of the tasks that the calling agent gives WASD Engine's own agent. */
  readonly tasks: GameMcpTasks
  /**
   * Ask the WASD Engine windows that may read a Session to show it, through the `game-mcp/reveal` event.
   * @param sessionId - Session to show.
   */
  reveal(sessionId: SessionId): void
}

/** The arguments and Agent of one prepared call, and the AI model the calling agent named in it. */
export interface GameMcpPreparedCall {
  /** Arguments the tool definition receives. */
  readonly args: JsonObject
  /** Agent the definition runs as; absent for a tool that needs no Session. */
  readonly agent?: Agent
  /**
   * The name of the AI model the calling agent says it is, as the call gave it, for a tool whose arguments take one;
   * the call's `game-mcp/tool-result` passes it on.
   */
  readonly model?: string
}

/** The content of a call, at once or later. */
export type GameMcpContentResult = Promise<readonly GameMcpContent[]> | readonly GameMcpContent[]

/**
 * A page where the user confirms what a call asked for, such as a purchase on the WASD Engine site, which the server
 * sends as a URL-mode elicitation to an agent whose client supports one.
 */
export interface GameMcpConfirmation {
  /** The page; an https address in production. */
  readonly url: string
  /** What the user confirms there, for the client to show with the page's host. */
  readonly message: string
}

/** One tool that the server offers to connected agents. */
export interface GameMcpTool {
  /** Name agents call: the provider id, an underscore, and letters, digits, `_`, or `-`, at most 64 characters. */
  readonly name: string
  /** The harness tool that runs each call; its description and parameters are offered unless overridden. */
  readonly definition: ToolDefinition
  /** Model-facing description offered instead of the definition's. */
  readonly description?: string
  /** JSON Schema of the arguments offered instead of the definition's parameters; an object schema. */
  readonly inputSchema?: JsonObject
  /** Other names that agents give the arguments, which `prepare` and the definition get under their own names. */
  readonly otherNames?: ArgumentNames
  /** Whether a call only reads state, which agents may use to skip approval prompts. */
  readonly readOnly?: boolean
  /** Also return the successful JSON object as MCP structuredContent when its JSON fits the result limit. */
  readonly structuredContent?: boolean
  /** Whether this tool spends the account's AI usage, as {@link GameMcpProvider.spendsUsage} says of a whole plugin's. */
  readonly spendsUsage?: boolean
  /**
   * Map one call's arguments to the definition's and choose the Agent it runs as. Absent, the definition receives
   * the arguments unchanged and runs without an Agent.
   * @param args - the agent's arguments.
   * @param call - the calling agent, cancellation, and the Session operations.
   * @returns the prepared call.
   * @throws an error whose message the agent receives as the tool's failure.
   */
  readonly prepare?: (args: JsonObject, call: GameMcpCall) => Promise<GameMcpPreparedCall>
  /**
   * Turn a successful call's canonical value into MCP content. Absent, the server renders the value with the
   * definition's `output.render` and sends its text blocks; image blocks then need this function.
   * @param value - the definition's canonical value.
   * @param args - the arguments the definition received.
   * @param exec - the execution the definition ran with.
   * @returns the result content, text first.
   */
  readonly content?: (value: JsonValue, args: JsonObject, exec: ToolRunContext) => GameMcpContentResult
  /**
   * Content to send after the message of a call whose definition failed, such as the screenshot of a check that
   * stopped the call. Absent, or when it fails, the failure is its message alone.
   * @param error - what the definition threw.
   * @param args - the arguments the definition received.
   * @returns the content, none for a failure that has nothing to add.
   */
  readonly failureContent?: (error: unknown, args: JsonObject) => GameMcpContentResult
  /**
   * The page where the user confirms what a successful call asked for. A client that declared URL-mode elicitation
   * gets the page as an elicitation and the call's content once the user answered; other clients get the content,
   * which names the page too.
   * @param value - the definition's canonical value.
   * @returns the page, or undefined when the call needs no confirmation.
   */
  readonly confirmation?: (value: JsonValue) => GameMcpConfirmation | undefined
}

/** What the provider of a game engine adds to the texts that connected agents read about making a new game. */
export interface GameMcpEngine {
  /**
   * When to make a new game with this engine although another engine is offered too, as words that follow "when", such
   * as `the user asks for Unreal Engine`; absent for the one engine that makes every other game.
   */
  readonly when?: string
  /**
   * What an agent does first in the folder of a new game, as an instruction without a final period, such as `write
   * project.godot`. The server instructions hold it, where every character counts.
   */
  readonly setup: string
  /**
   * How to start the game in the folder that `create_game_project` made: an instruction that can follow "When …," and
   * any further sentences, which the tool's result gives.
   */
  readonly newProject: string
  /**
   * Where an agent names the AI model it is, as sentences, for an agent that gave `create_game_project` no `model`;
   * absent when none of the engine's tools takes it.
   */
  readonly modelHint?: string
  /** Name of the tool that starts the game, such as `godot_run`. */
  readonly runTool: string
  /** Name of the tool that plays the game for the agent and shows it, such as `godot_play`. */
  readonly playTool: string
}

/** One game tool plugin as connected agents find it. */
export interface GameMcpProvider {
  /** Lowercase plugin id, such as `godot`; it prefixes the provider's tool names. */
  readonly id: string
  /** Display name, such as Godot. */
  readonly title: string
  /**
   * What the plugin's tools do and what they add to the user's game, in one or two sentences. The server instructions
   * list every provider's description under its id, and have to fit whole in 4,096 characters, the part that Claude Code
   * passes to its model, so keep it short; a `search_game_tools` call with a query or a plugin lists it too.
   */
  readonly description: string
  /**
   * The plugin's guide: how to get good results from its tools. `search_game_tools` with the provider's id and no query
   * returns it, and nothing else does: the server instructions hold no guide, and ask an agent to read a plugin's guide
   * before it uses the plugin's tools itself.
   */
  readonly instructions?: string
  /**
   * Whether the plugin's tools spend the AI usage of the WASD Engine account, as generations that the account service
   * prices do. A call of such a tool that fails because that usage is used up tells the agent why, that the tools of
   * other plugins keep working, and which page gets more usage (`usage-limit.ts`).
   */
  readonly spendsUsage?: boolean
  /** How a new game starts with the plugin's game engine; absent for a plugin of another kind. */
  readonly engine?: GameMcpEngine
  /** @returns the tools offered now; the list may change while the application starts or reconnects. */
  tools(): readonly GameMcpTool[]
  /**
   * Report the plugin's readiness.
   * @param signal - cancellation.
   * @returns the readiness now.
   */
  status(signal: AbortSignal): Promise<GameMcpProviderStatus>
}

/** The provider of WASD Engine's MCP server that offers one tool, as `gameMcp.toolOwner()` finds it. */
export interface GameMcpToolOwner {
  /** Id of the provider, such as `blender`. */
  readonly provider: string
  /** Display name of the provider, such as Blender. */
  readonly title: string
  /** The tool's name as connected agents call it, such as `blender_execute_python`. */
  readonly tool: string
}

/** One finished call of a provider's tool by a connected agent, as the `game-mcp/tool-result` event reports it. */
export interface GameMcpToolResult {
  /** Id of the provider that offers the tool, such as `blender`. */
  readonly provider: string
  /** Name the agent called, such as `blender_execute_python`. */
  readonly tool: string
  /** Arguments the tool definition received. */
  readonly args: JsonObject
  /** The calling agent. */
  readonly client: GameMcpClient
  /** Agent of the Session the call ran in; absent for a tool that needs no Session and for a call whose preparation failed. */
  readonly agent?: Agent
  /** The name of the AI model the calling agent says it is, as the call gave it; absent when the call named none. */
  readonly model?: string
  /**
   * The presentation metadata that the tool definition gives the call's value, which a Session's result carries as
   * `meta`; absent for an error result and for a definition that gives none or fails to make it.
   */
  readonly meta?: JsonValue
  /** Whether the agent received an error result. */
  readonly isError: boolean
  /**
   * Whether the call's signal aborted before the call ended with an error result: the agent cancelled the call, its
   * request closed, or the server stopped. A call that its tool's time limit ended is not cancelled.
   */
  readonly cancelled: boolean
  /**
   * The code of an error result's failure: `TOOL_TIMEOUT` when the tool's time limit ended the call, else the code of
   * the `HarnessError` that preparing or running the call threw; absent for a failure without a code.
   */
  readonly errorCode?: string
  /**
   * The message of an error result's failure, before the tool's `failureContent` and `finalizeContent`: that the tool's
   * time limit ended the call, else the message of the error that preparing or running the call threw; absent for a
   * result that is no error.
   */
  readonly errorMessage?: string
}

/** One game project that a connected agent created with `create_game_project`, as the `game-mcp/project-created` event reports it. */
export interface GameMcpProjectCreated {
  /** The calling agent. */
  readonly client: GameMcpClient
  /** Absolute path of the new game project's folder. */
  readonly path: string
  /** The name of the AI model the calling agent says it is, as the call gave it; absent when the call named none. */
  readonly model?: string
}

/**
 * Work of the game tools that stopping the Host would interrupt, one entry per source of the `game-mcp/activity`
 * waterfall, such as the tool calls of connected agents or the games of the library that run.
 */
export interface GameActivity {
  /** What the entry counts, such as `connected-agents`; logs name a source that keeps the Host busy by it. */
  readonly source: string
  /** Whether the work runs now. */
  readonly busy: boolean
  /** When the work last ran, in milliseconds since the epoch; absent when it has not run since the Host started. */
  readonly lastBusyAt?: number
}

/** The parameters shared by a Creator character and a rigged MakeHuman export. */
export interface HumanSpec {
  /** Portable asset name, unique in the project. */
  readonly name: string
  /** Defaults for appearance and wardrobe. */
  readonly preset: 'lead' | 'runner' | 'detective' | 'mechanic' | 'mentor' | 'director'
  /** Target assembly or export budget. */
  readonly quality: 'hero' | 'game' | 'crowd' | 'cinematic'
  /** Reproducible choice of face. */
  readonly seed: number
  /** Override the preset's body. */
  readonly gender?: 'male' | 'female'
  /** Apparent age in years. */
  readonly age?: number
  /** Iris color. */
  readonly eyes?: string
  /** Hair color. */
  readonly hair_color?: string
  /** Wardrobe style. */
  readonly outfit?: string
  /** Exact Creator preset name, when requested. */
  readonly metahuman_preset?: string
}

/** A finished rigged GLB and the credits that must travel with it. */
export interface MakeHumanResult {
  /** Absolute file written by Blender. */
  readonly path: string
  /** Bones in the armature. */
  readonly bones: number
  /** Facial expression shapes. */
  readonly expressions: number
  /** Triangles in all meshes. */
  readonly triangles: number
  /** Export size. */
  readonly bytes: number
  /** Attribution for assets that require it. */
  readonly credit?: string
  /** What the build changed beside the file, for the caller to pass on. */
  readonly note?: string
}

/**
 * Editor asset paths on success. Failures can rule out a safe retry with another creator by setting fallback to false.
 * With unsaved, only unsaved changes in the editor were in the way, which the agent can save. With taken, another character
 * has the name, in that folder of the project's assets.
 */
export type UnrealHumanResult =
  | { readonly ok: true; readonly character: string; readonly blueprint: string; readonly note?: string; readonly preset?: string }
  | { readonly ok: true; readonly mesh: string }
  | { readonly ok: false; readonly reason: string; readonly fallback?: boolean; readonly unsaved?: boolean; readonly taken?: string }

/** A character to make from drawings. */
export interface CharacterSpec {
  /** Portable asset name, unique in the project. */
  readonly name: string
  /** The character in words: build, face, clothes, colors, and art style. */
  readonly description: string
  /** Absolute path of a picture that shows the character. */
  readonly picture?: string
  /** Height in meters. */
  readonly height: number
  /** Target export budget. */
  readonly quality: 'game' | 'crowd'
  /** Whether it has a tail, which gets bones of its own. */
  readonly tail: boolean
  /** Whether it wears a cape that hangs free behind it, which gets bones of its own. */
  readonly cape: boolean
}

/** Where the files of a character go. */
export interface CharacterFiles {
  /** Absolute destination GLB in the project. */
  readonly glb: string
  /** The GLB's `res://` path, for whose import in a Godot project the settings are written beside it. */
  readonly resource?: string
  /**
   * Absolute destination JPEG of its picture, which shows the model from three sides, its face, and two poses. A file
   * that is there is replaced; a picture that cannot be written is left out.
   */
  readonly sheet: string
}

/** A finished rigged character. */
export interface MakeCharacterResult {
  /** Meters across the stretched arms, from front to back, and from the ground to the top. */
  readonly size: readonly [number, number, number]
  /** Bones in the armature. */
  readonly bones: number
  /** Triangles in the mesh. */
  readonly triangles: number
  /** Export size. */
  readonly bytes: number
  /** Which of its parts got bones of their own. */
  readonly parts: readonly ('tail' | 'cape')[]
  /** Ids of the models that made the drawings, as `x-image-model` names them. */
  readonly models: readonly string[]
  /** What the caller has to know about the model, as whole sentences. */
  readonly notes: readonly string[]
}

/** An image that one game tool has the image tools make for it. */
export interface DrawImageRequest {
  /** The complete description, which is sent as it is. */
  readonly prompt: string
  /** Absolute paths of the images to edit or to match, in the order in which the prompt refers to them. */
  readonly images: readonly string[]
  readonly aspectRatio: '16:9'
  readonly size: '2K'
  /** Whether the background is transparent. */
  readonly transparent: boolean
}

/** The finished image, or why the image service declined to make it, as its safety filters do. */
export type DrawImageResult =
  | {
    readonly ok: true
    readonly data: Buffer
    readonly format: 'png' | 'jpeg' | 'webp'
    /** Id of the model that made it. */
    readonly model: string
  }
  | { readonly ok: false; readonly reason: string }

/**
 * Images that the image plugin makes for the tools of other game plugins, such as the drawings of a character. The
 * service is there only while the user has images on, so a tool that needs them comes and goes with it.
 */
export interface GameImages {
  /**
   * Make one image. The signed-in account pays for it, and it shares the places, the waits, and the retries of the image
   * tool's own calls. A tool call that got the service goes on drawing when the user turns images off meanwhile.
   * @param request - the image.
   * @param signal - cancels the request; an image that arrived by then still comes back.
   * @returns the image, or why the image service declined it.
   * @throws the image tool's own error and code for any other failure, such as `IMAGE_USAGE_LIMIT`.
   */
  draw(request: DrawImageRequest, signal: AbortSignal): Promise<DrawImageResult>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Images for the tools of other game plugins, while the user has images on. */
    gameImages: GameImages
  }

  interface Events {
    /**
     * Make a rigged character from drawings that the image plugin makes and the host's Blender worker turns into a
     * model. The same request again goes on with the drawings that an earlier one left. It rejects while the user has
     * images off.
     * @mode serial
     * @param files - where its files go.
     * @param spec - the requested character.
     * @param exec - the original tool call, including its cancellation and Session.
     * @returns the model's measurements once its files are there, absent without a Blender provider.
     */
    'game-mcp/make-character'(files: CharacterFiles, spec: CharacterSpec, exec: ToolRunContext): Promise<MakeCharacterResult | undefined>
    /**
     * Ask whether the host's Blender worker can build a MakeHuman model, before a project gets the add-on for one.
     * @mode serial
     * @param signal - cancels the question, which waits while Blender is still being installed.
     * @returns true once it can, absent without a Blender provider; rejects when Blender could not be installed.
     */
    'game-mcp/check-make-human'(signal: AbortSignal): Promise<true | undefined>
    /**
     * Build a rigged MakeHuman model through the host's Blender worker.
     * @mode serial
     * @param path - absolute destination GLB in the project.
     * @param engine - import target.
     * @param spec - the requested character.
     * @param exec - the original tool call, including its cancellation and Session.
     * @returns the exported file and rig details, absent without a Blender provider.
     */
    'game-mcp/make-human'(path: string, engine: 'godot' | 'unreal', spec: HumanSpec, exec: ToolRunContext): Promise<MakeHumanResult | undefined>
    /**
     * Ask whether an Unreal project can take a rigged GLB, before one is built for it. Nothing of the project changes.
     * @mode serial
     * @param projectDir - absolute Unreal project directory.
     * @param name - asset name of the requested character.
     * @param built - whether the GLB is there already, after an import that failed or was cut off; what that import left in
     *   the project is then no reason against it.
     * @param convert - whether the user agreed to convert a project of an older Unreal Engine.
     * @param signal - cancels the question.
     * @returns the folder of the project's assets that has the name already, such as `/Game/People/Ari`; undefined once the
     *   project can take the GLB, also without an Unreal provider. Rejects with any other reason against it, such as a
     *   conversion that the user has not agreed to.
     */
    'game-mcp/check-unreal-human'(projectDir: string, name: string, built: boolean, convert: boolean, signal: AbortSignal): Promise<string | undefined>
    /**
     * Create and assemble a MetaHuman or import a rigged GLB through the project's Unreal editor. An import that did not
     * succeed and an assembly that was stopped leave nothing that stands in the way of the same call.
     * @mode serial
     * @param projectDir - absolute Unreal project directory.
     * @param spec - the requested character.
     * @param glb - absolute path for import, absent for MetaHuman Creator.
     * @param convert - whether the user agreed to convert a project of an older Unreal Engine.
     * @param signal - cancels the editor operation.
     * @returns the created assets or reason, absent without an Unreal provider. After a cancellation it settles only once
     *   the editor is done with the project, and an import that the editor finished by then resolves.
     */
    'game-mcp/unreal-human'(projectDir: string, spec: HumanSpec, glb: string | undefined, convert: boolean, signal: AbortSignal): Promise<UnrealHumanResult | undefined>
    /**
     * Collect the work of the game tools that stopping the Host would interrupt, as the Desktop app's automatic
     * update restart reads it through `ctx.gameMcp.activity()` before it restarts the app: each listener puts its own
     * entries before the entries of `next()`. This package adds the tool calls of connected agents (`connected-agents`).
     * @mode waterfall
     * @param next - the entries of the remaining listeners.
     */
    'game-mcp/activity'(next: () => Promise<readonly GameActivity[]>): Promise<readonly GameActivity[]>
    /**
     * A connected agent's call of a provider tool finished, after its result was made; `search_game_tools`,
     * `create_game_project`, a refused call, and a call of an unknown tool do not emit it.
     * @mode emit
     * @param result - the provider, tool, arguments, calling agent, Session, named model, the value's metadata, whether
     *   the call failed or was cancelled, and the failure's code and message.
     */
    'game-mcp/tool-result'(result: GameMcpToolResult): void
    /**
     * A connected agent's `create_game_project` created a game project, before the agent receives the result; a call
     * that created none does not emit it.
     * @mode emit
     * @param created - the calling agent, the new folder, and the model the agent named.
     */
    'game-mcp/project-created'(created: GameMcpProjectCreated): void
    /**
     * Ask which game engine the user picked for a game project, which the window shows when the user starts to develop
     * the game. The first listener that knows it answers.
     * @mode serial
     * @param projectDir - absolute project folder.
     * @returns the engine's id, such as `unreal`, or undefined when the listener knows of no pick.
     */
    'game-mcp/project-engine'(projectDir: string): Promise<string | undefined>
  }
}
