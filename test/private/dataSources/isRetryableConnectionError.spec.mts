/**
 * Tests for private/dataSources/isRetryableConnectionError.mts
 *
 * isRetryableConnectionError(err) → true only for ConnectionError family raised while opening a
 * connection → statement never reached server → rerun cannot apply it twice.
 *
 * Before the fix `retry.match` was empty → retry-as-promised retried EVERY error: ER_DUP_ENTRY,
 * syntax error, deadlock, and write cut off by lost connection (may be committed already → duplicate row).
 * Pinned both ways: family members true, AccessDeniedError + ConnectionAcquireTimeoutError false
 * (retry cannot cure credentials, would only requeue on exhausted pool), every DatabaseError false.
 *
 * Never throws, false for ANY value. retry-as-promised: `err instanceof match` first, `match(err)` as predicate only if
 * instanceof throw. Arrow fn + object → throw → predicate. null / undefined → instanceof false, no throw → library go on to
 * `err.toString()` inside own `.catch` handler → TypeError → unhandled rejection, query never settle, node exit 1.
 * Fix = throwing `Symbol.hasInstance` (library always take predicate path) + try/catch (hostile Proxy must not throw
 * inside same handler). Pinned through real sequelize.query in test/dataSources/MariaDB.spec.mts.
 */
import { isRetryableConnectionError } from '@private/dataSources/isRetryableConnectionError.mjs'
import { expect } from 'chai'
import {
	AccessDeniedError,
	ConnectionAcquireTimeoutError,
	ConnectionError,
	ConnectionRefusedError,
	ConnectionTimedOutError,
	DatabaseError,
	ForeignKeyConstraintError,
	HostNotFoundError,
	HostNotReachableError,
	InvalidConnectionError,
	TimeoutError,
	UniqueConstraintError
} from 'sequelize'

// ---------------------------------------------------------------------------

const cause = new Error('driver error')
// DatabaseError family want a driver error that carry the sql
const dbCause = Object.assign(new Error('driver error'), { sql: 'SELECT 1' })

describe('isRetryableConnectionError', () => {
	it('is true for the plain ConnectionError, the one the mariadb dialect throws for a connect timeout', () => {
		expect(isRetryableConnectionError(new ConnectionError(cause))).to.equal(true)
	})

	it('is true for refused, host not found, host not reachable, invalid and timed out connections', () => {
		expect(isRetryableConnectionError(new ConnectionRefusedError(cause))).to.equal(true)
		expect(isRetryableConnectionError(new HostNotFoundError(cause))).to.equal(true)
		expect(isRetryableConnectionError(new HostNotReachableError(cause))).to.equal(true)
		expect(isRetryableConnectionError(new InvalidConnectionError(cause))).to.equal(true)
		expect(isRetryableConnectionError(new ConnectionTimedOutError(cause))).to.equal(true)
	})

	it('is false for AccessDeniedError: a retry cannot fix the credentials', () => {
		expect(isRetryableConnectionError(new AccessDeniedError(cause))).to.equal(false)
	})

	it('is false for ConnectionAcquireTimeoutError: a retry would only queue on the exhausted pool again', () => {
		expect(isRetryableConnectionError(new ConnectionAcquireTimeoutError(cause))).to.equal(false)
	})

	it('is false for the errors of a running statement, whatever the code', () => {
		expect(isRetryableConnectionError(new DatabaseError(dbCause))).to.equal(false)
		expect(isRetryableConnectionError(new UniqueConstraintError({ parent: dbCause }))).to.equal(false)
		expect(isRetryableConnectionError(new ForeignKeyConstraintError({ parent: dbCause }))).to.equal(false)
		expect(isRetryableConnectionError(new TimeoutError(dbCause))).to.equal(false)
	})

	it('is false for a plain Error, a look-alike object, a string, null and undefined', () => {
		expect(isRetryableConnectionError(new Error('SequelizeConnectionError'))).to.equal(false)
		expect(isRetryableConnectionError({ name: 'SequelizeConnectionError' })).to.equal(false)
		expect(isRetryableConnectionError('SequelizeConnectionError')).to.equal(false)
		expect(isRetryableConnectionError(null)).to.equal(false)
		expect(isRetryableConnectionError(undefined)).to.equal(false)
	})

	it('is false, and does not throw, for a Proxy whose prototype lookup throws', () => {
		// getPrototypeOf trap throw → `instanceof` throw inside filter → library handler would die → query never settle.
		const hostile = new Proxy(
			{},
			{
				getPrototypeOf() {
					throw new Error('trap boom')
				}
			}
		)

		expect(isRetryableConnectionError(hostile)).to.equal(false)
	})

	it('is false, and does not throw, for a revoked Proxy', () => {
		const { proxy, revoke } = Proxy.revocable({}, {})
		revoke()

		expect(isRetryableConnectionError(proxy)).to.equal(false)
	})

	it('throws when used with instanceof, for every kind of value', () => {
		// Why: retry-as-promised take predicate path only when instanceof throw. Primitive → default instanceof is false, no throw.
		const use = (value: unknown) => () => value instanceof (isRetryableConnectionError as never)

		for (const value of [undefined, null, 0, 'text', true, Symbol('s'), 1n, {}, new Error('x'), new ConnectionError(cause)]) {
			expect(use(value), String(typeof value)).to.throw(TypeError, /predicate, not a constructor/)
		}
	})
})
