import type { IPendingItem } from './IPendingItem.mjs'
import type { IPoolConnectCallback } from './IPoolConnectCallback.mjs'

/** The members of the driver's pool that the checked subclass uses or overrides. */
export interface IPoolShape {
	connect(): Promise<unknown>
	connect(callback: IPoolConnectCallback): void
	/**
	 * pg-pool 3 builds a client in this method for a request: `connect` calls it when the pool has room, and `_pulseQueue`
	 * calls it for the request that waited (after a release, a removal, an expiry or a failed connect of another client).
	 * It builds the client first, before it touches the list of clients or the request.
	 */
	newClient(pendingItem: IPendingItem): void
	/** Gives the next waiting request a client, or builds one. pg-pool itself calls it when it drops a client. */
	_pulseQueue?(): void
}
