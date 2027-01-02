/** Arguments that a call gives in another form than its tool declares, and the refusal of a call that lacks some. */
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineTool, type ToolDefinition, type ToolExecutionToken, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { asDeclared, takesOtherForms } from '../src/kit.ts'
import type { JsonObject } from '../src/provider.ts'

const SCHEMA: JsonObject = {
  type: 'object',
  properties: {
    subject: { type: 'string' },
    images: { type: 'array', items: { type: 'string' } },
    size: { type: 'string', enum: ['1k', 'full_size'] },
    count: { type: 'integer' },
    replace: { type: 'boolean' },
    items: {
      type: 'array',
      items: { type: 'object', properties: { prompt: { type: 'string' }, path: { type: 'string' }, size: { type: 'number' } } },
    },
    look: { type: 'object', properties: { color: { type: 'string' } } },
    shot: { oneOf: [{ type: 'boolean' }, { type: 'string' }] },
    data: {},
  },
  required: ['subject', 'images'],
}

const NAMES = { subject: ['name', 'topic'], images: ['urls', 'image'], 'items.path': ['file'], 'look.color': ['tint'] }

describe('asDeclared', () => {
  it('returns the same object for arguments in the form of the schema, and for those that it does not know', () => {
    const args: JsonObject = {
      subject: 'knight', images: ['1#2'], size: '1k', count: 3, replace: false, items: [{ prompt: 'a', path: 'b', size: 2 }],
      look: { color: 'red' }, shot: 'x', data: null, other: '["a"]',
    }
    expect(asDeclared(args, SCHEMA, NAMES)).toBe(args)
    expect(args.items).toBe(asDeclared(args, SCHEMA, NAMES).items)
  })

  it('takes a missing argument from another name for it, in its place, also in objects and lists of objects', () => {
    const args: JsonObject = { topic: 'knight', count: 1, urls: ['a', 'b'], items: [{ file: 'x.png', prompt: 'x' }], look: { tint: 'red' } }
    const given = asDeclared(args, SCHEMA, NAMES)
    expect(given).toEqual({ subject: 'knight', count: 1, images: ['a', 'b'], items: [{ path: 'x.png', prompt: 'x' }], look: { color: 'red' } })
    expect(Object.keys(given)).toEqual(['subject', 'count', 'images', 'items', 'look'])
    expect(args).toHaveProperty('topic', 'knight')
  })

  it('takes the names that a tool has for the call', () => {
    const names = (args: JsonObject) => args.topic === undefined ? NAMES : { subject: ['topic'] }
    expect(asDeclared({ name: 'knight' }, SCHEMA, names)).toEqual({ subject: 'knight' })
    expect(asDeclared({ name: 'knight', topic: 'fox' }, SCHEMA, names)).toEqual({ name: 'knight', subject: 'fox' })
  })

  it('takes another name only for a value of the argument\'s type', () => {
    const names = { subject: ['ids', 'asset'], count: ['limit'], look: ['tint'] }
    expect(asDeclared({ ids: ['a', 'b'], asset: 'c' }, SCHEMA, names)).toEqual({ ids: ['a', 'b'], subject: 'c' })
    expect(asDeclared({ ids: ['a'], limit: '5' }, SCHEMA, names)).toEqual({ subject: 'a', count: 5 })
    const args: JsonObject = { ids: ['a', 'b'], limit: 'few', tint: 'red' }
    expect(asDeclared(args, SCHEMA, names)).toBe(args)
  })

  it('takes the likeliest name, and leaves both where the argument is there', () => {
    expect(asDeclared({ topic: 'b', name: 'a' }, SCHEMA, NAMES)).toEqual({ topic: 'b', subject: 'a' })
    expect(asDeclared({ subject: 'c', name: 'a' }, SCHEMA, NAMES)).toEqual({ subject: 'c', name: 'a' })
    expect(asDeclared({ title: 'a' }, SCHEMA, NAMES)).toEqual({ title: 'a' })
  })

  it('lends the value of another argument of the tool, after every other name had its turn', () => {
    const names = { work: ['name', 'subject'], subject: ['description', 'work'] }
    const schema: JsonObject = { type: 'object', properties: { work: { type: 'string' }, subject: { type: 'string' } } }
    expect(asDeclared({ subject: 'crates' }, schema, names)).toEqual({ work: 'crates', subject: 'crates' })
    expect(asDeclared({ description: 'crates' }, schema, names)).toEqual({ work: 'crates', subject: 'crates' })
    expect(asDeclared({ name: 'a', description: 'b' }, schema, names)).toEqual({ work: 'a', subject: 'b' })
    expect(asDeclared({}, schema, names)).toEqual({})
  })

  it('reads lists and objects from JSON text, and a single value as a list of one', () => {
    expect(asDeclared({ images: '["a", "b"]', items: '[{"prompt": "x", "size": "3"}]', look: '{"color": "red"}' }, SCHEMA))
      .toEqual({ images: ['a', 'b'], items: [{ prompt: 'x', size: 3 }], look: { color: 'red' } })
    expect(asDeclared({ images: 'a.png', items: { prompt: 'x' } }, SCHEMA)).toEqual({ images: ['a.png'], items: [{ prompt: 'x' }] })
    expect(asDeclared({ images: '[knight]', items: '{"prompt": "x"}' }, SCHEMA)).toEqual({ images: ['[knight]'], items: [{ prompt: 'x' }] })
  })

  it('reads texts, numbers, switches, and choices that are written differently', () => {
    expect(asDeclared({ subject: ['knight'], size: 'Full-Size', count: '12', replace: 'True' }, SCHEMA))
      .toEqual({ subject: 'knight', size: 'full_size', count: 12, replace: true })
    expect(asDeclared({ subject: 7, size: '1K' }, SCHEMA)).toEqual({ subject: '7', size: '1k' })
  })

  it('drops null for an argument that takes none', () => {
    expect(asDeclared({ subject: null, name: 'knight', images: null, count: null, shot: null, data: null, other: null }, SCHEMA, NAMES))
      .toEqual({ subject: 'knight', shot: null, data: null, other: null })
  })

  it('leaves what could mean several things, or nothing that the tool takes', () => {
    const args: JsonObject = {
      subject: ['a', 'b'], images: 5, size: '4k', count: 'many', replace: 'maybe', items: 'x', look: 'red', shot: 'true',
    }
    expect(asDeclared(args, SCHEMA, NAMES)).toBe(args)
  })
})

/** A tool that returns what it received, with a presenter and metadata that see the arguments too. */
function echo(): ToolDefinition {
  return defineTool({
    name: 'reference_save',
    description: 'Save images.',
    parameters: {
      subject: { type: 'string', required: true },
      images: { type: 'array', items: { type: 'string' }, required: true },
      note: { type: 'string' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => [{ type: 'text', text: `${args.subject}: ${JSON.stringify(value)}` }],
      presentationMeta: args => ({ count: args.images.length }),
    },
    isConcurrencySafe: args => args.images.length === 1,
    presentCall: args => ({ card: 'generic', kind: 'edit', title: args.subject }),
    presentResult: args => ({ card: 'generic', title: `${args.subject} saved` }),
    execute: args => args.note === 'fail' ? Promise.reject(new Error('The folder is read-only.')) : Promise.resolve({ ...args }),
  })
}

const exec: ToolRunContext = {
  callId: brandString<ToolCallId>('call'),
  rootCallId: brandString<ToolCallId>('call'),
  name: 'reference_save',
  arguments: {},
  signal: new AbortController().signal,
  token: Symbol('test') as ToolExecutionToken,
  deferContext() {},
  concludeTurn() {},
}

describe('takesOtherForms', () => {
  const tool = takesOtherForms(echo(), NAMES)

  it('gives every part of the tool the arguments as declared, and keeps what the agent reads of it', async () => {
    const args = { topic: 'knight', urls: 'a.png' }
    const value = { subject: 'knight', images: ['a.png'] }
    await expect(tool.execute(args, exec)).resolves.toEqual(value)
    expect(tool.output.render(args, value)).toEqual([{ type: 'text', text: `knight: ${JSON.stringify(value)}` }])
    expect(tool.output.presentationMeta?.(args, value)).toEqual({ count: 1 })
    expect(tool.isConcurrencySafe?.(args)).toBe(true)
    expect(tool.presentCall?.(args)).toMatchObject({ title: 'knight' })
    expect(tool.presentResult?.(args, { content: [], isError: false })).toMatchObject({ title: 'knight saved' })
    const { name, description, parameters } = echo()
    expect(tool).toMatchObject({ name, description, parameters })
  })

  it('names what a call holds in place of the arguments that it lacks', async () => {
    await expect(tool.execute({ folder: 'art', links: [], note: 'x', 'some text that is no name': 1 }, exec)).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      message: 'invalid arguments: missing required property "subject"; missing required property "images". reference_save has no argument folder, links.',
    })
    await expect(tool.execute({}, exec)).rejects.toThrow('missing required property "images". The call holds no arguments.')
    await expect(tool.execute({ note: 'x' }, exec)).rejects.toThrow(/missing required property "images"$/u)
  })

  it('adds nothing to the failure of a call that lacks no argument', async () => {
    await expect(tool.execute({ subject: 'a', images: [], note: 'fail', extra: 1 }, exec)).rejects.toThrow(/^The folder is read-only\.$/u)
  })

  it('needs none of the optional parts of a tool', () => {
    const bare = takesOtherForms({
      name: 'reference_save',
      description: 'Save images.',
      parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object' }, render: () => [] },
      execute: () => Promise.resolve({}),
    })
    expect(bare.isConcurrencySafe?.({})).toBe(false)
    expect(bare.presentCall?.({})).toBeUndefined()
    expect(bare.presentResult?.({}, { content: [], isError: false })).toBeUndefined()
    expect(bare.output).not.toHaveProperty('presentationMeta')
  })
})
