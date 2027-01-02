/**
 * The report of this computer's hardware: what each operating system's own programs tell of it, when it goes to the
 * site and for which sign-in, and, in a real Host composition, what the plugin sends to a fake WASD Engine site, also
 * one from before the report, and that it stops with the usage reports.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UsageOutcome } from '../src/api.ts'
import { HardwareReader, systemHardware, type Disk, type Hardware, type HardwareSources } from '../src/hardware.ts'
import { HardwareReport } from '../src/hardware-report.ts'
import * as AgentFeedback from '../src/index.ts'
import { compose, TIMEOUT, TOKEN, type Composition } from './composition.ts'
import { USAGE_PATH } from './fixtures.ts'

const DEVICE = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
const GIGABYTE = 1024 ** 3
const DAY = 86_400_000

let composition: Composition | undefined

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await composition?.cleanup()
  composition = undefined
})

/** A computer whose programs print `answers`, by a word of their command; one that is not named fails. */
function computer(platform: NodeJS.Platform, answers: Record<string, string>, disk: Disk | Error = { bytes: 500, freeBytes: 100 }) {
  const run = vi.fn((program: string, args: readonly string[], _signal: AbortSignal) => {
    const answer = Object.entries(answers).find(([word]) => program.includes(word))?.[1]
    return answer === undefined ? Promise.reject(new Error(`no answer for ${program} ${args.join(' ')}`)) : Promise.resolve(answer)
  })
  return {
    platform, home: '/home/ada', cpu: vi.fn((): string | undefined => ' Example  CPU '), memoryBytes: () => 16 * GIGABYTE,
    disk: vi.fn(() => disk instanceof Error ? Promise.reject(disk) : Promise.resolve(disk)), run,
  } satisfies HardwareSources
}

const read = (sources: HardwareSources): Promise<Hardware> => new HardwareReader(sources).read(new AbortController().signal)
const displays = (...cards: object[]): string => JSON.stringify({ SPDisplaysDataType: cards })

describe('the hardware of a computer', () => {
  it('is a Mac\'s processor, graphics, memory, and the disk of its home folder with what macOS would free', async () => {
    const mac = computer('darwin', {
      system_profiler: displays({ _name: 'Apple M5 Max', sppci_model: 'Apple M5 Max', sppci_cores: '40' }), osascript: '250\n',
    })
    await expect(read(mac)).resolves.toEqual({
      cpu: 'Example  CPU', gpus: ['Apple M5 Max'], memoryBytes: 16 * GIGABYTE, storageBytes: 500, storageFreeBytes: 250,
    })
    expect(mac.disk).toHaveBeenCalledExactlyOnceWith('/home/ada')
    expect(mac.run.mock.calls.map(([program, args]) => [program, args.at(-1)])).toEqual([
      ['/usr/sbin/system_profiler', '-json'], ['/usr/bin/osascript', '/home/ada'],
    ])
  })

  it('keeps a Mac\'s free bytes when macOS tells fewer, something else, or nothing', async () => {
    for (const osascript of ['40', 'undefined', '', undefined]) {
      const mac = computer('darwin', { system_profiler: displays(), ...osascript === undefined ? {} : { osascript } })
      await expect(read(mac)).resolves.toMatchObject({ storageBytes: 500, storageFreeBytes: 100 })
    }
  })

  it('names the graphics card of an Intel Mac before the graphics in its processor', async () => {
    const mac = computer('darwin', { system_profiler: displays(
      { sppci_model: 'Intel UHD Graphics 630', spdisplays_vram_shared: '1536 MB' },
      { sppci_model: 'AMD Radeon Pro 5500M', spdisplays_vram: '8 GB' },
      { _name: 'without a model' },
    ) })
    await expect(read(mac)).resolves.toMatchObject({ gpus: ['AMD Radeon Pro 5500M', 'Intel UHD Graphics 630'] })
  })

  it('names a Windows computer\'s graphics processors, which Windows\' own PowerShell lists, and no virtual displays', async () => {
    vi.stubEnv('SystemRoot', 'D:\\Windows')
    const pc = computer('win32', { powershell: [
      'PCI\\VEN_10DE&DEV_2786&SUBSYS_88DF1043&REV_A1\\4&2283F625&0&0008|NVIDIA GeForce RTX 4070',
      'PCI\\VEN_8086&DEV_A780&SUBSYS_D0001458&REV_04\\3&11583659&0&10|Intel(R) UHD Graphics 770',
      'ROOT\\DISPLAY\\0000|Parsec Virtual Display Adapter',
      'SWD\\REMOTEDISPLAYENUM\\RDPIDD_INDIRECTDISPLAY&SESSIONID_0001|Microsoft Remote Display Adapter',
      '|Nameless device', '',
    ].join('\r\n') })
    await expect(read(pc)).resolves.toEqual({
      cpu: 'Example  CPU', gpus: ['NVIDIA GeForce RTX 4070', 'Intel(R) UHD Graphics 770'],
      memoryBytes: 16 * GIGABYTE, storageBytes: 500, storageFreeBytes: 100,
    })
    expect(pc.run).toHaveBeenCalledOnce()
    const [program, args] = pc.run.mock.calls[0]!
    expect(program).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(args.slice(0, -1)).toEqual(['-NoProfile', '-NonInteractive', '-Command'])
    // A double quote would end the command on its way through the command line.
    expect(args.at(-1)).toMatch(/^Get-CimInstance -ClassName Win32_VideoController [^"]+$/u)
    const arm = computer('win32', { powershell: 'ACPI\\QCOM0C36\\0|Qualcomm(R) Adreno(TM) X1-85 GPU\r\n' })
    await expect(read(arm)).resolves.toMatchObject({ gpus: ['Qualcomm(R) Adreno(TM) X1-85 GPU'] })
  })

  it('leaves out what the operating system does not tell', async () => {
    const pc = computer('win32', {}, new Error('the disk is gone'))
    pc.cpu.mockReturnValue(undefined)
    await expect(read(pc)).resolves.toEqual({ memoryBytes: 16 * GIGABYTE })
    await expect(read(computer('darwin', { system_profiler: 'not JSON' }))).resolves.not.toHaveProperty('gpus')
    // The Desktop app has no build for Linux, which has no program that names them everywhere.
    const linux = computer('linux', {})
    await expect(read(linux)).resolves.toEqual({ cpu: 'Example  CPU', memoryBytes: 16 * GIGABYTE, storageBytes: 500, storageFreeBytes: 100 })
    expect(linux.run).not.toHaveBeenCalled()
  })

  it('asks for the graphics processors until they are known, and looks at the disk each time', async () => {
    const pc = computer('win32', { powershell: 'PCI\\VEN_10DE|NVIDIA GeForce RTX 4070' })
    pc.run.mockRejectedValueOnce(new Error('PowerShell took too long'))
    const reader = new HardwareReader(pc)
    const signal = new AbortController().signal
    await expect(reader.read(signal)).resolves.not.toHaveProperty('gpus')
    pc.disk.mockResolvedValue({ bytes: 500, freeBytes: 90 })
    for (let time = 0; time < 2; time++) {
      await expect(reader.read(signal)).resolves.toMatchObject({ gpus: ['NVIDIA GeForce RTX 4070'], storageFreeBytes: 90 })
    }
    expect(pc.run).toHaveBeenCalledTimes(2)
  })

  it('is read from the computer that runs this test', async () => {
    const found = await new HardwareReader(systemHardware()).read(new AbortController().signal)
    expect(found.cpu).not.toBe('')
    expect(found.memoryBytes).toBeGreaterThan(GIGABYTE)
    expect(found.storageBytes).toBeGreaterThan(GIGABYTE)
    expect(found.storageFreeBytes).toBeGreaterThan(0)
    expect(found.storageFreeBytes).toBeLessThanOrEqual(found.storageBytes!)
    if (process.platform === 'darwin') expect(found.gpus?.length).toBeGreaterThan(0)
    // A computer in a data center may have no graphics processor.
    if (process.platform === 'win32') expect(found.gpus).toBeDefined()
  }, TIMEOUT)
})

/** A report for `now.signIn` on the computer `now.computer`, whose sends answer or fail with what a spec queues. */
function recordingReport(outcomes: Array<UsageOutcome | Error> = []) {
  const now: { signIn: string | undefined; computer: string | undefined } = { signIn: 'sign-in-a', computer: DEVICE }
  const sent: Array<readonly [string, string, Hardware]> = []
  const look = vi.fn((_signal: AbortSignal): Promise<Hardware> => Promise.resolve({ cpu: 'Example CPU' }))
  const report = new HardwareReport({
    signIn: () => Promise.resolve(now.signIn),
    computer: () => Promise.resolve(now.computer),
    read: look,
    send: (signIn, computer, hardware) => {
      sent.push([signIn, computer, hardware])
      const outcome = outcomes.shift() ?? 'sent'
      return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome)
    },
    intervalMs: DAY,
  })
  return { report, now, sent, look, flush: () => report.flush(new AbortController().signal) }
}

describe('HardwareReport', () => {
  it('tells the hardware once for each sign-in, and again a day later', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 })
    const { now, sent, look, flush } = recordingReport()
    await flush()
    vi.setSystemTime(DAY - 1)
    await flush()
    expect(sent).toEqual([['sign-in-a', DEVICE, { cpu: 'Example CPU' }]])
    expect(look).toHaveBeenCalledOnce()
    vi.setSystemTime(DAY)
    await flush()
    await flush()
    now.signIn = 'sign-in-b'
    await flush()
    await flush()
    expect(sent.map(([signIn]) => signIn)).toEqual(['sign-in-a', 'sign-in-a', 'sign-in-b'])
  })

  it('tells it again after a report that the site may take later, and a day after one it refused', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 })
    const { sent, flush } = recordingReport(['kept', 'kept', 'dropped'])
    for (let time = 0; time < 5; time++) await flush()
    expect(sent).toHaveLength(3)
    vi.setSystemTime(DAY)
    await flush()
    expect(sent).toHaveLength(4)
  })

  it('never rejects, and tells the hardware the next time, when the report fails', async () => {
    const { sent, flush } = recordingReport([new Error('the report failed')])
    await expect(flush()).resolves.toBeUndefined()
    await flush()
    await flush()
    expect(sent).toHaveLength(2)
  })

  it('tells nothing while signed out, or while the computer has no id', async () => {
    const { now, sent, look, flush } = recordingReport()
    now.signIn = undefined
    await flush()
    now.signIn = 'sign-in-a'
    now.computer = undefined
    await flush()
    expect(look).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })

  it('reads once at a time, and tells nothing of a reading that its signal cut short', async () => {
    const { report, sent, look, flush } = recordingReport()
    look.mockImplementationOnce(signal => new Promise((resolve) => {
      signal.addEventListener('abort', () => { resolve({}) }, { once: true })
    }))
    const stop = new AbortController()
    const first = report.flush(stop.signal)
    const second = flush()
    await vi.waitFor(() => { expect(look).toHaveBeenCalledOnce() })
    stop.abort()
    await Promise.all([first, second])
    expect(look).toHaveBeenCalledOnce()
    expect(sent).toEqual([])
    await flush()
    expect(sent).toEqual([['sign-in-a', DEVICE, { cpu: 'Example CPU' }]])
  })
})

/** Let more than one report time pass. */
const oneReportTime = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 1500) })

describe('the plugin\'s report of the hardware', () => {
  it('tells what this computer is made of, once in a day, and only with usage reports on', async () => {
    const live = { on: false }
    const { account, site } = composition = await compose({
      liveConfig: { ...AgentFeedback.Config({ reportIntervalMs: 1000 }), usageReports: { get: () => live.on } },
    })
    account.deviceId = DEVICE
    await oneReportTime()
    expect(site.requests).toEqual([])
    live.on = true
    await vi.waitFor(() => { expect(site.to(USAGE_PATH)).toHaveLength(1) }, { timeout: 30_000 })
    await oneReportTime()
    const [{ token, body }] = site.to(USAGE_PATH) as [typeof site.requests[number]]
    const found = await new HardwareReader(systemHardware()).read(new AbortController().signal)
    expect(site.requests).toHaveLength(1)
    expect([token, body]).toEqual([TOKEN, { calls: [], hardware: {
      platform: process.platform, computer: DEVICE,
      ...found.cpu === undefined ? {} : { cpu: found.cpu }, ...found.gpus === undefined ? {} : { gpus: found.gpus },
      memory_bytes: found.memoryBytes, storage_bytes: found.storageBytes, storage_free_bytes: expect.any(Number) as number,
    } }])
  }, TIMEOUT)

  it('tells it again after hardwareIntervalMs, and not to a site from before it, which refuses it, until then', async () => {
    const { account, site } = composition = await compose({ config: { reportIntervalMs: 1000, hardwareIntervalMs: 4000 } })
    site.failures.set(USAGE_PATH, { status: 400, message: 'calls must list 1 to 500 entries.' })
    account.deviceId = DEVICE
    await vi.waitFor(() => { expect(site.to(USAGE_PATH)).toHaveLength(1) }, { timeout: 30_000 })
    await oneReportTime()
    expect(site.to(USAGE_PATH)).toHaveLength(1)
    await vi.waitFor(() => { expect(site.to(USAGE_PATH)).toHaveLength(2) }, { timeout: 30_000 })
  }, TIMEOUT)
})
