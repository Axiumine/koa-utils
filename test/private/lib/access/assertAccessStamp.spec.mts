/**
 * Tests for private/lib/access/assertAccessStamp.mts
 *
 * 1 GET of the mark after the access hash was read. Stale → 498 access wording (no oracle: same as expired token).
 */
import { redisClient } from '@dataSources/Redis.mjs'
import { assertAccessStamp } from '@private/lib/access/assertAccessStamp.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'
import sinon from 'sinon'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'

const ID = new Types.ObjectId('0123456789abcdef01234567')
const SEED = `s${'1'.repeat(32)}`
const REVOKED = `r${'2'.repeat(32)}`

const expired = (work: () => Promise<unknown>) => expectGraphQLErrorAsync(work, 498, 'Invalid Token', 'Access Token is expired or deleted by Admin.')

describe('private/lib/access/assertAccessStamp', () => {
	const savedRedisKey = process.env['REDIS_KEY']
	let get: sinon.SinonStub

	beforeEach(() => {
		process.env['REDIS_KEY'] = 'app:'
		get = sinon.stub(redisClient, 'get')
	})

	afterEach(() => {
		sinon.restore()
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	it('reads the mark of the user once, by key', async () => {
		get.resolves(SEED)

		await assertAccessStamp({ id: ID.toHexString(), stamp: SEED }, ID)

		expect(get.args).to.deep.equal([[`app:stamp:${ID.toHexString()}`]])
	})

	it('passes a stamped session whose stamp equals the mark', async () => {
		get.resolves(REVOKED)

		await assertAccessStamp({ stamp: REVOKED }, ID)
	})

	it('throws 498 for a stamped session whose stamp differs from the mark', async () => {
		get.resolves(REVOKED)

		await expired(() => assertAccessStamp({ stamp: SEED }, ID))
	})

	it('throws 498 for a stamped session when the mark is gone', async () => {
		get.resolves(null)

		await expired(() => assertAccessStamp({ stamp: SEED }, ID))
	})

	it('passes a legacy session while the mark is absent', async () => {
		get.resolves(null)

		await assertAccessStamp({ id: ID.toHexString() }, ID)
	})

	it('passes a legacy session while the mark is a seed', async () => {
		get.resolves(SEED)

		await assertAccessStamp({ id: ID.toHexString() }, ID)
	})

	it('throws 498 for a legacy session once the mark is a revoke mark', async () => {
		get.resolves(REVOKED)

		await expired(() => assertAccessStamp({ id: ID.toHexString() }, ID))
	})

	it('rejects with the Redis error, not a 498, when the GET fails', async () => {
		const cause = new Error('connection lost')
		get.rejects(cause)

		let caught: unknown
		try {
			await assertAccessStamp({ stamp: SEED }, ID)
		} catch (e) {
			caught = e
		}

		expect(caught).to.equal(cause)
	})
})
