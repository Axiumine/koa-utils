import type { IPoolConnectCallback } from './IPoolConnectCallback.mjs'

/**
 * What pg-pool 3 keeps for one request that waits for a client (`PendingItem`): the function that answers the request,
 * and a flag that pg-pool sets when the `connectionTimeoutMillis` timer of the request ran out and the request was
 * answered with the timeout error already. The callback of a request that has a timer clears that timer when it is called.
 */
export interface IPendingItem {
	readonly callback: IPoolConnectCallback
	readonly timedOut?: boolean
}
