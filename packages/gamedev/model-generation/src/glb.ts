/**
 * What the JSON chunk of a finished model's GLB file says of its mesh: how many triangles it has and how large it is.
 * The file holds one scene with untransformed nodes, so the accessors' own bounds are the model's.
 * @module @deepseek-ai/dsh-model-generation/src/glb
 */
import { z } from 'zod'

/** Bytes before the first chunk's content: the file's header, 12, and the chunk's length and type, 8. */
const CONTENT_OFFSET = 20

const INDEX = z.number().int().min(0)
const POINT = z.tuple([z.number(), z.number(), z.number()])

const GltfJson = z.object({
  meshes: z.array(z.object({
    primitives: z.array(z.object({ attributes: z.object({ POSITION: INDEX }), indices: INDEX })),
  })).min(1),
  accessors: z.array(z.object({ count: INDEX, min: z.unknown().optional(), max: z.unknown().optional() })),
})

const BoundsJson = z.object({ min: POINT, max: POINT })

/** The triangles of a model, and its size in meters. */
export interface ModelFacts {
  readonly triangles: number
  readonly width: number
  readonly height: number
  readonly depth: number
}

/** The content of a GLB file's JSON chunk, or undefined when the file does not begin with one. */
function gltfJson(file: Buffer): unknown {
  if (file.byteLength < CONTENT_OFFSET || file.toString('latin1', 0, 4) !== 'glTF' || file.toString('latin1', 16, 20) !== 'JSON') return undefined
  try {
    const content: unknown = JSON.parse(file.toString('utf8', CONTENT_OFFSET, CONTENT_OFFSET + file.readUInt32LE(12)))
    return content
  } catch (_notJson) {
    // The file is what the API made, by its SHA-256, so it is saved all the same, without these facts in the result.
    return undefined
  }
}

/**
 * Read the triangles and the size of a model.
 * @param file - the GLB file's bytes.
 * @returns the facts, or undefined when the file does not hold them the way the API writes its models.
 */
export function modelFacts(file: Buffer): ModelFacts | undefined {
  const { data: gltf } = GltfJson.safeParse(gltfJson(file))
  if (gltf === undefined) return undefined
  const primitives = gltf.meshes.flatMap(mesh => mesh.primitives)
  const bounds = primitives.map(primitive => BoundsJson.safeParse(gltf.accessors[primitive.attributes.POSITION]).data)
  const corners = primitives.map(primitive => gltf.accessors[primitive.indices]?.count)
  if (!bounds.every(found => found !== undefined) || !corners.every(count => count !== undefined)) return undefined
  const side = (axis: 0 | 1 | 2): number => {
    return Math.max(...bounds.map(({ max }) => max[axis])) - Math.min(...bounds.map(({ min }) => min[axis]))
  }
  return { triangles: Math.round(corners.reduce((sum, count) => sum + count, 0) / 3), width: side(0), height: side(1), depth: side(2) }
}
