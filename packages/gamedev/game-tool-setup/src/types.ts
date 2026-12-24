/**
 * Wire types of the `toolSetup` Remote: the tools that WASD Engine downloads and installs by itself, and how far each
 * one is.
 * @module @deepseek-ai/dsh-game-tool-setup/types
 */

/**
 * A tool of the set-up, in the order that the window lists them: Blender, the game engines that the user chose,
 * MakeHuman, which makes people, and the libraries of character animations.
 */
export type ToolSetupId = 'blender' | 'godot' | 'unreal' | 'makehuman' | 'animations'

/**
 * How far a tool is: `waiting` for the tools before it, `downloading`, `installing` once its download arrived, `ready`,
 * and `failed` when its last installation stopped with {@link ToolSetupItem.message}.
 */
export type ToolSetupState = 'waiting' | 'downloading' | 'installing' | 'ready' | 'failed'

/** The calls of agents' tools that wait while a tool of the set-up is not ready. */
export interface ToolSetupCalls {
  /** How the names of the called tools start, as a Session calls them. */
  readonly prefix: string
  /** Only calls whose arguments name one of these wait; absent, every call of those tools does. */
  readonly naming?: readonly string[]
}

/** One tool of the set-up as the window shows it. */
export interface ToolSetupItem {
  /** The tool. */
  readonly id: ToolSetupId
  /** How far it is. */
  readonly state: ToolSetupState
  /** Bytes of its download that arrived, those of earlier attempts included. */
  readonly receivedBytes: number
  /**
   * Size of its download: absent before it is known, and for a tool that was there before this app installed anything.
   */
  readonly totalBytes?: number
  /** Why the last installation stopped, while `failed`. */
  readonly message?: string
  /**
   * Set while `failed` because its server has another file than the one that this version of WASD Engine expects: only the
   * user's Try again and the next start of the app download it again, and an update of WASD Engine expects the new file.
   */
  readonly wrongFile?: true
  /** The calls that wait for it: those that any of these describes. */
  readonly calls: readonly ToolSetupCalls[]
}

/** Every tool of the set-up on this computer. */
export interface ToolSetupView {
  /** The tools, in {@link ToolSetupId} order; without those that nothing installs here. */
  readonly items: readonly ToolSetupItem[]
}
