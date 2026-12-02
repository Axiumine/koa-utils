/**
 * Tests for graphQL/schema/mutations/refresh.mts
 *
 * refresh write each session hash + TTL via redisClient.multi(key) (fakeRedisMulti), del via redisClient.del
 * + setLoginCookies. ctx.state.user carry id, refreshToken, stamp, other session data.
 * Revoke: successor inherit `stamp` of ctx.state.user in both hashes; resolver never read the mark key; 499 without
 * a non-empty string stamp (readRefreshState).
 */
import { refresh } from '../../../../dist/graphQL/schema/mutations/refresh.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { closeRedisClient } from '@private/dataSources/redisShutdown.mjs'
import { REFRESH_TOKEN_EXPIRY } from '@lib/tokens.mjs'
import type { IContextRefresh } from '@context/IContextRefresh.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import { Types } from 'mongoose'
import { GraphQLError } from 'graphql'
import { createClient } from 'redis'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { fakeRedisMulti, type IFakeMulti } from '../../../helpers/fakeRedisMulti.mjs'
import { startFakeRedisServer } from '../../../helpers/fakeRedisServer.mjs'
import { expectRedisKeyUnset, unsetRedisKey, useRedisKey } from '../../../helpers/redisKeyEnv.mjs'
import { setRefreshCookieMode } from '../../../helpers/refreshCookieEnv.mjs'
import { probeSentry } from '../../../helpers/sentryProbe.mjs'

// ---------------------------------------------------------------------------

// deliberate: partial fake stands in for the Koa ctx, cookies.set kept as stub → spec reads calls back
type TCtx = IContextRefresh & { cookies: { set: sinon.SinonStub } }

// mark guard validated session against, as authenticatedAuthorizationHandler leave it in ctx.state.user.stamp
const STAMP = `s${'ef56'.repeat(8)}`

function makeCtx(overrides: Record<string, unknown> = {}) {
	return {
		state: {
			user: {
				id: new Types.ObjectId(),
				refreshToken: 'refresh:oldRefreshUUID',
				stamp: STAMP,
				role: 'user',
				...overrides
			}
		},
		cookies: { set: sinon.stub() }
	} as unknown as TCtx
}

// ctx with no refresh session at all: state.user absent, or refreshToken replaced
function makeCtxWithState(user: unknown) {
	return { state: { user }, cookies: { set: sinon.stub() } } as unknown as TCtx
}

// hash written for the key that contain `name` ('access:' / 'refresh:'), as stored fields
function writtenHash(multi: IFakeMulti, name: 'access:' | 'refresh:') {
	const ops = multi.execs.find((exec) => (exec[0]?.args[0] as string).includes(name))
	return ops?.[0]?.args[1] as Record<string, string>
}

// ---------------------------------------------------------------------------

describe('refresh — resolve', () => {
	useRedisKey()
	let multi: IFakeMulti
	let delStub: sinon.SinonStub

	beforeEach(() => {
		multi = fakeRedisMulti()
		delStub = sinon.stub(redisClient, 'del').resolves(1)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('happy path: returns { status: true, accessToken: string }', async () => {
		const ctx = makeCtx()
		const result = await refresh.resolve(null, {}, ctx) as { status: boolean; accessToken: string }

		expect(result.status).to.equal(true)
		expect(result.accessToken).to.be.a('string').and.not.equal('')
	})

	it('stores new access and refresh keys, each in its own MULTI with hSet then expire', async () => {
		const ctx = makeCtx()
		await refresh.resolve(null, {}, ctx)

		expect(multi.execs).to.have.lengthOf(2)
		const accessKey = multi.execs[0]?.[0]?.args[0] as string
		const refreshKey = multi.execs[1]?.[0]?.args[0] as string
		expect(accessKey).to.include('access:')
		expect(refreshKey).to.include('refresh:')
		for (const exec of multi.execs) {
			expect(exec.map((op) => op.command)).to.deep.equal(['hSet', 'expire'])
			// hSet + expire hit the same key, and the key is the routing arg for the cluster client
			expect(exec[1]?.args[0]).to.equal(exec[0]?.args[0])
		}
		expect(multi.routings).to.deep.equal([accessKey, refreshKey])
	})

	it('gives the access key the short jittered TTL and the refresh key the 90-day TTL', async () => {
		// Assert only callCount → the two TTLs swappable: access token live 90 days, refresh token under
		// 90 minutes. Match each TTL to its own key, by key → argument order cannot mask the swap either.
		const ctx = makeCtx()
		await refresh.resolve(null, {}, ctx)

		const ttlOf = (name: string) => multi.execs.find((exec) => (exec[1]?.args[0] as string).includes(name))?.[1]?.args[1]
		// accessTokenExpiry() jitter 30-90 min, in seconds
		expect(ttlOf('access:')).to.be.within(30 * 60, 91 * 60)
		expect(ttlOf('refresh:')).to.equal(REFRESH_TOKEN_EXPIRY)
	})

	it('deletes old refresh token key', async () => {
		const ctx = makeCtx({ refreshToken: 'refresh:oldToken' })
		await refresh.resolve(null, {}, ctx)

		// del called with a key holding the old refresh token value
		const delCall = delStub.getCalls().find((c) =>
			(c.args[0] as string).includes('refresh:oldToken')
		)
		expect(delCall, 'old refresh key must be deleted').to.exist
	})

	it('deletes the old refresh key under its namespace when the token arrives as a bare uuid', async () => {
		// hand-wired ctx may carry a bare uuid. Plain concat delete 'KEY<uuid>' → key never written → old session alive.
		const uuid = '3f2b8c1e-7d4a-4e6b-9a15-0c8d2e7f6a41'
		const ctx = makeCtx({ refreshToken: uuid })
		await refresh.resolve(null, {}, ctx)

		const keys = delStub.getCalls().map((c) => c.args[0] as string)
		expect(keys.some((k) => k.endsWith(`refresh:${uuid}`))).to.equal(true)
	})

	it('sets refresh_token cookie', async () => {
		const ctx = makeCtx()
		await refresh.resolve(null, {}, ctx)

		const setCookieCalled = (ctx.cookies.set as sinon.SinonStub).calledWith('refresh_token')
		expect(setCookieCalled).to.equal(true)
	})

	it('sends the NEW refresh token in the cookie, not the rotated-out one', async () => {
		// sinon calledWith match on an argument prefix → calledWith('refresh_token') alone never inspect
		// the value. Handing back oldRefresh give the client a cookie that can never satisfy Redis again.
		const ctx = makeCtx({ refreshToken: 'refresh:oldRefreshUUID' })
		await refresh.resolve(null, {}, ctx)

		const call = (ctx.cookies.set as sinon.SinonStub)
			.getCalls()
			.find((c) => c.args[0] === 'refresh_token')
		expect(call, 'refresh_token cookie must be set').to.exist
		const sent = call?.args[1] as string
		expect(sent).to.not.equal('refresh:oldRefreshUUID')
		expect(sent).to.not.include('refresh:')
		expect(sent).to.match(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
	})

	it('surfaces a failure to delete the rotated-out refresh key', async () => {
		// 'deletes old refresh token key' only check that a matching del call happened. Sinon record the
		// call synchronously, so dropping the `await` still pass it — but the rejection then escape the
		// try/catch instead of triggering the rollback, and the old refresh key stay alive in Redis.
		// That is session fixation: an attacker holding the stale token keep it after the legitimate
		// client rotates.
		delStub.callsFake((key: string) =>
			key.includes('refresh:oldToken') ? Promise.reject(new Error('Redis down')) : Promise.resolve(1)
		)
		const ctx = makeCtx({ refreshToken: 'refresh:oldToken' })

		await expectGraphQLErrorAsync(
			() => refresh.resolve(null, {}, ctx),
			500,
			'Internal Server Error'
		)
	})

	it('when the MULTI exec rejects: answers 500 and deletes the new keys', async () => {
		multi.stub.restore()
		multi = fakeRedisMulti(() => Promise.reject(new Error('Redis connection lost')))
		// del for cleanup must succeed
		delStub.resolves(1)

		const ctx = makeCtx()

		await expectGraphQLErrorAsync(
			() => refresh.resolve(null, {}, ctx),
			500,
			'Internal Server Error'
		)
		expect(delStub.callCount).to.equal(2)
		expect(delStub.getCalls().map((c) => c.args[0] as string)).to.satisfy((keys: string[]) =>
			keys.some((k) => k.includes('access:')) && keys.some((k) => k.includes('refresh:'))
		)
	})

	it('SECURITY: refreshToken stripped from accessTokenData written to redis', async () => {
		const ctx = makeCtx({ refreshToken: 'refresh:tokenX' })
		await refresh.resolve(null, {}, ctx)

		// access hash must not include refreshToken
		expect(writtenHash(multi, 'access:')).to.not.have.property('refreshToken')
	})
})

// ---------------------------------------------------------------------------

describe('refresh — session payloads', () => {
	useRedisKey()
	let multi: IFakeMulti

	beforeEach(() => {
		multi = fakeRedisMulti()
		sinon.stub(redisClient, 'del').resolves(1)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('writes only strings to Redis: the ObjectId id is stringified to its hex', async () => {
		// authenticatedAuthorizationHandler set ctx.state.user.id to an ObjectId. node-redis 4.2+
		// (5, 6 incl) encoder throw TypeError for it → refresh answer 500 on every call. Stubbed hSet hid it.
		// fakeRedisMulti reject non string values at exec like the real encoder → red without the fix.
		const id = new Types.ObjectId()
		const ctx = makeCtx({ id })
		const result = (await refresh.resolve(null, {}, ctx)) as { status: boolean }

		expect(result.status).to.equal(true)
		for (const name of ['access:', 'refresh:'] as const) {
			const hash = writtenHash(multi, name)
			expect(Object.values(hash).every((v) => typeof v === 'string'), `${name} hash values`).to.equal(true)
			expect(hash['id']).to.equal(id.toString())
		}
	})

	it('stringifies every carried field, not only the id', async () => {
		const ctx = makeCtx({ level: 7 })
		await refresh.resolve(null, {}, ctx)

		expect(writtenHash(multi, 'access:')['level']).to.equal('7')
	})

	it('SECURITY: the new access hash drops the stale access field and the refreshToken, keeps the rest', async () => {
		// Whole refresh hash used to become the new access hash → `access` held the PREVIOUS access
		// token (still valid) after one rotation, none after two. Pass the other fields through: consumer
		// may keep own fields in the hash.
		const id = new Types.ObjectId()
		const ctx = makeCtx({ id, access: 'old-access-uuid', refreshToken: 'refresh:oldToken', role: 'admin' })
		await refresh.resolve(null, {}, ctx)

		expect(writtenHash(multi, 'access:')).to.deep.equal({ role: 'admin', id: id.toString(), stamp: STAMP })
	})

	it('writes the refresh hash as { id, access, stamp } with the NEW access token, as login does', async () => {
		// refresh hash was { id } only → the link to the paired access token was lost on rotation
		// and logout could not revoke it.
		const id = new Types.ObjectId()
		const ctx = makeCtx({ id, access: 'old-access-uuid', role: 'admin' })
		const result = (await refresh.resolve(null, {}, ctx)) as { accessToken: string }

		expect(writtenHash(multi, 'refresh:')).to.deep.equal({ id: id.toString(), access: result.accessToken, stamp: STAMP })
		const accessKey = multi.execs[0]?.[0]?.args[0] as string
		expect(accessKey.endsWith(`access:${result.accessToken}`)).to.equal(true)
	})

	it('leaves ctx.state.user unchanged: no field deleted, id still an ObjectId', async () => {
		const id = new Types.ObjectId()
		const ctx = makeCtx({ id, access: 'old-access-uuid', refreshToken: 'refresh:oldToken' })
		await refresh.resolve(null, {}, ctx)

		expect(ctx.state.user).to.deep.equal({ id, access: 'old-access-uuid', refreshToken: 'refresh:oldToken', stamp: STAMP, role: 'user' })
		expect(ctx.state.user.id).to.equal(id)
	})

	it('keeps the same shape over two rotations: access hash never holds access, refresh hash always names the live token', async () => {
		// Two rotations: second refresh gave an access hash without `access`, first one gave a stale `access`.
		// Feed the hash of rotation 1 back as the session of rotation 2, as authenticatedAuthorizationHandler does.
		const id = new Types.ObjectId()
		const first = (await refresh.resolve(null, {}, makeCtx({ id, access: 'login-access-uuid' }))) as { accessToken: string }
		const storedRefresh = writtenHash(multi, 'refresh:')
		const secondCtx = makeCtx({ ...storedRefresh, id: new Types.ObjectId(storedRefresh['id']), refreshToken: 'refresh:rotated' })
		multi.execs.length = 0

		const second = (await refresh.resolve(null, {}, secondCtx)) as { accessToken: string }

		expect(first.accessToken).to.not.equal(second.accessToken)
		expect(writtenHash(multi, 'access:')).to.not.have.property('access')
		expect(writtenHash(multi, 'refresh:')).to.deep.equal({ id: id.toString(), access: second.accessToken, stamp: STAMP })
	})

	it('a consumer field of the refresh hash reaches the access hash of the first rotation only', async () => {
		// Pin of documented behaviour (refresh.mts JSDoc, graphql-mutations.md), not a guarantee: rotated refresh
		// hash = { id, access, stamp } → consumer field absent from 2nd rotation's access hash. Carry fields over =
		// owner decision → then this spec + the docs change together.
		const id = new Types.ObjectId()
		await refresh.resolve(null, {}, makeCtx({ id, access: 'login-access-uuid', role: 'admin' }))
		expect(writtenHash(multi, 'access:')).to.deep.equal({ role: 'admin', id: id.toString(), stamp: STAMP })
		const storedRefresh = writtenHash(multi, 'refresh:')
		multi.execs.length = 0

		// makeCtxWithState → no default `role: 'user'` mixed in
		const next = makeCtxWithState({ ...storedRefresh, id: new Types.ObjectId(storedRefresh['id']), refreshToken: 'refresh:rotated' })
		await refresh.resolve(null, {}, next)

		expect(writtenHash(multi, 'access:')).to.deep.equal({ id: id.toString(), stamp: STAMP })
	})

	it('SECURITY: both successor hashes carry the stamp of ctx.state.user, byte for byte, whatever the mark is now', async () => {
		// successor inherit stamp of session guard validated. Revoke after guard → mark ≠ this stamp → successor
		// dead at first use. Stamp here ≠ default one.
		const inherited = 'rcafe0123456789abcdef0123456789ab'
		await refresh.resolve(null, {}, makeCtx({ stamp: inherited }))

		expect(writtenHash(multi, 'access:')['stamp']).to.equal(inherited)
		expect(writtenHash(multi, 'refresh:')['stamp']).to.equal(inherited)
	})

	it('SECURITY: the resolver never reads the mark: no get, no setNX, no stamp: key in any multi, no hGetAll', async () => {
		// read mark here → successor stamped with NEW mark → revoked lineage live again
		const get = sinon.stub(redisClient, 'get').resolves(`r${'0'.repeat(32)}`)
		const hGetAll = sinon.stub(redisClient, 'hGetAll').resolves({})

		await refresh.resolve(null, {}, makeCtx())

		expect(get.called).to.equal(false)
		expect(hGetAll.called).to.equal(false)
		expect(multi.execs.flat().some((op) => op.command === 'get' || op.command === 'setNX')).to.equal(false)
		expect(multi.routings.every((key) => !(key as string).includes('stamp:'))).to.equal(true)
		expect(multi.execs.flat().every((op) => !(op.args[0] as string).includes('stamp:'))).to.equal(true)
	})
})

// ---------------------------------------------------------------------------

describe('refresh — order and cleanup', () => {
	useRedisKey()
	let delStub: sinon.SinonStub

	beforeEach(() => {
		delStub = sinon.stub(redisClient, 'del').resolves(1)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('sets the cookie only after the old refresh key is deleted', async () => {
		// Cookie was queued BEFORE the last Redis step → del(old) rejecting left a Set-Cookie for a
		// session the catch had just deleted, while the old session stayed alive 90 days with nobody holding it.
		fakeRedisMulti()
		const ctx = makeCtx({ refreshToken: 'refresh:oldToken' })
		await refresh.resolve(null, {}, ctx)

		const oldKeyDel = delStub.getCalls().find((c) => (c.args[0] as string).includes('refresh:oldToken'))
		expect(oldKeyDel).to.exist
		expect(oldKeyDel?.calledBefore(ctx.cookies.set.firstCall)).to.equal(true)
	})

	it('SECURITY: sets no cookie when deleting the old refresh key fails', async () => {
		fakeRedisMulti()
		delStub.callsFake((key: string) => (key.includes('refresh:oldToken') ? Promise.reject(new Error('Redis down')) : Promise.resolve(1)))
		const ctx = makeCtx({ refreshToken: 'refresh:oldToken' })

		await expectGraphQLErrorAsync(() => refresh.resolve(null, {}, ctx), 500, 'Internal Server Error')

		expect(ctx.cookies.set.called, 'no Set-Cookie for a rolled-back session').to.equal(false)
		// the old key was the failing one → both new keys are removed, nothing else
		expect(delStub.callCount).to.equal(3)
	})

	describe('single use: only the call whose DEL removed the old refresh key gets a session (B-07)', () => {
		// del of the old key answers 0: another request redeemed it first, or a logout deleted it after the guard read it
		const lose = () => delStub.callsFake((key: string) => Promise.resolve(key.includes('refresh:oldToken') ? 0 : 1))

		it('SECURITY: answers 498 and sets no cookie when the old key was already gone', async () => {
			const multi = fakeRedisMulti()
			lose()
			const ctx = makeCtx({ refreshToken: 'refresh:oldToken' })

			await expectGraphQLErrorAsync(
				() => refresh.resolve(null, {}, ctx),
				498,
				'Invalid Token',
				'Refresh Token is expired or deleted by Admin.'
			)

			expect(ctx.cookies.set.called, 'no Set-Cookie for a refused refresh').to.equal(false)
			expect(multi.execs, 'both successors were written before the claim').to.have.lengthOf(2)
		})

		it('SECURITY: deletes both new keys, and only them besides the old key', async () => {
			// loser holds no live session: nobody has the 2 successors yet
			const multi = fakeRedisMulti()
			lose()

			await expectGraphQLErrorAsync(() => refresh.resolve(null, {}, makeCtx({ refreshToken: 'refresh:oldToken' })), 498, 'Invalid Token')

			const written = multi.execs.map((exec) => exec[0]?.args[0] as string)
			const deleted = delStub.getCalls().map((c) => c.args[0] as string)
			expect(deleted).to.have.lengthOf(3)
			expect(deleted[0]).to.include('refresh:oldToken')
			expect(deleted.slice(1)).to.have.members(written)
		})

		it('still answers 498 when the cleanup of the new keys fails', async () => {
			// cleanup is best effort: dead hashes expire by TTL, the answer must not turn into a 500
			fakeRedisMulti()
			delStub.callsFake((key: string) => (key.includes('refresh:oldToken') ? Promise.resolve(0) : Promise.reject(new Error('Redis down'))))

			await expectGraphQLErrorAsync(() => refresh.resolve(null, {}, makeCtx({ refreshToken: 'refresh:oldToken' })), 498, 'Invalid Token')
		})

		it('refuses on any reply but 1: a reply of 2 or undefined is no claim either', async () => {
			// 1 = this call removed the key. Anything else = no proof → no session
			fakeRedisMulti()
			for (const reply of [2, undefined]) {
				delStub.callsFake((key: string) => Promise.resolve(key.includes('refresh:oldToken') ? reply : 1))
				const ctx = makeCtx({ refreshToken: 'refresh:oldToken' })

				await expectGraphQLErrorAsync(() => refresh.resolve(null, {}, ctx), 498, 'Invalid Token')

				expect(ctx.cookies.set.called, `reply ${String(reply)}`).to.equal(false)
			}
		})

		it('2 refreshes with one cookie: one wins and sets its cookie, the other gets 498', async () => {
			// stateful: del of a key answers 1 once, then 0 → models the 2nd DEL of the same key
			fakeRedisMulti()
			const gone = new Set<string>()
			delStub.callsFake((key: string) => {
				const first = !gone.has(key)
				gone.add(key)
				return Promise.resolve(first ? 1 : 0)
			})
			const winnerCtx = makeCtx({ refreshToken: 'refresh:oldToken' })
			const loserCtx = makeCtx({ refreshToken: 'refresh:oldToken' })

			const outcomes = await Promise.allSettled([refresh.resolve(null, {}, winnerCtx), refresh.resolve(null, {}, loserCtx)])

			expect(outcomes.map((o) => o.status)).to.deep.equal(['fulfilled', 'rejected'])
			expect(winnerCtx.cookies.set.calledOnce).to.equal(true)
			expect(loserCtx.cookies.set.called).to.equal(false)
		})
	})

	it('SECURITY: a failing cleanup does not leak the driver error: still 500 Internal Server Error', async () => {
		// Cleanup del rejecting (Redis down) skipped tryCatchRethrow → raw driver text reached the client.
		fakeRedisMulti(() => Promise.reject(new Error('The client is closed')))
		delStub.rejects(new Error('The client is closed'))

		const err = await expectGraphQLErrorAsync(() => refresh.resolve(null, {}, makeCtx()), 500, 'Internal Server Error')

		expect(err.message).to.not.include('client is closed')
		expect(delStub.callCount).to.equal(2)
	})

	it('a GraphQLError raised by Redis keeps its own status through tryCatchRethrow', async () => {
		fakeRedisMulti(() => Promise.reject(new GraphQLError('Too busy', { extensions: { http: { status: 503 } } })))

		await expectGraphQLErrorAsync(() => refresh.resolve(null, {}, makeCtx()), 503, 'Too busy')
	})
})

// ---------------------------------------------------------------------------

describe('refresh — precondition: a refresh session was authenticated', () => {
	useRedisKey()
	let multi: IFakeMulti
	let delStub: sinon.SinonStub

	beforeEach(() => {
		multi = fakeRedisMulti()
		delStub = sinon.stub(redisClient, 'del').resolves(1)
	})

	afterEach(() => {
		sinon.restore()
	})

	async function expectRefused(ctx: TCtx) {
		await expectGraphQLErrorAsync(() => refresh.resolve(null, {}, ctx), 499, 'Token Required', 'Refresh Token Required.')
		// fail closed: nothing minted, nothing deleted, no cookie
		expect(multi.stub.called, 'no session written').to.equal(false)
		expect(delStub.called, 'nothing deleted').to.equal(false)
		expect(ctx.cookies.set.called, 'no cookie').to.equal(false)
	}

	it('SECURITY: refuses a state.user without refreshToken, as authenticatedResourceHandler leaves it', async () => {
		// Behind the wrong guard (access token only) refresh used to mint a 90-day refresh session + signed cookie.
		await expectRefused(makeCtxWithState({ id: new Types.ObjectId(), stamp: STAMP }))
	})

	it('SECURITY: refuses an empty refreshToken', async () => {
		await expectRefused(makeCtxWithState({ id: new Types.ObjectId(), refreshToken: '', stamp: STAMP }))
	})

	it('SECURITY: refuses a refreshToken that is not a string', async () => {
		await expectRefused(makeCtxWithState({ id: new Types.ObjectId(), refreshToken: 12345, stamp: STAMP }))
	})

	it('SECURITY: refuses a state.user with refreshToken but no id, as authenticatedLogoutHandler leaves it', async () => {
		// authenticatedLogoutHandler set { refreshToken } only. Guard on refreshToken alone passed → raw TypeError
		// on `id.toString()` reached the client, outside tryCatchRethrow.
		await expectRefused(makeCtxWithState({ refreshToken: 'refresh:oldToken', stamp: STAMP }))
	})

	it('SECURITY: refuses a null id', async () => {
		await expectRefused(makeCtxWithState({ id: null, refreshToken: 'refresh:oldToken', stamp: STAMP }))
	})

	it('SECURITY: refuses an id that is not 24 hex digits: nothing is written, nothing deleted, no cookie', async () => {
		// bad id once made 2 junk hashes (90 d refresh, 30-90 min access) + a cookie; own guards answer 498 at 1st use
		const hex = new Types.ObjectId().toHexString()
		const bad: unknown[] = ['', 'xyz', hex.slice(1), `${hex}0`, 0, false, Number.NaN, {}, [], { toHexString: () => 'zz' }, { toHexString: () => '0'.repeat(25) }]
		for (const id of bad) {
			await expectRefused(makeCtxWithState({ id, refreshToken: 'refresh:oldToken', stamp: STAMP }))
		}
	})

	it('SECURITY: an id with a toString that throws gets 499, not a raw error', async () => {
		// toString threw before the try → raw Error reached the client outside tryCatchRethrow
		const id = {
			toString() {
				throw new Error('boom')
			}
		}
		await expectRefused(makeCtxWithState({ id, refreshToken: 'refresh:oldToken', stamp: STAMP }))
	})

	it('SECURITY: refuses a missing state.user, as the x-introspectioncode bypass leaves it', async () => {
		// authenticatedAuthorizationHandler skip ctx.state.user on the introspection path. Old code crashed
		// with a raw TypeError on `ctx.state.user.id` there, so that path never reached a working refresh.
		await expectRefused(makeCtxWithState(undefined))
	})

	it('SECURITY: refuses a state.user without stamp: a successor without one would be a legacy session, valid again after a revoke', async () => {
		await expectRefused(makeCtxWithState({ id: new Types.ObjectId(), refreshToken: 'refresh:oldToken' }))
	})

	it('SECURITY: refuses an empty stamp', async () => {
		await expectRefused(makeCtxWithState({ id: new Types.ObjectId(), refreshToken: 'refresh:oldToken', stamp: '' }))
	})

	it('SECURITY: refuses a stamp that is not a string', async () => {
		await expectRefused(makeCtxWithState({ id: new Types.ObjectId(), refreshToken: 'refresh:oldToken', stamp: 12345 }))
		await expectRefused(makeCtxWithState({ id: new Types.ObjectId(), refreshToken: 'refresh:oldToken', stamp: null }))
	})

	it('writes the id as 24 lower-case hex digits into both hashes, whatever the case the guard left', async () => {
		// upper-case hex = same ObjectId for the guards (`/i`) but another text → 2 spellings of 1 user in Redis
		const hex = new Types.ObjectId().toHexString()
		const result = (await refresh.resolve(null, {}, makeCtx({ id: hex.toUpperCase() }))) as { status: boolean }

		expect(result.status).to.equal(true)
		for (const name of ['access:', 'refresh:'] as const) {
			expect(writtenHash(multi, name)['id'], name).to.equal(hex)
		}
	})

	it('writes the id of a duck ObjectId (toHexString only) as its lower-case hex text', async () => {
		const hex = new Types.ObjectId().toHexString()
		await refresh.resolve(null, {}, makeCtx({ id: { toHexString: () => hex.toUpperCase() } }))

		for (const name of ['access:', 'refresh:'] as const) {
			expect(writtenHash(multi, name)['id'], name).to.equal(hex)
		}
	})

	it('SECURITY: never calls toString on the id: a duck id with a valid toHexString and a throwing toString succeeds', async () => {
		// access hash was built by String(value) over every field → toString of the id ran again after readRefreshState refused to call it
		const hex = new Types.ObjectId().toHexString()
		const id = {
			toHexString: () => hex.toUpperCase(),
			toString() {
				throw new Error('boom')
			}
		}

		const result = (await refresh.resolve(null, {}, makeCtx({ id }))) as { status: boolean }

		expect(result.status).to.equal(true)
		for (const name of ['access:', 'refresh:'] as const) {
			expect(writtenHash(multi, name)['id'], name).to.equal(hex)
		}
	})

	it('SECURITY: a null-prototype duck id with toHexString succeeds: String() on it would throw', async () => {
		const hex = new Types.ObjectId().toHexString()
		const id = Object.assign(Object.create(null) as object, { toHexString: () => hex })

		const result = (await refresh.resolve(null, {}, makeCtx({ id }))) as { status: boolean }

		expect(result.status).to.equal(true)
		for (const name of ['access:', 'refresh:'] as const) {
			expect(writtenHash(multi, name)['id'], name).to.equal(hex)
		}
	})

	it('accepts a refreshToken that carries the refresh: prefix, as authenticatedAuthorizationHandler sets it', async () => {
		const result = (await refresh.resolve(null, {}, makeCtx())) as { status: boolean }

		expect(result.status).to.equal(true)
	})
})

// ---------------------------------------------------------------------------

describe('refresh — through a real node-redis client', () => {
	useRedisKey()
	afterEach(() => {
		sinon.restore()
	})

	it('answers { status: true } when the ObjectId id goes through the real RESP encoder', async () => {
		// Ground truth. Real client → real encoder, wire seen by fake server. Stubs cannot catch an ObjectId arg.
		const server = await startFakeRedisServer()
		const real = createClient({ url: server.url })
		await real.connect()
		sinon.stub(redisClient, 'multi').callsFake((() => real.multi()) as never)
		sinon.stub(redisClient, 'del').callsFake(((key: string) => real.del(key)) as never)

		try {
			const id = new Types.ObjectId()
			const ctx = makeCtx({ id, refreshToken: 'refresh:oldToken', role: 'admin' })
			const result = (await refresh.resolve(null, {}, ctx)) as { status: boolean; accessToken: string }

			expect(result.status).to.equal(true)
			const hsets = server.commands.filter((c) => c[0]?.toUpperCase() === 'HSET')
			expect(hsets).to.have.lengthOf(2)
			const accessHset = hsets.find((c) => c[1]?.includes('access:'))
			expect(accessHset?.slice(2)).to.have.members(['role', 'admin', 'id', id.toString(), 'stamp', STAMP])
			const refreshHset = hsets.find((c) => c[1]?.includes('refresh:'))
			expect(refreshHset?.slice(2)).to.have.members(['id', id.toString(), 'access', result.accessToken, 'stamp', STAMP])
			expect(server.commands.some((c) => c[0] === 'DEL' && c[1]?.endsWith('refresh:oldToken'))).to.equal(true)
		} finally {
			await closeRedisClient(real) // 4.x client no close() → shared shutdown shim
			await server.close()
		}
	})
})

// ---------------------------------------------------------------------------

describe('refresh — REFRESH_COOKIE_HOST_PREFIX', () => {
	useRedisKey()
	let multi: IFakeMulti
	let delStub: sinon.SinonStub

	beforeEach(() => {
		multi = fakeRedisMulti()
		delStub = sinon.stub(redisClient, 'del').resolves(1)
	})

	afterEach(() => {
		sinon.restore()
	})

	const names = (ctx: TCtx) => ctx.cookies.set.getCalls().map((c) => c.args[0] as string)

	it('SECURITY: a bad value rejects with an Error before the first Redis write, and sets no cookie', async () => {
		// setLoginCookies would throw it after the 2 hashes were stored → catch below would roll back and report it as a Redis failure
		setRefreshCookieMode('yes')
		const ctx = makeCtx()

		let caught: unknown
		try {
			await refresh.resolve(null, {}, ctx)
		} catch (e) {
			caught = e
		}

		expect((caught as Error).message).to.include('REFRESH_COOKIE_HOST_PREFIX')
		expect(multi.stub.called, 'no hash written').to.equal(false)
		expect(delStub.called, 'nothing claimed or rolled back').to.equal(false)
		expect(ctx.cookies.set.called).to.equal(false)
	})

	it('off: 1 cookie, refresh_token', async () => {
		const ctx = makeCtx()

		await refresh.resolve(null, {}, ctx)

		expect(names(ctx)).to.deep.equal(['refresh_token'])
	})

	it('true: the __Host- cookie with the new token, and the old name expired', async () => {
		setRefreshCookieMode('true')
		const ctx = makeCtx()

		await refresh.resolve(null, {}, ctx)

		const calls = ctx.cookies.set.getCalls().map((c) => c.args as [string, string])
		expect(calls[0]?.[0]).to.equal('__Host-refresh_token')
		expect(calls[0]?.[1]).to.match(/^[0-9a-f-]{36}$/)
		expect(calls[1]?.slice(0, 2)).to.deep.equal(['refresh_token', ''])
		expect((multi.sessionWrites()[1]?.key ?? '').endsWith(`refresh:${calls[0]?.[1]}`)).to.equal(true)
	})

	it('migrate with a request that carries the old pair only: both names, the same new token', async () => {
		setRefreshCookieMode('migrate')
		const ctx = makeCtx()
		;(ctx as unknown as { request: unknown }).request = { header: { cookie: 'refresh_token=o; refresh_token.sig=p' } }

		await refresh.resolve(null, {}, ctx)

		const calls = ctx.cookies.set.getCalls().map((c) => c.args as [string, string])
		expect(calls.map((c) => c[0])).to.deep.equal(['__Host-refresh_token', 'refresh_token'])
		expect(calls[1]?.[1]).to.equal(calls[0]?.[1])
	})

	it('migrate with a request that carries a complete __Host- pair: the new __Host- cookie and the old name expired', async () => {
		setRefreshCookieMode('migrate')
		const ctx = makeCtx()
		;(ctx as unknown as { request: unknown }).request = {
			header: { cookie: '__Host-refresh_token=a; __Host-refresh_token.sig=b' }
		}

		await refresh.resolve(null, {}, ctx)

		const calls = ctx.cookies.set.getCalls().map((c) => c.args as [string, string])
		expect(calls[0]?.[0]).to.equal('__Host-refresh_token')
		expect(calls[0]?.[1]).to.match(/^[0-9a-f-]{36}$/)
		expect(calls[1]?.slice(0, 2)).to.deep.equal(['refresh_token', ''])
	})
})

// ---------------------------------------------------------------------------

describe('refresh — REDIS_KEY unset', () => {
	useRedisKey()
	let multi: IFakeMulti
	let delStub: sinon.SinonStub

	beforeEach(() => {
		multi = fakeRedisMulti()
		delStub = sinon.stub(redisClient, 'del').resolves(1)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('SECURITY: rejects with the plain error that names the var, before the first Redis write, no cookie, no Sentry capture', async () => {
		// 3 key builds in resolve. Read in the try → catch would roll back + report a deployment mistake as Redis failure.
		// Before try → raw error reach the app, nothing written, nothing deleted.
		unsetRedisKey()
		const ctx = makeCtx()

		let caught: unknown
		const events = await probeSentry(async () => {
			try {
				await refresh.resolve(null, {}, ctx)
			} catch (e) {
				caught = e
			}
		})

		expectRedisKeyUnset(caught)
		expect(multi.stub.called, 'no hash written').to.equal(false)
		expect(delStub.called, 'nothing claimed or rolled back').to.equal(false)
		expect(ctx.cookies.set.called).to.equal(false)
		expect(events, 'a deployment mistake is no Redis failure').to.deep.equal([])
	})

	it('empty REDIS_KEY is a real value: keys carry no prefix', async () => {
		process.env['REDIS_KEY'] = ''
		const ctx = makeCtx()

		const result = (await refresh.resolve(null, {}, ctx)) as { status: boolean }

		expect(result.status).to.equal(true)
		const keys = multi.sessionWrites().map((w) => w.key)
		expect(keys[0]).to.match(/^access:[0-9a-f-]{36}$/)
		expect(keys[1]).to.match(/^refresh:[0-9a-f-]{36}$/)
		expect(delStub.firstCall.args[0]).to.equal('refresh:oldRefreshUUID')
	})
})
