/**
 * Keep undici's HTTP/2 idle-session teardown from ending a `dsh` process.
 *
 * undici 8, which Node 26 bundles for its built-in `fetch`, negotiates HTTP/2 by default and closes a session that stays
 * idle for its keep-alive timeout by destroying the socket with `InformationalError('socket idle timeout')`. Node then
 * destroys every stream the session still tracks with that error. A stream whose request was aborted keeps no `error`
 * listener (nodejs/undici#6143), so the error is uncaught and the launcher's fail-loud handler exits the process. The
 * guard gives every client HTTP/2 stream an `error` listener as Node creates it, whichever dispatcher opened the session.
 * The listener consumes that informational error and throws any other error that the stream has no other listener for,
 * as `emit` would have thrown it.
 * @module @deepseek-ai/dsh/wasdengine-h2-idle
 */

import diagnosticsChannel from 'node:diagnostics_channel'
import type { ClientHttp2Stream } from 'node:http2'

/** Node publishes `{ stream, headers }` on this channel when `ClientHttp2Session.request()` creates a stream. */
const STREAM_CREATED_CHANNEL = 'http2.client.stream.created'

/**
 * Whether a value is undici's informational HTTP/2 idle-session teardown.
 * @param error - the value a stream emitted.
 * @returns true for an `InformationalError` with code `UND_ERR_INFO` whose message names the socket idle timeout.
 */
export function isH2IdleTimeout(error: unknown): boolean {
  return error instanceof Error
    && error.name === 'InformationalError'
    && 'code' in error && error.code === 'UND_ERR_INFO'
    && error.message.includes('socket idle timeout')
}

/**
 * Streams that carry the listener. It spans installs as Node's channel does, so overlapping installs, such as two
 * profiles booted in one test process, add one listener per stream and its `listenerCount` test stays exact.
 */
const guarded = new WeakSet<ClientHttp2Stream>()

function guardStream(message: unknown): void {
  const { stream } = message as { readonly stream: ClientHttp2Stream }
  if (guarded.has(stream)) return
  guarded.add(stream)
  stream.on('error', (error: unknown) => {
    if (isH2IdleTimeout(error)) return
    if (stream.listenerCount('error') === 1) throw error
  })
}

/**
 * Give every client HTTP/2 stream that Node creates from now on the idle-teardown listener.
 *
 * Streams created before the call, or after the returned function runs while no other install is active, get none. A
 * stream keeps its listener after removal.
 * @returns a function that ends this install.
 */
export function installH2IdleGuard(): () => void {
  const onStreamCreated = (message: unknown): void => { guardStream(message) }
  diagnosticsChannel.subscribe(STREAM_CREATED_CHANNEL, onStreamCreated)
  return () => { diagnosticsChannel.unsubscribe(STREAM_CREATED_CHANNEL, onStreamCreated) }
}
