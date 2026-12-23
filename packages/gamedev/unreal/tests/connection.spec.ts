import { once } from 'node:events'
import { connect, type Socket } from 'node:net'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { EditorConnection, MAX_PENDING, type EditorHello, type EditorMessage } from '../src/connection.ts'
import { until } from './scratch.ts'

const TOKEN = 'the token of this editor'
const HELLO = { type: 'hello', protocol: 3, token: TOKEN, role: 'editor', project: 'Race', projectFile: '/games/Race/Race.uproject' }

function frame(message: object, kind = 1): Buffer {
  const body = Buffer.from(JSON.stringify(message))
  const head = Buffer.alloc(5)
  head.writeUInt32LE(body.length + 1, 0)
  head.writeUInt8(kind, 4)
  return Buffer.concat([head, body])
}

/** Wait until a connection closes, also with a reset, as one does that ends with bytes unread. */
const closed = (socket: Socket): Promise<unknown> => new Promise((resolve) => { socket.once('close', resolve) })

interface Listening {
  readonly connection: EditorConnection
  /** What the editor said after its hello, and its end. */
  readonly seen: (EditorMessage | 'closed')[]
  readonly hellos: EditorHello[]
  readonly join: () => Promise<Socket>
  /** Wait until the server accepted every connection so far: it accepts them in order, and ends this one for its bytes. */
  readonly accepted: () => Promise<void>
}

async function listen(): Promise<Listening> {
  const seen: (EditorMessage | 'closed')[] = []
  const hellos: EditorHello[] = []
  const connection = await EditorConnection.listen(TOKEN, {
    opened: hello => hellos.push(hello), message: message => seen.push(message), closed: () => seen.push('closed'),
  })
  onTestFinished(() => { connection.close() })
  const join = async (): Promise<Socket> => {
    const socket = connect(connection.port, '127.0.0.1')
    socket.on('error', () => {})
    onTestFinished(() => { socket.destroy() })
    await once(socket, 'connect')
    return socket
  }
  return {
    connection,
    seen,
    hellos,
    join,
    accepted: async () => {
      const last = await join()
      last.write('no frame')
      await closed(last)
    },
  }
}

describe('EditorConnection', () => {
  it('passes the messages of the editor that presents the token, in parts and together, and sends it requests', async () => {
    const { connection, seen, hellos, join } = await listen()
    expect(connection.send({ type: 'tools', id: 1 })).toBe(false)
    const editor = await join()
    const bytes = Buffer.concat([frame(HELLO), frame({ type: 'status', ready: true, level: '/Game/A' }), frame({ type: 'logs', entries: [{ level: 'error', message: 'é' }] })])
    editor.write(bytes.subarray(0, 3))
    await new Promise(resolve => setTimeout(resolve, 20))
    editor.write(bytes.subarray(3, 40))
    await new Promise(resolve => setTimeout(resolve, 20))
    editor.write(bytes.subarray(40))
    await until(() => seen.length === 2)
    expect(hellos).toEqual([{ type: 'hello', protocol: 3, role: 'editor', project: 'Race', projectFile: '/games/Race/Race.uproject' }])
    expect(seen).toEqual([{ type: 'status', ready: true, level: '/Game/A' }, { type: 'logs', entries: [{ level: 'error', message: 'é' }] }])
    const received = once(editor, 'data')
    expect(connection.send({ type: 'tools', id: 1 })).toBe(true)
    expect((await received)[0]).toEqual(frame({ type: 'tools', id: 1 }))
    editor.end()
    await until(() => seen.length === 3)
    expect(seen.at(-1)).toBe('closed')
    expect(connection.send({ type: 'tools', id: 2 })).toBe(false)
  })

  it('joins a large message that comes in many chunks once, when it is complete', async () => {
    const { seen, join } = await listen()
    const editor = await join()
    editor.write(frame(HELLO))
    const entries = Array.from({ length: 4096 }, (_, index) => ({ level: 'stdout', message: `${index} ${'é'.repeat(1000)}` }))
    const bytes = frame({ type: 'logs', entries })
    const concat = vi.spyOn(Buffer, 'concat')
    onTestFinished(() => { concat.mockRestore() })
    // The head of the message comes in parts too, and the rest in pieces smaller than those that a socket reads.
    for (const end of [2, 4]) {
      editor.write(bytes.subarray(end - 2, end))
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    for (let start = 4; start < bytes.length; start += 4096) editor.write(bytes.subarray(start, start + 4096))
    await until(() => seen.length === 1)
    expect(seen).toEqual([{ type: 'logs', entries }])
    const copied = concat.mock.results.reduce((sum, { value }) => sum + (value as Buffer).length, 0)
    expect(copied).toBeLessThan(2 * bytes.length)
  })

  it('closes the connection of any other program, whose place the next one can take', async () => {
    const { connection, seen, join } = await listen()
    const strangers = [
      frame({ ...HELLO, token: 'guess' }), frame({ type: 'status', ready: true, level: '' }), frame(HELLO, 2),
      Buffer.from([0, 0, 0, 0, 1]), Buffer.from([1, 0, 1, 0, 1]), Buffer.from('GET / HTTP/1.1\r\n\r\n'), Buffer.concat([Buffer.from([2, 0, 0, 0, 1]), Buffer.from('{')]),
    ]
    expect(2 * strangers.length).toBeGreaterThan(MAX_PENDING)
    for (const bytes of [...strangers, ...strangers]) {
      const stranger = await join()
      stranger.write(bytes)
      await closed(stranger)
    }
    expect(connection.turnedAway).toBe(false)
    const editor = await join()
    editor.write(frame(HELLO))
    editor.write(frame({ type: 'busy', frame: 1, ms: 5 }))
    await until(() => seen.length === 1)
    const second = await join()
    second.write(frame(HELLO))
    await closed(second)
    expect(seen).toEqual([{ type: 'busy' }])
  })

  it('waits for the hello as long as the editor takes, and ends the connections of other programs then', async () => {
    const { seen, hellos, join, accepted } = await listen()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => { vi.useRealTimers() })
    const silent = await join()
    const partial = await join()
    partial.write(frame(HELLO).subarray(0, 10))
    const editor = await join()
    await accepted()
    vi.advanceTimersByTime(10 * 60_000)
    vi.useRealTimers()
    const others = [silent, partial].map(closed)
    editor.write(Buffer.concat([frame(HELLO), frame({ type: 'busy', frame: 1, ms: 5 })]))
    await until(() => seen.length === 1)
    expect(seen).toEqual([{ type: 'busy' }])
    expect(hellos).toHaveLength(1)
    await Promise.all(others)
  })

  it('lets no more than a few programs wait, ends none that waits for another, and tells that one found no room', async () => {
    const { connection, hellos, join } = await listen()
    const waiting: Socket[] = []
    while (waiting.length < MAX_PENDING) waiting.push(await join())
    await closed(await join())
    expect(connection.turnedAway).toBe(true)
    // The editor is one of those that wait.
    const editor = waiting.pop() as Socket
    const ended = waiting.map(closed)
    editor.write(frame(HELLO))
    await Promise.all(ended)
    expect(hellos).toHaveLength(1)
    expect(connection.turnedAway).toBe(false)
    // One that comes now is no editor.
    await closed(await join())
    expect(connection.turnedAway).toBe(false)
  })

  it('ends the connections that still wait when it closes', async () => {
    const { connection, seen, join, accepted } = await listen()
    const waiting = [await join(), await join()]
    await accepted()
    const ended = waiting.map(closed)
    connection.close()
    await Promise.all(ended)
    expect(seen).toEqual([])
  })

  it.each<[string, readonly object[]]>([
    ['sends a message that is none of its protocol', [HELLO, { type: 'riddle' }]],
    ['speaks another protocol', [{ ...HELLO, protocol: 2 }]],
    ['is no editor', [{ ...HELLO, role: 'game' }]],
  ])('ends the connection of an editor that %s, and says so', async (_what, messages) => {
    const { seen, join } = await listen()
    const editor = await join()
    editor.write(Buffer.concat(messages.map(message => frame(message))))
    await until(() => seen.includes('closed'))
    expect(seen).toEqual(['closed'])
  })

  it('reports the end of an editor whose connection breaks', async () => {
    const { seen, join } = await listen()
    const editor = await join()
    editor.write(Buffer.concat([frame(HELLO), frame({ type: 'busy', frame: 1, ms: 5 })]))
    await until(() => seen.length === 1)
    editor.resetAndDestroy()
    await until(() => seen.length === 2)
    expect(seen.at(-1)).toBe('closed')
  })

  it('reports a port that cannot be had', async () => {
    const { connection } = await listen()
    connection.close()
    expect(() => connection.port).toThrow()
  })
})
