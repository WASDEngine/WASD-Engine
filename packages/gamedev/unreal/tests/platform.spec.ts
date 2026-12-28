import { describe, expect, it } from 'vitest'
import { unrealPlatform } from '../src/platform.ts'

describe('unrealPlatform', () => {
  it('knows Unreal on a Mac with Apple silicon', () => {
    expect(unrealPlatform({ platform: 'darwin', arch: 'arm64', cpu: 'Apple M5 Max', release: '27.2.0', env: {} })).toMatchObject({
      name: 'Mac',
      editor: 'UnrealEditor-Cmd',
      gameProgram: '.app',
      commandModifier: 'meta',
      ownBuild: { key: 'darwin-arm64', tar: '/usr/bin/tar', osascript: '/usr/bin/osascript', shaders: 'Libraries' },
    })
  })

  it.each([
    ['an M1', 'Apple M1 Pro', '25.1.0'],
    ['macOS 14', 'Apple M3', '23.6.0'],
    ['a processor that the system does not name', undefined, '27.2.0'],
  ])('hands Metal source code to the graphics processor of a Mac with %s, which may run no shader model 6', (_mac, cpu, release) => {
    expect(unrealPlatform({ platform: 'darwin', arch: 'arm64', cpu, release, env: {} })?.ownBuild.shaders).toBe('Source')
  })

  it('knows Unreal on a Windows PC, in the folder that Windows names', () => {
    const computer = { platform: 'win32', arch: 'x64', cpu: 'AMD Ryzen 9', release: '10.0.26100' }
    expect(unrealPlatform({ ...computer, env: { SystemRoot: 'D:\\Windows' } })).toMatchObject({
      name: 'Win64',
      editor: 'UnrealEditor-Cmd.exe',
      gameProgram: '.exe',
      commandModifier: 'ctrl',
      ownBuild: { key: 'win32-x64', tar: 'D:\\Windows\\System32\\tar.exe' },
    })
    // A process started with a bare environment finds the folder where Windows puts it.
    expect(unrealPlatform({ ...computer, env: {} })?.ownBuild).toEqual({ key: 'win32-x64', tar: 'C:\\Windows\\System32\\tar.exe' })
  })

  it.each([
    ['an Intel Mac', 'darwin', 'x64', '25.1.0'],
    ['a Mac with macOS 13', 'darwin', 'arm64', '22.6.0'],
    ['a Windows PC with an ARM processor', 'win32', 'arm64', '10.0.26100'],
    ['Linux', 'linux', 'x64', '6.12.0'],
  ])('knows none for %s', (_computer, platform, arch, release) => {
    expect(unrealPlatform({ platform, arch, cpu: '', release, env: {} })).toBeUndefined()
  })
})
