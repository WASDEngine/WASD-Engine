/**
 * The game project folders that each connected agent's calls named since the Host started, so that a tool whose call
 * names none can tell where a relative path starts. Agents of one application, such as two windows of Claude Code, share
 * one identity, so an agent can have several folders at a time.
 * @module @deepseek-ai/dsh-game-mcp/src/agent-projects
 */
import { dirname, extname, isAbsolute, resolve } from 'node:path'
import { isNetworkPath } from './plugin-kit.ts'

/** Most folders kept for each agent. */
const MAX_FOLDERS = 20

/** Extensions of the files that a game tool takes in place of the folder that holds them. */
const PROJECT_FILES: ReadonlySet<string> = new Set(['.godot', '.uproject'])

/** The folders of the connected agents. */
export class AgentProjects {
  private readonly folders = new Map<string, readonly string[]>()

  /**
   * Remember that an agent works in a game project folder.
   * @param client - the agent's id.
   * @param project - the folder, or its project file, as a call named it. A relative path, which names no folder, and a
   *   path on another computer, which nothing here may open, are ignored.
   */
  used(client: string, project: string): void {
    if (!isAbsolute(project) || isNetworkPath(project)) return
    const folder = PROJECT_FILES.has(extname(project).toLowerCase()) ? dirname(project) : resolve(project)
    this.folders.set(client, [folder, ...this.of(client).filter(other => other !== folder)].slice(0, MAX_FOLDERS))
  }

  /**
   * The folders that an agent works in.
   * @param client - the agent's id.
   * @returns absolute folders, the one named last first, at most {@link MAX_FOLDERS}.
   */
  of(client: string): readonly string[] {
    return this.folders.get(client) ?? []
  }
}
