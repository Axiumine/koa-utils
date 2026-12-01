import type { ReadStream } from 'node:fs'

import { abortOptions, type ICallLimits, type ISendOptions } from './abortOptions.mjs'

// a stream that was destroyed with an error carries it; one destroyed with none has no error of its own to give
const errorOf = (body: ReadStream, message: string): Error => body.errored ?? new Error(message)

/**
 * Send a request whose body is a file stream, and fail at once when the stream fails.
 *
 * The SDK only pipes the stream into the request. A stream that cannot be opened (a missing file), that errors at its first
 * read (a directory), or that was destroyed never ends, so the request never ends: the call would wait for the
 * `socketTimeout` of the client and reject with a `TimeoutError`. This races the request against the `error` event and the
 * `close` event of the stream. When the stream fails first, the request is aborted (the socket goes) and the call rejects
 * with the error of the stream. The listeners are removed when the call ends, however it ends.
 *
 * Nothing is sent for a stream that is already destroyed or already ended, nor for a `timeoutMs` that is not valid.
 *
 * @param send   sends the request with the options it is given
 * @param limits `signal` and `timeoutMs` of the call
 * @param body   the file stream of the request
 * @throws the error of the stream, `Error` for a stream closed without one, and what `send` rejects with
 */
export async function sendFileStream(
	send: (options: ISendOptions | undefined) => Promise<unknown>,
	limits: ICallLimits,
	body: ReadStream
): Promise<void> {
	const controller = new AbortController()
	const options = abortOptions(limits, controller.signal)
	if (body.destroyed || body.readableEnded)
		throw errorOf(body, 'The file stream was destroyed or read to its end before the call')

	let rejectFailed!: (error: Error) => void
	const failed = new Promise<never>((_resolve, reject) => {
		rejectFailed = reject
	})
	const fail = (error: Error) => {
		rejectFailed(error)
		controller.abort()
	}
	const onClose = () => {
		if (!body.readableEnded) fail(errorOf(body, 'The file stream was closed before it was read to its end'))
	}
	body.once('error', fail)
	body.once('close', onClose)

	try {
		// the loser of the race is never an unhandled rejection: `Promise.race` has subscribed to both
		await Promise.race([send(options), failed])
	} finally {
		body.off('error', fail)
		body.off('close', onClose)
	}
}
