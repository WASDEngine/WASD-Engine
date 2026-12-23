import { describe, expect, it } from 'vitest'
import { buildsFolderOf, rebuiltPlugins } from '../src/unreal-plugins.ts'

const encode = (text: string): Uint8Array => new TextEncoder().encode(text)
const utf16 = (text: string): Uint8Array => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])

const PLUGIN = '{ "Modules": [{ "Name": "Tool" }] }'
const RULES = 'public class Tool : ModuleRules { }'
/** A plugin with all of its source. */
const COMPLETE = { 'Tool.uplugin': PLUGIN, 'Source/Tool/Tool.Build.cs': RULES, 'Source/Tool/Private/Tool.cpp': '' }

type Files = Readonly<Record<string, string | Uint8Array | undefined>>

/** Whether the plugin in `Plugins/Tool`, of files with these texts, is built again; a file without a text cannot be read. */
async function rebuilt(files: Files, ignoresCase = false): Promise<boolean | undefined> {
  const texts = new Map(Object.entries(files).map(([path, text]) => [`Plugins/Tool/${path}`, typeof text === 'string' ? encode(text) : text]))
  const fold = (path: string): string => ignoresCase ? path.toLowerCase() : path
  const plugins = await rebuiltPlugins([...texts.keys()], path => Promise.resolve(texts.get(path)), fold)
  expect([...plugins.keys()].every(folder => folder === 'Plugins/Tool/Binaries/')).toBe(true)
  return plugins.get('Plugins/Tool/Binaries/')
}

describe('rebuiltPlugins', () => {
  it.each<[string, Files]>([
    ['with the source of its module', COMPLETE],
    ['with the source of each of its modules, one in a folder of a group and one in Objective-C++', {
      ...COMPLETE, 'Tool.uplugin': '{ "Modules": [{ "Name": "Tool" }, { "Name": "ToolEditor" }] }',
      'Source/Editor/ToolEditor/ToolEditor.Build.cs': '', 'Source/Editor/ToolEditor/ToolEditor.mm': '',
    }],
    ['whose .uplugin file has a byte order mark and commas before closing brackets', { ...COMPLETE, 'Tool.uplugin': '\uFEFF{ "Modules": [{ "Name": "Tool", },], }' }],
    ['whose .uplugin file is UTF-16, as Unreal Editor writes one that is not ASCII', {
      ...COMPLETE, 'Tool.uplugin': utf16('{ "CreatedBy": "Zoë", "Modules": [{ "Name": "Tool" }] }'),
    }],
    ['that says it did not come built', {
      ...COMPLETE, 'Tool.uplugin': '{ "Installed": false, "Modules": [{ "Name": "Tool" }] }', 'Source/Tool/Tool.Build.cs': 'bUsePrecompiled = false;',
    }],
  ])('is true of a plugin %s', async (_, files) => {
    expect(await rebuilt(files)).toBe(true)
  })

  it.each<[string, Files]>([
    ['without a Source folder', { 'Tool.uplugin': PLUGIN }],
    ['whose source is only headers', { 'Tool.uplugin': PLUGIN, 'Source/Tool/Tool.Build.cs': RULES, 'Source/Tool/Public/Tool.h': '' }],
    ['with the source of one of its two modules', { ...COMPLETE, 'Tool.uplugin': '{ "Modules": [{ "Name": "Tool" }, { "Name": "ToolEditor" }] }' }],
    ['whose code lies outside its module\'s folder', { 'Tool.uplugin': PLUGIN, 'Source/Tool/Tool.Build.cs': RULES, 'Source/Other/Tool.cpp': '' }],
    ['that says it is installed', { ...COMPLETE, 'Tool.uplugin': '{ "Installed": true, "Modules": [{ "Name": "Tool" }] }' }],
    ['with a module that uses precompiled files', { ...COMPLETE, 'Source/Tool/Tool.Build.cs': 'if (!bBuildAll) { bUsePrecompiled = true; }' }],
    ['that names no module', { ...COMPLETE, 'Tool.uplugin': '{ "CanContainContent": true }' }],
    ['whose .uplugin file is not JSON', { ...COMPLETE, 'Tool.uplugin': '<<<<<<< HEAD' }],
    ['with a .Build.cs file that cannot be read', { ...COMPLETE, 'Source/Tool/Tool.Build.cs': undefined }],
  ])('is false of a plugin %s, whose libraries nothing builds again', async (_, files) => {
    expect(await rebuilt(files)).toBe(false)
  })

  it('compares names as the file system does', async () => {
    const files = { 'Tool.uplugin': PLUGIN, 'source/tool/tool.build.cs': RULES, 'source/tool/tool.cpp': '' }
    expect(await rebuilt(files, true)).toBe(true)
    expect(await rebuilt(files)).toBe(false)
  })

  it('tells nothing of a plugin whose .uplugin file cannot be read, nor of one that was not asked for', async () => {
    expect(await rebuilt({ ...COMPLETE, 'Tool.uplugin': undefined })).toBeUndefined()
    const read: string[] = []
    const plugins = await rebuiltPlugins(['A/A.uplugin', 'B/B.uplugin'], (path) => {
      read.push(path)
      return Promise.resolve(encode(PLUGIN))
    }, path => path, new Set(['B/Binaries/']))
    expect([...plugins]).toEqual([['B/Binaries/', false]])
    expect(read).toEqual(['B/B.uplugin'])
  })
})

describe('buildsFolderOf', () => {
  it.each([
    ['Plugins/Tool/Binaries/Win64/UnrealEditor-Tool.dll', 'Plugins/Tool/Binaries/'],
    ['Plugins/Tool/Binaries/Mac/libUnrealEditor-Tool.dylib', 'Plugins/Tool/Binaries/'],
    ['Plugins/Tool/Binaries/Mac/UnrealEditor.modules', 'Plugins/Tool/Binaries/'],
    ['Plugins/Tool/Binaries/Mac/UnrealEditor-Tool.dylib.dSYM/Contents/Info.plist', 'Plugins/Tool/Binaries/'],
    ['Binaries/Mac/UnrealEditor-Race.dylib', 'Binaries/'],
    ['Plugins/Tool/Binaries/Win64/sound.dll', undefined],
    ['Plugins/Tool/Binaries/UnrealEditor.modules', undefined],
    ['Plugins/Tool/Binaries/ThirdParty/UnrealEditorBridge/bridge.dll', undefined],
    ['Plugins/Tool/Binaries/ThirdParty/Win64/UnrealEditor-Vendor.dll', undefined],
    ['Plugins/Tool/Source/UnrealEditor-Notes.txt', undefined],
  ])('is, for %s, %s', (path, folder) => {
    expect(buildsFolderOf(path)).toBe(folder)
  })
})
