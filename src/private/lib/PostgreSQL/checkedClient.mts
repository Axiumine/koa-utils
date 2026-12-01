import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'

import { assertEmitter } from './assertEmitter.mjs'
import { connectAndCheck } from './connectAndCheck.mjs'
import { errorCodeOf } from './errorCodeOf.mjs'
import type { IClientConstructor } from './IClientConstructor.mjs'
import type { IConnectCallback } from './IConnectCallback.mjs'
import type { IConnectSettings } from './IConnectSettings.mjs'
import { reportConnectFailure } from './reportConnectFailure.mjs'

/**
 * The subclass of the driver's client that every connection of the pool is made with (the `Client` option of the
 * pool).
 *
 * Its constructor makes two checks, before the driver's pool registers the client. A throw of the driver's own
 * constructor (node-postgres reads the `sslrootcert` file there, so an unreadable file throws `ENOENT: ... open
 * '<the path>'`) is counted under `db_pool_connect_failures_total`, logged, and thrown again as a `DbConnectError` with
 * the reason `CONNECT_FAILED` and the short `code` of the error, so the text of the driver, which names the path, goes
 * no further. A client with no `on` or no `removeListener` is refused with the `TypeError` of `assertEmitter`, uncounted
 * and unlogged: it is a fault of a hand-written driver, not of the database. `checkedPool` hands both to the caller of
 * `pool.connect()` as a rejection.
 *
 * Its `connect`, in the promise form and in the callback form pg-pool uses, runs the driver's connect, the login and
 * the session check inside one deadline.
 */
export function checkedClient(Base: IClientConstructor, settings: IConnectSettings): IClientConstructor {
	return class CheckedClient extends Base {
		constructor(config: Record<string, unknown>) {
			try {
				super(config)
			} catch (error) {
				const failure = new DbConnectError('CONNECT_FAILED', errorCodeOf(error))
				reportConnectFailure(failure, 'db_pool_connect_failures_total', settings)
				throw failure
			}
			assertEmitter(this)
		}

		override connect(): Promise<void>
		override connect(callback: IConnectCallback): void
		override connect(callback?: IConnectCallback): Promise<void> | void {
			const done = connectAndCheck(this, () => super.connect(), settings)
			// node-postgres picks the form with `if (callback)`: null is no callback either
			if (!callback) return done
			done.then(
				() => {
					callback(null)
				},
				(error: unknown) => {
					callback(error as Error)
				}
			)
			return undefined
		}
	}
}
