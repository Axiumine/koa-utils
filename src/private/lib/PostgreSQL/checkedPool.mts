import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'

import type { IPendingItem } from './IPendingItem.mjs'
import type { IPoolConnectCallback } from './IPoolConnectCallback.mjs'
import type { IPoolConstructor } from './IPoolConstructor.mjs'
import type { IPoolShape } from './IPoolShape.mjs'
import type { IReportSettings } from './IReportSettings.mjs'
import { reportConnectFailure } from './reportConnectFailure.mjs'

/**
 * The text of the plain `Error` that pg-pool 3 gives a request whose `connectionTimeoutMillis` timer ran out in the
 * queue of a full pool (`node_modules/pg-pool/index.js`, in `connect`). A spec reads the installed pg-pool and fails
 * when the text is not there any more.
 */
const DRIVER_CHECKOUT_TIMEOUT = 'timeout exceeded when trying to connect'

/**
 * The `DbConnectError` with the reason `CHECKOUT_TIMEOUT` for the driver's own plain `Error` of the checkout timer, counted
 * and logged once; `undefined` for any other value, a `DbConnectError` and an `Error` of another class or text included.
 * Only the exact plain `Error` is mapped, so a failure of another origin that happens to carry the same text is never
 * taken for the timer.
 */
function checkoutTimeout(error: unknown, settings: IReportSettings): DbConnectError | undefined {
	if (
		!(error instanceof Error) ||
		Object.getPrototypeOf(error) !== Error.prototype ||
		error.message !== DRIVER_CHECKOUT_TIMEOUT
	) {
		return undefined
	}
	const failure = new DbConnectError('CHECKOUT_TIMEOUT')
	reportConnectFailure(failure, 'db_pool_checkout_timeouts_total', settings)
	return failure
}

/** The promise form: a throw out of the driver's `connect` is a rejection, and the checkout timeout is mapped. */
async function checkoutPromise(connect: () => Promise<unknown>, settings: IReportSettings): Promise<unknown> {
	try {
		return await connect()
	} catch (error) {
		throw checkoutTimeout(error, settings) ?? error
	}
}

/**
 * The callback form: the error handed to the callback is mapped, and a throw out of the driver's `connect` (a `Client`
 * the driver cannot build throws from `connect` itself, not through the callback) is handed to the callback instead.
 * A throw of the callback itself, which pg-pool can call before it returns, is not caught here.
 */
function checkoutWithCallback(
	connect: (relay: IPoolConnectCallback) => void,
	callback: IPoolConnectCallback,
	settings: IReportSettings
): void {
	const state = { answered: false }
	try {
		connect((error, client, done) => {
			state.answered = true
			callback(checkoutTimeout(error, settings) ?? error, client, done)
		})
	} catch (error) {
		if (state.answered) throw error
		callback(error as Error)
	}
}

const noop = (): void => undefined

/**
 * Answers the request of a client that could not be built, with the error of the build, once, and lets the next request
 * go on. pg-pool builds the client first in `newClient`, so nothing was registered, counted or answered when it threw. A
 * request whose timer ran out was answered with the timeout error already: it is not answered again. The pulse is
 * scheduled, not called, so that a queue of requests that all fail does not nest one call in the next, and it is
 * scheduled first, so that a callback of the request that throws cannot keep the next request from being served.
 */
function answerBuildFailure(pool: IPoolShape, pendingItem: IPendingItem, error: unknown): void {
	process.nextTick(() => {
		pool._pulseQueue?.()
	})
	if (pendingItem.timedOut !== true) pendingItem.callback(error as Error, undefined, noop)
}

/**
 * The subclass of the driver's `Pool` that `createPool` returns an instance of. Its `connect`, in the promise form and
 * in the callback form (`pool.query` calls `connect` with a callback), does two things the driver does not:
 *
 * - The driver's plain `Error` for a checkout whose `checkoutTimeoutMs` timer ran out becomes a `DbConnectError` with
 *   the reason `CHECKOUT_TIMEOUT`, counted under `db_pool_checkout_timeouts_total` and logged.
 * - A throw out of the driver's `connect` (the constructor of a `Client` that cannot be built, which pg-pool runs
 *   inside `connect`) is a rejection of the promise, or the error of the callback, and not a synchronous throw.
 *
 * Its `newClient` covers the other places where pg-pool builds a client: `_pulseQueue` calls it from the end callback of
 * a removed client, and a throw there is an uncaught exception that also loses the waiting request. A throw out of
 * `super.newClient` answers the request with the error, and the pool goes on with the next one. When the driver's pool
 * has no `newClient` method this is not possible, and `connect` is all that is covered: a warning says so, once for each
 * pool made.
 */
export function checkedPool(Base: IPoolConstructor, settings: IReportSettings): IPoolConstructor {
	if (typeof Base.prototype.newClient !== 'function') {
		settings.logger.warn('database pool driver is not fully supported', { reason: 'POOL_NEW_CLIENT_MISSING' })
	}
	return class CheckedPool extends Base {
		override connect(): Promise<unknown>
		override connect(callback: IPoolConnectCallback): void
		override connect(callback?: IPoolConnectCallback): Promise<unknown> | void {
			// pg-pool picks the form with `cb ? ... : promise`: null and 0 are no callback either
			if (!callback) return checkoutPromise(() => super.connect(), settings)
			checkoutWithCallback(
				(relay) => {
					super.connect(relay)
				},
				callback,
				settings
			)
			return undefined
		}

		override newClient(pendingItem: IPendingItem): void {
			try {
				super.newClient(pendingItem)
			} catch (error) {
				answerBuildFailure(this, pendingItem, error)
			}
		}
	}
}
