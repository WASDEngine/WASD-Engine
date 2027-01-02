/** What a call for a set or a single file asks for: the two forms, the refusals of any other, and the names and paths of each form. */
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { JsonObject } from '../src/provider.ts'
import { setCallFile, setCallFileName, setCallNames, setCallPaths, setCallRequest, withoutEmpty, type SetCallArguments } from '../src/set-call.ts'

interface Item { readonly path: string; readonly prompt: string }

const ITEM: Item = { path: 'a.png', prompt: 'a coin' }

describe('withoutEmpty', () => {
  it('leaves out empty texts and lists, and keeps every other value', () => {
    expect(withoutEmpty<Record<string, unknown>>({ items: [], folder: '', prompt: 'x', images: ['a.png'], replace: false, margin: 0 }))
      .toEqual({ prompt: 'x', images: ['a.png'], replace: false, margin: 0 })
  })
})

describe('setCallRequest', () => {
  const request = (args: SetCallArguments<Item>) => setCallRequest(args, 'image', 2, message => new TypeError(message))

  it('takes the items of a set, or the prompt and path of a single file', () => {
    expect(request({ items: [ITEM, ITEM] })).toEqual({ items: [ITEM, ITEM] })
    expect(request({ prompt: 'a coin', path: 'a.png' })).toEqual({ prompt: 'a coin', path: 'a.png' })
  })

  it.each<[SetCallArguments<Item>, string]>([
    [{}, 'Pass items for a set, or prompt and path for a single image.'],
    [{ prompt: 'a coin' }, 'Pass path, the file to write, with prompt.'],
    [{ path: 'a.png' }, 'Pass prompt, what the image is, with path.'],
    [{ items: [ITEM], prompt: 'flat icons' }, 'Pass items for a set, or prompt and path for a single image, not both. Words for every image of a '
      + 'set go in style, and the folder of its paths in folder.'],
    [{ items: [ITEM, ITEM, ITEM] }, 'items must hold 1 to 2 images; it holds 3.'],
  ])('refuses %j with what to pass', (args, message) => {
    expect(() => request(args)).toThrow(new TypeError(message))
  })
})

describe('setCallNames', () => {
  const NAMES = { items: ['sounds'], 'items.path': ['file'], prompt: ['description'], path: ['output'], style: ['look'] }

  it('has no other name for a single file\'s prompt and path in a call for a set', () => {
    const names = setCallNames(NAMES)
    const of = (args: JsonObject) => typeof names === 'function' ? names(args) : names
    expect(of({ description: 'a coin', output: 'a.png', items: [], sounds: '' })).toEqual(NAMES)
    const { prompt: _prompt, path: _path, ...ofSet } = NAMES
    expect(of({ items: [{ ...ITEM }], description: 'icons of a fantasy game' })).toEqual(ofSet)
    expect(of({ sounds: [{ ...ITEM }], output: 'audio' })).toEqual(ofSet)
  })
})

describe('setCallPaths', () => {
  it('names the paths of a call, its path in its folder when it has one, and those of files that it only reads', () => {
    const paths = (args: object) => {
      const { names, read, inFolder } = setCallPaths(args, ['sheet', 'images'], ['images'])
      return [names, read, inFolder].map(set => [...set ?? []])
    }
    expect(paths({ items: [ITEM], folder: 'art' })).toEqual([['folder', 'path', 'sheet', 'images'], ['images'], ['path']])
    expect(paths({ items: [ITEM], folder: '' })).toEqual([['folder', 'path', 'sheet', 'images'], ['images'], []])
    expect(paths({ items: [ITEM] })).toEqual([['folder', 'path', 'sheet', 'images'], ['images'], []])
  })
})

describe('the file of a call', () => {
  const named = (path: string): Promise<string> => Promise.resolve(`tool: ${path}`)

  it('starts from the folder, by its path and by its name in messages, unless its path names its place', async () => {
    const folder = resolve('/game/art')
    expect(await setCallFile(folder, 'ui/coin.png', named)).toBe(join(folder, 'ui', 'coin.png'))
    expect(await setCallFile(undefined, 'coin.png', named)).toBe('tool: coin.png')
    expect(setCallFileName('res://art/', 'ui/coin.png')).toBe('res://art/ui/coin.png')
    expect(setCallFileName(undefined, 'coin.png')).toBe('coin.png')
    for (const path of ['res://coin.png', '~/coin.png', '//host/share/coin.png', resolve('/coin.png')]) {
      expect(await setCallFile(folder, path, named)).toBe(`tool: ${path}`)
      expect(setCallFileName('art', path)).toBe(path)
    }
  })
})
