/**
 * Tests for private/graphQL/schema/mutations/ensureLoginStamp.mts
 *
 * ensureUserStamp under 3000 ms deadline. Run inside a Mongo transaction → hung Redis must not hold it for ever.
 */
import { ensureLoginStamp } from '@private/graphQL/schema/mutations/ensureLoginStamp.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'
import sinon from 'sinon'

import { fakeRedisMulti } from '../../../../helpers/fakeRedisMulti.mjs'

const ID = new Types.ObjectId('0123456789abcdef01234567')
const MARK = `s${'5'.repeat(32)}`

describe('private/graphQL/schema/mutations/ensureLoginStamp', () => {
	const savedRedisKey = process.env['REDIS_KEY']

	beforeEach(() => {
		process.env['REDIS_KEY'] = 'app:'
	})

	afterEach(() => {
		sinon.restore()
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	it('ensures the mark of the user id it is given and returns it', async () => {
		const multi = fakeRedisMulti(() => [1, 1, MARK])

		expect(await ensureLoginStamp(ID)).to.equal(MARK)
		expect(multi.routings).to.deep.equal([`app:stamp:${ID.toHexString()}`])
	})

	it('rejects with the error of Redis', async () => {
		const cause = new Error('connection lost')
		fakeRedisMulti(() => Promise.reject(cause))

		let caught: unknown
		try {
			await ensureLoginStamp(ID)
		} catch (e) {
			caught = e
		}

		expect(caught).to.equal(cause)
	})

	it('is still pending at 2999 ms and rejects at 3000 ms when Redis never answers', async () => {
		const clock = sinon.useFakeTimers()
		fakeRedisMulti(() => new Promise<unknown[]>(() => {}))
		let error: Error | undefined
		const run = ensureLoginStamp(ID).catch((e: Error) => (error = e))

		await clock.tickAsync(2999)
		expect(error).to.equal(undefined)
		await clock.tickAsync(1)
		await run

		expect(error?.message).to.equal('Redis stamp read timed out')
	})
})
