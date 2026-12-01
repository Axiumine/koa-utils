/**
 * Tests for private/dataSources/isRefusedStatementTimeout.mts
 *
 * true only when connect error = driver's ER_INITIAL_SQL_ERROR whose message carry the FAILED STATEMENT
 * `sql: SET max_statement_time=` → server refused the SET that MARIADB_TIMEOUT put in initSql. Both facts needed:
 * - code alone → refused SET time_zone read as timeout hint → wrong advice.
 * - statement text alone → same SET run as ordinary query (other code) read as init failure.
 * - word max_statement_time alone → init statement aborted by limit (errno 1969, server text name max_statement_time,
 *   failed statement = SET time_zone) read as refused SET. So test statement, never server text.
 * Never throw, false for ANY value: MariaDBConnect run it inside its catch → throw there = shutdown object lost.
 */
import { isRefusedStatementTimeout } from '@private/dataSources/isRefusedStatementTimeout.mjs'
import { expect } from 'chai'
import { ConnectionError, DatabaseError } from 'sequelize'

// shape the driver give: Sequelize ConnectionError → .parent = driver fatal error with code + message
const driverError = (code: string, message: string) => Object.assign(new Error(message), { code })
const REFUSED =
	"(conn:1, no: 45030, SQLState: 08S01) Error executing initial sql command: (conn:1, no: 1193, SQLState: HY000) Unknown system variable 'max_statement_time'\nsql: SET max_statement_time=1.5 - parameters:[]"

describe('isRefusedStatementTimeout', () => {
	it('true for the connect error of a server that refuses SET max_statement_time', () => {
		expect(isRefusedStatementTimeout(new ConnectionError(driverError('ER_INITIAL_SQL_ERROR', REFUSED)))).to.equal(true)
	})

	it('true for any server error code on that statement: the text of the failed statement decides, not the server errno', () => {
		const text = "(conn:1, no: 45030, SQLState: 08S01) Error executing initial sql command: (conn:1, no: 1231) x\nsql: SET max_statement_time=0.001"
		expect(isRefusedStatementTimeout(new ConnectionError(driverError('ER_INITIAL_SQL_ERROR', text)))).to.equal(true)
	})

	it('false when another init statement failed: SET time_zone refused is not the timeout', () => {
		const text = "(conn:1, no: 45030, SQLState: 08S01) Error executing initial sql command: (conn:1, no: 1298) x\nsql: SET time_zone = '+00:00'"
		expect(isRefusedStatementTimeout(new ConnectionError(driverError('ER_INITIAL_SQL_ERROR', text)))).to.equal(false)
	})

	it('false when SET time_zone is aborted by the limit (errno 1969): the server text names max_statement_time, the failed statement does not', () => {
		// real driver text of that failure: server text first, failed statement last
		const text =
			"(conn:1, no: 45030, SQLState: 08S01) Error executing initial sql command: (conn:1, no: 1969, SQLState: HY000) Query execution was interrupted (max_statement_time exceeded)\nsql: SET time_zone = '+00:00' - parameters:[]"
		expect(isRefusedStatementTimeout(new ConnectionError(driverError('ER_INITIAL_SQL_ERROR', text)))).to.equal(false)
	})

	it('false when the same statement fails as an ordinary query: the text is there, the code is not the init one', () => {
		// statement text alone not enough → ordinary query SET max_statement_time refused (errno 1193) → not an initSql failure
		const text = "(conn:1, no: 1193, SQLState: HY000) Unknown system variable 'max_statement_time'\nsql: SET max_statement_time=1.5 - parameters:[]"
		const failed = Object.assign(driverError('ER_UNKNOWN_SYSTEM_VARIABLE', text), { sql: 'SET max_statement_time=1.5' })
		expect(isRefusedStatementTimeout(new DatabaseError(failed))).to.equal(false)
		expect(isRefusedStatementTimeout(new ConnectionError(failed))).to.equal(false)
	})

	it('false for a statement aborted by the limit: its message names max_statement_time too, its code is not the init one', () => {
		const aborted = driverError('ER_STATEMENT_TIMEOUT', 'Query execution was interrupted (max_statement_time exceeded)')
		expect(isRefusedStatementTimeout(new ConnectionError(aborted))).to.equal(false)
		// DatabaseError want a driver error that carry the sql
		expect(isRefusedStatementTimeout(new DatabaseError(Object.assign(aborted, { sql: 'SELECT 1' })))).to.equal(false)
	})

	it('false for another connect failure', () => {
		expect(isRefusedStatementTimeout(new ConnectionError(driverError('ER_CONNECTION_TIMEOUT', 'connect timeout')))).to.equal(false)
		expect(isRefusedStatementTimeout(new ConnectionError(driverError('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:3306')))).to.equal(
			false
		)
	})

	it('false when the driver error has no readable message', () => {
		expect(isRefusedStatementTimeout({ parent: { code: 'ER_INITIAL_SQL_ERROR' } })).to.equal(false)
		expect(isRefusedStatementTimeout({ parent: { code: 'ER_INITIAL_SQL_ERROR', message: 42 } })).to.equal(false)
	})

	it('never throws and is false for a value that is no Sequelize error', () => {
		const hostile = new Proxy(
			{},
			{
				get() {
					throw new Error('trap boom')
				}
			}
		)
		const noPrototype = Object.create(null) as object
		for (const value of [undefined, null, 'a string', 0, false, {}, noPrototype, { parent: null }, { parent: undefined }, hostile]) {
			expect(isRefusedStatementTimeout(value), typeof value).to.equal(false)
		}
	})
})
