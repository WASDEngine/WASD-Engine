/** The Desktop app ships no part of a tool that it downloads: packaging leaves their folders out and stops at one that is there. */
import type { WriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { finished } from 'node:stream/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertNoDownloadedTool, assertNoDownloadedToolInApp, downloadedToolFolder, downloadedToolPart,
} from '../scripts/wasdengine-downloaded-tools.ts'

const builderRequire = createRequire(createRequire(import.meta.url).resolve('app-builder-lib/package.json'))
const { createPackageWithOptions } = builderRequire('@electron/asar') as {
  createPackageWithOptions: (source: string, destination: string, options: { readonly unpackDir?: string }) => Promise<WriteStream>
}

const PACKAGES = 'node_modules/@deepseek-ai'
/** What the plugin packages ship beside their tools: scripts, and the source of the Unreal Engine plugin. */
const SHIPPED = [
  `${PACKAGES}/dsh-blender/py/wasd_blender_worker.py`,
  `${PACKAGES}/dsh-blender/src/runtime.ts`,
  `${PACKAGES}/dsh-godot/package.json`,
  `${PACKAGES}/dsh-godot/runtime/wasd_harness.gd`,
  `${PACKAGES}/dsh-godot/src/templates.ts`,
  `${PACKAGES}/dsh-unreal/plugin/WASDEngine/WASDEngine.uplugin`,
  `${PACKAGES}/dsh-unreal/plugin/WASDEngine/Source/WASDEngine/Private/Module.cpp`,
]
const PYTHON = `${PACKAGES}/dsh-blender/runtime/darwin-arm64/python/bin/python3.13`
const RUNNER = `${PACKAGES}/dsh-godot/libgodot/darwin-arm64/godot_runner`
const TEMPLATE = `${PACKAGES}/dsh-godot/templates/web.zip`
const COMPILED = `${PACKAGES}/dsh-unreal/plugin/WASDEngine/Binaries/Mac/UnrealEditor-WASDEngine.dylib`

let root: string

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'wasd-downloaded-tools-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

/** Write files of these paths below the test's folder `name`, and return that folder. */
async function tree(name: string, paths: readonly string[]): Promise<string> {
  const folder = join(root, name)
  await mkdir(folder, { recursive: true })
  for (const path of paths) {
    await mkdir(join(folder, dirname(path)), { recursive: true })
    await writeFile(join(folder, path), path)
  }
  return folder
}

/** Write a packaged app whose `app.asar` holds these files of its `dsh` tree; those below `unpackDir` stay on disk. */
async function packagedApp(paths: readonly string[], unpackDir?: string): Promise<string> {
  const source = await tree('source', paths.map(path => `dsh/${path}`))
  const app = await tree('app', ['WASD Engine.app/Contents/Resources/icon.icns'])
  const archive = join(app, 'WASD Engine.app', 'Contents', 'Resources', 'app.asar')
  const stream = await createPackageWithOptions(source, archive, unpackDir === undefined ? {} : { unpackDir })
  if (!stream.closed) await finished(stream)
  return app
}

describe('the folder of a downloaded tool', () => {
  it('is Blender\'s runtime, LibGodot or the Web export template of the Godot plugin, or WASD Engine\'s build of Unreal or what Unreal compiles beside its plugin', () => {
    expect(downloadedToolFolder(PYTHON)).toBe(`${PACKAGES}/dsh-blender/runtime`)
    expect(downloadedToolFolder(RUNNER)).toBe(`${PACKAGES}/dsh-godot/libgodot`)
    expect(downloadedToolFolder(TEMPLATE)).toBe(`${PACKAGES}/dsh-godot/templates`)
    expect(downloadedToolFolder(COMPILED)).toBe(`${PACKAGES}/dsh-unreal/plugin/WASDEngine/Binaries`)
    expect(downloadedToolFolder(`${PACKAGES}/dsh-unreal/plugin/Intermediate/Build/Unity.cpp`)).toBe(`${PACKAGES}/dsh-unreal/plugin/Intermediate`)
    expect(downloadedToolFolder(`${PACKAGES}/dsh-unreal/runtime/darwin-arm64/5.9.0-wasd.1/runtime.json`)).toBe(`${PACKAGES}/dsh-unreal/runtime`)
    expect(downloadedToolFolder(`${PACKAGES}/dsh-unreal/src/runtime.ts`)).toBeUndefined()
  })

  it('is found from the folder itself, in a path relative to node_modules, in a nested package, and with Windows separators', () => {
    expect(downloadedToolFolder('@deepseek-ai/dsh-godot/libgodot')).toBe('@deepseek-ai/dsh-godot/libgodot')
    expect(downloadedToolFolder(`node_modules/.pnpm/one/${RUNNER}`)).toBe(`node_modules/.pnpm/one/${PACKAGES}/dsh-godot/libgodot`)
    expect(downloadedToolFolder(`resources\\app.asar.unpacked\\dsh\\${TEMPLATE.replaceAll('/', '\\')}`))
      .toBe(`resources/app.asar.unpacked/dsh/${PACKAGES}/dsh-godot/templates`)
  })

  it.each(['', PACKAGES, ...SHIPPED, `${PACKAGES}/dsh-godot/runtime/templates/x.gd`])(
    'is not %j', (path) => { expect(downloadedToolFolder(path)).toBeUndefined() })
})

describe('a part of a downloaded tool known by its name', () => {
  it.each([
    ['node_modules/@acme/engine/bin/libgodot.windows.editor.x86_64.dll'],
    ['node_modules/@acme/engine/bin/libgodot.macos.editor.arm64.dylib'],
    ['vendor/godot_runner'],
    ['vendor/godot_runner.exe'],
    ['templates/web_nothreads_release.zip'],
    ['templates/godot.web.template_release.wasm32.nothreads.zip'],
    ['Godot_v4.6-stable_export_templates.tpz'],
    ['tools/Godot.app'],
    ['tools/Godot_v4.6-stable_win64.exe'],
    ['tools/godot.linuxbsd.editor.x86_64'],
    ['tools/Blender.app'],
    ['tools\\blender\\blender.exe'],
    ['tools/blender/blender.shared'],
    ['Engine/Binaries/Mac/UnrealEditor.app'],
    ['Engine/Binaries/Win64/UnrealEditor-Cmd.exe'],
    ['Engine/Binaries/Linux/UnrealEditor'],
    ['Engine/Binaries/Mac/UnrealEditor-Core.dylib'],
    ['Engine/Binaries/Mac/UnrealEditor.version'],
  ])('is %j', (path) => { expect(downloadedToolPart(path)).toBe(path.replaceAll('\\', '/')) })

  it('is the folder of Blender\'s bpy module', () => {
    expect(downloadedToolPart('python/lib/python3.13/site-packages/bpy/__init__.so')).toBe('python/lib/python3.13/site-packages/bpy')
    expect(downloadedToolPart('python\\Lib\\site-packages\\bpy\\__init__.cp313-win_amd64.pyd')).toBe('python/Lib/site-packages/bpy')
    expect(downloadedToolPart('bpy/__init__.pyd')).toBe('bpy')
  })

  it.each([
    ...SHIPPED, 'wasdengine/libgodot/godot_runner.c', 'src/libgodot.ts', 'typings/bpy/__init__.pyi', 'src/blender.ts',
    `${PACKAGES}/dsh-unreal/plugin/WasdEngine/Source/WasdEngine/Private/UnrealEditor.h`, 'Source/Game/UnrealEditor.Target.cs',
    'templates/web_release.json', 'docs/Godot.md',
  ])('is not %j', (path) => { expect(downloadedToolPart(path)).toBeUndefined() })
})

describe('a prepared dsh tree', () => {
  it('passes with what the plugin packages ship', async () => {
    await expect(assertNoDownloadedTool(await tree('dsh', SHIPPED))).resolves.toBeUndefined()
  })

  it('stops packaging when it holds a tool that the app downloads, and names each folder once', async () => {
    const dsh = await tree('dsh', [...SHIPPED, PYTHON, RUNNER, `${dirname(RUNNER)}/runtime.json`, TEMPLATE, COMPILED])
    const message = await assertNoDownloadedTool(dsh).then(() => '', (reason: unknown) => String(reason))
    expect(message).toContain(`desktop runtime: the app downloads Blender and the game engines, but ${dsh} holds `)
    for (const folder of ['dsh-blender/runtime', 'dsh-godot/libgodot', 'dsh-godot/templates', 'dsh-unreal/plugin/WASDEngine/Binaries']) {
      expect(message.split(`${PACKAGES}/${folder}`), folder).toHaveLength(2)
    }
  })

  it('stops packaging when it holds a part of a tool anywhere, and names an application once with its folder', async () => {
    const LIBRARY = `${PACKAGES}/dsh-other/vendor/libgodot.macos.editor.arm64.dylib`
    const EDITOR = `${PACKAGES}/dsh-other/vendor/UnrealEditor.app`
    const dsh = await tree('dsh', [...SHIPPED, LIBRARY, `${EDITOR}/Contents/MacOS/UnrealEditor`, `${PACKAGES}/dsh-other/vendor/bpy/__init__.so`])
    await expect(assertNoDownloadedTool(dsh)).rejects.toThrow(`holds ${PACKAGES}/dsh-other/vendor/UnrealEditor.app, `
      + `${PACKAGES}/dsh-other/vendor/bpy, ${LIBRARY}. `)
  })

  it('stops packaging at such a folder without files', async () => {
    const dsh = await tree('dsh', SHIPPED)
    await mkdir(join(dsh, dirname(TEMPLATE)))
    await expect(assertNoDownloadedTool(dsh)).rejects.toThrow(`${PACKAGES}/dsh-godot/templates.`)
  })
})

describe('a packaged app', () => {
  const ARCHIVE = 'WASD Engine.app/Contents/Resources/app.asar'

  it('passes with what the plugin packages ship, inside app.asar and beside it', async () => {
    await expect(assertNoDownloadedToolInApp(await packagedApp(SHIPPED, `**/${PACKAGES}/dsh-unreal/plugin`))).resolves.toBeUndefined()
  })

  it('is refused for a tool that is packed inside app.asar', async () => {
    await expect(assertNoDownloadedToolInApp(await packagedApp([...SHIPPED, TEMPLATE])))
      .rejects.toThrow(`holds ${ARCHIVE}/dsh/${PACKAGES}/dsh-godot/templates. `)
  })

  it('is refused for a part of a tool that is packed inside app.asar outside a plugin\'s folder', async () => {
    await expect(assertNoDownloadedToolInApp(await packagedApp([...SHIPPED, 'node_modules/@acme/engine/bin/godot_runner'])))
      .rejects.toThrow(`holds ${ARCHIVE}/dsh/node_modules/@acme/engine/bin/godot_runner. `)
  })

  it('is refused for a tool that is unpacked beside app.asar', async () => {
    await expect(assertNoDownloadedToolInApp(await packagedApp([...SHIPPED, RUNNER], `**/${PACKAGES}/dsh-godot/libgodot`)))
      .rejects.toThrow(`holds ${ARCHIVE}.unpacked/dsh/${PACKAGES}/dsh-godot/libgodot, `)
  })

  it('is refused when the folder holds no app to check', async () => {
    const empty = await tree('empty', [])
    await expect(assertNoDownloadedToolInApp(empty)).rejects.toThrow(`desktop runtime: ${empty} holds no packaged app: it has no app.asar`)
  })
})

describe('prepare-dsh', () => {
  it('stages no tool that the app downloads, leaves their folders out of its copy, and checks the tree after its last staging step', async () => {
    const prepare = await readFile(new URL('../scripts/prepare-dsh.ts', import.meta.url), 'utf8')
    expect(prepare).not.toMatch(/blender|libgodot|web-?template|archives/iu)
    expect(prepare).toContain('&& downloadedToolFolder(relative(modules, source)) === undefined,')
    const check = prepare.indexOf("'runtime:downloaded-tools', () => assertNoDownloadedTool(DSH_OUTPUT_ROOT)")
    expect(check).toBeGreaterThan(prepare.indexOf("'runtime:materialize-modules'"))
    expect(check).toBeGreaterThan(prepare.lastIndexOf('() => stage'))
    expect(check).toBeLessThan(prepare.indexOf("'sign:dsh-native'"))
    expect(check).toBeLessThan(prepare.indexOf("'runtime:write-descriptor'"))
  })
})
