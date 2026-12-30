/**
 * Types of the tasks that agents connected through WASD Engine's MCP server give WASD Engine's own agent: a connected
 * agent as the sender of a message, the note that WASD Engine's agent reads ahead of such a message, and the client view
 * of a task's Session.
 * @module @deepseek-ai/dsh-agent-tasks/types
 */
import type {} from '@deepseek-ai/dsh-llm/types'
import type {} from '@deepseek-ai/dsh-session-projection/types'
import type {} from '@deepseek-ai/dsh-typert-protocol'

/** An agent connected through WASD Engine's MCP server, as the server identified it. */
export interface ConnectedAgent {
  /** Lowercase id, such as `claude-code`. */
  readonly id: string
  /** Display name, such as Claude Code. */
  readonly title: string
}

/** A connected agent as the sender of a message in a Session. */
export interface ConnectedAgentPrincipal extends ConnectedAgent {
  readonly kind: 'connected-agent'
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** An agent connected through WASD Engine's MCP server, which works for the user. It only names a message's sender. */
    'connected-agent': ConnectedAgentPrincipal
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** What WASD Engine's agent reads ahead of a connected agent's message: who sends it and how to work on it. */
    'agent-task-note': { kind: 'agent-task-note' }
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** The connected agent that last gave this Session's agent a task or a message; null for every other Session. */
    agentTask: ConnectedAgent | null
  }
}
