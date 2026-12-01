/**
 * Tests for private/graphQL/schema/mutations/deleteRefreshSession.mts
 *
 * Read of `access` field + delete of refresh hash → ONE MULTI. Optional lookup must never hold the refresh
 * revocation hostage: MULTI refused as a whole → plain DEL fallback + Sentry report.
 */
import { deleteRefreshSession } from '@private/graphQL/schema/mutations/deleteRefreshSession.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

import { fakeRedisMulti } from '../../../../helpers/fakeRedisMulti.mjs'
import { type ISentryProbe, startSentryProbe } from '../../../../helpers/sentryProbeS2.mjs'

const KEY = 'pfx:refresh:rrr'

describe('deleteRefreshSession', () => {
	let probe: ISentryProbe

	beforeEach(async () => {
		probe = await startSentryProbe()
	})

	afterEach(async () => {
		await probe.stop()
		sinon.restore()
	})

	it('queues hGet of the access field, then del of the key, in a single exec routed by the key', async () => {
		const multi = fakeRedisMulti()
		const del = sinon.stub(redisClient, 'del').resolves(1)

		await deleteRefreshSession(KEY)

		expect(multi.routings).to.deep.equal([KEY])
		expect(multi.execs).to.deep.equal([
			[
				{ command: 'hGet', args: [KEY, 'access'] },
				{ command: 'del', args: [KEY] }
			]
		])
		expect(del.called, 'no plain DEL when the MULTI ran').to.equal(false)
	})

	it('returns the access field read by the MULTI', async () => {
		fakeRedisMulti(() => ['the-access-token', 1])

		expect(await deleteRefreshSession(KEY)).to.equal('the-access-token')
	})

	it('returns null when the hash has no access field', async () => {
		fakeRedisMulti(() => [null, 1])

		expect(await deleteRefreshSession(KEY)).to.equal(null)
	})

	it('SECURITY: falls back to a plain DEL of the refresh key when the MULTI is refused, and returns undefined', async () => {
		// exec() reject → HGET refused: EXECABORT, DEL in MULTI never ran. MULTI refused: DEL ran un-queued, EXEC fail.
		// Spec stub the 1st cause, where session stay alive unless fallback DEL run.
		fakeRedisMulti(() => Promise.reject(new Error('EXECABORT')))
		const del = sinon.stub(redisClient, 'del').resolves(1)

		const result = await deleteRefreshSession(KEY)

		expect(result).to.equal(undefined)
		expect(del.calledOnceWithExactly(KEY)).to.equal(true)
	})

	it('reports the refused MULTI to Sentry, once', async () => {
		fakeRedisMulti(() => Promise.reject(new Error('NOPERM hget')))
		sinon.stub(redisClient, 'del').resolves(1)

		await deleteRefreshSession(KEY)
		await probe.flush()

		expect(probe.texts()).to.deep.equal(['NOPERM hget'])
	})

	it('rejects with the fallback error when the plain DEL fails too, leaving the decision to the caller', async () => {
		fakeRedisMulti(() => Promise.reject(new Error('MULTI down')))
		sinon.stub(redisClient, 'del').rejects(new Error('DEL down'))

		let caught: unknown
		try {
			await deleteRefreshSession(KEY)
		} catch (e) {
			caught = e
		}

		expect((caught as Error | undefined)?.message).to.equal('DEL down')
	})
})
