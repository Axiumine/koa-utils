import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'
import { reportConnectFailure } from '@private/lib/PostgreSQL/reportConnectFailure.mjs'
import { expect } from 'chai'

import { recordingLogger } from '../../../helpers/recordingLogger.mjs'

describe('reportConnectFailure', () => {
	it('counts once under the given name and logs one warn with the reason and no errorCode when there is no code', () => {
		const log = recordingLogger()
		const counts: string[] = []
		reportConnectFailure(new DbConnectError('CONNECT_TIMEOUT'), 'db_pool_connect_failures_total', {
			logger: log.logger,
			count: (name) => void counts.push(name)
		})
		expect(counts).to.deep.equal(['db_pool_connect_failures_total'])
		// no errorCode key at all, not errorCode: undefined
		expect(log.calls).to.deep.equal([{ level: 'warn', message: 'database connection refused', fields: { reason: 'CONNECT_TIMEOUT' } }])
		expect(Object.keys(log.calls[0]?.fields ?? {})).to.deep.equal(['reason'])
	})

	it('adds the short errorCode when the failure has one', () => {
		const log = recordingLogger()
		const counts: string[] = []
		reportConnectFailure(new DbConnectError('CONNECT_FAILED', 'ENOENT'), 'db_pool_connect_failures_total', {
			logger: log.logger,
			count: (name) => void counts.push(name)
		})
		expect(log.calls).to.deep.equal([
			{ level: 'warn', message: 'database connection refused', fields: { reason: 'CONNECT_FAILED', errorCode: 'ENOENT' } }
		])
	})

	it('counts under the name it is given, the checkout one included', () => {
		const counts: string[] = []
		reportConnectFailure(new DbConnectError('CHECKOUT_TIMEOUT'), 'db_pool_checkout_timeouts_total', {
			logger: recordingLogger().logger,
			count: (name) => void counts.push(name)
		})
		expect(counts).to.deep.equal(['db_pool_checkout_timeouts_total'])
	})
})
