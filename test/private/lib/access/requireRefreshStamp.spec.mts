/**
 * Tests for private/lib/access/requireRefreshStamp.mts
 *
 * ensure (MULTI SETNX EXPIRE GET EXEC) + compare. Stale → 498 refresh wording. Return the mark: successor inherit it.
 */
import { requireRefreshStamp } from '@private/lib/access/requireRefreshStamp.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'
import sinon from 'sinon'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { fakeRedisMulti } from '../../../helpers/fakeRedisMulti.mjs'

const ID = new Types.ObjectId('0123456789abcdef01234567')
const SEED = `s${'3'.repeat(32)}`
const REVOKED = `r${'4'.repeat(32)}`

const expired = (work: () => Promise<unknown>) => expectGraphQLErrorAsync(work, 498, 'Invalid Token', 'Refresh Token is expired or deleted by Admin.')

describe('private/lib/access/requireRefreshStamp', () => {
	const savedRedisKey = process.env['REDIS_KEY']

	beforeEach(() => {
		process.env['REDIS_KEY'] = 'app:'
	})

	afterEach(() => {
		sinon.restore()
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	it('ensures the mark of the user in one transaction routed by the mark key', async () => {
		const multi = fakeRedisMulti(() => [1, 1, SEED])

		await requireRefreshStamp({ stamp: SEED }, ID)

		expect(multi.routings).to.deep.equal([`app:stamp:${ID.toHexString()}`])
		expect(multi.execs[0]?.map((op) => op.command)).to.deep.equal(['setNX', 'expire', 'get'])
	})

	it('returns the mark for a stamped session whose stamp equals it', async () => {
		fakeRedisMulti(() => [0, 1, REVOKED])

		expect(await requireRefreshStamp({ stamp: REVOKED }, ID)).to.equal(REVOKED)
	})

	it('throws 498 for a stamped session whose stamp differs from the mark', async () => {
		fakeRedisMulti(() => [0, 1, REVOKED])

		await expired(() => requireRefreshStamp({ stamp: SEED }, ID))
	})

	it('returns the seed for a legacy session while the mark is a seed: its lineage becomes stamped', async () => {
		fakeRedisMulti(() => [1, 1, SEED])

		expect(await requireRefreshStamp({ id: ID.toHexString() }, ID)).to.equal(SEED)
	})

	it('throws 498 for a legacy session once the mark is a revoke mark', async () => {
		fakeRedisMulti(() => [0, 1, REVOKED])

		await expired(() => requireRefreshStamp({ id: ID.toHexString() }, ID))
	})

	it('rejects with the Redis error, not a 498, when the transaction fails', async () => {
		const cause = new Error('connection lost')
		fakeRedisMulti(() => Promise.reject(cause))

		let caught: unknown
		try {
			await requireRefreshStamp({ stamp: SEED }, ID)
		} catch (e) {
			caught = e
		}

		expect(caught).to.equal(cause)
	})
})
