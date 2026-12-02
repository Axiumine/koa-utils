/**
 * Specs vs a real Redis server. Opt in: `yarn test:redis` (`scripts/redis-server-test.sh`) starts the server with an ACL
 * file and sets `REDIS_TEST_PORT` (+ `REDIS_TEST_HOST`, `REDIS_TEST_PASSWORD`). Var unset → whole file pending, so
 * `yarn test` and `yarn test:coverage` need no Docker. Not in hooks, not in CI.
 *
 * One client per ACL user (the roles of the table in `docs/security.md`, plus users that lack 1 command). The singleton
 * `redisClient` is never connected here: its methods are stubbed to call the client of the current role → code under test runs
 * the real commands as that user. Timeout cases run in a child process: singleton read its env at import.
 * Every case deletes the keys of its prefix first, never `FLUSHALL`.
 *
 * Wall-clock deadlines the cases depend on (each assertion names its own in the message, prefix `wall clock:`):
 * - child env `REDIS_CONNECT_TIMEOUT` 400 ms → connect cases end in 380 to 2500 ms.
 * - child env `REDIS_COMMAND_TIMEOUT` 300 ms → queued plain command and chain end in 280 to 2000 ms; offline-queue-off plain
 *   command fails in under 250 ms.
 * - server `CLIENT PAUSE` 2000 ms → written plain command answers in 1500 to 6000 ms; chain cut in 280 to 1500 ms.
 * - TTL asserts allow 10 s between the write and the `TTL` read.
 * - child polls wait at most 2000 ms (socket down), 5000 ms (reconnect), 3000 ms (queued chain runs); child killed after 25 s,
 *   cases get 40 s from mocha. A very slow host can push a measured time past its bound: red with a `wall clock:` message →
 *   read the number and the load of the host before suspecting the code.
 */
import '../helpers/refreshCookieEnv.mjs'
import { authenticatedAuthorizationHandler } from '../../dist/koa/middleware/authenticatedAuthorizationHandler/index.mjs'
import { authenticatedLogoutHandler } from '../../dist/koa/middleware/authenticatedLogoutHandler/index.mjs'
import { authenticatedResourceHandler } from '../../dist/koa/middleware/authenticatedResourceHandler/index.mjs'
import { redisClient } from '../../dist/dataSources/Redis.mjs'
import { logout } from '../../dist/graphQL/schema/mutations/logout.mjs'
import { refresh } from '../../dist/graphQL/schema/mutations/refresh.mjs'
import { ensureUserStamp } from '../../dist/lib/Redis/ensureUserStamp.mjs'
import { revokeUserSessions } from '../../dist/lib/Redis/revokeUserSessions.mjs'
import { REFRESH_TOKEN_EXPIRY } from '../../dist/lib/tokens.mjs'
import { deleteRefreshSession } from '../../dist/private/graphQL/schema/mutations/deleteRefreshSession.mjs'
import { ensureLoginStamp } from '../../dist/private/graphQL/schema/mutations/ensureLoginStamp.mjs'
import { issueLoginSession } from '../../dist/private/graphQL/schema/mutations/issueLoginSession.mjs'
import { setRedisLoginSession } from '../../dist/private/graphQL/schema/mutations/setRedisLoginSession.mjs'
import { storeRedisSessionKey } from '../../dist/private/graphQL/schema/mutations/storeRedisSessionKey.mjs'
import { STAMP_TTL_SECONDS, userStampKey } from '../../dist/private/lib/access/sessionStamp.mjs'
import type { IContextAuthenticatedResource } from '@context/IContextAuthenticatedResource.mjs'
import type { IContextLogout } from '@context/IContextLogout.mjs'
import type { IContextRefresh } from '@context/IContextRefresh.mjs'
import type { IContextLogin } from '@context/IContextLogin.mjs'
import { expect } from 'chai'
import Keygrip from 'keygrip'
import { Types } from 'mongoose'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { createClient } from 'redis'
import sinon from 'sinon'

import { expectGraphQLErrorAsync } from '../helpers/assertGraphQLError.mjs'
import { startCookieApp } from '../helpers/refreshCookieApp.mjs'
import { useRedisKey } from '../helpers/redisKeyEnv.mjs'

const PORT = process.env['REDIS_TEST_PORT']
const HOST = process.env['REDIS_TEST_HOST'] ?? '127.0.0.1'
const PASSWORD = process.env['REDIS_TEST_PASSWORD'] ?? ''
// same prefix as the key patterns of the ACL file in the script
const PREFIX = 'redistest:'

// last 5 = users that lack 1 command. nomulti/noexec = login row minus 1 (no HGET either). nohget = logout row minus HGET.
// logoutnomulti/logoutnoexec = logout row minus MULTI / EXEC → guard passes, HGET + DEL allowed → show which DEL ended the session
const ROLES = [
	'admin',
	'res',
	'login',
	'refresh',
	'logout',
	'revoker',
	'nomulti',
	'noexec',
	'nohget',
	'logoutnomulti',
	'logoutnoexec'
] as const
type TRole = (typeof ROLES)[number]
// client as createClient answers for a plain url: RESP 3, no modules (a bare `ReturnType<typeof createClient>` is the wider generic type)
const connectTo = (url: string) => createClient({ url })
type TClient = ReturnType<typeof connectTo>
// commands the code under test sends through the singleton
const ROUTED = ['multi', 'del', 'hGetAll', 'hGet', 'get', 'setEx'] as const

const SEED = /^s[0-9a-f]{32}$/
const REVOKE_MARK = /^r[0-9a-f]{32}$/
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// deliberate: roles filled in `before`, cast only gives the empty record its type
const clients = {} as Record<TRole, TClient>
const clientErrors: unknown[] = []
// role the singleton calls go to; every case starts as admin
let role: TRole = 'admin'

const keys = new Keygrip(['redistest-keygrip'])
const next = async () => undefined

const hexOf = (userId: Types.ObjectId) => userId.toHexString()
const accessKey = (token: string) => `${PREFIX}access:${token}`
const refreshKey = (token: string) => `${PREFIX}refresh:${token}`

async function cleanKeys() {
	const stale = await clients.admin.keys(`${PREFIX}*`)
	if (stale.length > 0) await clients.admin.del(stale)
}

function routeSingleton() {
	// deliberate: singleton typed per command, loop over names needs a loose view of it
	const target = redisClient as unknown as Record<string, unknown>
	for (const name of ROUTED) {
		const call = (...args: unknown[]) => {
			const client = clients[role]
			return Reflect.apply((client as unknown as Record<string, (...a: unknown[]) => unknown>)[name] as never, client, args)
		}
		sinon.stub(target, name).callsFake(call as never)
	}
}

// deliberate: partial fakes stand in for the Koa ctx, only the fields guards and resolvers read
function loginCtx() {
	return { cookies: { set: sinon.stub() }, request: { header: {} } } as unknown as IContextLogin & { cookies: { set: sinon.SinonStub } }
}

function refreshCtx(refreshToken: string) {
	const header = { cookie: `refresh_token=${refreshToken}; refresh_token.sig=${keys.sign(`refresh_token=${refreshToken}`)}` }
	return { request: { header }, state: {}, cookies: { set: sinon.stub() } } as unknown as IContextRefresh & {
		cookies: { set: sinon.SinonStub }
	}
}

function logoutCtx(refreshToken: string, accessToken?: string) {
	const cookie = `refresh_token=${refreshToken}; refresh_token.sig=${keys.sign(`refresh_token=${refreshToken}`)}`
	const header = accessToken === undefined ? { cookie } : { cookie, authorization: `Bearer access:${accessToken}` }
	return { request: { header }, state: {}, cookies: { set: sinon.stub() } } as unknown as IContextLogout & {
		cookies: { set: sinon.SinonStub }
	}
}

function resourceCtx(accessToken: string) {
	const header = { authorization: `Bearer access:${accessToken}` }
	return { request: { header }, state: {} } as unknown as IContextAuthenticatedResource
}

// the Redis half of a login, as the 3 login mutations run it: mark inside the transaction, session after the commit
async function login(userId: Types.ObjectId) {
	role = 'login'
	const stamp = await ensureLoginStamp(userId)
	const ctx = loginCtx()
	const accessToken = await issueLoginSession(ctx, userId, stamp)
	const refreshToken = String(ctx.cookies.set.firstCall.args[1])
	return { stamp, accessToken, refreshToken, ctx }
}

async function passResourceGuard(accessToken: string) {
	role = 'res'
	const ctx = resourceCtx(accessToken)
	await authenticatedResourceHandler()(ctx, next)
	return ctx
}

async function passRefreshGuard(refreshToken: string) {
	role = 'refresh'
	const ctx = refreshCtx(refreshToken)
	await authenticatedAuthorizationHandler(keys)(ctx, next)
	return ctx
}

async function rejectionOf(work: Promise<unknown>): Promise<Error> {
	try {
		await work
	} catch (e) {
		return e as Error
	}
	return expect.fail('expected a rejection')
}

async function expectTtl(key: string, max: number, min = max - 10) {
	expect(await clients.admin.ttl(key), `wall clock: TTL of ${key}, at most 10 s since it was written`).to.be.within(min, max)
}

// ---------------------------------------------------------------------------
// child process, for the timeouts: the singleton reads its env when its module loads

const CHILD_SCRIPT = String.raw`
import net from 'node:net'
import { createClient } from 'redis'

const { CHILD_SCENARIO, CHILD_DIST, CHILD_REAL_PORT, CHILD_ADMIN_URL } = process.env
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, ms) => {
	for (let waited = 0; waited < ms; waited += 50) {
		if (await check()) return true
		await sleep(50)
	}
	return false
}
const timed = async (work) => {
	const start = Date.now()
	try {
		return { ok: true, value: await work(), ms: Date.now() - start }
	} catch (e) {
		return { ok: false, ms: Date.now() - start, error: { name: e?.constructor?.name, message: e?.message, shutdown: e?.shutdown } }
	}
}
const listen = (server, port) => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
const load = async (url) => {
	process.env.REDIS_URL = url
	const { RedisConnect, redisClient } = await import(CHILD_DIST + '/dataSources/Redis.mjs')
	const { storeRedisSessionKey } = await import(CHILD_DIST + '/private/graphQL/schema/mutations/storeRedisSessionKey.mjs')
	return { RedisConnect, redisClient, storeRedisSessionKey }
}
const adminClient = async () => {
	const admin = createClient({ url: CHILD_ADMIN_URL })
	admin.on('error', () => {})
	await admin.connect()
	return admin
}
const connectOutcome = async (url) => {
	const { RedisConnect, redisClient } = await load(url)
	const outcome = await timed(() => RedisConnect())
	return { outcome, isOpen: redisClient.isOpen }
}

const scenarios = {
	async connectSilent() {
		const silent = net.createServer((socket) => socket.on('error', () => {}))
		await listen(silent, 0)
		const result = await connectOutcome('redis://127.0.0.1:' + silent.address().port)
		silent.close()
		return result
	},
	async connectWrongPassword() {
		return connectOutcome('redis://admin:wrong@127.0.0.1:' + CHILD_REAL_PORT)
	},
	// real server behind a relay the case can cut and restore: the socket is down, so commands wait in the client queue
	async beforeWrite() {
		const sockets = new Set()
		const relay = () =>
			net.createServer((down) => {
				const up = net.connect(Number(CHILD_REAL_PORT), '127.0.0.1')
				const end = () => {
					down.destroy()
					up.destroy()
				}
				sockets.add(down).add(up)
				down.on('error', end).on('close', end)
				up.on('error', end).on('close', end)
				down.pipe(up)
				up.pipe(down)
			})
		let server = relay()
		await listen(server, 0)
		const relayPort = server.address().port
		const url = new URL(CHILD_ADMIN_URL)
		url.port = String(relayPort)
		const { RedisConnect, redisClient, storeRedisSessionKey } = await load(url.href)
		const admin = await adminClient()
		await RedisConnect()
		server.close()
		for (const socket of sockets) socket.destroy()
		const down = await until(() => !redisClient.isReady, 2000)
		const key = 'redistest:access:cut'
		const [plain, chain] = await Promise.all([
			timed(() => redisClient.get('redistest:stamp:cut')),
			timed(() => storeRedisSessionKey(key, { id: 'a' }, 60))
		])
		server = relay()
		await listen(server, relayPort)
		const reconnected = await until(() => redisClient.isReady, 5000)
		const afterRestore = await timed(() => redisClient.get('redistest:stamp:cut'))
		const chainRanLater = await until(async () => (await admin.exists(key)) === 1, 3000)
		admin.destroy()
		redisClient.destroy()
		server.close()
		for (const socket of sockets) socket.destroy()
		return { down, plain, chain, reconnected, afterRestore, chainRanLater }
	},
	// real server that takes the commands and answers none for a while: they are written, so the client timer is gone
	async afterWrite() {
		const { RedisConnect, redisClient, storeRedisSessionKey } = await load(CHILD_ADMIN_URL)
		const admin = await adminClient()
		await RedisConnect()
		const pauseMs = 2000
		await admin.sendCommand(['CLIENT', 'PAUSE', String(pauseMs), 'ALL'])
		const key = 'redistest:access:paused'
		const [plain, chain] = await Promise.all([
			timed(() => redisClient.get('redistest:stamp:paused')),
			timed(() => storeRedisSessionKey(key, { id: 'a' }, 60))
		])
		const written = await admin.hGetAll(key)
		admin.destroy()
		redisClient.destroy()
		return { pauseMs, plain, chain, written }
	}
}

console.log('RESULT ' + JSON.stringify(await scenarios[CHILD_SCENARIO]()))
`

interface IOutcome {
	ok: boolean
	ms: number
	value?: unknown
	error?: { name?: string; message?: string; shutdown?: boolean }
}

function runChild(scenario: string, env: Record<string, string>): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, ['--input-type=module', '--eval', CHILD_SCRIPT], {
			cwd: process.cwd(),
			env: {
				...process.env,
				REDIS_KEY: PREFIX,
				REDIS_COMMAND_TIMEOUT: '300',
				REDIS_CONNECT_TIMEOUT: '400',
				...env,
				CHILD_SCENARIO: scenario,
				CHILD_DIST: pathToFileURL(`${process.cwd()}/dist`).href,
				CHILD_REAL_PORT: String(PORT),
				CHILD_ADMIN_URL: `redis://admin:${PASSWORD}@${HOST}:${PORT}`
			},
			stdio: ['ignore', 'pipe', 'pipe']
		})
		let out = ''
		let err = ''
		// a child that never ends = a handle left open or a wait without bound: the case fails, not the run
		const killer = setTimeout(() => child.kill('SIGKILL'), 25_000)
		child.stdout.on('data', (chunk) => (out += String(chunk)))
		child.stderr.on('data', (chunk) => (err += String(chunk)))
		child.on('close', (code) => {
			clearTimeout(killer)
			const line = out.split('\n').find((l) => l.startsWith('RESULT '))
			if (code === 0 && line !== undefined) resolve(JSON.parse(line.slice('RESULT '.length)) as Record<string, unknown>)
			else reject(new Error(`child ${scenario} ended with ${code}: ${err}${out}`))
		})
	})
}

// ---------------------------------------------------------------------------

describe('redis real server', function () {
	useRedisKey(PREFIX)

	before(async function () {
		if (PORT === undefined) {
			this.skip()
		}
		for (const name of ROLES) {
			const client = connectTo(`redis://${name}:${PASSWORD}@${HOST}:${PORT}`)
			client.on('error', (e) => clientErrors.push(e))
			await client.connect()
			clients[name] = client
		}
	})

	after(async () => {
		for (const name of ROLES) {
			await (name in clients ? clients[name].close() : undefined)
		}
	})

	beforeEach(async () => {
		role = 'admin'
		routeSingleton()
		await cleanKeys()
	})

	afterEach(() => {
		sinon.restore()
	})

	it('every role of the docs table connects with its own commands only: the handshake needs no +hello and no +client', async () => {
		// connect() resolved for 11 users in `before`; ACL WHOAMI is outside every role but admin → refused = ACL in force
		expect(clientErrors).to.deep.equal([])
		expect(await clients.admin.sendCommand(['ACL', 'WHOAMI'])).to.equal('admin')
		for (const name of ROLES.filter((n) => n !== 'admin')) {
			const error = await rejectionOf(clients[name].sendCommand(['ACL', 'WHOAMI']))
			expect(error.message, name).to.match(/^NOPERM .*'acl\|whoami' command$/)
		}
	})

	describe('the session, as the role of each call', () => {
		it('a login writes the user mark, the access hash and the refresh hash, each with its TTL', async () => {
			const userId = new Types.ObjectId()

			const { stamp, accessToken, refreshToken, ctx } = await login(userId)

			expect(stamp).to.match(SEED)
			expect(await clients.admin.get(userStampKey(userId))).to.equal(stamp)
			expect(await clients.admin.hGetAll(accessKey(accessToken))).to.deep.equal({ id: hexOf(userId), stamp })
			expect(await clients.admin.hGetAll(refreshKey(refreshToken))).to.deep.equal({ id: hexOf(userId), access: accessToken, stamp })
			expect(await clients.admin.type(accessKey(accessToken))).to.equal('hash')
			// access life = 1800 to 5459 s (accessTokenExpiry), max 5459 not 5400: 5400 failed ~1.6% of runs
			await expectTtl(accessKey(accessToken), 5459, 1790)
			await expectTtl(refreshKey(refreshToken), REFRESH_TOKEN_EXPIRY)
			await expectTtl(userStampKey(userId), STAMP_TTL_SECONDS)
			expect(ctx.cookies.set.calledOnce).to.equal(true)
			expect(ctx.cookies.set.firstCall.args[0]).to.equal('refresh_token')
		})

		it('the resource guard lets the new access token through as the role "res" and puts the user in ctx.state', async () => {
			const userId = new Types.ObjectId()
			const { stamp, accessToken } = await login(userId)

			const ctx = await passResourceGuard(accessToken)

			expect(ctx.state.user.id).to.be.instanceOf(Types.ObjectId)
			expect(ctx.state.user.id.equals(userId)).to.equal(true)
			expect(ctx.state.user).to.have.property('stamp', stamp)
		})

		it('refresh rotates: new hashes with string values, old refresh hash gone, stamp inherited, ctx.state.user untouched', async () => {
			const userId = new Types.ObjectId()
			const { stamp, accessToken, refreshToken } = await login(userId)
			const ctx = await passRefreshGuard(refreshToken)
			const stateBefore = { ...ctx.state.user }

			const result = await refresh.resolve(null, {}, ctx)

			expect(result.status).to.equal(true)
			expect(result.accessToken).to.match(UUID_V4).and.not.equal(accessToken)
			const newRefresh = String(ctx.cookies.set.firstCall.args[1])
			expect(ctx.cookies.set.calledOnce).to.equal(true)
			expect(newRefresh).to.match(UUID_V4).and.not.equal(refreshToken)
			expect(await clients.admin.exists(refreshKey(refreshToken))).to.equal(0)
			expect(await clients.admin.hGetAll(accessKey(result.accessToken))).to.deep.equal({ id: hexOf(userId), stamp })
			expect(await clients.admin.hGetAll(refreshKey(newRefresh))).to.deep.equal({
				id: hexOf(userId),
				access: result.accessToken,
				stamp
			})
			await expectTtl(refreshKey(newRefresh), REFRESH_TOKEN_EXPIRY)
			expect(ctx.state.user).to.deep.equal(stateBefore)
			// by design, see L26 of docs/security.md: the access token of before the refresh lives on until its own TTL
			expect(await clients.admin.exists(accessKey(accessToken))).to.equal(1)
		})

		it('single use: of two concurrent refresh calls with one token, exactly one wins, in each of 10 rounds', async () => {
			const userId = new Types.ObjectId()
			for (let round = 0; round < 10; round++) {
				await cleanKeys()
				const { refreshToken } = await login(userId)
				// both guards read the old hash before either call deletes it: the case the single use exists for
				const [one, two] = await Promise.all([passRefreshGuard(refreshToken), passRefreshGuard(refreshToken)])
				role = 'refresh'

				const outcomes = await Promise.allSettled([refresh.resolve(null, {}, one), refresh.resolve(null, {}, two)])

				const lost = outcomes.find((o): o is PromiseRejectedResult => o.status === 'rejected')
				expect(outcomes.filter((o) => o.status === 'fulfilled'), `round ${round}: winners`).to.have.length(1)
				await expectGraphQLErrorAsync(() => Promise.reject(lost?.reason), 498, 'Invalid Token', 'Refresh Token is expired or deleted by Admin.')
				const winner = outcomes[0]?.status === 'fulfilled' ? one : two
				const loser = winner === one ? two : one
				expect(winner.cookies.set.calledOnce, `round ${round}: winner cookie`).to.equal(true)
				expect(loser.cookies.set.called, `round ${round}: loser cookie`).to.equal(false)
				// old refresh hash gone, the loser's 2 new hashes deleted: left = the winner's refresh hash, the login's and the winner's access hash
				expect(await clients.admin.keys(`${PREFIX}refresh:*`), `round ${round}`).to.deep.equal([refreshKey(String(winner.cookies.set.firstCall.args[1]))])
				expect(await clients.admin.keys(`${PREFIX}access:*`), `round ${round}`).to.have.length(2)
			}
		})

		it('a revoke ends the access token: the resource guard answers 498, a login after it works under the revoke mark', async () => {
			const userId = new Types.ObjectId()
			const { accessToken } = await login(userId)
			await passResourceGuard(accessToken)

			role = 'revoker'
			await revokeUserSessions(userId)

			expect(await clients.admin.get(userStampKey(userId))).to.match(REVOKE_MARK)
			await expectTtl(userStampKey(userId), STAMP_TTL_SECONDS)
			await expectGraphQLErrorAsync(() => passResourceGuard(accessToken), 498, 'Invalid Token', 'Access Token is expired or deleted by Admin.')
			const again = await login(userId)
			expect(again.stamp).to.match(REVOKE_MARK)
			await passResourceGuard(again.accessToken)
		})

		it('a revoke ends the refresh token: the refresh guard answers 498 and nothing is rotated', async () => {
			const userId = new Types.ObjectId()
			const { refreshToken } = await login(userId)
			await passRefreshGuard(refreshToken)

			role = 'revoker'
			await revokeUserSessions(userId)

			await expectGraphQLErrorAsync(() => passRefreshGuard(refreshToken), 498, 'Invalid Token', 'Refresh Token is expired or deleted by Admin.')
			expect(await clients.admin.keys(`${PREFIX}refresh:*`)).to.deep.equal([refreshKey(refreshToken)])
		})

		it('logout as the role "logout" deletes the refresh hash and the access hash it names, in one MULTI', async () => {
			const userId = new Types.ObjectId()
			const { accessToken, refreshToken } = await login(userId)
			role = 'logout'
			const ctx = logoutCtx(refreshToken)
			await authenticatedLogoutHandler(keys)(ctx, next)

			const result = await logout.resolve(null, {}, ctx)

			expect(result).to.equal(true)
			expect(await clients.admin.exists([refreshKey(refreshToken), accessKey(accessToken)])).to.equal(0)
		})

		it('logout ends the access token sent with the call and the one paired with the refresh hash, not the one of another session', async () => {
			const userId = new Types.ObjectId()
			const first = await login(userId)
			const second = await login(userId)
			role = 'logout'
			const ctx = logoutCtx(first.refreshToken, second.accessToken)
			await authenticatedLogoutHandler(keys)(ctx, next)

			await logout.resolve(null, {}, ctx)

			expect(ctx.state.user.accessToken).to.equal(`access:${second.accessToken}`)
			expect(await clients.admin.exists(refreshKey(first.refreshToken))).to.equal(0)
			expect(await clients.admin.exists(accessKey(first.accessToken))).to.equal(0)
			expect(await clients.admin.exists(accessKey(second.accessToken))).to.equal(0)
			expect(await clients.admin.exists(refreshKey(second.refreshToken))).to.equal(1)
		})

		it('the logout guard ignores an access token whose hash does not exist: ctx.state.user keeps the refresh token only', async () => {
			const { refreshToken } = await login(new Types.ObjectId())
			role = 'logout'
			const ctx = logoutCtx(refreshToken, randomUUID())

			await authenticatedLogoutHandler(keys)(ctx, next)

			expect(ctx.state.user).to.deep.equal({ refreshToken: `refresh:${refreshToken}` })
		})
	})

	describe('a user that lacks one command', () => {
		const tokens = () => ({
			accessToken: randomUUID(),
			accTokenExp: 3600,
			refreshToken: randomUUID(),
			stamp: `s${'ab12'.repeat(8)}`
		})

		it('without MULTI the session write rejects with NOPERM, and the HSET and EXPIRE of the chain still run on their own', async () => {
			role = 'nomulti'
			const key = accessKey(randomUUID())

			const error = await rejectionOf(storeRedisSessionKey(key, { id: 'a' }, 120))

			expect(error.message).to.match(/^NOPERM .*'multi' command$/)
			// the refused MULTI does not stop the commands behind it: they run un-queued, so a half-written hash exists
			expect(await clients.admin.hGetAll(key)).to.deep.equal({ id: 'a' })
			await expectTtl(key, 120)
		})

		it('without MULTI the login answers the documented 500, deletes what it half wrote, and the connection still works', async () => {
			role = 'nomulti'
			const session = tokens()

			await expectGraphQLErrorAsync(
				() => setRedisLoginSession(new Types.ObjectId(), session),
				500,
				'Internal Server Error',
				'Error reported to Dev Team.'
			)

			expect(await clients.admin.keys(`${PREFIX}*`)).to.deep.equal([])
			await clients.admin.set(`${PREFIX}stamp:probe`, 'value')
			// not 'QUEUED': the connection is not left inside a MULTI
			expect(await clients.nomulti.get(`${PREFIX}stamp:probe`)).to.equal('value')
		})

		it('without MULTI the whole login path answers 500 through the real Koa error handler, then works again as a role with MULTI', async () => {
			const app = await startCookieApp()
			try {
				role = 'nomulti'
				const refused = await app.call('/login')
				role = 'login'
				const accepted = await app.call('/login')

				expect(refused.status).to.equal(500)
				expect(refused.setCookie).to.deep.equal([])
				expect(accepted.status).to.equal(200)
				expect(accepted.setCookie.some((c) => c.startsWith('refresh_token='))).to.equal(true)
			} finally {
				await app.close()
			}
		})

		it('without MULTI the refresh answers 500 and deletes the hashes it half wrote; the old refresh hash is untouched', async () => {
			const userId = new Types.ObjectId()
			const { refreshToken } = await login(userId)
			const ctx = await passRefreshGuard(refreshToken)
			role = 'nomulti'

			await expectGraphQLErrorAsync(() => refresh.resolve(null, {}, ctx), 500, 'Internal Server Error', 'Error reported to Dev Team.')

			expect(await clients.admin.keys(`${PREFIX}refresh:*`)).to.deep.equal([refreshKey(refreshToken)])
			expect(await clients.admin.keys(`${PREFIX}access:*`)).to.have.length(1)
			expect(ctx.cookies.set.called).to.equal(false)
		})

		it('without MULTI the mark ensure rejects, and its SETNX and EXPIRE still run un-queued: a seed mark is left', async () => {
			role = 'nomulti'
			const userId = new Types.ObjectId()

			const error = await rejectionOf(ensureUserStamp(userId))

			expect(error.message).to.match(/^NOPERM .*'multi' command$/)
			expect(await clients.admin.get(userStampKey(userId))).to.match(SEED)
			await expectTtl(userStampKey(userId), STAMP_TTL_SECONDS)
		})

		it('without EXEC the chain rejects with EXECABORT, writes nothing, and the connection is not left inside a MULTI', async () => {
			role = 'noexec'
			const key = accessKey(randomUUID())
			await clients.admin.set(`${PREFIX}stamp:probe`, 'value')

			const error = await rejectionOf(storeRedisSessionKey(key, { id: 'a' }, 120))

			expect(error.message).to.equal("EXECABORT Transaction discarded because of: NOPERM User noexec has no permissions to run the 'exec' command")
			expect(await clients.admin.exists(key)).to.equal(0)
			// a connection left in MULTI would answer 'QUEUED'
			expect(await clients.noexec.get(`${PREFIX}stamp:probe`)).to.equal('value')
			await expectGraphQLErrorAsync(
				() => setRedisLoginSession(new Types.ObjectId(), tokens()),
				500,
				'Internal Server Error',
				'Error reported to Dev Team.'
			)
			expect(await clients.noexec.get(`${PREFIX}stamp:probe`)).to.equal('value')
		})

		it('without EXEC the mark ensure rejects with EXECABORT and no seed is written', async () => {
			role = 'noexec'
			const userId = new Types.ObjectId()

			const error = await rejectionOf(ensureUserStamp(userId))

			expect(error.message).to.match(/^EXECABORT .*'exec' command$/)
			expect(await clients.admin.exists(userStampKey(userId))).to.equal(0)
		})

		it('without HGET the paired-access chain is refused whole and nothing is deleted by it', async () => {
			const key = refreshKey(randomUUID())
			await clients.admin.hSet(key, { id: 'a', access: 'b' })

			const error = await rejectionOf(clients.nohget.multi().hGet(key, 'access').del(key).exec())

			expect(error.message).to.match(/^NOPERM .*'hget' command$/)
			expect(await clients.admin.hGetAll(key)).to.deep.equal({ id: 'a', access: 'b' })
		})

		// logout row minus MULTI or EXEC: guard passes (HGET allowed). Singleton `del` = the fallback DEL only: the DEL of the
		// chain goes through the multi() builder, and no access token is sent with the call
		it('without MULTI logout ends the refresh session with the un-queued DEL of the chain: the fallback DEL answers 0', async () => {
			const { accessToken, refreshToken } = await login(new Types.ObjectId())
			role = 'logoutnomulti'
			const ctx = logoutCtx(refreshToken)
			await authenticatedLogoutHandler(keys)(ctx, next)
			const del = redisClient.del as unknown as sinon.SinonStub
			del.resetHistory()

			expect(await logout.resolve(null, {}, ctx)).to.equal(true)

			expect(await clients.admin.exists(refreshKey(refreshToken))).to.equal(0)
			expect(del.callCount).to.equal(1)
			expect(await del.firstCall.returnValue, 'the key was already gone: the chain DEL ran un-queued').to.equal(0)
			// the reply of the un-queued HGET is lost with the rejected exec → access token paired with the session stays
			expect(await clients.admin.exists(accessKey(accessToken))).to.equal(1)
		})

		it('without EXEC the chain deletes nothing and the fallback DEL ends the refresh session: it answers 1', async () => {
			const { accessToken, refreshToken } = await login(new Types.ObjectId())
			role = 'logoutnoexec'
			const ctx = logoutCtx(refreshToken)
			await authenticatedLogoutHandler(keys)(ctx, next)
			const del = redisClient.del as unknown as sinon.SinonStub
			del.resetHistory()

			expect(await logout.resolve(null, {}, ctx)).to.equal(true)

			expect(await clients.admin.exists(refreshKey(refreshToken))).to.equal(0)
			expect(del.callCount).to.equal(1)
			expect(await del.firstCall.returnValue, 'the key still existed: the chain was discarded whole').to.equal(1)
			expect(await clients.admin.exists(accessKey(accessToken))).to.equal(1)
		})

		// logout guard runs its own HGET (refresh hash, then the access token sent) → no +hget = refused before logout runs
		it('without HGET the logout guard itself is refused with NOPERM before logout runs, and nothing is deleted', async () => {
			const { accessToken, refreshToken } = await login(new Types.ObjectId())
			role = 'nohget'
			const ctx = logoutCtx(refreshToken)

			const error = await rejectionOf(authenticatedLogoutHandler(keys)(ctx, next))

			expect(error.message).to.match(/^NOPERM .*'hget' command$/)
			expect(ctx.state.user).to.equal(undefined)
			expect(await clients.admin.exists([refreshKey(refreshToken), accessKey(accessToken)])).to.equal(2)
		})

		// the one guard that sets ctx.state.user.refreshToken without HGET: the refresh guard (HGETALL). Its role has no HGET.
		it('without HGET, behind the refresh guard, logout ends the refresh session with the fallback DEL: it answers 1, the access token stays', async () => {
			const { accessToken, refreshToken } = await login(new Types.ObjectId())
			const ctx = await passRefreshGuard(refreshToken)
			const del = redisClient.del as unknown as sinon.SinonStub
			del.resetHistory()

			expect(await logout.resolve(null, {}, ctx as unknown as IContextLogout)).to.equal(true)

			expect(await clients.admin.exists(refreshKey(refreshToken))).to.equal(0)
			expect(del.callCount).to.equal(1)
			expect(await del.firstCall.returnValue, 'the chain was refused whole: nothing of it ran').to.equal(1)
			expect(await clients.admin.exists(accessKey(accessToken))).to.equal(1)
		})
	})

	describe('the replies the code relies on', () => {
		it('hGetAll of a missing key is an empty object; of a hash, strings only; the guards copy it with a spread', async () => {
			const key = accessKey(randomUUID())
			await clients.admin.multi().hSet(key, { id: 'a', stamp: 'b' }).expire(key, 60).exec()
			role = 'res'

			const missing = await redisClient.hGetAll(accessKey(randomUUID()))
			const present = await redisClient.hGetAll(key)

			expect(Object.keys(missing)).to.deep.equal([])
			expect(Object.values(present).every((v) => typeof v === 'string')).to.equal(true)
			expect({ ...present }).to.deep.equal({ id: 'a', stamp: 'b' })
			// node-redis 6.3.1 over RESP3: the map is a plain object with Object.prototype, not a null-prototype one
			expect(Object.getPrototypeOf(present)).to.equal(Object.prototype)
		})

		it('del answers the number 1 for a key that existed and 0 for one that did not: the single use compares with ===', async () => {
			const key = refreshKey(randomUUID())
			await clients.admin.hSet(key, { id: 'a' })
			role = 'refresh'

			expect(await redisClient.del(key)).to.equal(1)
			expect(await redisClient.del(key)).to.equal(0)
		})

		it('get and hGet answer null for a missing key or field, and a string otherwise; setEx answers OK', async () => {
			role = 'logout'
			const key = refreshKey(randomUUID())
			await clients.admin.hSet(key, { id: 'a' })

			expect(await redisClient.hGet(key, 'id')).to.equal('a')
			expect(await redisClient.hGet(key, 'access')).to.equal(null)
			expect(await redisClient.hGet(refreshKey(randomUUID()), 'id')).to.equal(null)
			role = 'res'
			expect(await redisClient.get(`${PREFIX}stamp:${hexOf(new Types.ObjectId())}`)).to.equal(null)
			role = 'revoker'
			expect(await redisClient.setEx(`${PREFIX}stamp:${hexOf(new Types.ObjectId())}`, 60, 'r')).to.equal('OK')
		})

		it('the exec of the session write answers [2, 1] (fields added, expiry set)', async () => {
			const key = accessKey(randomUUID())

			expect(await storeRedisSessionKey(key, { id: 'a', stamp: 'b' }, 60)).to.deep.equal([2, 1])
		})

		it('the exec of the refresh delete answers [paired access token, 1], and [null, 0] for a key that is gone', async () => {
			const key = refreshKey(randomUUID())
			await clients.admin.hSet(key, { id: 'a', access: 'the-access-token' })
			role = 'logout'

			expect(await deleteRefreshSession(key)).to.equal('the-access-token')
			expect(await deleteRefreshSession(key)).to.equal(null)
		})

		it('the exec of the mark ensure answers [SETNX, EXPIRE, mark]: the mark is a string, and the first writer wins', async () => {
			role = 'login'
			const userId = new Types.ObjectId()
			const key = userStampKey(userId)

			const first = await clients.login.multi().setNX(key, 'sfirst').expire(key, 99).get(key).exec()
			const second = await clients.login.multi().setNX(key, 'ssecond').expire(key, 99).get(key).exec()

			expect(first).to.deep.equal([1, 1, 'sfirst'])
			expect(second).to.deep.equal([0, 1, 'sfirst'])
		})

		it('the client talks RESP 3 to the server: HELLO 3 was accepted, CLIENT INFO of the connection says resp=3', async () => {
			expect(String(await clients.admin.sendCommand(['CLIENT', 'INFO']))).to.match(/\bresp=3\b/)
		})

		it('ensureUserStamp over the RESP 3 connection answers one seed, twice the same, and renews the TTL', async () => {
			role = 'login'
			const userId = new Types.ObjectId()

			const first = await ensureUserStamp(userId)
			await clients.admin.expire(userStampKey(userId), 1000)
			const second = await ensureUserStamp(userId)

			expect(first).to.match(SEED)
			expect(second).to.equal(first)
			await expectTtl(userStampKey(userId), STAMP_TTL_SECONDS)
		})

		it('ensureUserStamp leaves a revoke mark in place: the SETNX loses to a mark written by SETEX', async () => {
			const userId = new Types.ObjectId()
			role = 'revoker'
			await revokeUserSessions(userId)
			const revoked = await clients.admin.get(userStampKey(userId))
			role = 'login'

			expect(await ensureUserStamp(userId)).to.equal(revoked)
		})
	})

	describe('every documented role runs its own calls; a command outside its set is refused', () => {
		const id = hexOf(new Types.ObjectId())

		it('res: HGETALL and GET; no DEL', async () => {
			expect(await clients.res.hGetAll(accessKey(randomUUID()))).to.deep.equal({})
			expect(await clients.res.get(`${PREFIX}stamp:${id}`)).to.equal(null)
			expect((await rejectionOf(clients.res.del(accessKey(randomUUID())))).message).to.match(/^NOPERM .*'del' command$/)
		})

		it('login: the mark ensure, the two session writes and the DEL of its cleanup; no HGETALL', async () => {
			const userId = new Types.ObjectId()
			const { accessToken, refreshToken } = await login(userId)

			expect(await clients.login.del([accessKey(accessToken), refreshKey(refreshToken)])).to.equal(2)
			expect((await rejectionOf(clients.login.hGetAll(accessKey(randomUUID())))).message).to.match(/^NOPERM .*'hgetall' command$/)
		})

		it('refresh: the guard (HGETALL and the mark ensure) and the resolver (two writes, DEL)', async () => {
			const userId = new Types.ObjectId()
			const { refreshToken } = await login(userId)
			const ctx = await passRefreshGuard(refreshToken)

			expect((await refresh.resolve(null, {}, ctx)).status).to.equal(true)
		})

		it('logout: HGET, the delete chain and DEL; no HGETALL', async () => {
			const key = refreshKey(randomUUID())
			await clients.admin.hSet(key, { id: 'a', access: 'x' })

			expect(await clients.logout.hGet(key, 'id')).to.equal('a')
			expect(await clients.logout.multi().hGet(key, 'access').del(key).exec()).to.deep.equal(['x', 1])
			expect(await clients.logout.del(key)).to.equal(0)
			expect((await rejectionOf(clients.logout.hGetAll(key))).message).to.match(/^NOPERM .*'hgetall' command$/)
		})

		it('revoker: SETEX on the mark key only; neither another key family nor GET', async () => {
			expect(await clients.revoker.setEx(`${PREFIX}stamp:${id}`, 60, 'rmark')).to.equal('OK')
			expect((await rejectionOf(clients.revoker.setEx(accessKey(randomUUID()), 60, 'x'))).message).to.match(
				/^NOPERM .*(permissions to access a key|'setex' command)/
			)
			expect((await rejectionOf(clients.revoker.get(`${PREFIX}stamp:${id}`))).message).to.match(/^NOPERM .*'get' command$/)
		})
	})

	describe('the timeouts', function () {
		this.timeout(40_000)
		const outcome = (value: unknown) => value as IOutcome

		it('REDIS_CONNECT_TIMEOUT ends RedisConnect against a port that accepts and never answers, with the shutdown object, and the process can exit', async () => {
			const result = await runChild('connectSilent', {})

			const connect = outcome(result['outcome'])
			expect(connect.ok).to.equal(false)
			expect(connect.error).to.deep.equal({ name: 'Object', message: '[Redis] FAIL: Unable to connect to the database', shutdown: true })
			expect(connect.ms, 'wall clock: REDIS_CONNECT_TIMEOUT 400 ms').to.be.within(380, 2500)
			expect(result['isOpen']).to.equal(false)
		})

		it('REDIS_CONNECT_TIMEOUT ends RedisConnect against the real server with a wrong password: node-redis retries, only the timeout ends it', async () => {
			const result = await runChild('connectWrongPassword', {})

			const connect = outcome(result['outcome'])
			expect(connect.ok).to.equal(false)
			expect(connect.error).to.deep.equal({ name: 'Object', message: '[Redis] FAIL: Unable to connect to the database', shutdown: true })
			expect(connect.ms, 'wall clock: REDIS_CONNECT_TIMEOUT 400 ms').to.be.within(380, 2500)
			expect(result['isOpen']).to.equal(false)
		})

		// socket down (relay cut), 300 ms timeout: one child run for the 3 cases of the group
		describe('REDIS_COMMAND_TIMEOUT, command queued while the socket is down', () => {
			let result: Record<string, unknown> = {}

			before(async () => {
				result = await runChild('beforeWrite', {})
			})

			it('ends a plain command that waits in the client queue before the write, at the timeout, with TimeoutError', () => {
				expect(result['down'], 'premise: the socket was down').to.equal(true)
				const plain = outcome(result['plain'])
				expect(plain.ok).to.equal(false)
				expect(plain.error?.name).to.equal('TimeoutError')
				expect(plain.ms, 'wall clock: REDIS_COMMAND_TIMEOUT 300 ms').to.be.within(280, 2000)
			})

			it('ends a multi().exec() chain through withRedisDeadline at the same timeout', () => {
				const chain = outcome(result['chain'])
				expect(chain.ok).to.equal(false)
				expect(chain.error?.message).to.equal('Redis did not answer in 300 ms')
				expect(chain.ms, 'wall clock: REDIS_COMMAND_TIMEOUT 300 ms').to.be.within(280, 2000)
			})

			it('the chain that timed out stays queued and runs when the connection is back, and the client recovers', () => {
				expect(result['reconnected']).to.equal(true)
				expect(outcome(result['afterRestore']).ok).to.equal(true)
				expect(result['chainRanLater']).to.equal(true)
			})
		})

		// same cut relay, offline queue off: plain command fails at once, chain not gated on this client version
		describe('REDIS_OFFLINE_QUEUE=false, socket down', () => {
			let result: Record<string, unknown> = {}

			before(async () => {
				result = await runChild('beforeWrite', { REDIS_OFFLINE_QUEUE: 'false' })
			})

			it('fails a plain command at once with ClientOfflineError instead of waiting for the timeout', () => {
				expect(result['down'], 'premise: the socket was down').to.equal(true)
				const plain = outcome(result['plain'])
				expect(plain.ok).to.equal(false)
				expect(plain.error?.name).to.equal('ClientOfflineError')
				expect(plain.ms, 'wall clock: at once, well under REDIS_COMMAND_TIMEOUT 300 ms').to.be.below(250)
			})

			it('does not gate a multi().exec() chain on @redis/client 6.3.1: it waits, and ends at the next socket error or at the deadline', () => {
				const chain = outcome(result['chain'])
				expect(chain.ok).to.equal(false)
				expect(chain.error?.message).to.match(/^(connect ECONNREFUSED 127\.0\.0\.1:\d+|Redis did not answer in 300 ms)$/)
				expect(chain.ms, 'wall clock: ends by the socket error or REDIS_COMMAND_TIMEOUT 300 ms, with margin').to.be.below(2000)
			})
		})

		// server takes the commands and answers none for 2000 ms (CLIENT PAUSE), 300 ms timeout: one child run for the 2 cases
		describe('REDIS_COMMAND_TIMEOUT, command already written to a server that stops answering', () => {
			let result: Record<string, unknown> = {}

			before(async () => {
				result = await runChild('afterWrite', {})
			})

			it('does not bound a plain command: it waits for the server', () => {
				const plain = outcome(result['plain'])
				expect(plain.ok).to.equal(true)
				expect(plain.value).to.equal(null)
				// timeout 300 ms: the answer came when the 2000 ms pause ended
				expect(plain.ms, 'wall clock: the 2000 ms CLIENT PAUSE, not REDIS_COMMAND_TIMEOUT 300 ms').to.be.within(1500, 6000)
			})

			it('is the deadline of withRedisDeadline for a multi().exec() chain, which still runs on the server', () => {
				const chain = outcome(result['chain'])
				expect(chain.ok).to.equal(false)
				expect(chain.error?.message).to.equal('Redis did not answer in 300 ms')
				expect(chain.ms, 'wall clock: REDIS_COMMAND_TIMEOUT 300 ms, well under the 2000 ms CLIENT PAUSE').to.be.within(280, 1500)
				expect(result['written']).to.deep.equal({ id: 'a' })
			})
		})
	})
})
