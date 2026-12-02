import { authenticatedAuthorizationHandler } from '../../../dist/koa/middleware/authenticatedAuthorizationHandler/index.mjs'
import { expect } from 'chai'
import Keygrip from 'keygrip'
import sinon from 'sinon'
import * as RedisMod from '../../../dist/dataSources/Redis.mjs'

import { expectGraphQLErrorAsync } from '../../helpers/assertGraphQLError.mjs'
import { restoreIntrospectionCode, saveIntrospectionCode } from '../../helpers/introspectionCode.mjs'
import { dotenvConfigRanOnFreshImport } from '../../helpers/dotenvProbe.mjs'
import { FAKE_SEED_STAMP, fakeRedisMulti, type IFakeMulti, type TExecHandler } from '../../helpers/fakeRedisMulti.mjs'
import { restoreNodeEnv, saveNodeEnv } from '../../helpers/nodeEnv.mjs'
import { expectRedisKeyUnset, unsetRedisKey, useRedisKey } from '../../helpers/redisKeyEnv.mjs'
import { setRefreshCookieMode } from '../../helpers/refreshCookieEnv.mjs'

// Real Keygrip → valid signed cookies → verifySignedRefreshToken
// (non-stubbable ESM export) pass for real.
const keys = new Keygrip(['k1'])
const TOKEN = 'test-refresh-uuid'
const SIG = keys.sign(`refresh_token=${TOKEN}`)
const VALID_COOKIE = `refresh_token=${TOKEN}; refresh_token.sig=${SIG}`
const REDIS_REFRESH_KEY = `refresh:${TOKEN}`
const USER_ID = '507f1f77bcf86cd799439011'
const STAMP = `s${'3c4d'.repeat(8)}`
const REVOKE_MARK = `r${'7a6b'.repeat(8)}`

// exec handler of the ensure: reply 2 (the GET) is the mark the fake Redis holds
const markIs =
	(mark: unknown): TExecHandler =>
	(ops) =>
		ops.map((op) => (op.command === 'get' ? mark : 1))

const makeCtx = (extraHeaders: Record<string, string> = {}) =>
	({ request: { header: { cookie: VALID_COOKIE, ...extraHeaders } }, state: {} }) as never
const userOf = (ctx: unknown) => (ctx as { state: { user?: { stamp?: string; refreshToken?: string } } }).state.user

describe('authenticatedAuthorizationHandler', () => {
	useRedisKey()
	let savedEnv: string | undefined
	// the ensure goes through redisClient.multi(key): default fake answers a seed mark, so legacy hashes stay valid
	let multi: IFakeMulti

	beforeEach(() => {
		multi = fakeRedisMulti()
		savedEnv = saveNodeEnv()
		// Bypass env-gated since 6.0.0. Mocha set no NODE_ENV → gate refuse → every
		// introspection spec below assert nothing unless env pinned to an allowed value.
		process.env['NODE_ENV'] = 'test'
	})

	afterEach(() => {
		sinon.restore()
		restoreNodeEnv(savedEnv)
	})

	it('returns a middleware function from keys', () => {
		expect(authenticatedAuthorizationHandler(keys)).to.be.a('function')
	})

	it('throws 412 Precondition Failed when no cookie header', async () => {
		const mw = authenticatedAuthorizationHandler(keys)
		const ctx = { request: { header: {} }, state: {} } as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			412,
			'Precondition Failed',
			'No authorization cookie.'
		)
	})

	it('throws 499 Token Required when refresh_token cookie missing', async () => {
		const mw = authenticatedAuthorizationHandler(keys)
		const ctx = { request: { header: { cookie: 'other=val' } }, state: {} } as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			499,
			'Token Required',
			'Refresh Token Required.'
		)
	})

	it('throws 499 when refresh_token.sig cookie missing', async () => {
		const mw = authenticatedAuthorizationHandler(keys)
		const ctx = { request: { header: { cookie: `refresh_token=${TOKEN}` } }, state: {} } as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			499,
			'Token Required'
		)
	})

	it('throws 401 when signature is invalid', async () => {
		const mw = authenticatedAuthorizationHandler(keys)
		const ctx = {
			request: { header: { cookie: `refresh_token=${TOKEN}; refresh_token.sig=badsig` } },
			state: {}
		} as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			401,
			'Unauthorized'
		)
	})

	it('SECURITY: refuses duplicate refresh cookies with 401: no Redis read, no ensure, next never called', async () => {
		// B-31: last cookie used to win → planted pair signed with the victim keys would be read. Now refused before the signature.
		const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })
		const mw = authenticatedAuthorizationHandler(keys)
		for (const cookie of [`${VALID_COOKIE}; refresh_token=${TOKEN}`, `${VALID_COOKIE}; refresh_token.sig=${SIG}`, `refresh_token=x; ${VALID_COOKIE}`]) {
			const ctx = { request: { header: { cookie } }, state: {} } as never
			let nextCalled = false
			await expectGraphQLErrorAsync(() => mw(ctx, async () => void (nextCalled = true)), 401, 'Unauthorized', 'Duplicate Refresh Cookie')
			expect(nextCalled).to.equal(false)
			expect(userOf(ctx)).to.equal(undefined)
		}
		expect(hGetAll.called).to.equal(false)
		expect(multi.stub.called).to.equal(false)
	})

	describe('REFRESH_COOKIE_HOST_PREFIX', () => {
		const HOST_TOKEN = 'host-refresh-uuid'
		const HOST_COOKIE = `__Host-refresh_token=${HOST_TOKEN}; __Host-refresh_token.sig=${keys.sign(`__Host-refresh_token=${HOST_TOKEN}`)}`

		it('SECURITY: a bad value stops the app when the middleware is created, not at the first request', () => {
			setRefreshCookieMode('yes')

			expect(() => authenticatedAuthorizationHandler(keys)).to.throw(Error, 'REFRESH_COOKIE_HOST_PREFIX')
		})

		it('a valid value in each mode builds the middleware', () => {
			for (const value of [undefined, '', 'false', 'migrate', 'true']) {
				setRefreshCookieMode(value)
				expect(authenticatedAuthorizationHandler(keys), String(value)).to.be.a('function')
			}
		})

		it('SECURITY: a bad value set after the middleware was created is an Error at the request, before any Redis read', async () => {
			const mw = authenticatedAuthorizationHandler(keys)
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })
			setRefreshCookieMode('yes')

			let caught: unknown
			try {
				await mw({ request: { header: { cookie: VALID_COOKIE } }, state: {} } as never, async () => undefined)
			} catch (e) {
				caught = e
			}

			expect((caught as Error).message).to.include('REFRESH_COOKIE_HOST_PREFIX')
			expect(hGetAll.called).to.equal(false)
		})

		it('true: finds the session of the __Host- cookie, under refresh:<uuid> of its token', async () => {
			setRefreshCookieMode('true')
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })
			const ctx = { request: { header: { cookie: `${VALID_COOKIE}; ${HOST_COOKIE}` } }, state: {} } as never

			await authenticatedAuthorizationHandler(keys)(ctx, async () => undefined)

			expect(hGetAll.calledOnceWithExactly(`${process.env['REDIS_KEY']}refresh:${HOST_TOKEN}`)).to.equal(true)
			expect(userOf(ctx)?.refreshToken).to.equal(`refresh:${HOST_TOKEN}`)
		})

		it('true: the old cookie alone is no session: 499, no Redis read', async () => {
			setRefreshCookieMode('true')
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })

			await expectGraphQLErrorAsync(
				() => authenticatedAuthorizationHandler(keys)({ request: { header: { cookie: VALID_COOKIE } }, state: {} } as never, async () => undefined),
				499,
				'Token Required',
				'Refresh Token Required.'
			)
			expect(hGetAll.called).to.equal(false)
		})

		it('migrate: the old cookie alone is read as today; a complete __Host- cookie wins when both are there', async () => {
			setRefreshCookieMode('migrate')
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })

			await authenticatedAuthorizationHandler(keys)({ request: { header: { cookie: VALID_COOKIE } }, state: {} } as never, async () => undefined)
			await authenticatedAuthorizationHandler(keys)(
				{ request: { header: { cookie: `${VALID_COOKIE}; ${HOST_COOKIE}` } }, state: {} } as never,
				async () => undefined
			)

			const prefix = process.env['REDIS_KEY']
			expect(hGetAll.getCalls().map((c) => c.args[0])).to.deep.equal([`${prefix}${REDIS_REFRESH_KEY}`, `${prefix}refresh:${HOST_TOKEN}`])
		})
	})

	it('populates ctx.state.user and calls next when valid session found in Redis', async () => {
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: '507f1f77bcf86cd799439011', email: 'u@test.com' })
		const mw = authenticatedAuthorizationHandler(keys)
		const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {} } as never
		let nextCalled = false
		await mw(ctx, async () => { nextCalled = true })
		expect(nextCalled).to.equal(true)
		const state = (ctx as never as { state: { user: { refreshToken: string } } }).state
		expect(state.user.refreshToken).to.equal(REDIS_REFRESH_KEY)
	})

	it('reads the session under REDIS_KEY prefix + refresh:<uuid>', async () => {
		const savedKey = process.env['REDIS_KEY']
		process.env['REDIS_KEY'] = 'mutProbe:'
		const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: '507f1f77bcf86cd799439011' })
		try {
			const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {} } as never
			await authenticatedAuthorizationHandler(keys)(ctx, async () => undefined)
			expect(hGetAll.calledOnceWithExactly(`mutProbe:${REDIS_REFRESH_KEY}`)).to.equal(true)
		} finally {
			if (savedKey === undefined) delete process.env['REDIS_KEY']
			else process.env['REDIS_KEY'] = savedKey
		}
	})

	it('SECURITY: an unset REDIS_KEY throws the plain error that names the var, before any Redis read, next never called', async () => {
		// Koa handler answer err.message to the client → text must name var only. No status → 500.
		unsetRedisKey()
		const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })
		const ctx = makeCtx()
		let nextCalled = false
		let caught: unknown

		try {
			await authenticatedAuthorizationHandler(keys)(ctx, async () => void (nextCalled = true))
		} catch (e) {
			caught = e
		}

		expectRedisKeyUnset(caught)
		expect(hGetAll.called).to.equal(false)
		expect(multi.stub.called).to.equal(false)
		expect(nextCalled).to.equal(false)
		expect(userOf(ctx)).to.equal(undefined)
	})

	it('an empty REDIS_KEY is a real value: the session key carries no prefix', async () => {
		process.env['REDIS_KEY'] = ''
		const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })

		await authenticatedAuthorizationHandler(keys)(makeCtx(), async () => undefined)

		expect(hGetAll.calledOnceWithExactly(REDIS_REFRESH_KEY)).to.equal(true)
	})

	it('loads the dotenv file when the module is evaluated', async () => {
		expect(
			await dotenvConfigRanOnFreshImport(
				new URL('../../../dist/koa/middleware/authenticatedAuthorizationHandler/index.mjs', import.meta.url).href
			)
		).to.equal(true)
	})

	it('sets ctx.state.user.id to the ObjectId of the session actually found in Redis', async () => {
		// refresh resolver use ctx.state.user.id as userId of the new session.
		// Nothing asserted it → id could detach from the real session entirely
		// (fresh ObjectId) with no test noticing.
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: '507f1f77bcf86cd799439011', email: 'u@test.com' })
		const mw = authenticatedAuthorizationHandler(keys)
		const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {} } as never
		await mw(ctx, async () => undefined)
		const state = (ctx as never as { state: { user: { id: unknown } } }).state
		expect(String(state.user.id)).to.equal('507f1f77bcf86cd799439011')
	})

	it('throws 403 Forbidden when session has disabled flag', async () => {
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: '507f1f77bcf86cd799439011', disabled: 'true' })
		const mw = authenticatedAuthorizationHandler(keys)
		const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {} } as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			403,
			'Forbidden'
		)
	})

	it('throws 403 Forbidden when session has deleted flag', async () => {
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: '507f1f77bcf86cd799439011', deleted: 'true' })
		const mw = authenticatedAuthorizationHandler(keys)
		const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {} } as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			403,
			'Forbidden'
		)
	})

	it('throws 498 Invalid Token when refresh session empty and no introspection code', async () => {
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({})
		const mw = authenticatedAuthorizationHandler(keys)
		const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {} } as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			498,
			'Invalid Token'
		)
	})

	it('calls next when Redis empty but introspection code matches', async () => {
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({})
		const savedCode = saveIntrospectionCode()
		process.env['INTROSPECTION_CODE'] = 'icode'
		try {
			const mw = authenticatedAuthorizationHandler(keys)
			const ctx = {
				request: { header: { cookie: VALID_COOKIE, 'x-introspectioncode': 'icode' } },
				state: {}
			} as never
			let nextCalled = false
			await mw(ctx, async () => { nextCalled = true })
			expect(nextCalled).to.equal(true)
		} finally {
			restoreIntrospectionCode(savedCode)
		}
	})

	it('throws 498 under NODE_ENV=production even when the introspection code matches', async () => {
		// Behaviour break shipped in 6.0.0. Secret set, header match it exactly — the request is
		// refused purely because the process is not on the bypass allowlist.
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({})
		const savedCode = saveIntrospectionCode()
		process.env['NODE_ENV'] = 'production'
		process.env['INTROSPECTION_CODE'] = 'icode'
		try {
			const mw = authenticatedAuthorizationHandler(keys)
			const ctx = {
				request: { header: { cookie: VALID_COOKIE, 'x-introspectioncode': 'icode' } },
				state: {}
			} as never
			await expectGraphQLErrorAsync(
				() => mw(ctx, async () => undefined),
				498,
				'Invalid Token'
			)
		} finally {
			restoreIntrospectionCode(savedCode)
		}
	})

	it('throws 498 for header "undefined" when INTROSPECTION_CODE is unset', async () => {
		// `${process.env.INTROSPECTION_CODE}` coerced an unset var to string
		// 'undefined' → stale-but-signed cookie skip the expired-session rejection.
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({})
		const savedCode = saveIntrospectionCode()
		delete process.env['INTROSPECTION_CODE']
		try {
			const mw = authenticatedAuthorizationHandler(keys)
			const ctx = {
				request: { header: { cookie: VALID_COOKIE, 'x-introspectioncode': 'undefined' } },
				state: {}
			} as never
			await expectGraphQLErrorAsync(
				() => mw(ctx, async () => undefined),
				498,
				'Invalid Token'
			)
		} finally {
			restoreIntrospectionCode(savedCode)
		}
	})

	describe('SECURITY: a session hash without a usable user id fails closed', () => {
		// Hash without `id` → new Types.ObjectId(undefined) mint random id → refresh write that id into a new
		// 90-day session. Consumer hSet on expired key recreate hash without TTL → cookie renew itself every
		// rotation. Non-hex id → BSONError → 500 not 498.
		const BAD_IDS: Array<[string, Record<string, string>]> = [
			['no id field', { role: 'admin' }],
			['empty id', { id: '', role: 'admin' }],
			['non-hex id', { id: 'zzz' }],
			['24 chars, not all hex', { id: '507f1f77bcf86cd79943901g' }],
			['12 chars (raw bytes on bson 6 and older)', { id: 'abcdefghijkl' }],
			['23 hex digits', { id: '507f1f77bcf86cd79943901' }],
			['25 hex digits', { id: '507f1f77bcf86cd7994390111' }],
			['hex id with a trailing newline', { id: '507f1f77bcf86cd799439011\n' }],
			['hex id with a leading space', { id: ' 507f1f77bcf86cd799439011' }]
		]

		for (const [label, hash] of BAD_IDS) {
			it(`throws 498 and never calls next: ${label}`, async () => {
				sinon.stub(RedisMod.redisClient, 'hGetAll').resolves(hash)
				const mw = authenticatedAuthorizationHandler(keys)
				const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {} } as never
				let nextCalled = false
				await expectGraphQLErrorAsync(
					() => mw(ctx, async () => { nextCalled = true }),
					498,
					'Invalid Token',
					'Refresh Token is expired or deleted by Admin.'
				)
				expect(nextCalled).to.equal(false)
				expect((ctx as never as { state: { user?: unknown } }).state.user).to.be.undefined
			})
		}

		it('still answers 403 for a disabled session without id (blocked check runs first)', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ disabled: 'true' })
			const mw = authenticatedAuthorizationHandler(keys)
			const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {} } as never
			await expectGraphQLErrorAsync(() => mw(ctx, async () => undefined), 403, 'Forbidden')
		})

		it('still answers 403 for a deleted session with a malformed id', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: 'zzz', deleted: 'true' })
			const mw = authenticatedAuthorizationHandler(keys)
			const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {} } as never
			await expectGraphQLErrorAsync(() => mw(ctx, async () => undefined), 403, 'Forbidden')
		})

		it('a matching introspection code does not rescue a session hash without id', async () => {
			// Expired session + code → bypass by design. Hash that exist but carry no id is not "no session":
			// refuse it, same 498, never pass a half-built session.
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ role: 'admin' })
			const savedCode = saveIntrospectionCode()
			process.env['INTROSPECTION_CODE'] = 'icode'
			try {
				const mw = authenticatedAuthorizationHandler(keys)
				const ctx = {
					request: { header: { cookie: VALID_COOKIE, 'x-introspectioncode': 'icode' } },
					state: {}
				} as never
				await expectGraphQLErrorAsync(() => mw(ctx, async () => undefined), 498, 'Invalid Token')
			} finally {
				restoreIntrospectionCode(savedCode)
			}
		})

		it('accepts a mixed-case 24 hex id and hands over the same ObjectId', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: '507F1f77BCF86cd799439011', role: 'user' })
			const mw = authenticatedAuthorizationHandler(keys)
			const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {} } as never
			let nextCalled = false
			await mw(ctx, async () => { nextCalled = true })
			expect(nextCalled).to.equal(true)
			const user = (ctx as never as { state: { user: { id: { toHexString(): string }; role: string } } }).state.user
			expect(user.id.toHexString()).to.equal('507f1f77bcf86cd799439011')
			expect(user.role).to.equal('user')
		})
	})

	describe('SECURITY: revocation, the mark is ensured, compared, and kept in ctx.state.user.stamp', () => {
		it('a stamped session whose stamp equals the mark passes: ctx.state.user.stamp is that mark', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID, stamp: STAMP })
			multi.stub.restore()
			multi = fakeRedisMulti(markIs(STAMP))
			const ctx = makeCtx()
			let nextCalled = false

			await authenticatedAuthorizationHandler(keys)(ctx, async () => { nextCalled = true })

			expect(nextCalled).to.equal(true)
			expect(userOf(ctx)?.stamp).to.equal(STAMP)
			expect(userOf(ctx)?.refreshToken).to.equal(REDIS_REFRESH_KEY)
		})

		it('a revoke since the session was made: stamp differs from the mark → 498, next never called, no user set', async () => {
			// this spec fails when the compare is dropped from the guard (or from requireRefreshStamp)
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID, stamp: STAMP })
			multi.stub.restore()
			multi = fakeRedisMulti(markIs(REVOKE_MARK))
			const ctx = makeCtx()
			let nextCalled = false

			await expectGraphQLErrorAsync(
				() => authenticatedAuthorizationHandler(keys)(ctx, async () => { nextCalled = true }),
				498,
				'Invalid Token',
				'Refresh Token is expired or deleted by Admin.'
			)

			expect(nextCalled).to.equal(false)
			expect(userOf(ctx)).to.be.undefined
		})

		it('a legacy session (no stamp field) of a user with no mark gets the seed: ctx.state.user.stamp is the MARK, not the hash field', async () => {
			// guard hands the mark over, so refresh stamp the successor with it → lineage stamped from here on.
			// A guard copying redData.stamp would leave undefined here → refresh answer 499.
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })
			const ctx = makeCtx()

			await authenticatedAuthorizationHandler(keys)(ctx, async () => undefined)

			expect(userOf(ctx)?.stamp).to.equal(FAKE_SEED_STAMP)
		})

		it('a legacy session dies at the first revoke of its user', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })
			multi.stub.restore()
			multi = fakeRedisMulti(markIs(REVOKE_MARK))

			await expectGraphQLErrorAsync(() => authenticatedAuthorizationHandler(keys)(makeCtx(), async () => undefined), 498, 'Invalid Token')
		})

		it('a stale session answers the same 498 as an expired one: no oracle', async () => {
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll')
			hGetAll.resolves({})
			const expired = await expectGraphQLErrorAsync(
				() => authenticatedAuthorizationHandler(keys)(makeCtx(), async () => undefined),
				498,
				'Invalid Token'
			)
			hGetAll.resolves({ id: USER_ID, stamp: STAMP })
			multi.stub.restore()
			multi = fakeRedisMulti(markIs(REVOKE_MARK))

			const stale = await expectGraphQLErrorAsync(
				() => authenticatedAuthorizationHandler(keys)(makeCtx(), async () => undefined),
				498,
				'Invalid Token'
			)

			expect(stale.message).to.equal(expired.message)
			expect(stale.extensions).to.deep.equal(expired.extensions)
		})

		it('ensures the mark of the user in the hash in one transaction: SETNX, EXPIRE, GET on <REDIS_KEY>stamp:<hex id>', async () => {
			const savedKey = process.env['REDIS_KEY']
			process.env['REDIS_KEY'] = 'ens:'
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID.toUpperCase() })
			try {
				await authenticatedAuthorizationHandler(keys)(makeCtx(), async () => undefined)
			} finally {
				if (savedKey === undefined) delete process.env['REDIS_KEY']
				else process.env['REDIS_KEY'] = savedKey
			}

			expect(multi.routings).to.deep.equal([`ens:stamp:${USER_ID}`])
			expect(multi.execs[0]?.map((op) => op.command)).to.deep.equal(['setNX', 'expire', 'get'])
			expect(hGetAll.calledBefore(multi.stub)).to.equal(true)
		})

		it('no ensure when the hash is empty, blocked, or has no usable id', async () => {
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll')
			const cases: Array<[Record<string, string>, number, string]> = [
				[{}, 498, 'Invalid Token'],
				[{ id: USER_ID, disabled: 'true' }, 403, 'Forbidden'],
				[{ id: USER_ID, deleted: 'true' }, 403, 'Forbidden'],
				[{ id: 'zzz' }, 498, 'Invalid Token']
			]
			for (const [hash, status, title] of cases) {
				hGetAll.resolves(hash)
				await expectGraphQLErrorAsync(() => authenticatedAuthorizationHandler(keys)(makeCtx(), async () => undefined), status, title)
			}

			expect(multi.stub.called, 'blocked check and id parse come first; an empty hash never costs a transaction').to.equal(false)
		})

		it('one handler instance ensures and compares the mark on every request: valid, then revoked → 498, then valid again', async () => {
			// prod mount ONE handler for all req. Memo of requireRefreshStamp in factory closure keep revoked session alive → this spec fail on it.
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID, stamp: STAMP })
			// mark read by the fake exec each call → spec flip it between calls
			let mark: unknown = STAMP
			multi.stub.restore()
			multi = fakeRedisMulti((ops) => ops.map((op) => (op.command === 'get' ? mark : 1)))
			const mw = authenticatedAuthorizationHandler(keys)

			const first = makeCtx()
			await mw(first, async () => undefined)
			expect(userOf(first)?.stamp).to.equal(STAMP)

			mark = REVOKE_MARK
			const second = makeCtx()
			let nextCalled = false
			await expectGraphQLErrorAsync(() => mw(second, async () => { nextCalled = true }), 498, 'Invalid Token')
			expect(nextCalled).to.equal(false)
			expect(userOf(second)).to.be.undefined

			mark = STAMP
			const third = makeCtx()
			await mw(third, async () => undefined)
			expect(userOf(third)?.stamp).to.equal(STAMP)

			expect(hGetAll.callCount).to.equal(3)
			expect(multi.execs.length, 'one ensure transaction per request, never cached').to.equal(3)
		})

		it('a failed ensure rejects: next never called, no user set', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID, stamp: STAMP })
			multi.stub.restore()
			multi = fakeRedisMulti(() => Promise.reject(new Error('redis down')))
			const ctx = makeCtx()
			let nextCalled = false

			let caught: unknown
			try {
				await authenticatedAuthorizationHandler(keys)(ctx, async () => { nextCalled = true })
			} catch (e) {
				caught = e
			}

			expect((caught as Error).message).to.equal('redis down')
			expect(nextCalled).to.equal(false)
			expect(userOf(ctx)).to.be.undefined
		})
	})
})
