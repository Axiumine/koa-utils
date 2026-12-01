/**
 * Mutation-testing guards for graphQL/schema/mutations/refresh.mts
 *
 * Pin: `dotenv.config()` at import, exact Redis keys (env prefix), refresh record payload, rollback
 * deletes BOTH new keys, error reported to Sentry, cleanup failure never replace original error.
 */
import { refresh } from '../../../../dist/graphQL/schema/mutations/refresh.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { expect } from 'chai'
import path from 'path'
import sinon from 'sinon'
import { GraphQLError } from 'graphql'
import { Types } from 'mongoose'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { envLoadedByImport } from '../../../helpers/dotenvProbeS2.mjs'
import { fakeRedisMulti, type IFakeMulti, type ISessionWrite } from '../../../helpers/fakeRedisMulti.mjs'
import { ISentryProbe, startSentryProbe } from '../../../helpers/sentryProbeS2.mjs'

// stamp guard validated session against, in ctx.state.user.stamp
const STAMP = `s${'12ab'.repeat(8)}`

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'

function makeCtx(userId: Types.ObjectId, refreshToken = 'refresh:oldToken') {
	return {
		state: { user: { id: userId, refreshToken, stamp: STAMP, role: 'user' } },
		cookies: { set: sinon.stub() }
	} as never
}

describe('refresh — mutation guards', () => {
	let multi: IFakeMulti
	let delStub: sinon.SinonStub
	let probe: ISentryProbe
	let savedRedisKey: string | undefined

	beforeEach(async () => {
		savedRedisKey = process.env['REDIS_KEY']
		process.env['REDIS_KEY'] = 'pfx:'
		multi = fakeRedisMulti()
		delStub = sinon.stub(redisClient, 'del').resolves(1)
		probe = await startSentryProbe()
	})

	afterEach(async () => {
		await probe.stop()
		sinon.restore()
		// undefined assigned to process.env become literal 'undefined' string → delete instead
		if (typeof savedRedisKey === 'undefined') {
			delete process.env['REDIS_KEY']
		} else {
			process.env['REDIS_KEY'] = savedRedisKey
		}
	})

	it('loads .env at import time (dotenv.config)', async () => {
		const loaded = await envLoadedByImport(path.resolve('dist/graphQL/schema/mutations/refresh.mjs'))
		expect(loaded).to.equal('loaded')
	})

	it('writes new session records under REDIS_KEY prefix and deletes the rotated-out key', async () => {
		const userId = new Types.ObjectId()

		const result = (await refresh.resolve(null, {}, makeCtx(userId))) as { status: boolean; accessToken: string }

		const [accessWrite, refreshWrite] = multi.sessionWrites() as [ISessionWrite, ISessionWrite]
		expect(accessWrite.key).to.match(new RegExp(`^pfx:access:${UUID}$`, 'i'))
		expect(refreshWrite.key).to.match(new RegExp(`^pfx:refresh:${UUID}$`, 'i'))
		expect(accessWrite.key).to.equal(`pfx:access:${result.accessToken}`)
		expect(refreshWrite.data, 'refresh record names the user and the paired access token').to.deep.equal({
			id: userId.toString(),
			access: result.accessToken,
			stamp: STAMP
		})
		expect(accessWrite.expireKey).to.equal(accessWrite.key)
		expect(refreshWrite.expireKey).to.equal(refreshWrite.key)
		expect(delStub.getCalls().map((c) => c.args[0])).to.deep.equal(['pfx:refresh:oldToken'])
	})

	it('Redis failure: reports to Sentry once, rolls back BOTH new keys, rethrows with status 500', async () => {
		// GraphQLError → tryCatchRethrow does not report it → only the catch in refresh does. A plain Error
		// would be reported by both, and Sentry drop the 2nd capture of the same object → mutant invisible.
		multi.stub.restore()
		multi = fakeRedisMulti(() => Promise.reject(new GraphQLError('Redis connection lost')))

		await expectGraphQLErrorAsync(
			() => refresh.resolve(null, {}, makeCtx(new Types.ObjectId())),
			500,
			'Redis connection lost'
		)
		await probe.flush()

		const keys = delStub.getCalls().map((c) => c.args[0] as string)
		expect(keys).to.have.lengthOf(2)
		expect(keys[0]).to.match(new RegExp(`^pfx:access:${UUID}$`, 'i'))
		expect(keys[1]).to.match(new RegExp(`^pfx:refresh:${UUID}$`, 'i'))
		expect(probe.texts()).to.deep.equal(['Redis connection lost'])
	})

	it('failing cleanup: the ORIGINAL error is reported to Sentry and the client still gets the fixed 500', async () => {
		// Unguarded cleanup del rethrew its own error → original never reached tryCatchRethrow's mapping.
		multi.stub.restore()
		multi = fakeRedisMulti(() => Promise.reject(new GraphQLError('first failure')))
		delStub.rejects(new Error('cleanup failure'))

		await expectGraphQLErrorAsync(() => refresh.resolve(null, {}, makeCtx(new Types.ObjectId())), 500, 'first failure')
		await probe.flush()

		expect(delStub.callCount).to.equal(2)
		expect(probe.texts()).to.deep.equal(['first failure'])
	})
})
