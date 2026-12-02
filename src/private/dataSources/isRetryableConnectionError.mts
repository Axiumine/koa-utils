import { AccessDeniedError, ConnectionAcquireTimeoutError, ConnectionError } from 'sequelize'

/**
 * Retry filter of the MariaDB `sequelize` instance: `true` only for an error that says the statement never reached the
 * server, so running it again cannot apply it twice.
 *
 * That is the `ConnectionError` family the mariadb dialect throws while it opens a connection (refused, host not
 * found or not reachable, invalid, timed out). An error of a running statement is a `DatabaseError` and is never
 * retried: a duplicate key, a syntax error and a deadlock would fail the same way again, and a statement that was
 * cut off by a lost connection may already have been committed.
 *
 * Two members of the family are left out on purpose. `AccessDeniedError` is the credentials, which a retry cannot fix.
 * `ConnectionAcquireTimeoutError` is a pool that stayed exhausted for the whole `acquire` period: a retry would only
 * queue for another period, up to `max` times, and multiply the load on the pool that is already full.
 *
 * It never throws and answers `false` for any value, a `null` or `undefined` rejection (a consumer hook can produce
 * one) and a hostile object (a `Proxy` whose prototype lookup throws) included. That needs two things, both about how
 * `retry-as-promised` calls a `match` function. It tries `error instanceof match` first and uses `match(error)` as a
 * predicate only when that throws, which it does for an arrow function and an object, but not for `null`, `undefined`
 * or any other primitive: `instanceof` answers `false` for those, and the library goes on to `err.toString()`, throws
 * inside its own handler and the query never settles. The `Symbol.hasInstance` below throws for every value, so the
 * library always takes the predicate path. The `try` keeps a throw of this function out of that same handler.
 */
export const isRetryableConnectionError = (error: unknown): boolean => {
	try {
		return (
			error instanceof ConnectionError &&
			!(error instanceof AccessDeniedError) &&
			!(error instanceof ConnectionAcquireTimeoutError)
		)
	} catch {
		return false
	}
}

// Function.prototype[Symbol.hasInstance] is not writable, so an assignment fails: the property has to be defined.
Object.defineProperty(isRetryableConnectionError, Symbol.hasInstance, {
	value: (): never => {
		throw new TypeError('isRetryableConnectionError is a predicate, not a constructor: do not use it with instanceof')
	}
})
