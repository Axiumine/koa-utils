import { assertEmitter } from './assertEmitter.mjs'
import type { IClientShape } from './IClientShape.mjs'
import type { IClientWatch } from './IClientWatch.mjs'

/**
 * Listens to the `error` event of a client that is not yet in the pool. pg-pool puts its own listener on a client only
 * when the callback of the connect fires, and the callback of the checked client waits for the session check. Between
 * the end of the driver's connect and that callback the client is live (a reset or a close of the socket is an `error`
 * event) and, with no listener, Node throws the event and the process ends. This listener closes that window: the event
 * rejects `dropped`, which the connect races against its work. The caller calls `stop` when the race is over.
 *
 * Throws a `TypeError` for a client that has no `on` or no `removeListener` (not an `EventEmitter`), through
 * `assertEmitter`. Both are checked before either is called, so that nothing is attached that cannot be taken off again,
 * and the caller (which has not started a timer or a connect yet) fails with this error and not with a bare
 * `client.removeListener is not a function` after a live connection was made. The checked client makes the same check in
 * its constructor, so a pool made by `createPool` meets it before any connect.
 */
export function watchClientErrors(client: Pick<IClientShape, 'on' | 'removeListener'>): IClientWatch {
	assertEmitter(client)
	let fail!: (error: Error) => void
	const dropped = new Promise<never>((_, reject) => {
		fail = reject
	})
	client.on('error', fail)
	return {
		dropped,
		stop: (): void => {
			client.removeListener('error', fail)
		}
	}
}
