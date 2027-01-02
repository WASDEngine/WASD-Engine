/** What the server asks a Blender worker that stops and the one after it, and what it tells the Session about the scene between them. */
import { describe, expect, it } from 'vitest'
import type { JsonObject, WorkerRequest } from '@deepseek-ai/dsh-app-mcp'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { SCENE_KEEPING } from '../src/kept-scene.ts'

/** Answers every request with `reply` and records the requests. */
function worker(reply: JsonValue) {
  const requests: [string, JsonObject][] = []
  const request: WorkerRequest = async (method, params) => {
    requests.push([method, params])
    return reply
  }
  return { request, requests }
}

const SCENE = {
  path: '/kept/scene.blend', file: null, file_state: null, unsaved: true, objects: 3, unused: { materials: ['Unused'] }, model: null, addons: [], modules: [],
}

describe('SCENE_KEEPING', () => {
  it('has the worker save its scene in the folder, and keeps what the next worker needs with the names that go', async () => {
    const { request, requests } = worker({ scene: SCENE, bytes: 1234, cleared: ['height'], cleared_count: 1, lost_tints: 2 })
    await expect(SCENE_KEEPING.save(request, '/kept')).resolves.toEqual({
      state: { scene: SCENE, cleared: ['height'], cleared_count: 1, lost_tints: 2 }, bytes: 1234,
    })
    expect(requests).toEqual([['keep_scene', { directory: '/kept' }]])
  })

  it('keeps nothing of a worker whose scene was never touched', async () => {
    await expect(SCENE_KEEPING.save(worker(null).request, '/kept')).resolves.toBeUndefined()
  })

  it.each([
    ['a scene that was never saved', null, true, [], 0, 'Its scene was saved first and is open again; its checkpoints are gone.'],
    ['a scene like its file', '/game/tower.blend', false, [], 0,
      'Its scene was saved first and is open again as /game/tower.blend; its checkpoints are gone.'],
    ['a scene that its file does not have', '/game/tower.blend', true, ['height', 'tower'], 2,
      'Its scene was saved first and is open again as /game/tower.blend, with the changes that it does not have yet; its checkpoints are gone. '
      + 'The names that execute_python had defined are gone: height, tower.'],
  ])('has the next worker open %s, and says what is there again and what is gone', async (_what, file, unsaved, cleared, count, told) => {
    const { request, requests } = worker({ file, unsaved, file_change: null })
    const scene = { ...SCENE, file, unsaved }
    const state = { scene, cleared, cleared_count: count, lost_tints: 0 }
    await expect(SCENE_KEEPING.load(request, state, { shared: false })).resolves.toBe(told)
    expect(requests).toEqual([['reopen_scene', scene]])
  })

  it.each([
    ['a file that changed meanwhile', { file_change: 'changed' }, 0, false,
      ' That file has changed since, and this is the scene from before: save_blend would replace the newer file, and open_blend opens it.'],
    ['a file that is gone', { file_change: 'gone' }, 0, false, ' That file is gone; save_blend writes it again.'],
    ['tints that only the worker knew', { file_change: null }, 2, false,
      ' Tints of the model whose where is a function are gone as well (2): call tint again for them.'],
    ['a scene that may be another agent\'s', { file_change: null }, 0, true,
      ' Agents that pass no project share this Blender, so the scene may be another agent\'s: new_scene starts an empty one, and project gives you '
      + 'a Blender of your own.'],
  ])('tells of %s', async (_what, reply, lostTints, shared, told) => {
    const { request } = worker({ file: '/game/tower.blend', unsaved: false, ...reply })
    await expect(SCENE_KEEPING.load(request, { scene: SCENE, cleared: [], cleared_count: 0, lost_tints: lostTints }, { shared }))
      .resolves.toBe(`Its scene was saved first and is open again as /game/tower.blend; its checkpoints are gone.${told}`)
  })
})
