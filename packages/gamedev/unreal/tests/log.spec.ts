import { describe, expect, it } from 'vitest'
import { failureLines, parseErrors } from '../src/log.ts'

const PREFIX = '[2026.12.16-19.30.00:123][  7]'

describe('parseErrors', () => {
  it('finds errors, also of several lines and before the first frame, and leaves the rest out', () => {
    const text = [
      'LogInit: Display: Starting',
      'LogPluginManager: Error: Plugin is missing',
      `${PREFIX}LogTemp: Warning: careful`,
      `${PREFIX}LogBlueprint: Error: [Compiler] no such pin  `,
      '  in graph EventGraph',
      '',
      `${PREFIX}LogMyGame: plain line`,
      'continued',
      `${PREFIX}LogLoad: Fatal: cannot load`,
    ].join('\r\n')
    expect(parseErrors(text)).toEqual([
      { level: 'error', message: 'Plugin is missing' },
      { level: 'error', message: '[Compiler] no such pin\n  in graph EventGraph' },
      { level: 'error', message: 'cannot load' },
    ])
  })

  it('reports a crash on a Mac, which logs it in two messages, as one error with the functions that were running', () => {
    const frame = (index: number): string => `0x00000001196f5cd${index} UnrealEditor-Race.dylib!ARacer::Function${index}(int)  [UnknownFile])`
    const text = [
      'lines before any message',
      `${PREFIX}LogMac: Error: appError called: Assertion failed: World [File:/work/Racer.cpp] [Line: 12] `,
      'no world yet',
      '',
      `${PREFIX}LogMac: === Critical error: ===`,
      'Assertion failed: World [File:/work/Racer.cpp] [Line: 12] ',
      'no world yet',
      '',
      `${PREFIX}LogMac: Assertion failed: World [File:/work/Racer.cpp] [Line: 12] `,
      'no world yet',
      '',
      ...Array.from({ length: 8 }, (_, index) => frame(index)),
      '',
      `${PREFIX}LogExit: Error: too late`,
      `${PREFIX}LogMac: ${frame(8)}`,
      ...Array.from({ length: 5 }, (_, index) => frame(index + 9)),
    ].join('\n')
    expect(parseErrors(text)).toEqual([
      { level: 'error', message: 'too late' },
      {
        level: 'error',
        message: [
          'The process crashed: Assertion failed: World [File:/work/Racer.cpp] [Line: 12] no world yet',
          ...Array.from({ length: 12 }, (_, index) => `  in ARacer::Function${index}(int)`),
        ].join('\n'),
      },
    ])
  })

  it('gives as the reason of a crash the error with which Unreal ended itself, which a Mac does by an invalid access to memory', () => {
    const fatal = [`${PREFIX}LogMac: Error: appError called: Fatal error: [File:/work/Racer.cpp] [Line: 7] `, 'the bridge fell', '']
    const crash = [
      `${PREFIX}LogMac: === Critical error: ===`, 'SIGSEGV: invalid attempt to access memory at address 0x3', '',
      `${PREFIX}LogMac: 0x053b3a10 libUnrealEditor-Race.dylib!ARacer::Drive()   [UnknownFile]) `,
      '0x0042db74 UnrealEditor-Cmd!-[RaceDelegate runGame:]   [UnknownFile]) ',
    ]
    const message = 'The process crashed: Fatal error: [File:/work/Racer.cpp] [Line: 7] the bridge fell\n  in ARacer::Drive()\n  in -[RaceDelegate runGame:]'
    expect(parseErrors([...fatal, ...crash].join('\n'))).toEqual([{ level: 'error', message }])
    // A process that is ended while it crashes has logged a part: the error, and perhaps the heading, the signal, or a function.
    for (const [lines, told] of [[2, 1], [4, 1], [5, 1], [7, 2]] as const) {
      expect(parseErrors([...fatal, ...crash].slice(0, lines).join('\n'))).toEqual([{ level: 'error', message: message.split('\n').slice(0, told).join('\n') }])
    }
  })

  it('reports a crash on Windows, which logs each line as a message, as one error with its reason', () => {
    const lines = (...body: string[]): string[] => body.map(line => `${PREFIX}LogWindows: Error: ${line}`)
    const crash = [
      ...lines('=== Critical error: ===', ''),
      `${PREFIX}LogStreaming: Error: cannot read the map`,
      ...lines(
        'Unhandled Exception: EXCEPTION_ACCESS_VIOLATION reading address 0x0000000000000008', '', '[Callstack] 0x0000000000000008 UnknownFunction []',
        ...Array.from({ length: 14 }, (_, index) => `[Callstack] 0x00007ffa1b2c3d${index + 10} UnrealEditor-Race.dll!ARacer::Function${index}() [C:\\Race\\Source\\Racer.cpp:${index}]`), '',
      ),
    ].join('\r\n')
    expect(parseErrors(crash)).toEqual([
      { level: 'error', message: 'cannot read the map' },
      {
        level: 'error',
        message: [
          'The process crashed: Unhandled Exception: EXCEPTION_ACCESS_VIOLATION reading address 0x0000000000000008',
          '  in UnknownFunction', ...Array.from({ length: 11 }, (_, index) => `  in ARacer::Function${index}()`),
        ].join('\n'),
      },
    ])
  })

  it('gives as the reason of a crash on Windows the error with which Unreal ended itself, without the system\'s last error', () => {
    const lines = (...body: string[]): string[] => body.map(line => `${PREFIX}LogWindows: Error: ${line}`)
    const reason = ['Assertion failed: World [File:C:\\Race\\Source\\Racer.cpp] [Line: 12] ', 'no world yet', '']
    const ended = [...lines(`appError called: ${reason[0] ?? ''}`), ...reason.slice(1)]
    const system = lines('Windows GetLastError: The system cannot find the file specified. (2)')
    const crash = lines('=== Critical error: ===', '', ...reason, '', '[Callstack] 0x00007ffa1b2c3d10 UnrealEditor-Race.dll!ARacer::Drive() [C:\\Race\\Source\\Racer.cpp:12]', '')
    const message = 'The process crashed: Assertion failed: World [File:C:\\Race\\Source\\Racer.cpp] [Line: 12] no world yet'
    expect(parseErrors([...ended, ...system, ...crash].join('\r\n'))).toEqual([{ level: 'error', message: `${message}\n  in ARacer::Drive()` }])
    expect(parseErrors([...ended, ...system].join('\r\n'))).toEqual([{ level: 'error', message }])
  })

  it('reports each check that failed while the game went on, which Unreal logs line by line, as one error', () => {
    const ensure = (name: string, severity = 'Error'): string[] => [
      '=== Handled ensure: ===', '', `Ensure condition failed: ${name}  [File:/work/Racer.cpp] [Line: 41] `, 'no wheels', 'Stack: ',
      '[Callstack] 0x00000001196f5cd8 UnrealEditor-Race.dylib!ARacer::Drive() [/work/Racer.cpp:41]',
      '[Callstack] 0x00000001196f5ce8 UnrealEditor-Engine.dylib!AActor::TickActor() []', '',
    ].map(line => `${PREFIX}LogOutputDevice: ${severity}: ${line}`)
    const text = [...ensure('Wheels > 0'), `${PREFIX}LogTemp: Error: the score was not saved`, ...ensure('Engine'), ...ensure('Doors', 'Warning')].join('\n')
    const told = (name: string): string => `Ensure condition failed: ${name}  [File:/work/Racer.cpp] [Line: 41] no wheels\n  in ARacer::Drive()\n  in AActor::TickActor()`
    expect(parseErrors(text).map(({ message }) => message)).toEqual([told('Wheels > 0'), 'the score was not saved', told('Engine')])
  })
})

describe('failureLines', () => {
  it('quotes the last errors that fit, the start of a last one that is longer, or the last lines of a log without errors', () => {
    const errors = ['one', 'two\nmore', 'three'].map(message => `${PREFIX}LogX: Error: ${message}`).join('\n')
    expect(failureLines(errors, 2)).toBe('three')
    expect(failureLines(errors, 3)).toBe('two\nmore\nthree')
    expect(failureLines(`${PREFIX}LogX: Error: one\n${PREFIX}LogX: Error: two\nmore\nand more`, 2)).toBe('two\nmore')
    expect(failureLines('first\n\nsecond  \nthird\n', 2)).toBe('second\nthird')
    expect(failureLines('', 5)).toBe('')
  })
})
