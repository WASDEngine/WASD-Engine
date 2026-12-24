/** Exercise the dedicated Settings process without an Epic account, network request or real browser. */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { connectMetaHuman } from '../src/creator-sign-in.ts'
import { CREATOR_FILES, WINDOWS_CREATOR_FILES } from './creator-files.ts'
import { fakeCommands, installFakeUnreal } from './fake-unreal.ts'
import { going, scratch, until, writeFiles } from './scratch.ts'

it.each(['mac', 'windows'] as const)('isolates the %s Epic portal from projects and requires a fresh confirmation', async (system) => {
  const folder = await scratch()
  const computer = await installFakeUnreal(folder, {}, system)
  const commands = await fakeCommands(folder)
  const ready = { engine: computer.engine, plugin: join(folder, 'WasdEngine.uplugin') }
  const root = join(folder, 'data')
  const signIn = async (signal = going, timeout = 5000) => await connectMetaHuman(commands, ready, root, timeout, signal)
  expect(await signIn()).toBe(false)
  expect(await computer.programs()).toEqual([])
  await writeFiles(ready.engine.root, system === 'mac' ? CREATOR_FILES : WINDOWS_CREATOR_FILES)
  expect(await signIn()).toBe(true)
  const args = (await computer.records())[0]?.args
  expect(args).toEqual(expect.arrayContaining(['-AgentMode', '-unattended', '-nop4', '-WasdMetaHumanSignIn', '-NoDefaultLog']))
  expect(args?.join(' ')).not.toMatch(/WasdPort|WasdToken|NoMetaHumanAccountPortalLoginFallback|stdout/u)
  expect(args?.[0]).toMatch(/WasdSignIn\.uproject$/u)
  expect(await readdir(root)).toEqual([])
  await computer.configure({ signIn: { exitCode: 1 } })
  expect(await signIn()).toBe(false)
  await computer.configure({ signIn: { makes: false, stdout: 'connected' } })
  expect(await signIn()).toBe(false)
  await computer.configure({ signIn: { delayMs: 30_000 } })
  expect(await signIn(going, 100)).toBe(false)
  const previous = (await computer.programs()).length
  const stop = new AbortController()
  const pending = signIn(stop.signal)
  await until(async () => (await computer.programs()).length > previous)
  stop.abort(new Error('cancel'))
  await expect(pending).rejects.toThrow('cancel')
  expect(await readdir(root)).toEqual([])
})
