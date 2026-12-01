import type { Readable } from 'node:stream'

const ignore = (): void => undefined

/**
 * Destroys a stream the call owns, and keeps one silent `error` listener on it for good.
 *
 * Destroying a file stream that has not finished opening does not end its work: the open fails or succeeds afterwards, and
 * a failure (`ENOENT`, `EISDIR`, `EACCES`) is emitted as an `error` event on the stream after the call has rejected. By
 * then the call has taken its own listener off, and an `error` event with no listener is an uncaught exception that ends
 * the process. The listener is attached before the destroy and is never removed: the stream is dead, nothing reads its
 * errors, and the listener only keeps what the stream emits while it is being destroyed from reaching the process.
 */
export function destroyQuietly(stream: Readable): void {
	stream.on('error', ignore)
	stream.destroy()
}
