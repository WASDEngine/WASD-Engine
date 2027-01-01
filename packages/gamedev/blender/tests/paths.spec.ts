/**
 * The path arguments of the Blender tools: `PATH_ARGUMENTS`, by which the server and the Host find the paths to make
 * absolute, names every argument that a tool declares as a path, at any depth, and no other text.
 */
import { expect, it } from 'vitest'
import { z } from 'zod'
import { MadeHereFiles } from '@deepseek-ai/dsh-game-mcp/kit'
import { ModelHandOvers } from '../src/model-uploads.ts'
import { SourceCopies } from '../src/models.ts'
import { PATH_ARGUMENTS, PATH_MAX } from '../src/paths.ts'
import { blenderTools } from '../src/tools.ts'

const unused = (): Promise<never> => Promise.reject(new Error('no tool runs in this spec'))

const tools = blenderTools({
  call: unused, takeNotes: () => [], stopWorker: unused, dataRoot: '/data', requestTimeoutMs: 600_000, maxTimeoutMs: 870_000,
}, { run: unused, runAndRead: unused }, {
  executePreviewEdge: 512, executePreviewMaxEdge: 768, modelTimeoutMs: 300_000, modelPictureEdge: 384, sheetMaxPixels: 1_150_000,
  modelUploads: false,
}, new SourceCopies(), new ModelHandOvers('/data', new MadeHereFiles('')))

/** The part of a JSON Schema that this spec reads. */
interface Schema {
  readonly type?: string
  readonly minLength?: number
  readonly maxLength?: number
  readonly items?: Schema
  readonly properties?: Readonly<Record<string, Schema>>
}

/** Collect the names of the arguments that hold a path or a list of them, and those of every other text, below `schema`. */
function texts(schema: Schema, name: string, paths: Set<string>, others: Set<string>): void {
  if (schema.type === 'string') (schema.minLength === 1 && schema.maxLength === PATH_MAX ? paths : others).add(name)
  if (schema.items !== undefined) texts(schema.items, name, paths, others)
  for (const [key, property] of Object.entries(schema.properties ?? {})) texts(property, key, paths, others)
}

it('names every path argument of the tools, and no argument that holds other text', () => {
  const [paths, others] = [new Set<string>(), new Set<string>()]
  for (const tool of tools) texts(z.toJSONSchema(z.object(tool.input), { io: 'input' }) as Schema, tool.name, paths, others)
  expect([...paths].sort()).toEqual([...PATH_ARGUMENTS].sort())
  expect(others.size).toBeGreaterThan(5)
  expect([...others].filter(name => PATH_ARGUMENTS.includes(name))).toEqual([])
})
