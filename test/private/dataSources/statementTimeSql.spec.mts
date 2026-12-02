/**
 * Tests for private/dataSources/statementTimeSql.mts
 *
 * statementTimeSql(ms) → `SET max_statement_time=<seconds>`, ms above server max (31 536 000 000 ms) sent as the max.
 *
 * Why the cap: server clamp a larger value with warning 1292 under default sql_mode, but refuse it with errno 1231 under
 * STRICT_ALL_TABLES / TRADITIONAL → refused init statement fail every connect. Proof on real server: `MariaDB.server.spec.mts`.
 */
import { statementTimeSql } from '@private/dataSources/statementTimeSql.mjs'
import { expect } from 'chai'

// ---------------------------------------------------------------------------

describe('statementTimeSql', () => {
	it('turns milliseconds into seconds', () => {
		expect(statementTimeSql(1)).to.equal('SET max_statement_time=0.001')
		expect(statementTimeSql(1500)).to.equal('SET max_statement_time=1.5')
		expect(statementTimeSql(5000)).to.equal('SET max_statement_time=5')
	})

	// one row per side of the cap → `Math.min` mutated to `Math.max`, or the cap dropped, fail a row
	for (const [milliseconds, sent] of [
		[31_535_999_999, 'SET max_statement_time=31535999.999'],
		[31_536_000_000, 'SET max_statement_time=31536000'],
		[31_536_000_001, 'SET max_statement_time=31536000'],
		[Number.MAX_SAFE_INTEGER, 'SET max_statement_time=31536000']
	] as const) {
		it(`${milliseconds} ms is sent as ${sent}: nothing above the maximum of the server goes out`, () => {
			expect(statementTimeSql(milliseconds)).to.equal(sent)
		})
	}
})
