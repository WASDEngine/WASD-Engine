import { mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { CommandResult } from '../src/command.ts'
import { visualStudio, xcode, type FoundTools, type RunProgram } from '../src/developer-tools.ts'
import { scratch, writeFiles } from './scratch.ts'

const LOCATOR = join('Microsoft Visual Studio', 'Installer', 'vswhere.exe')

/** How a program ended that printed a text. */
const ended = (exitCode: number, stdout = ''): Promise<CommandResult> => Promise.resolve({ exitCode, signal: null, timedOut: false, stdout, stderr: '' })

/** A computer whose locator of Visual Studio prints a text. */
async function pc(stdout: string): Promise<{ readonly programs: string; readonly run: ReturnType<typeof vi.fn<RunProgram>> }> {
  const programs = await scratch()
  await writeFiles(programs, { [LOCATOR]: '' })
  return { programs, run: vi.fn<RunProgram>(() => ended(0, stdout)) }
}

const installations = (...versions: readonly string[]): string =>
  JSON.stringify(versions.map(installationVersion => ({ installationPath: `C:\\VS\\${installationVersion}`, installationVersion })))

describe('visualStudio', () => {
  it('is missing on a computer without its installer', async () => {
    const { run } = await pc('')
    expect(await visualStudio(await scratch()).find(run)).toBeUndefined()
    expect(run).not.toHaveBeenCalled()
  })

  it.each([
    ['17.14.36511.14', true], ['17.15', true], ['18.0.11018.127', true], ['19.1.2', true],
    ['17.13.35825.156', false], ['17', false], ['16.11.2', false],
  ])('judges version %s as Unreal does', async (version, accepted) => {
    const { programs, run } = await pc(installations(version))
    const tools = visualStudio(programs)
    expect(await tools.find(run)).toEqual(accepted ? { folder: `C:\\VS\\${version}`, tools } : undefined)
    expect(run.mock.calls[0]?.[0]).toEqual([
      join(programs, LOCATOR), '-products', '*', '-prerelease', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      'Microsoft.VisualStudio.Component.VC.14.50.18.0.x86.x64', 'Microsoft.VisualStudio.Component.VC.14.44.17.14.x86.x64', '-requiresAny',
      '-format', 'json', '-utf8', '-nologo',
    ])
  })

  it('takes the first installation that Unreal accepts, and none from an answer that is no list', async () => {
    const several = await pc(installations('16.11.2', '18.0.1', '17.14.2'))
    expect(await visualStudio(several.programs).find(several.run)).toMatchObject({ folder: 'C:\\VS\\18.0.1' })
    for (const answer of ['[]', '', 'Error 0x57', '[{"instanceId":"a"}]']) {
      const { programs, run } = await pc(answer)
      expect(await visualStudio(programs).find(run)).toBeUndefined()
    }
  })

  it('needs nothing else', async () => {
    const { programs, run } = await pc('')
    await visualStudio(programs).prepare(run, 1000)
    expect(run).not.toHaveBeenCalled()
  })

  it.each([
    ['Visual Studio is installed, but is out of date or missing a valid C++ toolchain (minimum version 14.38.33130).', 'adds the workloads'],
    ['UnrealBuildTool has banned the MSVC 14.51.0-14.51.99999 toolchains due to compiler issues. Please install a different toolchain.', 'MSVC Build Tools v14.50'],
    ['UnrealBuildTool requires at minimum the MSVC 14.38.33130 toolchain. Please install a later toolchain.', 'MSVC Build Tools v14.50'],
    ['Windows SDK v10.0.22621.0 must be installed in order to build this target.', 'adds the workloads'],
    ['Could not find NetFxSDK install dir; this will prevent SwarmInterface from installing.', 'adds the workloads'],
    [
      'Visual Studio compiler version 14.52.36000 is newer than latest preferred version 14.50.99999.\nC:\\UE_5.9\\Engine\\Source\\Runtime\\Core\\Public\\Math.h(5): error C2220: warning',
      'MSVC Build Tools v14.50',
    ],
    ['Visual Studio compiler version 14.52.36000 is newer than latest preferred version 14.50.99999.\nC:\\Race\\Source\\Racer.cpp(5): error C2065: undeclared', undefined],
    ['LINK : fatal error LNK1104: "C:\\Race\\Binaries\\Win64\\UnrealEditor-Race.dll" kann nicht geöffnet werden.', 'stop the game with unreal_stop'],
    ['LINK : fatal error LNK1104: cannot open file \'C:\\Race\\Binaries\\ThirdParty\\sound.lib\'', undefined],
    ['Racer.cpp(12): error C2065: \'Speed\': undeclared identifier', undefined],
  ])('explains "%s"', (output, help) => {
    const text = visualStudio('C:\\Program Files (x86)').help(`Building\n${output}\nfailed`)
    if (help === undefined) expect(text).toBeUndefined()
    else expect(text).toContain(help)
  })
})

/** Where the App Store installs Xcode, and Apple's command line tools. */
const APP_STORE = '/Applications/Xcode.app/Contents/Developer'
const LINE_TOOLS = '/Library/Developer/CommandLineTools'

/**
 * Look for Xcode on a Mac whose system names a developer folder, or none, and whose files all lie in a folder of the
 * spec's own. Its `xcode-select` answers as Apple's does: with the folder that `DEVELOPER_DIR` names, there or not, and
 * else with the system's.
 */
async function lookForXcode(named: string, folders: readonly string[]): Promise<{
  readonly found: FoundTools | undefined
  readonly root: string
  readonly questions: number
}> {
  const root = await scratch()
  for (const folder of folders) await mkdir(join(root, folder), { recursive: true })
  const run = vi.fn<RunProgram>((argv, _timeoutMs, env) => {
    expect(argv).toEqual(['/usr/bin/xcode-select', '-p'])
    const folder = env?.DEVELOPER_DIR ?? named
    return folder === '' ? ended(2) : ended(0, `${join(root, folder)}\n`)
  })
  return { found: await xcode.find(run), root, questions: run.mock.calls.length }
}

describe('xcode', () => {
  it.each([
    ['Apple\'s command line tools', LINE_TOOLS],
    ['nothing', ''],
    ['an Xcode that is gone', '/Applications/Gone.app/Contents/Developer'],
  ])('is the App Store\'s while the system names %s, which every program is told', async (_named, named) => {
    const { found, root } = await lookForXcode(named, [LINE_TOOLS, APP_STORE])
    expect(found?.folder).toBe(join(root, APP_STORE))
    expect(found?.tools.env).toEqual({ DEVELOPER_DIR: APP_STORE })
    // Without it the Mac needs an Xcode, also with one elsewhere, which the user selects.
    expect((await lookForXcode(named, [LINE_TOOLS, '/Applications/Xcode-beta.app/Contents/Developer'])).found).toBeUndefined()
  })

  it('is the one that the system names, which the programs find themselves', async () => {
    const beta = '/Applications/Xcode-beta.app/Contents/Developer'
    for (const named of [APP_STORE, beta]) {
      const { found, root, questions } = await lookForXcode(named, [LINE_TOOLS, APP_STORE, beta])
      expect(found).toEqual({ folder: join(root, named), tools: xcode })
      expect(questions).toBe(1)
    }
    expect(xcode.env).toEqual({})
  })

  it('downloads the Metal compiler of the Xcode that it is, and says how the user does', async () => {
    const appStore = (await lookForXcode(LINE_TOOLS, [APP_STORE])).found!.tools
    for (const [tools, command] of [
      [xcode, 'xcodebuild -downloadComponent MetalToolchain'],
      [appStore, `DEVELOPER_DIR=${APP_STORE} xcodebuild -downloadComponent MetalToolchain`],
    ] as const) {
      const programs: string[] = []
      const run = vi.fn<RunProgram>(([program = '']) => {
        programs.push(basename(program))
        return ended(programs.length < 3 ? 72 : 0)
      })
      await tools.prepare(run, 1000)
      expect(programs).toEqual(['xcrun', 'xcodebuild', 'xcrun'])
      expect(run.mock.calls.map(([, , env]) => env)).toEqual([tools.env, tools.env, tools.env])
      await expect(tools.prepare(() => ended(69, 'error: the license is not accepted'), 1000)).rejects.toMatchObject({
        code: 'UNREAL_UNAVAILABLE',
        message: 'Unreal Engine needs Apple\'s Metal compiler, which Xcode could not download. Open Xcode once to accept its license, then run '
          + `"${command}" in Terminal.\nerror: the license is not accepted`,
      })
    }
  })

  it('explains no failure that Apple\'s tools do not', () => {
    expect(xcode.help('Racer.cpp:12:3: error: use of undeclared identifier')).toBeUndefined()
  })
})
