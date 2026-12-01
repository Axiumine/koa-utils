import type { IClientShape } from './IClientShape.mjs'

/**
 * Throws a `TypeError` for a client that has no `on` or no `removeListener` (not an `EventEmitter`). Both are checked
 * before either is called, so that nothing is attached that cannot be taken off again. The text is fixed.
 */
export function assertEmitter(client: Pick<IClientShape, 'on' | 'removeListener'>): void {
	if (typeof client.on !== 'function' || typeof client.removeListener !== 'function') {
		throw new TypeError('the Client of the driver must be an EventEmitter: it needs on and removeListener')
	}
}
