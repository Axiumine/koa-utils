import { authenticatedResourceHandler } from '../../../dist/koa/middleware/authenticatedResourceHandler/index.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import * as RedisMod from '../../../dist/dataSources/Redis.mjs'

import { expectGraphQLErrorAsync } from '../../helpers/assertGraphQLError.mjs'
import { restoreIntrospectionCode, saveIntrospectionCode } from '../../helpers/introspectionCode.mjs'
import { restoreNodeEnv, saveNodeEnv } from '../../helpers/nodeEnv.mjs'
import { expectRedisKeyUnset, unsetRedisKey, useRedisKey } from '../../helpers/redisKeyEnv.mjs'

const VALID_UUID = '11111111-1111-4111-8111-111111111111'
const USER_ID = '507f1f77bcf86cd799439011'
const STAMP = `s${'1a2b'.repeat(8)}`
const REVOKE_MARK = `r${'9f8e'.repeat(8)}`

// ctx as koa give it to the middleware; state.user read back after the call
function makeCtx(extraHeaders: Record<string, string> = {}) {
	return { request: { header: { authorization: `Bearer access:${VALID_UUID}`, ...extraHeaders } }, state: {} } as never
}
const userOf = (ctx: unknown) => (ctx as { state: { user?: { id: { toHexString(): string }; stamp?: string } } }).state.user

describe('authenticatedResourceHandler', () => {
	useRedisKey()
	let savedEnv: string | undefined
	// mark of the user: default null (no mark yet) → legacy hashes below stay valid. Specs of the stamp rule set their own.
	let getStub: sinon.SinonStub

	beforeEach(() => {
		getStub = sinon.stub(RedisMod.redisClient, 'get').resolves(null)
		savedEnv = saveNodeEnv()
		// Bypass env-gated since 6.0.0. Mocha set no NODE_ENV → gate refuse → every
		// introspection spec below assert nothing unless env pinned to an allowed value.
		process.env['NODE_ENV'] = 'test'
	})

	afterEach(() => {
		sinon.restore()
		restoreNodeEnv(savedEnv)
	})

	it('returns a middleware function', () => {
		expect(authenticatedResourceHandler()).to.be.a('function')
	})

	it('throws 412 Precondition Failed when authorization header missing', async () => {
		const mw = authenticatedResourceHandler()
		const ctx = { request: { header: {} }, state: {} } as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			412,
			'Precondition Failed',
			'No authorization header.'
		)
	})

	it('throws 499 Access Token Required when prefix not "Bearer access:"', async () => {
		const mw = authenticatedResourceHandler()
		const ctx = {
			request: { header: { authorization: 'Bearer something' } },
			state: {}
		} as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			499,
			'Token Required',
			'Access Token Required.'
		)
	})

	it('throws 499 Missing/malformed when the "access:" suffix is not a v4 uuid', async () => {
		// Prefix check alone → rest of the Redis key still client-controlled.
		const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({})
		const mw = authenticatedResourceHandler()
		const ctx = {
			request: { header: { authorization: 'Bearer access:not-a-uuid' } },
			state: {}
		} as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			499,
			'Token Required',
			'Missing/malformed/invalid token.'
		)
		// malformed token never reach Redis
		expect(hGetAll.callCount).to.equal(0)
	})

	it('SECURITY: an unset REDIS_KEY throws the plain error that names the var, before any Redis read, next never called', async () => {
		// Koa handler answer err.message to the client → text must name var only. No status → 500.
		unsetRedisKey()
		const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })
		const ctx = makeCtx()
		let nextCalled = false
		let caught: unknown

		try {
			await authenticatedResourceHandler()(ctx, async () => void (nextCalled = true))
		} catch (e) {
			caught = e
		}

		expectRedisKeyUnset(caught)
		expect(hGetAll.called).to.equal(false)
		expect(getStub.called).to.equal(false)
		expect(nextCalled).to.equal(false)
		expect(userOf(ctx)).to.equal(undefined)
	})

	it('an empty REDIS_KEY is a real value: the session key carries no prefix', async () => {
		process.env['REDIS_KEY'] = ''
		const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })

		await authenticatedResourceHandler()(makeCtx(), async () => undefined)

		expect(hGetAll.calledOnceWithExactly(`access:${VALID_UUID}`)).to.equal(true)
	})

	it('populates ctx.state.user and calls next when valid session found in Redis', async () => {
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: '507f1f77bcf86cd799439011', email: 'test@test.com' })
		const mw = authenticatedResourceHandler()
		const ctx = {
			request: { header: { authorization: `Bearer access:${VALID_UUID}` } },
			state: {}
		} as never
		let nextCalled = false
		await mw(ctx, async () => { nextCalled = true })
		expect(nextCalled).to.equal(true)
		expect((ctx as never as { state: { user: { email: string } } }).state.user.email).to.equal('test@test.com')
	})

	it('sets ctx.state.user.id to the ObjectId of the session actually found in Redis', async () => {
		// Downstream resolvers scope every read/write to ctx.state.user.id. Only .email
		// asserted → id could detach from the real session unnoticed.
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: '507f1f77bcf86cd799439011', email: 'test@test.com' })
		const mw = authenticatedResourceHandler()
		const ctx = {
			request: { header: { authorization: `Bearer access:${VALID_UUID}` } },
			state: {}
		} as never
		await mw(ctx, async () => undefined)
		expect(String((ctx as never as { state: { user: { id: unknown } } }).state.user.id)).to.equal(
			'507f1f77bcf86cd799439011'
		)
	})

	it('throws 403 Forbidden when session has disabled=true', async () => {
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: '507f1f77bcf86cd799439011', disabled: 'true' })
		const mw = authenticatedResourceHandler()
		const ctx = {
			request: { header: { authorization: `Bearer access:${VALID_UUID}` } },
			state: {}
		} as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			403,
			'Forbidden'
		)
	})

	it('throws 403 Forbidden when session has deleted=true', async () => {
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: '507f1f77bcf86cd799439011', deleted: 'true' })
		const mw = authenticatedResourceHandler()
		const ctx = {
			request: { header: { authorization: `Bearer access:${VALID_UUID}` } },
			state: {}
		} as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			403,
			'Forbidden'
		)
	})

	it('throws 498 Invalid Token when session empty and no introspection code', async () => {
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({})
		const mw = authenticatedResourceHandler()
		const ctx = {
			request: { header: { authorization: `Bearer access:${VALID_UUID}` } },
			state: {}
		} as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			498,
			'Invalid Token'
		)
	})

	it('calls next when session empty but valid introspection code provided', async () => {
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({})
		const savedCode = saveIntrospectionCode()
		process.env['INTROSPECTION_CODE'] = 'secret123'
		try {
			const mw = authenticatedResourceHandler()
			const ctx = {
				request: { header: { authorization: `Bearer access:${VALID_UUID}`, 'x-introspectioncode': 'secret123' } },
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
		process.env['INTROSPECTION_CODE'] = 'secret123'
		try {
			const mw = authenticatedResourceHandler()
			const ctx = {
				request: { header: { authorization: `Bearer access:${VALID_UUID}`, 'x-introspectioncode': 'secret123' } },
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
		// Check was `header !== `${process.env.INTROSPECTION_CODE}`` → compares against
		// string 'undefined' once the var is unset. Any caller send that value → walk past
		// the expired/deleted-token rejection with no secret at all.
		sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({})
		const savedCode = saveIntrospectionCode()
		delete process.env['INTROSPECTION_CODE']
		try {
			const mw = authenticatedResourceHandler()
			const ctx = {
				request: { header: { authorization: `Bearer access:${VALID_UUID}`, 'x-introspectioncode': 'undefined' } },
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
		// Hash without `id` → new Types.ObjectId(undefined) mint random id → request pass as user that exist
		// nowhere. Consumer hSet on expired key recreate hash without TTL → expired token authenticate for ever.
		// Non-hex id → BSONError → 500 not 498.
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
				const mw = authenticatedResourceHandler()
				const ctx = { request: { header: { authorization: `Bearer access:${VALID_UUID}` } }, state: {} } as never
				let nextCalled = false
				await expectGraphQLErrorAsync(
					() => mw(ctx, async () => { nextCalled = true }),
					498,
					'Invalid Token',
					'Access Token is expired or deleted by Admin.'
				)
				expect(nextCalled).to.equal(false)
				expect((ctx as never as { state: { user?: unknown } }).state.user).to.be.undefined
			})
		}

		it('still answers 403 for a disabled session without id (blocked check runs first)', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ disabled: 'true' })
			const mw = authenticatedResourceHandler()
			const ctx = { request: { header: { authorization: `Bearer access:${VALID_UUID}` } }, state: {} } as never
			await expectGraphQLErrorAsync(() => mw(ctx, async () => undefined), 403, 'Forbidden')
		})

		it('still answers 403 for a deleted session with a malformed id', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: 'zzz', deleted: 'true' })
			const mw = authenticatedResourceHandler()
			const ctx = { request: { header: { authorization: `Bearer access:${VALID_UUID}` } }, state: {} } as never
			await expectGraphQLErrorAsync(() => mw(ctx, async () => undefined), 403, 'Forbidden')
		})

		it('a matching introspection code does not rescue a session hash without id', async () => {
			// Expired token + code → bypass by design. Hash that exist but carry no id is not "no session":
			// refuse it, same 498, never pass a half-built session.
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ role: 'admin' })
			const savedCode = saveIntrospectionCode()
			process.env['INTROSPECTION_CODE'] = 'secret123'
			try {
				const mw = authenticatedResourceHandler()
				const ctx = {
					request: { header: { authorization: `Bearer access:${VALID_UUID}`, 'x-introspectioncode': 'secret123' } },
					state: {}
				} as never
				await expectGraphQLErrorAsync(() => mw(ctx, async () => undefined), 498, 'Invalid Token')
			} finally {
				restoreIntrospectionCode(savedCode)
			}
		})

		it('accepts a mixed-case 24 hex id and hands over the same ObjectId', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: '507F1f77BCF86cd799439011', role: 'user' })
			const mw = authenticatedResourceHandler()
			const ctx = { request: { header: { authorization: `Bearer access:${VALID_UUID}` } }, state: {} } as never
			let nextCalled = false
			await mw(ctx, async () => { nextCalled = true })
			expect(nextCalled).to.equal(true)
			const user = (ctx as never as { state: { user: { id: { toHexString(): string }; role: string } } }).state.user
			expect(user.id.toHexString()).to.equal('507f1f77bcf86cd799439011')
			expect(user.role).to.equal('user')
		})
	})

	describe('SECURITY: revocation, one GET of the user mark after the hash is read, blocked-checked and id-parsed', () => {
		it('a stamped session whose stamp equals the mark passes, and ctx.state.user carries the stamp', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID, stamp: STAMP })
			getStub.resolves(STAMP)
			const ctx = makeCtx()
			let nextCalled = false

			await authenticatedResourceHandler()(ctx, async () => { nextCalled = true })

			expect(nextCalled).to.equal(true)
			expect(userOf(ctx)?.stamp).to.equal(STAMP)
		})

		it('a revoke between login and now: stamp differs from the mark → 498, next never called, no user set', async () => {
			// this spec fails when the stamp check is dropped from the handler (or from assertAccessStamp)
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID, stamp: STAMP })
			getStub.resolves(REVOKE_MARK)
			const ctx = makeCtx()
			let nextCalled = false

			await expectGraphQLErrorAsync(
				() => authenticatedResourceHandler()(ctx, async () => { nextCalled = true }),
				498,
				'Invalid Token',
				'Access Token is expired or deleted by Admin.'
			)

			expect(nextCalled).to.equal(false)
			expect(userOf(ctx)).to.be.undefined
		})

		it('a lost mark fails closed for a stamped session: mark null → 498', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID, stamp: STAMP })
			getStub.resolves(null)

			await expectGraphQLErrorAsync(() => authenticatedResourceHandler()(makeCtx(), async () => undefined), 498, 'Invalid Token')
		})

		it('a legacy session (no stamp field) passes while the mark is absent or a seed, and dies at the first revoke', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID })
			for (const mark of [null, STAMP]) {
				getStub.resolves(mark)
				const ctx = makeCtx()
				await authenticatedResourceHandler()(ctx, async () => undefined)
				expect(userOf(ctx)?.stamp, 'a legacy session gets no stamp invented').to.equal(undefined)
			}

			getStub.resolves(REVOKE_MARK)
			await expectGraphQLErrorAsync(() => authenticatedResourceHandler()(makeCtx(), async () => undefined), 498, 'Invalid Token')
		})

		it('the stale-session 498 is byte-identical to the expired-token 498: no oracle', async () => {
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll')
			hGetAll.resolves({})
			const expired = await expectGraphQLErrorAsync(
				() => authenticatedResourceHandler()(makeCtx(), async () => undefined),
				498,
				'Invalid Token'
			)
			hGetAll.resolves({ id: USER_ID, stamp: STAMP })
			getStub.resolves(REVOKE_MARK)

			const stale = await expectGraphQLErrorAsync(() => authenticatedResourceHandler()(makeCtx(), async () => undefined), 498, 'Invalid Token')

			expect(stale.message).to.equal(expired.message)
			expect(stale.extensions).to.deep.equal(expired.extensions)
		})

		it('reads exactly one mark, of the user in the hash, after the hash: key <REDIS_KEY>stamp:<hex id>', async () => {
			const savedKey = process.env['REDIS_KEY']
			process.env['REDIS_KEY'] = 'chk:'
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID.toUpperCase() })
			try {
				await authenticatedResourceHandler()(makeCtx(), async () => undefined)
			} finally {
				if (savedKey === undefined) delete process.env['REDIS_KEY']
				else process.env['REDIS_KEY'] = savedKey
			}

			expect(getStub.calledOnceWithExactly(`chk:stamp:${USER_ID}`), 'lower-case hex of the parsed id').to.equal(true)
			expect(hGetAll.calledBefore(getStub)).to.equal(true)
		})

		it('no mark is read when the hash is empty (498 or introspection), blocked (403) or has no usable id (498)', async () => {
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll')
			const cases: Array<[Record<string, string>, number]> = [
				[{}, 498],
				[{ id: USER_ID, disabled: 'true' }, 403],
				[{ id: USER_ID, deleted: 'true' }, 403],
				[{ id: 'zzz' }, 498]
			]
			for (const [hash, status] of cases) {
				hGetAll.resolves(hash)
				const err = await expectGraphQLErrorAsync(() => authenticatedResourceHandler()(makeCtx(), async () => undefined), status, status === 403 ? 'Forbidden' : 'Invalid Token')
				expect(err).to.exist
			}

			expect(getStub.called, 'blocked check and id parse come first; an empty hash never costs a GET').to.equal(false)
		})

		it('one handler instance reads the mark on every request: valid, then revoked → 498, then valid again', async () => {
			// prod mount ONE handler for all req. Memo of mark in factory closure (per user, per process) keep revoked session alive → this spec fail on it.
			const hGetAll = sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID, stamp: STAMP })
			const mw = authenticatedResourceHandler()

			getStub.resolves(STAMP)
			const first = makeCtx()
			await mw(first, async () => undefined)
			expect(userOf(first)?.stamp).to.equal(STAMP)

			getStub.resolves(REVOKE_MARK)
			const second = makeCtx()
			let nextCalled = false
			await expectGraphQLErrorAsync(() => mw(second, async () => { nextCalled = true }), 498, 'Invalid Token')
			expect(nextCalled).to.equal(false)
			expect(userOf(second)).to.be.undefined

			getStub.resolves(STAMP)
			const third = makeCtx()
			await mw(third, async () => undefined)
			expect(userOf(third)?.stamp).to.equal(STAMP)

			expect(hGetAll.callCount).to.equal(3)
			expect(getStub.callCount, 'one GET per request, never cached').to.equal(3)
		})

		it('a Redis failure on the mark read rejects: next never called, no user set', async () => {
			sinon.stub(RedisMod.redisClient, 'hGetAll').resolves({ id: USER_ID, stamp: STAMP })
			getStub.rejects(new Error('redis down'))
			const ctx = makeCtx()
			let nextCalled = false

			let caught: unknown
			try {
				await authenticatedResourceHandler()(ctx, async () => { nextCalled = true })
			} catch (e) {
				caught = e
			}

			expect((caught as Error).message).to.equal('redis down')
			expect(nextCalled).to.equal(false)
			expect(userOf(ctx)).to.be.undefined
		})
	})
})
