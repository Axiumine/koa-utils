/**
 * Walk of the refresh cookie through the modes with a small cookie jar, on a real Koa app (real guards + resolvers, fake Redis).
 * Mode changes between requests as a restart with another env would.
 *
 * Jar kinds (see `test/helpers/cookieJar.mts`): `compliant` = proxy add `Secure` to every `__Host-` header; `dropsHost` = proxy
 * rule drop every `__Host-` cookie; `dropsHostSig` = proxy secure the token but not its `.sig`, so the browser drop the `.sig` only.
 *
 * Claim pinned: in `migrate` no jar ever loses the ability to refresh and to log out, and after a login in the current mode a
 * compliant jar can refresh and log out. States that cannot until a login are pinned too: `true` with only the old pair, off with only
 * a `__Host-` pair. Unit spec prove the headers, NOT the browser: the browser side was not run, the jar is a model.
 */
import { expect } from 'chai'
import sinon from 'sinon'

import { createJar, type ICookieJar, type TJarKind } from '../helpers/cookieJar.mjs'
import { fakeRedisStore, type IFakeRedisStore } from '../helpers/fakeRedisStore.mjs'
import { type ICookieApp, startCookieApp } from '../helpers/refreshCookieApp.mjs'
import { setRefreshCookieMode } from '../helpers/refreshCookieEnv.mjs'

const HOST = '__Host-refresh_token'
const OLD = 'refresh_token'
const KINDS: TJarKind[] = ['compliant', 'dropsHost', 'dropsHostSig']

describe('refresh cookie: walk through the modes with a cookie jar', () => {
	let app: ICookieApp
	let store: IFakeRedisStore
	let savedRedisKey: string | undefined

	before(async () => {
		app = await startCookieApp()
	})

	after(async () => {
		await app.close()
	})

	beforeEach(() => {
		savedRedisKey = process.env['REDIS_KEY']
		process.env['REDIS_KEY'] = 'walk:'
		store = fakeRedisStore()
	})

	afterEach(() => {
		sinon.restore()
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	// one request in `mode`, with the cookies of `jar`; the reply go back into the jar
	async function go(jar: ICookieJar, mode: string | undefined, path: '/login' | '/refresh' | '/logout') {
		setRefreshCookieMode(mode)
		return app.callWith(jar, path)
	}

	// refresh twice (the 2nd one proves the cookie of the 1st reply works), then log out: the jar must end empty
	async function refreshTwiceThenLogout(jar: ICookieJar, mode: string | undefined) {
		expect((await go(jar, mode, '/refresh')).status, 'refresh 1').to.equal(200)
		expect((await go(jar, mode, '/refresh')).status, 'refresh 2').to.equal(200)
		expect((await go(jar, mode, '/logout')).status, 'logout').to.equal(200)
		expect(jar.header(), 'nothing left in the browser').to.equal(undefined)
	}

	// session keys in Redis whose token the browser does not hold any more are dead weight, not a problem: count live refresh hashes
	const refreshHashes = () => [...store.hashes.keys()].filter((key) => key.startsWith('walk:refresh:')).length

	describe('off to migrate: a jar that holds the old cookie only', () => {
		for (const kind of KINDS) {
			describe(`jar ${kind}`, () => {
				let jar: ICookieJar

				beforeEach(async () => {
					jar = createJar(kind)
					expect((await go(jar, undefined, '/login')).status).to.equal(200)
					expect(jar.names(), 'off sets the old pair only').to.deep.equal([OLD, `${OLD}.sig`])
				})

				it('refresh, then refresh again, then logout', async () => {
					await refreshTwiceThenLogout(jar, 'migrate')
					expect(refreshHashes(), 'every session ended').to.equal(0)
				})

				it('logout at once', async () => {
					expect((await go(jar, 'migrate', '/logout')).status).to.equal(200)

					expect(jar.header()).to.equal(undefined)
					expect(refreshHashes()).to.equal(0)
				})

				it('login before any refresh, then refresh twice, then logout', async () => {
					expect((await go(jar, 'migrate', '/login')).status).to.equal(200)

					await refreshTwiceThenLogout(jar, 'migrate')
				})
			})
		}

		it('compliant: the first refresh adds the __Host- pair, the second one shows it and drops the old one', async () => {
			// 1st request carry the old pair only → not proven → both pairs set. 2nd request carry a complete __Host- pair → proven
			const jar = createJar('compliant')
			await go(jar, undefined, '/login')

			await go(jar, 'migrate', '/refresh')
			expect(jar.names()).to.deep.equal([HOST, `${HOST}.sig`, OLD, `${OLD}.sig`].sort())

			await go(jar, 'migrate', '/refresh')
			expect(jar.names()).to.deep.equal([HOST, `${HOST}.sig`])
		})

		it('dropsHost: the user stays on the old cookie, as today, refresh after refresh', async () => {
			const jar = createJar('dropsHost')
			await go(jar, undefined, '/login')

			await go(jar, 'migrate', '/refresh')
			await go(jar, 'migrate', '/refresh')

			expect(jar.names()).to.deep.equal([OLD, `${OLD}.sig`])
		})

		it('dropsHostSig: a half __Host- cookie in the browser does not hide the old pair', async () => {
			const jar = createJar('dropsHostSig')
			await go(jar, undefined, '/login')

			await go(jar, 'migrate', '/refresh')

			expect(jar.names(), 'token kept, signature dropped by the proxy').to.deep.equal([HOST, OLD, `${OLD}.sig`])
			await refreshTwiceThenLogout(jar, 'migrate')
		})
	})

	describe('migrate from the start, every jar', () => {
		for (const kind of KINDS) {
			it(`jar ${kind}: login, refresh twice, logout`, async () => {
				const jar = createJar(kind)

				expect((await go(jar, 'migrate', '/login')).status).to.equal(200)

				await refreshTwiceThenLogout(jar, 'migrate')
				expect(refreshHashes()).to.equal(0)
			})

			it(`jar ${kind}: logout at once after the login`, async () => {
				const jar = createJar(kind)
				await go(jar, 'migrate', '/login')

				expect((await go(jar, 'migrate', '/logout')).status).to.equal(200)

				expect(jar.header()).to.equal(undefined)
			})

			it(`jar ${kind}: a second login on top of the first, then refresh and logout`, async () => {
				const jar = createJar(kind)
				await go(jar, 'migrate', '/login')

				await go(jar, 'migrate', '/login')

				await refreshTwiceThenLogout(jar, 'migrate')
			})
		}
	})

	describe('migrate to true', () => {
		it('compliant, logged in during migrate (both pairs): refresh and logout', async () => {
			const jar = createJar('compliant')
			await go(jar, 'migrate', '/login')

			await refreshTwiceThenLogout(jar, 'true')
		})

		it('compliant, refreshed during migrate (the __Host- pair only): refresh and logout', async () => {
			const jar = createJar('compliant')
			await go(jar, 'migrate', '/login')
			await go(jar, 'migrate', '/refresh')
			expect(jar.names()).to.deep.equal([HOST, `${HOST}.sig`])

			await refreshTwiceThenLogout(jar, 'true')
		})

		it('compliant, never refreshed during migrate (the old pair only): no session until a login', async () => {
			// state that cannot: browser that did not come back during migrate. 499, nothing set, nothing deleted
			const jar = createJar('compliant')
			await go(jar, undefined, '/login')
			const before = jar.header()

			const refresh = await go(jar, 'true', '/refresh')
			const logout = await go(jar, 'true', '/logout')

			expect(refresh.status).to.equal(499)
			expect(logout.status, 'logout cannot either').to.equal(499)
			expect(jar.header(), 'the old cookie stays, ignored').to.equal(before)

			expect((await go(jar, 'true', '/login')).status).to.equal(200)
			await refreshTwiceThenLogout(jar, 'true')
		})

		it('dropsHost: the old cookie is read as no session, and a login in true leaves the browser with no cookie at all', async () => {
			// wrong proxy rule + true → every user logged out at the next refresh, shown as 412 (no Cookie header)
			const jar = createJar('dropsHost')
			await go(jar, 'migrate', '/login')
			expect(jar.names()).to.deep.equal([OLD, `${OLD}.sig`])

			expect((await go(jar, 'true', '/refresh')).status).to.equal(499)

			expect((await go(jar, 'true', '/login')).status).to.equal(200)
			expect(jar.header(), 'old pair expired, __Host- pair dropped').to.equal(undefined)
			expect((await go(jar, 'true', '/refresh')).status).to.equal(412)
		})

		it('dropsHostSig: a login in true leaves a token with no signature, shown as 499', async () => {
			const jar = createJar('dropsHostSig')
			await go(jar, 'true', '/login')
			expect(jar.names()).to.deep.equal([HOST])

			expect((await go(jar, 'true', '/refresh')).status).to.equal(499)
		})
	})

	describe('true back to migrate, and back to off', () => {
		it('true to migrate: the __Host- pair is read, refresh and logout work', async () => {
			const jar = createJar('compliant')
			await go(jar, 'true', '/login')

			await refreshTwiceThenLogout(jar, 'migrate')
		})

		it('true to off: a browser that holds the __Host- pair only has no session until a login', async () => {
			// state that cannot: off read the old name only
			const jar = createJar('compliant')
			await go(jar, 'true', '/login')
			expect(jar.names()).to.deep.equal([HOST, `${HOST}.sig`])

			expect((await go(jar, undefined, '/refresh')).status).to.equal(499)
			expect((await go(jar, undefined, '/logout')).status).to.equal(499)

			expect((await go(jar, undefined, '/login')).status).to.equal(200)
			expect(jar.names(), 'the old __Host- cookie stays in the browser, ignored').to.deep.equal([HOST, `${HOST}.sig`, OLD, `${OLD}.sig`].sort())
			expect((await go(jar, undefined, '/refresh')).status).to.equal(200)
			expect((await go(jar, undefined, '/logout')).status).to.equal(200)
			expect(jar.names(), 'logout in off expires the old name only').to.deep.equal([HOST, `${HOST}.sig`])
		})

		it('true to off: the session behind the ignored __Host- cookie lives in Redis until it expires or is revoked', async () => {
			const jar = createJar('compliant')
			await go(jar, 'true', '/login')
			const stale = jar.get(HOST) as string

			await go(jar, undefined, '/login')
			await go(jar, undefined, '/logout')

			expect(store.hashes.has(`walk:refresh:${stale}`)).to.equal(true)
		})

		it('migrate to off: a browser that holds both pairs refreshes on the old one', async () => {
			const jar = createJar('compliant')
			await go(jar, 'migrate', '/login')

			expect((await go(jar, undefined, '/refresh')).status).to.equal(200)
		})

		it('migrate, off, migrate: a stale __Host- pair that stayed in the browser hides the old pair until a login', async () => {
			// off rotated the old pair, the __Host- pair kept the dead token → migrate read it first: 498, then a login fix it
			const jar = createJar('compliant')
			await go(jar, 'migrate', '/login')
			await go(jar, undefined, '/refresh')

			expect((await go(jar, 'migrate', '/refresh')).status).to.equal(498)

			expect((await go(jar, 'migrate', '/login')).status).to.equal(200)
			await refreshTwiceThenLogout(jar, 'migrate')
		})

		it('true, off (login, logout), migrate: the __Host- session that off never rotated is read first and refreshes with 200', async () => {
			// documented case of docs/security.md §8: off logout expire old pair only → __Host- pair + its Redis session survive
			const jar = createJar('compliant')
			await go(jar, 'true', '/login')
			const survivor = jar.get(HOST) as string
			await go(jar, undefined, '/login')
			await go(jar, undefined, '/logout')
			expect(jar.names(), 'off logout left the __Host- pair in the browser').to.deep.equal([HOST, `${HOST}.sig`])
			expect(store.hashes.has(`walk:refresh:${survivor}`), 'and its session in Redis').to.equal(true)

			expect((await go(jar, 'migrate', '/refresh')).status).to.equal(200)
			expect(jar.get(HOST), 'the token was rotated').to.not.equal(survivor)
		})

		it('true, off (login, logout), the Redis session gone (expired), migrate: 498 until a login', async () => {
			// session gone from Redis (expiry) → surviving __Host- pair is dead, as with a stale pair after a rotation
			const jar = createJar('compliant')
			await go(jar, 'true', '/login')
			const survivor = jar.get(HOST) as string
			await go(jar, undefined, '/login')
			await go(jar, undefined, '/logout')
			store.hashes.delete(`walk:refresh:${survivor}`)

			expect((await go(jar, 'migrate', '/refresh')).status).to.equal(498)

			expect((await go(jar, 'migrate', '/login')).status).to.equal(200)
			await refreshTwiceThenLogout(jar, 'migrate')
		})
	})

	describe('a planted pair', () => {
		it('true: a sibling subdomain plants the old pair for a user that holds no cookie: no session, nothing set', async () => {
			const jar = createJar('compliant')
			jar.plant(OLD, 'attacker-token')
			jar.plant(`${OLD}.sig`, 'attacker-sig')

			const reply = await go(jar, 'true', '/refresh')

			expect(reply.status).to.equal(499)
			expect(reply.setCookie).to.deep.equal([])
		})

		it('migrate: the same planted pair is read as today (an unsigned token is refused as an invalid signature)', async () => {
			const jar = createJar('compliant')
			jar.plant(OLD, 'attacker-token')
			jar.plant(`${OLD}.sig`, 'attacker-sig')

			expect((await go(jar, 'migrate', '/refresh')).status).to.equal(401)
		})

		it('true: a planted old pair beside the real __Host- pair does not log the user out', async () => {
			const jar = createJar('compliant')
			await go(jar, 'true', '/login')
			jar.plant(OLD, 'attacker-token')
			jar.plant(`${OLD}.sig`, 'attacker-sig')

			expect((await go(jar, 'true', '/refresh')).status).to.equal(200)
		})
	})
})
