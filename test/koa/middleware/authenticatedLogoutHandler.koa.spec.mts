import { authenticatedLogoutHandler } from '../../../dist/koa/middleware/authenticatedLogoutHandler/index.mjs'
import { tdwKoaErrorHandler } from '../../../dist/koa/tdwKoaErrorHandler.mjs'
import { expect } from 'chai'
import Keygrip from 'keygrip'
import Koa from 'koa'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import sinon from 'sinon'
import * as RedisMod from '../../../dist/dataSources/Redis.mjs'
import { REDIS_KEY_UNSET_MESSAGE, unsetRedisKey, useRedisKey } from '../../helpers/redisKeyEnv.mjs'
import '../../helpers/refreshCookieEnv.mjs'

// Real Koa app + real error handler + real Keygrip → prove Set-Cookie survive error path.
// Stub only Redis.
const keys = new Keygrip(['k1'])
const TOKEN = 'logout-koa-uuid'
const SIG = keys.sign(`refresh_token=${TOKEN}`)
const VALID_COOKIE = `refresh_token=${TOKEN}; refresh_token.sig=${SIG}`

type TReply = { status: number; setCookie: string[]; text: string }

// App mirror consumer wiring: error handler first, then logout handler, then terminal route.
async function callLogout(headers: Record<string, string>): Promise<TReply> {
	const app = new Koa()
	app.keys = ['k1']
	// silent → ctx.app.emit('error') from error handler not printed
	app.silent = true
	app.use(tdwKoaErrorHandler as never)
	app.use(async (ctx, next) => {
		ctx.state['requestId'] = 'req-koa-1'
		await next()
	})
	app.use(authenticatedLogoutHandler(keys) as never)
	app.use((ctx) => {
		ctx.body = JSON.stringify(ctx.state)
	})
	const server = createServer(app.callback())
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	try {
		const { port } = server.address() as AddressInfo
		const res = await fetch(`http://127.0.0.1:${port}/`, { headers })
		return { status: res.status, setCookie: res.headers.getSetCookie(), text: await res.text() }
	} finally {
		server.closeAllConnections()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	}
}

describe('authenticatedLogoutHandler — on a real Koa app', () => {
	useRedisKey()
	afterEach(() => {
		sinon.restore()
	})

	it('SECURITY: an unset REDIS_KEY answers 500 on the wire, the body names the var only, Redis never read', async () => {
		// Handler error text reach the HTTP client → must not carry any value. Env hold secrets-like vars here to prove it.
		unsetRedisKey()
		const secrets = { REDIS_PASSWORD: 'koa-spec-redis-secret', REDIS_URL: 'redis://koa-spec-user:koa-spec-pw@host:6379' }
		const saved: Record<string, string | undefined> = Object.fromEntries(Object.keys(secrets).map((k) => [k, process.env[k]]))
		Object.assign(process.env, secrets)
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('507f1f77bcf86cd799439011')
		try {
			const reply = await callLogout({ cookie: VALID_COOKIE })
			expect(reply.status).to.equal(500)
			expect(reply.text).to.include(REDIS_KEY_UNSET_MESSAGE.slice(0, 40))
			expect(reply.text).to.not.include('koa-spec')
			expect(hGet.called).to.equal(false)
		} finally {
			for (const [k, value] of Object.entries(saved)) {
				if (value === undefined) delete process.env[k]
				else process.env[k] = value
			}
		}
	})

	it('answers 204 with Set-Cookie expiring refresh_token and its .sig when the session is already gone', async () => {
		// Throw before the logout mutation → only this response can remove the httpOnly cookie.
		// Error handler must keep the header → asserted on the wire, not on a stub.
		sinon.stub(RedisMod.redisClient, 'hGet').resolves(null)
		const reply = await callLogout({ cookie: VALID_COOKIE })
		expect(reply.status).to.equal(204)
		expect(reply.text).to.equal('')
		const refresh = reply.setCookie.find((c) => c.startsWith('refresh_token='))
		const sig = reply.setCookie.find((c) => c.startsWith('refresh_token.sig='))
		expect(refresh, 'refresh_token cleared').to.be.a('string')
		expect(sig, 'refresh_token.sig cleared').to.be.a('string')
		expect(refresh).to.match(/^refresh_token=;/)
		expect(refresh).to.match(/expires=Thu, 01 Jan 1970 00:00:00 GMT/)
		expect(refresh).to.match(/httponly/i)
		expect(sig).to.match(/expires=Thu, 01 Jan 1970 00:00:00 GMT/)
	})

	it('refuses a request with 2 refresh_token cookies: 401 on the wire, Redis never read, no Set-Cookie', async () => {
		// browser holding a planted + a real pair send both → logout refuse (same reader as refresh), user clear cookie client side
		const hGet = sinon.stub(RedisMod.redisClient, 'hGet').resolves('507f1f77bcf86cd799439011')
		const reply = await callLogout({ cookie: `${VALID_COOKIE}; refresh_token=planted` })
		expect(reply.status).to.equal(401)
		expect(hGet.called).to.equal(false)
		expect(reply.setCookie).to.deep.equal([])
	})

	it('keeps upstream ctx.state keys for the downstream route on a cookie-only logout', async () => {
		sinon.stub(RedisMod.redisClient, 'hGet').resolves('507f1f77bcf86cd799439011')
		const reply = await callLogout({ cookie: VALID_COOKIE })
		expect(reply.status).to.equal(200)
		expect(JSON.parse(reply.text)).to.deep.equal({
			requestId: 'req-koa-1',
			user: { refreshToken: `refresh:${TOKEN}` }
		})
		// success path: cookie cleared later by logout mutation, never here
		expect(reply.setCookie).to.deep.equal([])
	})
})
