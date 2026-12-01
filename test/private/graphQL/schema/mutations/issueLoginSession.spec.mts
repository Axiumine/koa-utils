/**
 * Tests for private/graphQL/schema/mutations/issueLoginSession.mts
 *
 * Chain: issueLoginSession → generate tokens → setRedisLoginSession (redisClient.multi) → setLoginCookies
 * (ctx.cookies.set). The 3 login mutations call it once, after commit.
 */
import { issueLoginSession } from '@private/graphQL/schema/mutations/issueLoginSession.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { REFRESH_TOKEN_EXPIRY } from '@lib/tokens.mjs'
import type { IContextLogin } from '@context/IContextLogin.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'
import sinon from 'sinon'

import { expectGraphQLErrorAsync } from '../../../../helpers/assertGraphQLError.mjs'
import { fakeRedisMulti, type ISessionWrite } from '../../../../helpers/fakeRedisMulti.mjs'
import { useRedisKey } from '../../../../helpers/redisKeyEnv.mjs'
import { setRefreshCookieMode } from '../../../../helpers/refreshCookieEnv.mjs'

// stamp as the login transaction read it, passed through untouched
const STAMP = `s${'cd34'.repeat(8)}`

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

// deliberate: partial fake stands in for the Koa ctx, cookies.set kept as stub → spec reads calls back
type TCtx = IContextLogin & { cookies: { set: sinon.SinonStub } }

function makeCtx() {
	return { cookies: { set: sinon.stub() } } as unknown as TCtx
}

describe('issueLoginSession', () => {
	useRedisKey()
	afterEach(() => {
		sinon.restore()
	})

	it('returns the access token it stored, a v4 uuid', async () => {
		const multi = fakeRedisMulti()

		const accessToken = await issueLoginSession(makeCtx(), new Types.ObjectId(), STAMP)

		expect(accessToken).to.match(UUID)
		const [accessWrite] = multi.sessionWrites() as [ISessionWrite, ISessionWrite]
		expect(accessWrite.key.endsWith(`access:${accessToken}`)).to.equal(true)
	})

	it('stores both hashes for the user: access with the jittered TTL, refresh with the 90-day TTL', async () => {
		const multi = fakeRedisMulti()
		const userId = new Types.ObjectId()

		const accessToken = await issueLoginSession(makeCtx(), userId, STAMP)

		const [accessWrite, refreshWrite] = multi.sessionWrites() as [ISessionWrite, ISessionWrite]
		expect(accessWrite.data).to.deep.equal({ id: userId.toString(), stamp: STAMP })
		// accessTokenExpiry() jitter 30-90 min, in seconds
		expect(accessWrite.ttl).to.be.within(30 * 60, 91 * 60)
		expect(refreshWrite.data).to.deep.equal({ id: userId.toString(), access: accessToken, stamp: STAMP })
		expect(refreshWrite.ttl).to.equal(REFRESH_TOKEN_EXPIRY)
	})

	it('sets one refresh_token cookie whose value is the refresh token stored in Redis, with a 90-day maxAge', async () => {
		const multi = fakeRedisMulti()
		const ctx = makeCtx()

		await issueLoginSession(ctx, new Types.ObjectId(), STAMP)

		expect(ctx.cookies.set.calledOnce).to.equal(true)
		const [name, value, options] = ctx.cookies.set.firstCall.args as [string, string, { maxAge: number }]
		expect(name).to.equal('refresh_token')
		expect(value).to.match(UUID)
		const [, refreshWrite] = multi.sessionWrites() as [ISessionWrite, ISessionWrite]
		expect(refreshWrite.key.endsWith(`refresh:${value}`)).to.equal(true)
		expect(options.maxAge).to.equal(REFRESH_TOKEN_EXPIRY * 1000)
	})

	it('SECURITY: the stamp argument reaches both hashes unchanged, and issue never reads the mark itself', async () => {
		// issue must not call Redis for mark → revoke landing after login tx read must leave session
		// stamped with older mark. Only multi (hash write) allowed here: no get, no setNX.
		const multi = fakeRedisMulti()
		const get = sinon.stub(redisClient, 'get').resolves(null)

		await issueLoginSession(makeCtx(), new Types.ObjectId(), 'r-other-mark')

		const stamps = multi.sessionWrites().map((w) => (w.data as { stamp?: string }).stamp)
		expect(stamps).to.deep.equal(['r-other-mark', 'r-other-mark'])
		expect(get.called).to.equal(false)
		expect(multi.execs.flat().some((op) => op.command === 'get' || op.command === 'setNX')).to.equal(false)
	})

	it('SECURITY: sets no cookie when the Redis session could not be stored', async () => {
		// cookie before a failed write would name a session that does not exist, or one the catch just deleted
		fakeRedisMulti(() => Promise.reject(new Error('redis down')))
		sinon.stub(redisClient, 'del').resolves(1)
		const ctx = makeCtx()

		await expectGraphQLErrorAsync(() => issueLoginSession(ctx, new Types.ObjectId(), STAMP), 500, 'Internal Server Error')

		expect(ctx.cookies.set.called).to.equal(false)
	})

	describe('REFRESH_COOKIE_HOST_PREFIX', () => {
		it('SECURITY: a bad value rejects with an Error before the first Redis write, and sets no cookie', async () => {
			// setLoginCookies would throw it after the session was stored → session left in Redis with no cookie for it
			setRefreshCookieMode('1')
			const multi = fakeRedisMulti()
			const ctx = makeCtx()

			let caught: unknown
			try {
				await issueLoginSession(ctx, new Types.ObjectId(), STAMP)
			} catch (e) {
				caught = e
			}

			expect((caught as Error).message).to.include('REFRESH_COOKIE_HOST_PREFIX')
			expect(multi.stub.called, 'no hash written').to.equal(false)
			expect(ctx.cookies.set.called).to.equal(false)
		})

		it('off: 1 cookie, refresh_token', async () => {
			fakeRedisMulti()
			const ctx = makeCtx()

			await issueLoginSession(ctx, new Types.ObjectId(), STAMP)

			expect(ctx.cookies.set.getCalls().map((c) => c.args[0])).to.deep.equal(['refresh_token'])
		})

		it('migrate, a context with no request header: both names, the same token, the one that was stored', async () => {
			setRefreshCookieMode('migrate')
			const multi = fakeRedisMulti()
			const ctx = makeCtx()

			await issueLoginSession(ctx, new Types.ObjectId(), STAMP)

			const calls = ctx.cookies.set.getCalls().map((c) => c.args as [string, string])
			expect(calls.map((c) => c[0])).to.deep.equal(['__Host-refresh_token', 'refresh_token'])
			expect(calls[0]?.[1]).to.match(UUID)
			expect(calls[1]?.[1]).to.equal(calls[0]?.[1])
			expect((multi.sessionWrites()[1] as ISessionWrite).key.endsWith(`refresh:${calls[0]?.[1]}`)).to.equal(true)
		})

		it('true: the __Host- cookie with the stored token, and the old name expired', async () => {
			setRefreshCookieMode('true')
			fakeRedisMulti()
			const ctx = makeCtx()

			await issueLoginSession(ctx, new Types.ObjectId(), STAMP)

			const calls = ctx.cookies.set.getCalls().map((c) => c.args as [string, string])
			expect(calls[0]?.[0]).to.equal('__Host-refresh_token')
			expect(calls[0]?.[1]).to.match(UUID)
			expect(calls[1]?.slice(0, 2)).to.deep.equal(['refresh_token', ''])
		})
	})
})
