/**
 * Mutation-testing guards for graphQL/schema/mutations/logout.mts
 *
 * Pin: `dotenv.config()` at import, exact Redis keys (env prefix + namespace), catch → Sentry + still true.
 */
import { logout } from '../../../../dist/graphQL/schema/mutations/logout.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { expect } from 'chai'
import path from 'path'
import sinon from 'sinon'

import { envLoadedByImport } from '../../../helpers/dotenvProbeS2.mjs'
import { fakeRedisMulti, type IFakeMulti } from '../../../helpers/fakeRedisMulti.mjs'
import '../../../helpers/refreshCookieEnv.mjs'
import { ISentryProbe, startSentryProbe } from '../../../helpers/sentryProbeS2.mjs'

function makeCtx(refreshToken: string, accessToken?: string) {
	return {
		state: { user: { refreshToken, accessToken } },
		cookies: { set: sinon.stub() }
	} as never
}

describe('logout — mutation guards', () => {
	let delStub: sinon.SinonStub
	let multi: IFakeMulti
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
		const loaded = await envLoadedByImport(path.resolve('dist/graphQL/schema/mutations/logout.mjs'))
		expect(loaded).to.equal('loaded')
	})

	it('deletes refresh + access sessions under REDIS_KEY prefix, exact keys', async () => {
		await logout.resolve(null, {}, makeCtx('refresh:rrr', 'access:aaa'))

		expect(multi.execs[0]).to.deep.equal([
			{ command: 'hGet', args: ['pfx:refresh:rrr', 'access'] },
			{ command: 'del', args: ['pfx:refresh:rrr'] }
		])
		expect(multi.routings).to.deep.equal(['pfx:refresh:rrr'])
		expect(delStub.getCalls().map((c) => c.args[0])).to.deep.equal(['pfx:access:aaa'])
	})

	it('prefixes bare tokens with their namespace', async () => {
		await logout.resolve(null, {}, makeCtx('rrr', 'aaa'))

		expect(multi.execs[0]?.[1]?.args).to.deep.equal(['pfx:refresh:rrr'])
		expect(delStub.getCalls().map((c) => c.args[0])).to.deep.equal(['pfx:access:aaa'])
	})

	it('prefixes the access token named by the refresh hash with the REDIS_KEY and its namespace', async () => {
		const paired = '3f2b8c1e-7d4a-4e6b-9a15-0c8d2e7f6a41'
		multi.stub.restore()
		fakeRedisMulti(() => [paired, 1])

		await logout.resolve(null, {}, makeCtx('refresh:rrr'))

		expect(delStub.getCalls().map((c) => c.args[0])).to.deep.equal([`pfx:access:${paired}`])
	})

	it('Redis failure: still resolves true, reports the error to Sentry, and has already cleared the cookie', async () => {
		multi.stub.restore()
		fakeRedisMulti(() => Promise.reject(new Error('redis down')))
		const ctx = makeCtx('refresh:rrr', 'access:aaa')

		const result = await logout.resolve(null, {}, ctx)
		await probe.flush()

		expect(result).to.equal(true)
		expect(probe.texts()).to.deep.equal(['redis down'])
		expect((ctx as { cookies: { set: sinon.SinonStub } }).cookies.set.called).to.equal(true)
	})

	it('a state.user without refreshToken is reported to Sentry once and logout still resolves true', async () => {
		// Wrong guard in front of logout: the TypeError must reach Sentry, not vanish, and must not throw.
		const ctx = { state: { user: { id: 'abc' } }, cookies: { set: sinon.stub() } } as never

		const result = await logout.resolve(null, {}, ctx)
		await probe.flush()

		expect(result).to.equal(true)
		expect(probe.texts()).to.have.lengthOf(1)
		expect(multi.stub.called).to.equal(false)
	})
})
