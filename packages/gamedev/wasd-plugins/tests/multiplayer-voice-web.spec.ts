/**
 * The page side of the WASD Multiplayer add-on's Web voice chat, `window.__wasdVoice`, which
 * `addon/wasd_multiplayer/internal/voice_web.gd` installs, in a stand-in browser: when voice goes off, and on again,
 * while the browser still asks about the microphone or loads the capture module, the older start's late answer stops
 * the microphone it was granted and leaves the newer start's microphone, capture, and encoder alone.
 */
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const SOURCE = readFileSync(new URL('../addon/wasd_multiplayer/internal/voice_web.gd', import.meta.url), 'utf8')
const SHIM = /const _SHIM := """\n([\s\S]*?)\n"""/.exec(SOURCE)?.[1]

/** A browser call that the test answers. */
interface Pending<T> {
  resolve(value: T): void
  reject(error: Error): void
}

/** A microphone track; it records whether it was stopped. */
class FakeTrack {
  stopped = false
  stop(): void { this.stopped = true }
  getSettings(): Record<string, string> { return { echoCancellation: 'all' } }
  addEventListener(): void {}
}

/** A microphone stream that the browser grants. */
class FakeStream {
  readonly track = new FakeTrack()
  getTracks(): FakeTrack[] { return [this.track] }
  getAudioTracks(): FakeTrack[] { return [this.track] }
}

/** A Web Audio node of any kind. */
class FakeNode {
  readonly gain = { value: 1, setTargetAtTime: (): void => {} }
  readonly port = { onmessage: null, postMessage: (): void => {} }
  connect(): void {}
  disconnect(): void {}
}

/** The parts of `window.__wasdVoice` that these tests drive and read. */
interface VoiceShim {
  readonly state: string
  readonly mic: string
  readonly stream: FakeStream | null
  start(): void
  stop(): void
}

/** A page running the shim, and what its browser was asked for. */
interface Page {
  readonly voice: VoiceShim
  /** getUserMedia calls, in order. */
  readonly asks: Pending<FakeStream>[]
  /** Loads of the capture module, in order. */
  readonly modules: Pending<undefined>[]
  /** Each AudioContext the page made, with the microphone streams it took in. */
  readonly contexts: { readonly captured: FakeStream[] }[]
  /** The AudioContext of each capture node the page made. */
  readonly captures: object[]
  /** The state of each Opus encoder the page made. */
  readonly encoders: { readonly state: string }[]
}

/**
 * Runs the shim in a stand-in browser.
 * @param worklet - whether the browser has AudioWorklet, whose capture module loads asynchronously.
 * @returns the page.
 */
function openPage(worklet: boolean): Page {
  if (SHIM === undefined || SHIM.includes('\\')) throw new Error('voice_web.gd holds no _SHIM that the page runs as written')
  const asks: Pending<FakeStream>[] = []
  const modules: Pending<undefined>[] = []
  const contexts: { readonly captured: FakeStream[] }[] = []
  const captures: object[] = []
  const encoders: { state: string }[] = []
  const ask = <T>(list: Pending<T>[]): Promise<T> => new Promise<T>((resolve, reject) => { list.push({ resolve, reject }) })
  class FakeContext {
    state = 'running'
    readonly sampleRate = 48000
    readonly currentTime = 0
    readonly destination = new FakeNode()
    readonly captured: FakeStream[] = []
    readonly audioWorklet = worklet ? { addModule: (): Promise<undefined> => ask(modules) } : undefined
    constructor() { contexts.push(this) }
    createGain(): FakeNode { return new FakeNode() }
    createMediaStreamSource(stream: FakeStream): FakeNode {
      this.captured.push(stream)
      return new FakeNode()
    }
    createScriptProcessor(): FakeNode {
      captures.push(this)
      return new FakeNode()
    }
    resume(): Promise<void> { return Promise.resolve() }
    close(): Promise<void> {
      this.state = 'closed'
      return Promise.resolve()
    }
  }
  class FakeWorkletNode extends FakeNode {
    constructor(context: object) {
      super()
      captures.push(context)
    }
  }
  class FakeEncoder {
    state = 'unconfigured'
    static isConfigSupported(config: object): Promise<{ supported: boolean; config: object }> {
      return Promise.resolve({ supported: true, config })
    }
    constructor() { encoders.push(this) }
    configure(): void { this.state = 'configured' }
    close(): void { this.state = 'closed' }
    flush(): Promise<void> { return Promise.resolve() }
    encode(): void {}
  }
  const sandbox: Record<string, unknown> & { __wasdVoice?: VoiceShim } = {
    AudioContext: FakeContext,
    AudioWorkletNode: FakeWorkletNode,
    AudioEncoder: FakeEncoder,
    // Constructors that the page checks for, or makes without reading back.
    AudioDecoder: Object.assign(function AudioDecoder(): void {}, {
      isConfigSupported: (): Promise<{ supported: boolean }> => Promise.resolve({ supported: true }),
    }),
    AudioData: function AudioData(): void {},
    EncodedAudioChunk: function EncodedAudioChunk(): void {},
    Blob: function Blob(): void {},
    URL: { createObjectURL: (): string => 'blob:capture', revokeObjectURL: (): void => {} },
    document: {},
    navigator: { mediaDevices: { getUserMedia: (): Promise<FakeStream> => ask(asks) } },
    performance: { now: (): number => 0 },
    addEventListener: (): void => {},
  }
  sandbox.window = sandbox
  runInNewContext(SHIM, sandbox)
  const voice = sandbox.__wasdVoice
  if (voice === undefined) throw new Error('the shim installed no window.__wasdVoice')
  return { voice, asks, modules, contexts, captures, encoders }
}

/** Lets the page's pending promise callbacks run. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => { setImmediate(resolve) })
}

/** Starts voice, turns it off while the browser asks about the microphone, and starts it again. */
async function offAndOnWhileAsked(page: Page): Promise<void> {
  page.voice.start()
  await settle()
  page.voice.stop()
  page.voice.start()
  await settle()
  expect(page.asks).toHaveLength(2)
}

describe('the Web voice chat page when voice goes off and on again while a start waits on the browser', () => {
  it.each([
    ['the older start', [0, 1]],
    ['the newer start', [1, 0]],
  ] as const)('stops the microphone granted to the older start, with %s granted first, and keeps the newer one', async (_first, order) => {
    const page = openPage(false)
    await offAndOnWhileAsked(page)
    const streams = [new FakeStream(), new FakeStream()]
    for (const index of order) {
      page.asks[index]?.resolve(streams[index] ?? new FakeStream())
      await settle()
    }
    const [older, newer] = streams
    expect(older?.track.stopped).toBe(true)
    expect(newer?.track.stopped).toBe(false)
    expect(page.voice.state).toBe('on')
    expect(page.voice.stream).toBe(newer)
    expect(page.contexts.map(context => context.captured)).toEqual([[], [newer]])
    expect(page.captures).toEqual([page.contexts[1]])
    expect(page.encoders.map(encoder => encoder.state)).toEqual(['configured'])
    page.voice.stop()
    expect(newer?.track.stopped).toBe(true)
  })

  it('leaves the newer start alone when the browser refuses the older one', async () => {
    const page = openPage(false)
    await offAndOnWhileAsked(page)
    const newer = new FakeStream()
    page.asks[1]?.resolve(newer)
    await settle()
    page.asks[0]?.reject(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }))
    await settle()
    expect(page.voice.state).toBe('on')
    expect(page.voice.mic).toBe('')
    expect(newer.track.stopped).toBe(false)
    expect(page.encoders.map(encoder => encoder.state)).toEqual(['configured'])
  })

  it('adds no capture for an older start whose capture module loads after voice went off and on again', async () => {
    const page = openPage(true)
    page.voice.start()
    await settle()
    const older = new FakeStream()
    page.asks[0]?.resolve(older)
    await settle()
    expect(page.modules).toHaveLength(1)
    page.voice.stop()
    page.voice.start()
    await settle()
    page.asks[1]?.resolve(new FakeStream())
    await settle()
    page.modules[0]?.resolve(undefined)
    await settle()
    page.modules[1]?.resolve(undefined)
    await settle()
    expect(older.track.stopped).toBe(true)
    expect(page.voice.state).toBe('on')
    expect(page.captures).toEqual([page.contexts[1]])
    expect(page.encoders.map(encoder => encoder.state)).toEqual(['configured'])
  })
})
