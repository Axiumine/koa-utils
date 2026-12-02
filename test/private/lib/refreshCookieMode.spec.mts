/**
 * Tests for private/lib/refreshCookieMode.mts
 *
 * Var read at each call, never cached. Exact match: any other text → Error naming the var.
 */
import { REFRESH_COOKIE_HOST_NAME, REFRESH_COOKIE_NAME, refreshCookieMode } from '@private/lib/refreshCookieMode.mjs'
import { expect } from 'chai'

import { setRefreshCookieMode } from '../../helpers/refreshCookieEnv.mjs'

describe('private/lib/refreshCookieMode', () => {
	it('names the 2 cookies', () => {
		expect(REFRESH_COOKIE_NAME).to.equal('refresh_token')
		expect(REFRESH_COOKIE_HOST_NAME).to.equal('__Host-refresh_token')
	})

	it('is off when the variable is unset', () => {
		expect(process.env['REFRESH_COOKIE_HOST_PREFIX']).to.equal(undefined)
		expect(refreshCookieMode()).to.equal('off')
	})

	it('is off when the variable is empty or "false"', () => {
		setRefreshCookieMode('')
		expect(refreshCookieMode()).to.equal('off')
		setRefreshCookieMode('false')
		expect(refreshCookieMode()).to.equal('off')
	})

	it('is "migrate" for "migrate"', () => {
		setRefreshCookieMode('migrate')
		expect(refreshCookieMode()).to.equal('migrate')
	})

	it('is "host" for "true"', () => {
		setRefreshCookieMode('true')
		expect(refreshCookieMode()).to.equal('host')
	})

	it('reads the variable at each call: a change between 2 calls shows', () => {
		// module-level const would freeze the value at 1st import, before importers ran loadEnv()
		setRefreshCookieMode('true')
		expect(refreshCookieMode()).to.equal('host')
		setRefreshCookieMode('migrate')
		expect(refreshCookieMode()).to.equal('migrate')
		setRefreshCookieMode(undefined)
		expect(refreshCookieMode()).to.equal('off')
	})

	it('throws a plain Error that names the variable but not the value for any other text', () => {
		// value may be a secret pasted in the wrong var → never echoed to logs / error handler
		for (const value of ['1', '0', 'yes', 'on', 'TRUE', 'True', 'FALSE', 'Migrate', ' true', 'true ', 'migrate\n', 'host', '__Host-']) {
			setRefreshCookieMode(value)
			let caught: unknown
			try {
				refreshCookieMode()
			} catch (e) {
				caught = e
			}
			expect(caught, `value ${JSON.stringify(value)}`).to.be.instanceOf(Error)
			const message = (caught as Error).message
			expect((caught as Error).constructor, 'plain Error, not a GraphQLError').to.equal(Error)
			expect(message).to.equal("REFRESH_COOKIE_HOST_PREFIX must be unset, empty, 'false', 'migrate' or 'true'")
			expect(message, `value ${JSON.stringify(value)} is not echoed`).to.not.include(`'${value}'`)
		}
	})
})
