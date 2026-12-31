/** What a failed packaging quotes of the log of Unreal's packaging tool, and the copies of such logs that stay. */
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CommandResult } from '../src/command.ts'
import { exists } from '../src/files.ts'
import { keepLogs, packagingFailure } from '../src/packaging-log.ts'
import { loggedException } from './fake-unreal.ts'
import { scratch, writeFiles } from './scratch.ts'

const ENOUGH = 1024 * 1024

const printed = (stdout: string): CommandResult => ({ exitCode: 1, signal: null, timedOut: false, stdout, stderr: '' })

/** What a failure says of a tool that logged and printed these texts. */
async function failure(log: string, stdout = 'BUILD FAILED\n', maxBytes = ENOUGH): Promise<string> {
  const folder = await scratch()
  await writeFiles(folder, { 'Log.txt': log })
  return await packagingFailure(printed(stdout), folder, maxBytes)
}

describe('packagingFailure', () => {
  it('quotes the exception that ended the tool, without its stack trace, where the output\'s end has only advice', async () => {
    const advice = ['Alternatively, allow list them using this syntax in DefaultGame.ini:', '[Staging]', '+AllowedDirectories=MyGame/Content/Foo']
    const message = [
      'The following files are set to be staged, but contain restricted folder names ("Windows"):',
      'Race/Content/Props/windows/StaticMeshes/windows.uasset', '[Restrictions]', 'Win64', 'Windows', ...advice,
    ]
    const exit = ['AutomationTool executed for 0h 2m 35s', 'AutomationTool exiting with ExitCode=1 (Error_Unknown)']
    const details = [
      `AutomationException: ${message.join('\n')}`,
      '   at Project.CreateStagingManifest(ProjectParams Params, DeploymentContext SC)',
      '--- End of stack trace from previous location ---',
      '   at AutomationTool.Automation.ExecuteAsync(List`1 CommandsToExecute)',
    ]
    const stdout = ['Cooking', ...message, '(see /logs/Log.txt for full exception trace)', ...exit, ''].join('\n')
    expect(await failure(['Cooking', loggedException(message.join('\n'), details.join('\n')), ...exit, ''].join('\n'), stdout))
      .toBe(`AutomationException: ${message.join('\n')}`)
  })

  it('names the exceptions around it, and then the errors that were printed before, each once', async () => {
    const inner = 'CommandletException: Editor terminated with exit code 1 while running Cook for Race.uproject; see log /logs/Cook-1.txt'
    // Unreal starts no new line for the exception around another.
    const details = `${inner}\n   at Project.Cook()Wrapped by AutomationException: Cook failed.\n   at Project.Cook()\n   at BuildCookRun.ExecuteBuild()`
    const errors = ['LogCook: Error: No such map', 'LogMaterial: Error: No such texture']
    expect(await failure(loggedException('Cook failed.', details), [errors[0], 'Cooked 7', ...errors, inner, ''].join('\n')))
      .toBe([inner, 'Wrapped by AutomationException: Cook failed.', 'Errors that Unreal printed before that:', ...errors].join('\n'))
    // An error that the exception names itself comes once.
    const same = 'Pak.ini: error: no such section'
    expect(await failure(loggedException(same, `AutomationException: ${same}\n   at Project.Package()`), `${same}\n`)).toBe(`AutomationException: ${same}`)
    // An exception that nothing threw has no stack trace, and may hold data.
    expect(await failure(loggedException('Cook failed.', 'IOException: Disk full\nWrapped by AutomationException: Cook failed.\n   at Project.Cook()   data: Try = 2')))
      .toBe('IOException: Disk full\nWrapped by AutomationException: Cook failed.')
  })

  it('takes the last exception, and none of a tool that this one started, whose output lacks the details', async () => {
    const log = [
      loggedException('First', 'AutomationException: First\n   at A()'), 'Trying again',
      'Rules failed\n(see /logs/UBT.txt for full exception trace)', 'Took 4.71s to run dotnet, ExitCode=6',
      loggedException('Second', 'AutomationException: Second\n   at B()'),
    ]
    expect(await failure(log.join('\n'))).toBe('AutomationException: Second')
    expect(await failure(log.join('\n').replaceAll('\n', '\r\n'))).toBe('AutomationException: Second')
    expect(await failure(log.slice(1, 4).join('\n'))).toBe('BUILD FAILED')
  })

  it('shortens a long exception in its middle, and long lines', async () => {
    const thrown = async (count: number): Promise<string[]> => {
      const lines = Array.from({ length: count }, (_, index) => index === 0 ? 'AutomationException: files' : `Race/Content/${index}.uasset`)
      expect((await failure(loggedException('files', `${lines.join('\n')}\n   at A()`))).split('\n').slice(0, 14)).toEqual(lines.slice(0, 14))
      return (await failure(loggedException('files', `${lines.join('\n')}\n   at A()`))).split('\n').slice(14)
    }
    expect(await thrown(21)).toEqual([14, 15, 16, 17, 18, 19, 20].map(index => `Race/Content/${index}.uasset`))
    expect(await thrown(22)).toEqual(['… (2 more lines)', ...[16, 17, 18, 19, 20, 21].map(index => `Race/Content/${index}.uasset`)])
    expect(await failure(loggedException('x', `E: ${'é'.repeat(498)}\n   at A()`))).toBe(`E: ${'é'.repeat(497)}… (1 more characters)`)
  })

  it('reads no more than the end of a long log', async () => {
    const thrown = loggedException('Müll', 'AutomationException: Müll\n   at A()')
    const fromSee = Buffer.byteLength(thrown.slice(thrown.indexOf('(see ')))
    const log = `${'é'.repeat(4000)}\n${thrown}\n`
    expect(await failure(log, undefined, fromSee + 1)).toBe('AutomationException: Müll')
    expect(await failure(log, undefined, fromSee)).toBe('BUILD FAILED')
    expect(await failure(log, undefined, 1)).toBe('BUILD FAILED')
  })

  it('quotes the output of a tool that logged no exception, was cut off, or wrote no log', async () => {
    const stdout = 'Cook: ERROR: no such map\n'
    expect(await failure('Cooking\n', stdout)).toBe('Cook: ERROR: no such map')
    expect(await failure(loggedException('Cook failed.', 'AutomationException: Cook failed.\n   at A()').slice(0, -1), stdout)).toBe('Cook: ERROR: no such map')
    expect(await packagingFailure(printed(stdout), join(await scratch(), 'none'), ENOUGH)).toBe('Cook: ERROR: no such map')
  })
})

describe('keepLogs', () => {
  it('copies the logs of the newest five, without those for programs, and leaves every other file', async () => {
    const folder = await scratch()
    const kept = join(folder, 'data', 'logs')
    await writeFiles(kept, { 'notes.txt': 'mine', '2026-01-02 notes/a.txt': 'mine' })
    const logs: string[] = []
    for (const index of [1, 2, 3, 4, 5, 6, 7]) {
      const project = index % 2 === 0 ? 'Race' : 'Yard'
      await writeFiles(join(folder, `work-${index}`), { 'Log.txt': `log ${index}`, 'Log.json': '{}', 'Cook-1.txt': 'cook', 'Zen/Log.json': '{}', 'Zen/zen.log': 'zen' })
      const log = await keepLogs(join(folder, `work-${index}`), kept, project)
      expect(log).toMatch(new RegExp(String.raw`[\\/]data[\\/]logs[\\/]\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z-${project}-[\da-f]{6}[\\/]Log\.txt$`, 'u'))
      logs.push(log!)
      // The names tell the age to the millisecond.
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(await Promise.all(logs.map(log => exists(log, 'file')))).toEqual([false, false, true, true, true, true, true])
    expect(await readFile(logs.at(-1)!, 'utf8')).toBe('log 7')
    expect((await readdir(join(logs.at(-1)!, '..'), { recursive: true })).sort()).toEqual(['Cook-1.txt', 'Log.txt', 'Zen', join('Zen', 'zen.log')])
    expect(await readdir(kept)).toHaveLength(7)
    expect(await readFile(join(kept, '2026-01-02 notes', 'a.txt'), 'utf8')).toBe('mine')
    // The packaging's own folder goes by itself.
    expect(await exists(join(folder, 'work-7', 'Log.txt'), 'file')).toBe(true)
  })

  it('makes no folder for a tool that wrote no log, and goes on where it cannot keep one', async () => {
    const folder = await scratch()
    await writeFiles(folder, { 'empty/Cook-1.txt': 'cook', 'work/Log.txt': 'log' })
    expect(await keepLogs(join(folder, 'empty'), join(folder, 'logs'), 'Race')).toBeUndefined()
    expect(await exists(join(folder, 'logs'), 'folder')).toBe(false)
    await writeFile(join(folder, 'logs'), 'a file in the place of the folder')
    expect(await keepLogs(join(folder, 'work'), join(folder, 'logs'), 'Race')).toBeUndefined()
  })
})
