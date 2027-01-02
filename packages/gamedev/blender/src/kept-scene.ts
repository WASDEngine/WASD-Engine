/**
 * The scene of a Blender worker that the server stops, such as after a while without calls: the worker saves it as a .blend
 * file before it stops, and the Session's next worker opens it again as it was, with unsaved changes, unused data, painted
 * images, add-ons, and what the model kit knows of the model being built. Checkpoints and what executed Python code kept
 * are lost with the process.
 */
import { z } from 'zod'
import { replyParser, type StateKeeping } from '@deepseek-ai/dsh-app-mcp'
import { clearedNames } from './tools.ts'

const parseReply = replyParser('Blender')

/** What the next worker needs, which is what `reopen_scene` takes, and what goes with the process: names, and tints of the model kit. */
const KeptSceneState = z.object({
  scene: z.record(z.string(), z.json()), cleared: z.array(z.string()), cleared_count: z.int(), lost_tints: z.int(),
})

/** What `keep_scene` answers, with the file's size; null when there is nothing to keep. */
const KeepReply = KeptSceneState.extend({ bytes: z.int() }).nullable()

const ReopenReply = z.object({
  file: z.string().nullable(), unsaved: z.boolean(), file_change: z.enum(['changed', 'gone']).nullable(),
})

/** What became of the scene's own file since the scene was opened from it or saved to it. */
const FILE_CHANGES = {
  changed: ' That file has changed since, and this is the scene from before: save_blend would replace the newer file, and open_blend opens it.',
  gone: ' That file is gone; save_blend writes it again.',
}

const SHARED = ' Agents that pass no project share this Blender, so the scene may be another agent\'s: new_scene starts an empty one, and '
  + 'project gives you a Blender of your own.'

/** Saves the scene of a worker that stops, and has the Session's next worker open it. */
export const SCENE_KEEPING: StateKeeping = {
  async save(request, directory) {
    const reply = parseReply(KeepReply, 'keep_scene', await request('keep_scene', { directory }))
    if (reply === null) return undefined
    const { bytes, ...state } = reply
    return { state, bytes }
  },
  async load(request, state, { shared }) {
    const { scene, cleared, cleared_count: clearedCount, lost_tints: lostTints } = KeptSceneState.parse(state)
    const { file, unsaved, file_change: change } = parseReply(ReopenReply, 'reopen_scene', await request('reopen_scene', scene))
    const changes = unsaved ? ', with the changes that it does not have yet' : ''
    const where = file === null ? '' : ` as ${file}${changes}`
    const tints = lostTints === 0 ? '' : ` Tints of the model whose where is a function are gone as well (${String(lostTints)}): call tint again for them.`
    return `Its scene was saved first and is open again${where}; its checkpoints are gone.${change === null ? '' : FILE_CHANGES[change]}`
      + `${shared ? SHARED : ''}${tints}${clearedNames(cleared, clearedCount)}`
  },
}
