import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { unrealPlatform } from '../src/platform.ts'
import { windowsFolders } from './fake-unreal.ts'

const LIST = join('Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat')
const LOG = join('com.epicgames.eglv2', 'installations.jsonl')

describe('unrealPlatform', () => {
  it('knows Unreal on a Mac with Apple silicon', () => {
    const data = join('/Users/me', 'Library', 'Application Support')
    expect(unrealPlatform({ platform: 'darwin', arch: 'arm64', home: '/Users/me', env: {} })).toMatchObject({
      name: 'Mac',
      editor: 'UnrealEditor-Cmd',
      gameProgram: '.app',
      commandModifier: 'meta',
      launcherLogs: [join(data, LOG), join(data, `${LOG}.prev`)],
      launcherList: join(data, LIST),
      installFolder: '/Users/Shared/Epic Games',
      developerTools: { need: 'xcode' },
    })
  })

  it('knows Unreal on a Windows PC, in the folders that Windows names', () => {
    const env = windowsFolders('/pc')
    expect(unrealPlatform({ platform: 'win32', arch: 'x64', home: '/pc/home', env })).toMatchObject({
      name: 'Win64',
      editor: 'UnrealEditor-Cmd.exe',
      gameProgram: '.exe',
      commandModifier: 'ctrl',
      launcherLogs: [join(env.LOCALAPPDATA!, LOG), join(env.LOCALAPPDATA!, `${LOG}.prev`)],
      launcherList: join(env.ProgramData!, LIST),
      installFolder: join('/pc/Program Files', 'Epic Games'),
      developerTools: { need: 'visualStudio' },
    })
    // A process started with a bare environment finds the folders where Windows puts them.
    expect(unrealPlatform({ platform: 'win32', arch: 'x64', home: '/pc/home', env: {} })).toMatchObject({
      launcherLogs: [join('/pc/home', 'AppData', 'Local', LOG), join('/pc/home', 'AppData', 'Local', `${LOG}.prev`)],
      launcherList: join('C:\\ProgramData', LIST),
      installFolder: join('C:\\Program Files', 'Epic Games'),
    })
  })

  it.each([['darwin', 'x64'], ['win32', 'arm64'], ['linux', 'x64']])('knows none for %s on %s', (platform, arch) => {
    expect(unrealPlatform({ platform, arch, home: '/home/me', env: {} })).toBeUndefined()
  })
})
