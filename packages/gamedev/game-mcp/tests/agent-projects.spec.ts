/** The game project folders that each connected agent's calls named: their order, their limit, and the values that name none. */
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AgentProjects } from '../src/agent-projects.ts'

const [ZOMBIES, FROGS] = [resolve('/games/zombies'), resolve('/games/frogs')]

describe('AgentProjects', () => {
  it('keeps each agent\'s folders once, the one named last first', () => {
    const projects = new AgentProjects()
    expect(projects.of('claude-code')).toEqual([])
    for (const folder of [ZOMBIES, FROGS, ZOMBIES]) projects.used('claude-code', folder)
    projects.used('codex', FROGS)
    expect(projects.of('claude-code')).toEqual([ZOMBIES, FROGS])
    expect(projects.of('codex')).toEqual([FROGS])
  })

  it('takes the folder of a project file', () => {
    const projects = new AgentProjects()
    projects.used('claude-code', join(ZOMBIES, 'project.godot'))
    projects.used('claude-code', join(FROGS, 'Frogs.uproject'))
    projects.used('claude-code', `${ZOMBIES}/.`)
    expect(projects.of('claude-code')).toEqual([ZOMBIES, FROGS])
  })

  it('ignores a relative path and a folder on another computer', () => {
    const projects = new AgentProjects()
    for (const project of ['', 'zombies', '//host/share/game', '\\\\host\\share\\game']) projects.used('claude-code', project)
    expect(projects.of('claude-code')).toEqual([])
  })

  it('keeps the 20 folders named last', () => {
    const projects = new AgentProjects()
    for (let index = 0; index < 25; index++) projects.used('claude-code', resolve(`/games/${String(index)}`))
    expect(projects.of('claude-code')).toHaveLength(20)
    expect(projects.of('claude-code')[0]).toBe(resolve('/games/24'))
    expect(projects.of('claude-code')).not.toContain(resolve('/games/4'))
  })
})
