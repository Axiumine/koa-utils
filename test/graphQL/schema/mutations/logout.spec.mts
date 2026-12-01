/**
 * Tests for graphQL/schema/mutations/logout.mts
 *
 * logout import redisClient direct (module-level singleton). Refresh hash read + delete go through
 * redisClient.multi (fakeRedisMulti), access keys through redisClient.del (stub).
 * ctx is IContextLogout — carry state.user.refreshToken + optional accessToken.
 */
import { logout } from '../../../../dist/graphQL/schema/mutations/logout.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { closeRedisClient } from '@private/dataSources/redisShutdown.mjs'
import type { IContextLogout } from '@context/IContextLogout.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import { createClient } from 'redis'

import { fakeRedisMulti, type IFakeMulti } from '../../../helpers/fakeRedisMulti.mjs'
import { type IFakeRedisOptions, startFakeRedisServer } from '../../../helpers/fakeRedisServer.mjs'
import { expectRedisKeyUnset, unsetRedisKey, useRedisKey } from '../../../helpers/redisKeyEnv.mjs'
import { setRefreshCookieMode } from '../../../helpers/refreshCookieEnv.mjs'
import { probeSentry } from '../../../helpers/sentryProbe.mjs'
import { type ISentryProbe, startSentryProbe } from '../../../helpers/sentryProbeS2.mjs'

// ---------------------------------------------------------------------------

// deliberate: partial fake stands in for the Koa ctx, cookies.set kept as stub → spec reads calls back
type TCtx = IContextLogout & { cookies: { set: sinon.SinonStub } }

function makeCtx(refreshToken: string, accessToken = '') {
	return {
		state: {
			user: {
				refreshToken,
				accessToken
			}
		},
		cookies: { set: sinon.stub() }
	} as unknown as TCtx
}

const PAIRED = '3f2b8c1e-7d4a-4e6b-9a15-0c8d2e7f6a41'
const PRESENTED = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'

// keys passed to redisClient.del, in call order
const deleted = (delStub: sinon.SinonStub) => delStub.getCalls().map((c) => c.args[0] as string)

// ---------------------------------------------------------------------------

describe('logout — resolve', () => {
	useRedisKey()
	let delStub: sinon.SinonStub
	let multi: IFakeMulti

	beforeEach(() => {
		multi = fakeRedisMulti()
		delStub = sinon.stub(redisClient, 'del').resolves(1)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('clears the refresh_token cookie and revokes the paired access key when accessToken is absent (not just empty string)', async () => {
		// Every fixture passed an explicit '' for accessToken → the `|| ''` fallback never exercised.
		// authenticatedLogoutHandler leave accessToken genuinely undefined when the access session
		// expired — the common logout case. Without the fallback, undefined !== '' enter the access
		// branch, buildPrefixedRedisKey throw on undefined.startsWith, the outer catch swallow that
		// throw, and the paired access key stay alive. Hash name a paired uuid → delete must still reach it.
		multi.stub.restore()
		fakeRedisMulti(() => [PAIRED, 1])
		const ctx = {
			state: { user: { refreshToken: 'myRefreshToken' } },
			cookies: { set: sinon.stub() }
		} as unknown as TCtx
		const result = await logout.resolve(null, {}, ctx)

		expect(result).to.equal(true)
		const setCall = (ctx.cookies.set as sinon.SinonStub)
			.getCalls()
			.find((c) => c.args[0] === 'refresh_token')
		expect(setCall, 'refresh_token cookie must be cleared').to.exist
		expect(setCall?.args[1]).to.equal('')
		expect(deleted(delStub), 'only the paired access key').to.have.lengthOf(1)
		expect(deleted(delStub)[0]?.endsWith(`access:${PAIRED}`)).to.equal(true)
	})

	it('happy path: reads the paired access token and deletes the refresh key in one MULTI, returns true', async () => {
		const ctx = makeCtx('myRefreshToken')
		const result = await logout.resolve(null, {}, ctx)

		expect(result).to.equal(true)
		expect(multi.execs).to.have.lengthOf(1)
		const refreshKey = multi.execs[0]?.[1]?.args[0] as string
		expect(refreshKey).to.include('refresh:myRefreshToken')
		expect(multi.execs[0]).to.deep.equal([
			{ command: 'hGet', args: [refreshKey, 'access'] },
			{ command: 'del', args: [refreshKey] }
		])
		expect(multi.routings).to.deep.equal([refreshKey])
	})

	it('when accessToken is non-empty: deletes access token key too', async () => {
		const ctx = makeCtx('refreshTok', 'accessTok')
		const result = await logout.resolve(null, {}, ctx)

		expect(result).to.equal(true)
		expect(deleted(delStub)).to.have.lengthOf(1)
		expect(deleted(delStub)[0]).to.include('access:accessTok')
	})

	it('does not double-prefix a refresh token that already carries "refresh:"', async () => {
		// authenticatedLogoutHandler populate ctx.state.user.refreshToken already prefixed: re-adding the
		// prefix here deleted refresh:refresh:<uuid> and left the session alive.
		const ctx = makeCtx('refresh:myRefreshToken')
		await logout.resolve(null, {}, ctx)

		const key = multi.execs[0]?.[1]?.args[0] as string
		expect(key.endsWith('refresh:myRefreshToken')).to.equal(true)
		expect(key).to.not.include('refresh:refresh:')
	})

	it('does not double-prefix an access token that already carries "access:"', async () => {
		const ctx = makeCtx('refresh:refreshTok', 'access:accessTok')
		await logout.resolve(null, {}, ctx)

		const keys = deleted(delStub)
		expect(keys.some((k) => k.endsWith('access:accessTok'))).to.equal(true)
		expect(keys.some((k) => k.includes('access:access:'))).to.equal(false)
	})

	it('when accessToken is empty string: skips access token deletion', async () => {
		const ctx = makeCtx('refreshTok', '')
		const result = await logout.resolve(null, {}, ctx)

		expect(result).to.equal(true)
		expect(delStub.callCount).to.equal(0)
	})

	it('sets refresh_token cookie to empty string', async () => {
		const ctx = makeCtx('someTok')
		await logout.resolve(null, {}, ctx)

		const cookieSet = (ctx.cookies.set as sinon.SinonStub)
		expect(cookieSet.calledWith('refresh_token', '')).to.equal(true)
	})

	it('still returns true when del rejects (error silently swallowed)', async () => {
		delStub.rejects(new Error('Redis down'))
		const ctx = makeCtx('refreshTok', 'accessTok')

		const result = await logout.resolve(null, {}, ctx)
		expect(result).to.equal(true)
	})

	it('still returns true when the MULTI exec rejects', async () => {
		multi.stub.restore()
		fakeRedisMulti(() => Promise.reject(new Error('Redis down')))

		const result = await logout.resolve(null, {}, makeCtx('refreshTok'))

		expect(result).to.equal(true)
	})
})

// ---------------------------------------------------------------------------

describe('logout — MULTI refused as a whole', () => {
	useRedisKey()
	let delStub: sinon.SinonStub
	let probe: ISentryProbe

	beforeEach(async () => {
		delStub = sinon.stub(redisClient, 'del').resolves(1)
		probe = await startSentryProbe()
	})

	afterEach(async () => {
		await probe.stop()
		sinon.restore()
	})

	it('SECURITY: still deletes the refresh key with a plain DEL, so the 90-day session is revoked', async () => {
		// exec() reject → 2 causes: HGET refused → EXEC answer EXECABORT, nothing in MULTI ran. MULTI refused →
		// HGET + DEL ran un-queued, EXEC fail. Either way paired access token lost → plain DEL fallback must
		// still revoke refresh key. Optional access lookup must not hold the refresh revocation hostage.
		fakeRedisMulti(() => Promise.reject(new Error('EXECABORT')))
		const ctx = makeCtx('refresh:rrr')

		const result = await logout.resolve(null, {}, ctx)

		expect(result).to.equal(true)
		expect(deleted(delStub)).to.have.lengthOf(1)
		expect(deleted(delStub)[0]?.endsWith('refresh:rrr')).to.equal(true)
		expect(ctx.cookies.set.calledWith('refresh_token', '')).to.equal(true)
	})

	it('still deletes the presented access token after the fallback, and none other', async () => {
		// paired token unknown (hash never read) → only the one the client sent can be revoked
		fakeRedisMulti(() => Promise.reject(new Error('EXECABORT')))

		await logout.resolve(null, {}, makeCtx('refresh:rrr', `access:${PRESENTED}`))

		const keys = deleted(delStub)
		expect(keys).to.have.lengthOf(2)
		expect(keys[0]?.endsWith('refresh:rrr')).to.equal(true)
		expect(keys[1]?.endsWith(`access:${PRESENTED}`)).to.equal(true)
	})

	it('reports the refused MULTI to Sentry, so the broken ACL does not stay silent', async () => {
		fakeRedisMulti(() => Promise.reject(new Error('NOPERM hget')))

		await logout.resolve(null, {}, makeCtx('refresh:rrr'))
		await probe.flush()

		expect(probe.texts()).to.deep.equal(['NOPERM hget'])
	})

	it('still returns true, and still clears the cookie, when the fallback DEL fails too', async () => {
		fakeRedisMulti(() => Promise.reject(new Error('MULTI down')))
		delStub.rejects(new Error('DEL down'))
		const ctx = makeCtx('refresh:rrr', `access:${PRESENTED}`)

		const result = await logout.resolve(null, {}, ctx)
		await probe.flush()

		expect(result).to.equal(true)
		expect(ctx.cookies.set.calledWith('refresh_token', '')).to.equal(true)
		// fallback DEL failed → outer catch swallow it → access token never reached. Both errors seen by Sentry.
		expect(delStub.callCount).to.equal(1)
		expect(probe.texts()).to.deep.equal(['MULTI down', 'DEL down'])
	})
})

// ---------------------------------------------------------------------------

describe('logout — cookie first', () => {
	useRedisKey()
	afterEach(() => {
		sinon.restore()
	})

	it('SECURITY: clears the cookie even when the Redis call fails, and before any Redis call', async () => {
		// Cookie clear was the LAST statement of the try → a Redis rejection left the 90-day cookie in the
		// browser. Order check: cookie set must precede the first Redis command.
		const multi = fakeRedisMulti(() => Promise.reject(new Error('ECONNRESET')))
		const ctx = makeCtx('refresh:rrr', 'access:aaa')

		const result = await logout.resolve(null, {}, ctx)

		expect(result).to.equal(true)
		expect(ctx.cookies.set.calledOnceWithExactly('refresh_token', '', sinon.match.object)).to.equal(true)
		expect(ctx.cookies.set.firstCall.calledBefore(multi.stub.firstCall)).to.equal(true)
	})

	it('SECURITY: with a state.user that carries no refreshToken it still clears the cookie, deletes nothing and returns true', async () => {
		// authenticatedResourceHandler (wrong guard for logout) leave only { id } → no refresh key to build.
		// "logout never throws" stays true; cookie cleared first, so the browser at least drops it.
		const multi = fakeRedisMulti()
		const delStub = sinon.stub(redisClient, 'del').resolves(1)
		const ctx = { state: { user: { id: 'abc' } }, cookies: { set: sinon.stub() } } as unknown as TCtx

		const result = await logout.resolve(null, {}, ctx)

		expect(result).to.equal(true)
		expect(ctx.cookies.set.calledWith('refresh_token', '')).to.equal(true)
		expect(multi.stub.called).to.equal(false)
		expect(delStub.called).to.equal(false)
	})
})

// ---------------------------------------------------------------------------

describe('logout — REFRESH_COOKIE_HOST_PREFIX', () => {
	useRedisKey()
	afterEach(() => {
		sinon.restore()
	})

	it('off: expires refresh_token only, 1 call', async () => {
		fakeRedisMulti()
		sinon.stub(redisClient, 'del').resolves(1)
		const ctx = makeCtx('refresh:rrr')

		await logout.resolve(null, {}, ctx)

		expect(ctx.cookies.set.callCount).to.equal(1)
		expect(ctx.cookies.set.firstCall.args.slice(0, 2)).to.deep.equal(['refresh_token', ''])
	})

	for (const value of ['migrate', 'true']) {
		it(`${value}: expires both names, __Host- first, before the first Redis command`, async () => {
			setRefreshCookieMode(value)
			const multi = fakeRedisMulti()
			sinon.stub(redisClient, 'del').resolves(1)
			const ctx = makeCtx('refresh:rrr')

			const result = await logout.resolve(null, {}, ctx)

			expect(result).to.equal(true)
			expect(ctx.cookies.set.getCalls().map((c) => c.args.slice(0, 2))).to.deep.equal([
				['__Host-refresh_token', ''],
				['refresh_token', '']
			])
			expect(ctx.cookies.set.lastCall.calledBefore(multi.stub.firstCall)).to.equal(true)
		})
	}

	it('SECURITY: a bad value is not swallowed by the catch that ignores errors: it rejects, nothing is cleared or deleted', async () => {
		// catch ignore every error so logout never fail → a deployment mistake would hide here for good
		setRefreshCookieMode('yes')
		const multi = fakeRedisMulti()
		const del = sinon.stub(redisClient, 'del').resolves(1)
		const ctx = makeCtx('refresh:rrr', 'access:aaa')

		let caught: unknown
		try {
			await logout.resolve(null, {}, ctx)
		} catch (e) {
			caught = e
		}

		expect((caught as Error).message).to.include('REFRESH_COOKIE_HOST_PREFIX')
		expect(ctx.cookies.set.called).to.equal(false)
		expect(multi.stub.called).to.equal(false)
		expect(del.called).to.equal(false)
	})
})

// ---------------------------------------------------------------------------

describe('logout — access token paired with the refresh session', () => {
	useRedisKey()
	let delStub: sinon.SinonStub

	beforeEach(() => {
		delStub = sinon.stub(redisClient, 'del').resolves(1)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('SECURITY: revokes the access token named by the refresh hash although the client sent none', async () => {
		// Access token stored in refresh hash `access` field was never read. Logout with a stale or missing
		// access header left the live access token valid up to 90 minutes.
		fakeRedisMulti(() => [PAIRED, 1])

		await logout.resolve(null, {}, makeCtx('refresh:rrr'))

		expect(deleted(delStub)).to.have.lengthOf(1)
		expect(deleted(delStub)[0]?.endsWith(`access:${PAIRED}`)).to.equal(true)
	})

	it('SECURITY: revokes both the presented access token and the paired one when they differ', async () => {
		// stale tab: header carry an old token, hash name the live one → both die
		fakeRedisMulti(() => [PAIRED, 1])

		await logout.resolve(null, {}, makeCtx('refresh:rrr', `access:${PRESENTED}`))

		const keys = deleted(delStub)
		expect(keys).to.have.lengthOf(2)
		expect(keys.some((k) => k.endsWith(`access:${PRESENTED}`))).to.equal(true)
		expect(keys.some((k) => k.endsWith(`access:${PAIRED}`))).to.equal(true)
	})

	it('deletes the access key once when the presented and the paired token are the same', async () => {
		fakeRedisMulti(() => [PAIRED, 1])

		await logout.resolve(null, {}, makeCtx('refresh:rrr', `access:${PAIRED}`))

		expect(deleted(delStub)).to.have.lengthOf(1)
	})

	it('still deletes the paired key when deleting the presented one fails', async () => {
		fakeRedisMulti(() => [PAIRED, 1])
		delStub.callsFake((key: string) => (key.endsWith(PRESENTED) ? Promise.reject(new Error('Redis down')) : Promise.resolve(1)))

		const result = await logout.resolve(null, {}, makeCtx('refresh:rrr', `access:${PRESENTED}`))

		expect(result).to.equal(true)
		expect(deleted(delStub).some((k) => k.endsWith(`access:${PAIRED}`))).to.equal(true)
	})

	it('deletes nothing more when the refresh hash names no access token', async () => {
		fakeRedisMulti(() => [null, 1])

		await logout.resolve(null, {}, makeCtx('refresh:rrr'))

		expect(delStub.called).to.equal(false)
	})

	it('SECURITY: ignores an access field that is not a v4 uuid, so a tampered hash cannot aim the delete at another key', async () => {
		fakeRedisMulti(() => ['refresh:other-session', 1])

		await logout.resolve(null, {}, makeCtx('refresh:rrr'))

		expect(delStub.called).to.equal(false)
	})

	it('SECURITY: ignores an access reply that is not a string, even if it prints as a uuid', async () => {
		fakeRedisMulti(() => [{ toString: () => PAIRED }, 1])

		await logout.resolve(null, {}, makeCtx('refresh:rrr'))

		expect(delStub.called).to.equal(false)
	})
})

// ---------------------------------------------------------------------------

describe('logout — through a real node-redis client', () => {
	useRedisKey()
	afterEach(() => {
		sinon.restore()
	})

	// Real client → real MULTI/EXEC reply parsing. fakeRedisMulti hand-write the reply shape, so it can
	// not tell whether exec() hand the HGET value back as a plain string. Revocation read that value
	// behind a `typeof string` check → a client that change the shape disable it silently.
	async function logoutOnRealClient(options: IFakeRedisOptions, ctx: TCtx) {
		const server = await startFakeRedisServer(options)
		const real = createClient({ url: server.url })
		await real.connect()
		sinon.stub(redisClient, 'multi').callsFake((() => real.multi()) as never)
		sinon.stub(redisClient, 'del').callsFake(((key: string) => real.del(key)) as never)
		try {
			await logout.resolve(null, {}, ctx)
			return [...server.commands] // copy → 4.x close sends QUIT after this, live list would grow
		} finally {
			await closeRedisClient(real) // 4.x client no close() → shared shutdown shim
			await server.close()
		}
	}

	it('SECURITY: the access token the refresh hash names reaches the wire as a DEL', async () => {
		const all = await logoutOnRealClient({ hget: PAIRED }, makeCtx('refresh:rrr'))
		// connect handshake (HELLO, CLIENT SETINFO) comes first: keep what logout sent
		const commands = all.slice(all.findIndex((c) => c[0]?.toUpperCase() === 'MULTI'))

		expect(commands.slice(0, 4).map((c) => c[0]?.toUpperCase())).to.deep.equal(['MULTI', 'HGET', 'DEL', 'EXEC'])
		expect(commands[1]?.[2]).to.equal('access')
		expect(commands.slice(4).some((c) => c[0] === 'DEL' && c[1]?.endsWith(`access:${PAIRED}`))).to.equal(true)
	})

	it('sends no further DEL when the refresh hash names no access token', async () => {
		const commands = await logoutOnRealClient({ hget: null }, makeCtx('refresh:rrr'))

		expect(commands.filter((c) => c[0] === 'DEL')).to.have.lengthOf(1)
	})

	it('SECURITY: a real client whose MULTI is aborted by the server (NOPERM on HGET) still sends a plain DEL of the refresh key', async () => {
		// Real client + server that refuse HGET → exec() reject with EXECABORT, nothing in the MULTI ran.
		// fakeRedisMulti hand-write that rejection, so it can not tell the wire really end in the fallback DEL.
		// Other cause (MULTI refused) → next spec.
		const all = await logoutOnRealClient({ refuseHget: true }, makeCtx('refresh:rrr'))
		const afterExec = all.slice(all.findIndex((c) => c[0]?.toUpperCase() === 'EXEC') + 1)

		expect(afterExec).to.have.lengthOf(1)
		expect(afterExec[0]?.[0]).to.equal('DEL')
		expect(afterExec[0]?.[1]?.endsWith('refresh:rrr')).to.equal(true)
	})

	it('SECURITY: a real client whose MULTI is refused (NOPERM) runs HGET and DEL un-queued, EXEC fails, the fallback DEL follows, the paired access token stays', async () => {
		// MULTI refused → no transaction: HGET + DEL hit the server at once, EXEC fail (not EXECABORT). HGET value
		// thrown away with the rejected exec() → paired token never revoked. Refresh key still gone. Pin both.
		const all = await logoutOnRealClient({ refuseMulti: true, hget: PAIRED }, makeCtx('refresh:rrr'))
		const sent = all.slice(all.findIndex((c) => c[0]?.toUpperCase() === 'MULTI')).map((c) => c[0]?.toUpperCase())

		expect(sent).to.deep.equal(['MULTI', 'HGET', 'DEL', 'EXEC', 'DEL'])
		const dels = all.filter((c) => c[0] === 'DEL')
		expect(dels.every((c) => c[1]?.endsWith('refresh:rrr'))).to.equal(true)
		expect(all.some((c) => c[1]?.endsWith(`access:${PAIRED}`))).to.equal(false)
	})
})

// ---------------------------------------------------------------------------

describe('logout — REDIS_KEY unset', () => {
	useRedisKey()
	let delStub: sinon.SinonStub
	let multi: IFakeMulti

	beforeEach(() => {
		multi = fakeRedisMulti()
		delStub = sinon.stub(redisClient, 'del').resolves(1)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('SECURITY: rejects with the plain error that names the var, never answers true with the session alive', async () => {
		// key built inside the try → catch swallow it → answer true, cookie cleared, refresh hash untouched. Read before try → error reach the app.
		unsetRedisKey()
		const ctx = makeCtx('myRefreshToken', 'accessTok')

		let answer: unknown
		let caught: unknown
		const events = await probeSentry(async () => {
			try {
				answer = await logout.resolve(null, {}, ctx)
			} catch (e) {
				caught = e
			}
		})

		expect(answer, 'no answer true').to.equal(undefined)
		expectRedisKeyUnset(caught)
		expect(multi.stub.called, 'refresh hash untouched').to.equal(false)
		expect(delStub.called, 'no key deleted').to.equal(false)
		expect(ctx.cookies.set.called, 'cookie left alone: the call failed, nothing half done').to.equal(false)
		expect(events, 'a deployment mistake is no Redis failure').to.deep.equal([])
	})

	it('empty REDIS_KEY is a real value: the keys carry no prefix', async () => {
		process.env['REDIS_KEY'] = ''

		const result = await logout.resolve(null, {}, makeCtx('refresh:myRefreshToken', 'access:accessTok'))

		expect(result).to.equal(true)
		expect(multi.execs[0]?.[1]?.args[0]).to.equal('refresh:myRefreshToken')
		expect(deleted(delStub)).to.deep.equal(['access:accessTok'])
	})

	it('the key of the access token that the refresh hash names carries the prefix too', async () => {
		multi.stub.restore()
		fakeRedisMulti(() => [PAIRED, 1])
		process.env['REDIS_KEY'] = 'pfx:'

		await logout.resolve(null, {}, makeCtx('refresh:myRefreshToken'))

		expect(deleted(delStub)).to.deep.equal([`pfx:access:${PAIRED}`])
	})
})
