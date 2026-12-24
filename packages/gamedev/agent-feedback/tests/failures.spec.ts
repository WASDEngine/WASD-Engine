/** The closed list of failure codes a usage report names, and what counts as `other`. */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TOOL_ABORTED, TOOL_ABORTED_BEFORE_DISPATCH } from '@deepseek-ai/dsh-tools'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { FAILURE_CODES, OTHER_FAILURE, failureCode } from '../src/failures.ts'

const PACKAGES = fileURLToPath(new URL('../../..', import.meta.url))
const LIST = fileURLToPath(new URL('../src/failures.ts', import.meta.url))

/** The TypeScript files under a source folder. */
function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/u.test(entry.name) ? [path] : []
  })
}

/** Every quoted word of capitals, digits, and underscores in the packages' sources, except in the list's own file. */
function quotedCodes(): Set<string> {
  const codes = new Set<string>()
  for (const group of readdirSync(PACKAGES, { withFileTypes: true })) {
    if (!group.isDirectory()) continue
    for (const pkg of readdirSync(join(PACKAGES, group.name), { withFileTypes: true })) {
      const src = join(PACKAGES, group.name, pkg.name, 'src')
      if (!pkg.isDirectory() || !existsSync(src)) continue
      for (const file of sourceFiles(src)) {
        if (file === LIST) continue
        for (const [, code] of readFileSync(file, 'utf8').matchAll(/['"`]([A-Z][A-Z0-9_]*)['"`]/gu)) {
          if (code !== undefined) codes.add(code)
        }
      }
    }
  }
  return codes
}

const CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u
/** An error whose code no result names, because it is no `HarnessError`: its failures count as `other`. */
const UNNAMED = 'BlenderSetupError'

/** A node with every node below it. */
function nodes(root: ts.Node): ts.Node[] {
  const found = [root]
  for (const node of found) ts.forEachChild(node, (child) => { found.push(child) })
  return found
}

/** The codes that a piece of source spells out. */
function spelled(root: ts.Node): string[] {
  return nodes(root).flatMap(node => ts.isStringLiteralLike(node) && CODE.test(node.text) ? [node.text] : [])
}

/**
 * The codes that the game packages make their coded errors with: a `HarnessError`, a class that extends it, and one whose
 * constructor takes a `code`, such as the window's `AssetDrawError`, whose code the asset tools pass on.
 */
function raisedCodes(): Set<string> {
  const packages = join(PACKAGES, 'gamedev')
  const sources = readdirSync(packages).map(name => join(packages, name, 'src')).filter(existsSync).flatMap(sourceFiles)
  const all = sources.flatMap(file => nodes(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)))
  const classes = new Map(all.flatMap(node => ts.isClassDeclaration(node) && node.name !== undefined ? [[node.name.text, node]] : []))
  const isCoded = (name: string | undefined): boolean => {
    if (name === undefined || name === UNNAMED) return false
    if (name === 'HarnessError') return true
    const members = classes.get(name)?.members ?? []
    return members.some(member => ts.isConstructorDeclaration(member) && member.parameters.some(({ name }) => name.getText() === 'code'))
      || isCoded(classes.get(name)?.heritageClauses?.[0]?.types[0]?.expression.getText())
  }
  // Tables such as ASSET_ERROR, whose entries the calls name.
  const constants = new Map(all.flatMap(node =>
    ts.isVariableDeclaration(node) && node.initializer !== undefined && /^[A-Z][A-Z0-9_]*$/u.test(node.name.getText())
      ? [[node.name.getText(), spelled(node.initializer)]] : []))
  return new Set(all.flatMap((node) => {
    if (!ts.isNewExpression(node) && !(ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.SuperKeyword)) return []
    const made = ts.isNewExpression(node) ? node.expression.getText() : ts.findAncestor(node, ts.isClassDeclaration)?.name?.text
    if (!isCoded(made)) return []
    return (node.arguments ?? []).flatMap(argument => [
      ...spelled(argument), ...nodes(argument).flatMap(part => ts.isIdentifier(part) ? constants.get(part.text) ?? [] : []),
    ])
  }))
}

describe('the failure codes', () => {
  it('names each code once, as a code is written, and never a cancellation', () => {
    expect(new Set(FAILURE_CODES).size).toBe(FAILURE_CODES.length)
    for (const code of FAILURE_CODES) expect(code).toMatch(/^[A-Z][A-Z0-9_]{0,63}$/u)
    expect(FAILURE_CODES).not.toContain(TOOL_ABORTED)
    expect(FAILURE_CODES).not.toContain(TOOL_ABORTED_BEFORE_DISPATCH)
  })

  it('keeps a listed code and counts any other value as other', () => {
    expect(failureCode('SCRIPT_ERROR')).toBe('SCRIPT_ERROR')
    expect(failureCode('GODOT_TOO_MANY_RUNS')).toBe('GODOT_TOO_MANY_RUNS')
    for (const value of [undefined, '', 'script_error', 'SCRIPT_ERROR ', 'ACME_QUOTA_EXCEEDED', TOOL_ABORTED, 'other']) {
      expect(failureCode(value)).toBe(OTHER_FAILURE)
    }
  })

  // A code that a tool renames would otherwise count as `other` from then on, with the list naming the old one.
  it('lists only codes that the packages raise', () => {
    const raised = quotedCodes()
    expect(FAILURE_CODES.filter(code => !raised.has(code))).toEqual([])
  })

  // Until the list has it, a tool's new code counts as `other`, which tells the team nothing.
  it('lists every code that a game tool raises', () => {
    const raised = raisedCodes()
    // The scan reads each way in which the packages write a code: in the call, in a table, and in the browser half.
    for (const code of ['GAME_ADDON_CONFLICT', 'ASSET_ARGUMENT', 'ASSET_DRAW', 'WORKER_EXITED']) expect(raised).toContain(code)
    expect([...raised].filter(code => failureCode(code) === OTHER_FAILURE)).toEqual([])
  })
})
