/**
 * The arguments of a call in the form that its tool declares. Agents give some of them in another form that can mean
 * only one thing: under another name, as JSON text, a single value for a list, a choice in other letter case, or `null`
 * for an argument that they leave out. A tool made with `defineTool` refuses such a call, and says only what is missing.
 * @module @deepseek-ai/dsh-game-mcp/src/given-arguments
 */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { JsonObject } from './provider.ts'

/**
 * Other names that agents give a tool's arguments, by the argument's own name, the likeliest first. A name that the tool
 * declares for another argument lends its value to both. The fields of an object, or of the objects in a list, stand
 * behind the name of their argument, as in `items.path`.
 */
export type OtherNames = Readonly<Record<string, readonly string[]>>

/** {@link OtherNames}, or what gives those of one call, from its arguments, for a tool whose calls take several forms. */
export type ArgumentNames = OtherNames | ((args: JsonObject) => OtherNames)

/** What agents also call `path`, the file that a tool writes. */
export const OUTPUT_PATH_NAMES: readonly string[] = ['output_path', 'output', 'file_path', 'file', 'filename', 'save_path']

/** Most undeclared arguments that a refusal names. */
const MAX_NAMED = 10

/** What a refusal repeats of an undeclared argument's name: a name, and no text that an agent put in its place. */
const ARGUMENT_NAME = /^[a-z][\w.-]{0,39}$/iu

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The list or the object that a text holds as JSON; undefined for any other value. */
function fromText(value: JsonValue): JsonValue[] | JsonObject | undefined {
  if (typeof value !== 'string' || !/^\s*[[{]/u.test(value)) return undefined
  let parsed: JsonValue
  try {
    parsed = JSON.parse(value) as JsonValue
  } catch (_noJson) {
    // SyntaxError: a text that only starts like JSON.
    return undefined
  }
  return Array.isArray(parsed) || isObject(parsed) ? parsed : undefined
}

/** Whether a value has the type that a schema names. */
function hasType(value: JsonValue, type: JsonValue | undefined): boolean {
  switch (type) {
    case 'array': return Array.isArray(value)
    case 'object': return isObject(value)
    case 'integer': return typeof value === 'number'
    default: return type === undefined || typeof value === type
  }
}

/** A choice without what agents write differently: letter case, and what stands between its words. */
function spelling(choice: string): string {
  return choice.toLowerCase().replaceAll(/[\s_-]+/gu, '')
}

function fittedText(value: JsonValue, choices: JsonValue | undefined): JsonValue {
  const single = Array.isArray(value) && value.length === 1 ? value[0] as JsonValue : value
  const text = typeof single === 'number' ? String(single) : single
  if (typeof text !== 'string') return value
  if (!Array.isArray(choices) || choices.includes(text)) return text
  const alike = choices.filter(choice => typeof choice === 'string' && spelling(choice) === spelling(text))
  return alike.length === 1 ? alike[0] as JsonValue : text
}

function fittedList(value: JsonValue, schema: JsonObject, names: OtherNames, path: string): JsonValue {
  const items = isObject(schema.items) ? schema.items : undefined
  const given = Array.isArray(value) ? value : fromText(value)
  const single = isObject(given) ? given : value
  const isItem = items?.type === 'object' ? isObject(single) : items?.type === 'string' && typeof single === 'string'
  let list = Array.isArray(given) ? given : undefined
  if (isItem) list ??= [single]
  if (list === undefined) return value
  const fit = items === undefined ? list : list.map(item => fitted(item, items, names, path))
  return list === value && fit.every((item, index) => item === list[index]) ? value : fit
}

function fittedObject(value: JsonValue, schema: JsonObject, names: OtherNames, path: string): JsonValue {
  const given = isObject(value) ? value : fromText(value)
  if (!isObject(given)) return value
  if (!isObject(schema.properties)) return given
  const { properties } = schema
  const schemaOf = (name: string): JsonObject | undefined => {
    const property = Object.hasOwn(properties, name) ? properties[name] : undefined
    return isObject(property) ? property : undefined
  }
  // `null` is a value only for a schema that names no type or that type.
  const fields = Object.entries(given).filter(([name, field]) => field !== null || [undefined, 'null'].includes(schemaOf(name)?.type as string | undefined))
  const lacks = (name: string): boolean => fields.every(field => field[0] !== name)
  const missing = Object.keys(properties).filter(lacks)
  const under = (name: string, declared: boolean): [string, JsonValue] | undefined => {
    const others = names[path + name]?.filter(other => Object.hasOwn(properties, other) === declared) ?? []
    return others.flatMap(other => fields.filter(field => field[0] === other))
      .find(field => hasType(fitted(field[1], schemaOf(name) ?? {}, names, `${path}${name}.`), schemaOf(name)?.type))
  }
  for (const name of missing) {
    const field = under(name, false)
    if (field !== undefined) field[0] = name
  }
  for (const name of missing.filter(lacks)) {
    const field = under(name, true)
    if (field !== undefined) fields.push([name, field[1]])
  }
  const fit = fields.map(([name, field]): [string, JsonValue] => {
    const property = schemaOf(name)
    return [name, property === undefined ? field : fitted(field, property, names, `${path}${name}.`)]
  })
  const unchanged = fit.length === Object.keys(given).length
    && fit.every(([name, field]) => Object.hasOwn(given, name) && given[name] === field)
  return unchanged ? given : Object.fromEntries(fit)
}

/** A value in the form of its schema, or the value itself when it has that form, or none that can mean only that. */
function fitted(value: JsonValue, schema: JsonObject, names: OtherNames, path: string): JsonValue {
  switch (schema.type) {
    case 'object': return fittedObject(value, schema, names, path)
    case 'array': return fittedList(value, schema, names, path)
    case 'string': return fittedText(value, schema.enum)
    case 'number':
    case 'integer': return typeof value === 'string' && /^\s*-?\d+(?:\.\d+)?\s*$/u.test(value) ? Number(value) : value
    case 'boolean': return typeof value === 'string' && /^(?:true|false)$/iu.test(value) ? value.toLowerCase() === 'true' : value
    default: return value
  }
}

/**
 * A call's arguments in the form that the tool's schema gives them. What could mean several things, or nothing that the
 * tool takes, stays as the agent gave it, for the tool to refuse.
 * @param args - the arguments as the agent gave them, which stay as they are.
 * @param schema - the JSON Schema of the tool's arguments.
 * @param names - other names of the arguments.
 * @returns the arguments; `args` itself when nothing had another form.
 */
export function asDeclared(args: JsonObject, schema: JsonObject, names: ArgumentNames = {}): JsonObject {
  const named = typeof names === 'function' ? names(args) : names
  return fittedObject(args, { ...schema, type: 'object' }, named, '') as JsonObject
}

/**
 * What a call that lacks arguments holds in their place, for its refusal: nothing, or arguments that the tool does not
 * have. Empty for a call that lacks none.
 */
function heldInstead(tool: string, given: JsonObject, schema: JsonObject): string {
  const { required } = schema
  if (!Array.isArray(required) || required.every(name => Object.hasOwn(given, name as string))) return ''
  const held = Object.keys(given)
  if (held.length === 0) return 'The call holds no arguments.'
  const properties = isObject(schema.properties) ? schema.properties : {}
  const foreign = held.filter(name => !Object.hasOwn(properties, name) && ARGUMENT_NAME.test(name)).slice(0, MAX_NAMED)
  return foreign.length === 0 ? '' : `${tool} has no argument ${foreign.join(', ')}.`
}

/**
 * A tool that takes its arguments also in another form ({@link asDeclared}), and whose refusal of a call that lacks some
 * names what the call holds instead.
 * @param definition - the tool, made with `defineTool`.
 * @param names - other names of its arguments.
 * @returns the tool with the same name, description, and parameters.
 */
export function takesOtherForms(definition: ToolDefinition, names: ArgumentNames = {}): ToolDefinition {
  // `defineTool` writes an object schema, and every provider's arguments are a JSON object.
  const schema = definition.parameters as JsonObject
  const declared = (args: unknown): JsonObject => asDeclared(args as JsonObject, schema, names)
  const { output } = definition
  return {
    ...definition,
    output: {
      ...output,
      render: (args, value) => output.render(declared(args), value),
      ...output.presentationMeta === undefined
        ? {}
        : { presentationMeta: (args, value) => output.presentationMeta?.(declared(args), value) as JsonValue },
    },
    async execute(args, exec) {
      const given = declared(args)
      try {
        return await definition.execute(given, exec)
      } catch (error) {
        // `defineTool` refuses a call that lacks arguments before the tool does anything.
        const instead = heldInstead(definition.name, given, schema)
        if (error instanceof Error && instead !== '') error.message = `${error.message}. ${instead}`
        throw error
      }
    },
    isConcurrencySafe: args => definition.isConcurrencySafe?.(declared(args)) === true,
    presentCall: args => definition.presentCall?.(declared(args)),
    presentResult: (args, result) => definition.presentResult?.(declared(args), result),
  }
}
