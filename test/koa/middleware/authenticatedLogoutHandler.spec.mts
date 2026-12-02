import { authenticatedLogoutHandler } from '../../../dist/koa/middleware/authenticatedLogoutHandler/index.mjs'
import { expect } from 'chai'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Keygrip from 'keygrip'
import sinon from 'sinon'
import * as RedisMod from '../../../dist/dataSources/Redis.mjs'
import { refreshTokenOptions } from '../../../dist/lib/tokenOptions.mjs'

import { expectGraphQLErrorAsync } from '../../helpers/assertGraphQLError.mjs'
import { restoreIntrospectionCode, saveIntrospectionCode } from '../../helpers/introspectionCode.mjs'
import { restoreNodeEnv, saveNodeEnv } from '../../helpers/nodeEnv.mjs'
import { expectRedisKeyUnset, unsetRedisKey, useRedisKey } from '../../helpers/redisKeyEnv.mjs'
import { setRefreshCookieMode } from '../../helpers/refreshCookieEnv.mjs'

// Real Keygrip: verifySignedRefreshToken is a non-stubbable ESM export →
// supply a properly signed cookie, pass it for real.
const keys = new Keygrip(['k1'])
const TOKEN = 'logout-test-uuid'
const SIG = keys.sign(`refresh_token=${TOKEN}`)
const VALID_COOKIE = `refresh_token=${TOKEN}; refresh_token.sig=${SIG}`
const REDIS_REFRESH_KEY = `refresh:${TOKEN}`
const ACCESS_UUID = '11111111-1111-4111-8111-111111111111'

describe('authenticatedLogoutHandler', () => {
	useRedisKey()
	let savedEnv: string | undefined

	beforeEach(() => {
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
		expect(authenticatedLogoutHandler(keys)).to.be.a('function')
	})

	it('throws 412 Precondition Failed when no cookie + no introspection', async () => {
		const mw = authenticatedLogoutHandler(keys)
		const ctx = { request: { header: {} }, state: {} } as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			412,
			'Precondition Failed',
			'No authorization cookie.'
		)
	})

	it('accepts a cookie-only logout: no authorization header, refresh session handled, access token left unset', async () => {
		// Header was mandatory (412) although code comment + docs + CHANGELOG call the access token
		// optional → SPA with expired/lost access token could not log out, cookie never cleared.
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('507f1f77bcf86cd799439011')
		const mw = authenticatedLogoutHandler(keys)
		const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {} } as never
		let nextCalled = false
		await mw(ctx, async () => { nextCalled = true })
		expect(nextCalled).to.equal(true)
		const state = (ctx as never as { state: { user: { refreshToken: string; accessToken?: string } } }).state
		expect(state.user.refreshToken).to.equal(REDIS_REFRESH_KEY)
		expect(state.user.accessToken).to.be.undefined
		// only refresh lookup: no header → access branch skipped
		expect(hGet.callCount).to.equal(1)
	})

	it('still verifies the refresh cookie when authorization is missing', async () => {
		// Missing header must skip the access branch only, never the refresh check.
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const mw = authenticatedLogoutHandler(keys)
		const ctx = { request: { header: { cookie: 'refresh_token=x' } }, state: {} } as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			499,
			'Token Required',
			'Refresh Token Signature Required.'
		)
		expect(hGet.callCount).to.equal(0)
	})

	it('sets introspection=true and calls next when no cookie but introspection code present', async () => {
		const savedCode = saveIntrospectionCode()
		process.env['INTROSPECTION_CODE'] = 'icode'
		try {
			const mw = authenticatedLogoutHandler(keys)
			const ctx = {
				request: { header: { 'x-introspectioncode': 'icode' } },
				state: {}
			} as never
			let nextCalled = false
			await mw(ctx, async () => { nextCalled = true })
			expect(nextCalled).to.equal(true)
		} finally {
			restoreIntrospectionCode(savedCode)
		}
	})

	it('introspection code does not skip the refresh handling when the cookie is present and authorization is missing', async () => {
		// Missing authorization used to set introspection=true → whole logout body skipped, session
		// kept. Now only a missing cookie is tolerated by the code; cookie present → still handled.
		const savedCode = saveIntrospectionCode()
		process.env['INTROSPECTION_CODE'] = 'icode'
		try {
			const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
			const mw = authenticatedLogoutHandler(keys)
			const ctx = {
				request: { header: { cookie: VALID_COOKIE, 'x-introspectioncode': 'icode' } },
				state: {}
			} as never
			await mw(ctx, async () => undefined)
			const state = (ctx as never as { state: { user: { refreshToken: string } } }).state
			expect(state.user.refreshToken).to.equal(REDIS_REFRESH_KEY)
			expect(hGet.callCount).to.equal(1)
		} finally {
			restoreIntrospectionCode(savedCode)
		}
	})

	it('throws 412 under NODE_ENV=production even when the introspection code matches', async () => {
		// Behaviour break shipped in 6.0.0. Secret set, header match it exactly — the missing
		// cookie stop being tolerated purely because the process is not on the bypass allowlist.
		const savedCode = saveIntrospectionCode()
		process.env['NODE_ENV'] = 'production'
		process.env['INTROSPECTION_CODE'] = 'icode'
		try {
			const mw = authenticatedLogoutHandler(keys)
			const ctx = {
				request: { header: { 'x-introspectioncode': 'icode' } },
				state: {}
			} as never
			await expectGraphQLErrorAsync(
				() => mw(ctx, async () => undefined),
				412,
				'Precondition Failed',
				'No authorization cookie.'
			)
		} finally {
			restoreIntrospectionCode(savedCode)
		}
	})

	it('throws 412 for header "undefined" when INTROSPECTION_CODE is unset', async () => {
		// requireIntrospectionOrThrow compared against `${process.env.INTROSPECTION_CODE}`.
		// Unset var → header value 'undefined' became a valid introspection bypass: caller
		// skipped the whole logout body and still got a success response.
		const savedCode = saveIntrospectionCode()
		delete process.env['INTROSPECTION_CODE']
		try {
			const mw = authenticatedLogoutHandler(keys)
			const ctx = {
				request: { header: { 'x-introspectioncode': 'undefined' } },
				state: {}
			} as never
			await expectGraphQLErrorAsync(
				() => mw(ctx, async () => undefined),
				412,
				'Precondition Failed',
				'No authorization cookie.'
			)
		} finally {
			restoreIntrospectionCode(savedCode)
		}
	})

	it('populates ctx.state.user with refresh + access token on full logout', async () => {
		sinon.stub(RedisMod.redisClient, 'hGet')
			.onFirstCall().resolves('507f1f77bcf86cd799439011')  // refresh lookup
			.onSecondCall().resolves('507f1f77bcf86cd799439011') // access lookup
		const mw = authenticatedLogoutHandler(keys)
		const ctx = {
			request: { header: { cookie: VALID_COOKIE, authorization: `Bearer access:${ACCESS_UUID}` } },
			state: {}
		} as never
		let nextCalled = false
		await mw(ctx, async () => { nextCalled = true })
		expect(nextCalled).to.equal(true)
		const state = (ctx as never as { state: { user: { refreshToken: string; accessToken: string } } }).state
		expect(state.user.refreshToken).to.equal(REDIS_REFRESH_KEY)
		expect(state.user.accessToken).to.equal(`access:${ACCESS_UUID}`)
	})

	it('keeps the state keys set by earlier middleware (request id, locale) and adds only user', async () => {
		// ctx.state was replaced wholesale → every key set upstream vanished on logout routes only.
		sinon.stub(RedisMod.redisClient, 'hGet').resolves('507f1f77bcf86cd799439011')
		const mw = authenticatedLogoutHandler(keys)
		const ctx = {
			request: { header: { cookie: VALID_COOKIE, authorization: `Bearer access:${ACCESS_UUID}` } },
			state: { requestId: 'req-42', locale: 'it' }
		} as never
		await mw(ctx, async () => undefined)
		const state = (ctx as never as { state: Record<string, unknown> }).state
		expect(state['requestId']).to.equal('req-42')
		expect(state['locale']).to.equal('it')
		expect(state['user']).to.deep.equal({ refreshToken: REDIS_REFRESH_KEY, accessToken: `access:${ACCESS_UUID}` })
	})

	it('keeps the state keys of earlier middleware on a cookie-only logout as well', async () => {
		sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const mw = authenticatedLogoutHandler(keys)
		const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: { requestId: 'req-43' } } as never
		await mw(ctx, async () => undefined)
		const state = (ctx as never as { state: Record<string, unknown> }).state
		expect(state['requestId']).to.equal('req-43')
		expect(state['user']).to.deep.equal({ refreshToken: REDIS_REFRESH_KEY })
	})

	it('creates ctx.state when a hand-built context has none, as before the A-30 fix', async () => {
		// Handler used to assign ctx.state wholesale → context without state worked. In-place
		// ctx.state.user = … threw TypeError on it. Real Koa ctx always has state; hand-built test ctx may not.
		sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const mw = authenticatedLogoutHandler(keys)
		const ctx = { request: { header: { cookie: VALID_COOKIE } } } as never
		let nextCalled = false
		await mw(ctx, async () => { nextCalled = true })
		expect(nextCalled).to.equal(true)
		const state = (ctx as never as { state: unknown }).state
		expect(state).to.deep.equal({ user: { refreshToken: REDIS_REFRESH_KEY } })
	})

	it('creates ctx.state with the access token as well when none exists', async () => {
		sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const mw = authenticatedLogoutHandler(keys)
		const ctx = {
			request: { header: { cookie: VALID_COOKIE, authorization: `Bearer access:${ACCESS_UUID}` } }
		} as never
		await mw(ctx, async () => undefined)
		const state = (ctx as never as { state: unknown }).state
		expect(state).to.deep.equal({ user: { refreshToken: REDIS_REFRESH_KEY, accessToken: `access:${ACCESS_UUID}` } })
	})

	it('writes into the ctx.state object it was given, never swaps it for a copy', async () => {
		// Earlier middleware may hold the state object → copy would hide user from it.
		sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const mw = authenticatedLogoutHandler(keys)
		const given = { requestId: 'req-44' }
		const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: given } as never
		await mw(ctx, async () => undefined)
		expect((ctx as never as { state: unknown }).state).to.equal(given)
		expect(given).to.have.property('user')
	})

	it('populates refresh token only when access session is expired (null)', async () => {
		sinon.stub(RedisMod.redisClient, 'hGet')
			.onFirstCall().resolves('uid')
			.onSecondCall().resolves(null)
		const mw = authenticatedLogoutHandler(keys)
		const ctx = {
			request: { header: { cookie: VALID_COOKIE, authorization: `Bearer access:${ACCESS_UUID}` } },
			state: {}
		} as never
		await mw(ctx, async () => undefined)
		const state = (ctx as never as { state: { user: { refreshToken: string; accessToken?: string } } }).state
		expect(state.user.refreshToken).to.equal(REDIS_REFRESH_KEY)
		expect(state.user.accessToken).to.be.undefined
	})

	it('ignores an authorization header that is not prefixed "Bearer access:"', async () => {
		// No prefix check → client pick the whole Redis key → read refresh:
		// entries through the access branch.
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const mw = authenticatedLogoutHandler(keys)
		const ctx = {
			request: { header: { cookie: VALID_COOKIE, authorization: `Bearer ${REDIS_REFRESH_KEY}` } },
			state: {}
		} as never
		await mw(ctx, async () => undefined)
		const state = (ctx as never as { state: { user: { refreshToken: string; accessToken?: string } } }).state
		expect(state.user.refreshToken).to.equal(REDIS_REFRESH_KEY)
		expect(state.user.accessToken).to.be.undefined
		// only refresh lookup: malformed token never reach Redis
		expect(hGet.callCount).to.equal(1)
	})

	it('ignores "Bearer refresh:<valid uuid>" — the prefix check, not the uuid check, must reject it', async () => {
		// Test above use TOKEN = 'logout-test-uuid', not a v4 uuid → uuid check reject it
		// with or without the prefix check → it cannot demonstrate what its comment claim.
		// Real refresh tokens ARE v4 uuids (generateRefreshToken) → this shape matter: drop
		// the 'Bearer access:' prefix check → client hand over a refresh: key and read
		// refresh entries through the access branch. Verified to fail if that check dropped.
		const uuidToken = '22222222-2222-4222-8222-222222222222'
		const sig = keys.sign(`refresh_token=${uuidToken}`)
		const cookie = `refresh_token=${uuidToken}; refresh_token.sig=${sig}`
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const mw = authenticatedLogoutHandler(keys)
		const ctx = {
			request: { header: { cookie, authorization: `Bearer refresh:${uuidToken}` } },
			state: {}
		} as never
		await mw(ctx, async () => undefined)
		const state = (ctx as never as { state: { user: { refreshToken: string; accessToken?: string } } }).state
		expect(state.user.refreshToken).to.equal(`refresh:${uuidToken}`)
		expect(state.user.accessToken).to.be.undefined
		// only refresh lookup: refresh-prefixed value never reach the access branch
		expect(hGet.callCount).to.equal(1)
	})

	it('ignores a well-prefixed access token whose suffix is not a v4 uuid', async () => {
		// Prefix alone → rest of the Redis key still client-controlled.
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const mw = authenticatedLogoutHandler(keys)
		const ctx = {
			request: { header: { cookie: VALID_COOKIE, authorization: 'Bearer access:not-a-uuid' } },
			state: {}
		} as never
		await mw(ctx, async () => undefined)
		const state = (ctx as never as { state: { user: { refreshToken: string; accessToken?: string } } }).state
		expect(state.user.refreshToken).to.equal(REDIS_REFRESH_KEY)
		expect(state.user.accessToken).to.be.undefined
		// only refresh lookup: malformed token never reach Redis
		expect(hGet.callCount).to.equal(1)
	})

	it('looks both sessions up under REDIS_KEY + token, reading the "id" field', async () => {
		const savedRedisKey = process.env['REDIS_KEY']
		process.env['REDIS_KEY'] = 'pfx-test:'
		try {
			const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
			const mw = authenticatedLogoutHandler(keys)
			const ctx = {
				request: { header: { cookie: VALID_COOKIE, authorization: `Bearer access:${ACCESS_UUID}` } },
				state: {}
			} as never
			await mw(ctx, async () => undefined)
			expect(hGet.args).to.deep.equal([
				[`pfx-test:${REDIS_REFRESH_KEY}`, 'id'],
				[`pfx-test:access:${ACCESS_UUID}`, 'id']
			])
		} finally {
			if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
			else process.env['REDIS_KEY'] = savedRedisKey
		}
	})

	it('SECURITY: an unset REDIS_KEY throws the plain error that names the var, before any Redis read, next never called', async () => {
		// Koa handler answer err.message to the client → text must name var only. No status → 500.
		unsetRedisKey()
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const ctx = {
			request: { header: { cookie: VALID_COOKIE, authorization: `Bearer access:${ACCESS_UUID}` } },
			state: {}
		} as never
		let nextCalled = false
		let caught: unknown

		try {
			await authenticatedLogoutHandler(keys)(ctx, async () => void (nextCalled = true))
		} catch (e) {
			caught = e
		}

		expectRedisKeyUnset(caught)
		expect(hGet.called).to.equal(false)
		expect(nextCalled).to.equal(false)
	})

	it('an unset REDIS_KEY does not stop the introspection bypass: no key is built there', async () => {
		unsetRedisKey()
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const savedCode = saveIntrospectionCode()
		process.env['INTROSPECTION_CODE'] = 'icode'
		try {
			const ctx = { request: { header: { 'x-introspectioncode': 'icode' } }, state: {} } as never
			let nextCalled = false

			await authenticatedLogoutHandler(keys)(ctx, async () => void (nextCalled = true))

			expect(nextCalled).to.equal(true)
			expect(hGet.called).to.equal(false)
		} finally {
			restoreIntrospectionCode(savedCode)
		}
	})

	it('an empty REDIS_KEY is a real value: both lookups carry no prefix', async () => {
		process.env['REDIS_KEY'] = ''
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const ctx = {
			request: { header: { cookie: VALID_COOKIE, authorization: `Bearer access:${ACCESS_UUID}` } },
			state: {}
		} as never

		await authenticatedLogoutHandler(keys)(ctx, async () => undefined)

		expect(hGet.args).to.deep.equal([
			[REDIS_REFRESH_KEY, 'id'],
			[`access:${ACCESS_UUID}`, 'id']
		])
	})

	it('ignores a different 14-char prefix followed by a valid v4 uuid (startsWith pins the exact prefix)', async () => {
		// "Bearer refrsh:" same length as "Bearer access:" + valid uuid tail → only the startsWith check can reject it.
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const mw = authenticatedLogoutHandler(keys)
		const ctx = {
			request: { header: { cookie: VALID_COOKIE, authorization: `Bearer refrsh:${ACCESS_UUID}` } },
			state: {}
		} as never
		await mw(ctx, async () => undefined)
		const state = (ctx as never as { state: { user: { refreshToken: string; accessToken?: string } } }).state
		expect(state.user.accessToken).to.be.undefined
		expect(hGet.callCount).to.equal(1)
	})

	it('importing the module loads the env file from the working directory (dotenv.config)', async () => {
		const key = 'KOA_UTILS_MUTATION_LOGOUT_DOTENV_PROBE'
		const dir = mkdtempSync(join(tmpdir(), 'koa-utils-logout-dotenv-'))
		const cwd = process.cwd()
		writeFileSync(join(dir, '.env'), `${key}=loaded\n`)
		const modUrl = new URL('../../../dist/koa/middleware/authenticatedLogoutHandler/index.mjs', import.meta.url)
		try {
			process.chdir(dir)
			// fresh module instance → module body (dotenv.config) runs again
			await import(`${modUrl.href}?dotenv-probe=${Date.now()}`)
			expect(process.env[key]).to.equal('loaded')
		} finally {
			process.chdir(cwd)
			delete process.env[key]
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it('throws 204 (AlreadyDone) when refresh token not in Redis', async () => {
		sinon.stub(RedisMod.redisClient, 'hGet').resolves(null)
		const mw = authenticatedLogoutHandler(keys)
		const ctx = {
			request: { header: { cookie: VALID_COOKIE, authorization: `Bearer access:${ACCESS_UUID}` } },
			state: {},
			cookies: { set: sinon.stub() }
		} as never
		await expectGraphQLErrorAsync(
			() => mw(ctx, async () => undefined),
			204,
			''
		)
	})

	it('expires the refresh cookie before throwing 204, so a dead session does not leave a 90-day cookie behind', async () => {
		// httpOnly cookie → JS cannot remove it → only Set-Cookie from this response can. Throw before
		// the logout mutation → cookie stayed in browser, sent on every request after Redis flush.
		sinon.stub(RedisMod.redisClient, 'hGet').resolves(null)
		const set = sinon.stub()
		const mw = authenticatedLogoutHandler(keys)
		const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {}, cookies: { set } } as never
		await expectGraphQLErrorAsync(() => mw(ctx, async () => undefined), 204, '')
		expect(set.callCount).to.equal(1)
		expect(set.firstCall.args).to.deep.equal(['refresh_token', '', refreshTokenOptions])
	})

	it('SECURITY: refuses duplicate refresh cookies with 401 before any Redis read, clears no cookie, sets no user', async () => {
		// same reader as the refresh guard (B-31): planted pair + real pair → neither is trusted, logout refused too
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const set = sinon.stub()
		const mw = authenticatedLogoutHandler(keys)
		const dupToken = `${VALID_COOKIE}; refresh_token=${TOKEN}`
		const dupSig = `${VALID_COOKIE}; refresh_token.sig=${SIG}`
		for (const cookie of [dupToken, dupSig]) {
			const ctx = { request: { header: { cookie, authorization: `Bearer access:${ACCESS_UUID}` } }, state: {}, cookies: { set } } as never
			await expectGraphQLErrorAsync(() => mw(ctx, async () => undefined), 401, 'Unauthorized', 'Duplicate Refresh Cookie')
			expect((ctx as unknown as { state: { user?: unknown } }).state.user).to.equal(undefined)
		}
		expect(hGet.called).to.equal(false)
		expect(set.called).to.equal(false)
	})

	describe('REFRESH_COOKIE_HOST_PREFIX', () => {
		const HOST_TOKEN = 'host-logout-uuid'
		const HOST_COOKIE = `__Host-refresh_token=${HOST_TOKEN}; __Host-refresh_token.sig=${keys.sign(`__Host-refresh_token=${HOST_TOKEN}`)}`
		const sets = (set: sinon.SinonStub) => set.getCalls().map((c) => c.args)

		it('SECURITY: a bad value stops the app when the middleware is created, not at the first logout', () => {
			setRefreshCookieMode('migrat')

			expect(() => authenticatedLogoutHandler(keys)).to.throw(Error, 'REFRESH_COOKIE_HOST_PREFIX')
		})

		it('SECURITY: a bad value set after the middleware was created is an Error at the request, before any Redis read or cookie', async () => {
			const mw = authenticatedLogoutHandler(keys)
			const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves(null)
			const set = sinon.stub()
			setRefreshCookieMode('yes')

			let caught: unknown
			try {
				await mw({ request: { header: { cookie: VALID_COOKIE } }, state: {}, cookies: { set } } as never, async () => undefined)
			} catch (e) {
				caught = e
			}

			expect((caught as Error).message).to.include('REFRESH_COOKIE_HOST_PREFIX')
			expect(hGet.called).to.equal(false)
			expect(set.called).to.equal(false)
		})

		it('204 path in migrate and true: both names expired, __Host- first', async () => {
			for (const value of ['migrate', 'true']) {
				setRefreshCookieMode(value)
				sinon.restore()
				sinon.stub(RedisMod.redisClient, 'hGet').resolves(null)
				const set = sinon.stub()
				const cookie = value === 'true' ? HOST_COOKIE : VALID_COOKIE
				const ctx = { request: { header: { cookie } }, state: {}, cookies: { set } } as never

				await expectGraphQLErrorAsync(() => authenticatedLogoutHandler(keys)(ctx, async () => undefined), 204, '')

				expect(sets(set), value).to.deep.equal([
					['__Host-refresh_token', '', refreshTokenOptions],
					['refresh_token', '', refreshTokenOptions]
				])
			}
		})

		it('204 path in off: the old name only, in 1 call, whatever the request carries', async () => {
			sinon.stub(RedisMod.redisClient, 'hGet').resolves(null)
			const set = sinon.stub()
			const ctx = { request: { header: { cookie: `${VALID_COOKIE}; ${HOST_COOKIE}` } }, state: {}, cookies: { set } } as never

			await expectGraphQLErrorAsync(() => authenticatedLogoutHandler(keys)(ctx, async () => undefined), 204, '')

			expect(sets(set)).to.deep.equal([['refresh_token', '', refreshTokenOptions]])
		})

		it('true: reads the session of the __Host- cookie and leaves the cookie to the logout mutation', async () => {
			setRefreshCookieMode('true')
			const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
			const set = sinon.stub()
			const ctx = { request: { header: { cookie: `${VALID_COOKIE}; ${HOST_COOKIE}` } }, state: {}, cookies: { set } } as never

			await authenticatedLogoutHandler(keys)(ctx, async () => undefined)

			expect(hGet.calledOnceWithExactly(`${process.env['REDIS_KEY']}refresh:${HOST_TOKEN}`, 'id')).to.equal(true)
			expect((ctx as unknown as { state: { user: { refreshToken: string } } }).state.user.refreshToken).to.equal(`refresh:${HOST_TOKEN}`)
			expect(set.called).to.equal(false)
		})

		it('true: the old cookie alone is no session: 499 and no Redis read', async () => {
			setRefreshCookieMode('true')
			const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
			const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {}, cookies: { set: sinon.stub() } } as never

			await expectGraphQLErrorAsync(() => authenticatedLogoutHandler(keys)(ctx, async () => undefined), 499, 'Token Required')
			expect(hGet.called).to.equal(false)
		})
	})

	it('does not touch the cookie on the success path (the logout mutation clears it)', async () => {
		sinon.stub(RedisMod.redisClient, 'hGet').resolves('uid')
		const set = sinon.stub()
		const mw = authenticatedLogoutHandler(keys)
		const ctx = { request: { header: { cookie: VALID_COOKIE } }, state: {}, cookies: { set } } as never
		await mw(ctx, async () => undefined)
		expect(set.callCount).to.equal(0)
	})
})
