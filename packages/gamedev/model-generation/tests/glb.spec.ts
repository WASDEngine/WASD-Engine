/** What the plugin reads of a finished model's file, and the files that it reads nothing of. */
import { expect, it } from 'vitest'
import { modelFacts } from '../src/glb.ts'
import { glb, modelFile } from './fixtures.ts'

it('reads the triangles and the size of a model', () => {
  const file = modelFile({ triangles: 1_000, min: [-1, 0, -2], max: [1, 4, 2.5] })
  expect(modelFacts(file)).toEqual({ triangles: 1_000, width: 2, height: 4, depth: 4.5 })
})

it('reads nothing of a file that is not laid out as the API writes its models', () => {
  const whole = modelFile()
  const mesh = { meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }] }
  const files: Array<[string, Buffer]> = [
    ['an empty file', Buffer.alloc(0)],
    ['another file', Buffer.from('a text that is longer than the header of a model file')],
    ['a file cut off in its JSON', whole.subarray(0, 60)],
    ['a model without a mesh', glb(JSON.stringify({ meshes: [], accessors: [] }))],
    ['positions without bounds', glb(JSON.stringify({ ...mesh, accessors: [{ count: 3 }, { count: 3 }] }))],
    ['corners that are missing', glb(JSON.stringify({ ...mesh, accessors: [{ count: 3, min: [0, 0, 0], max: [1, 1, 1] }] }))],
  ]
  for (const [name, file] of files) expect(modelFacts(file), name).toBeUndefined()
})
