/**
 * Exact `Set-Cookie` headers of the refresh cookie, per `REFRESH_COOKIE_HOST_PREFIX`, on a real Koa app (real Keygrip, real guards
 * + resolvers, fake Redis). Unit spec prove the headers, NOT the browser: the browser side was not run. The jar here is a model,
 * see `test/helpers/cookieJar.mts`.
 *
 * Shape of a reply = `+name` for a cookie set with a value, `-name` for one expired, in header order. Koa emit the `.sig` right
 * after its cookie, signed over `<name>=<value>` with that cookie's own name.
 */
import { expect } from 'chai'
import sinon from 'sinon'

import { createJar, parseSetCookie, type TJarKind } from '../helpers/cookieJar.mjs'
import { fakeRedisStore, type IFakeRedisStore } from '../helpers/fakeRedisStore.mjs'
import { cookieAppKeys, type ICookieApp, type IReply, startCookieApp } from '../helpers/refreshCookieApp.mjs'
import { setRefreshCookieMode } from '../helpers/refreshCookieEnv.mjs'

const HOST = '__Host-refresh_token'
const OLD = 'refresh_token'
const EPOCH = 'Thu, 01 Jan 1970 00:00:00 GMT'
const DAY = 24 * 60 * 60 * 1000
// built from code point: a typed U+00A0 is invisible in the source
const NBSP = String.fromCharCode(0xa0)

// expired = `expires` at the epoch. The `.sig` of an expired cookie keeps a value (signature of `<name>=`), only the cookie has none
const shape = (reply: IReply) =>
	reply.setCookie.map((header) => {
		const { name, attrs } = parseSetCookie(header)
		return `${attrs.get('expires') === EPOCH ? '-' : '+'}${name}`
	})

const valueOf = (reply: IReply, name: string) => {
	const header = reply.setCookie.find((h) => h.startsWith(`${name}=`))
	return header === undefined ? undefined : parseSetCookie(header).value
}

// every header, any mode: Path=/, SameSite=Strict, HttpOnly, no Domain, no Secure (the proxy add it, never source), expiry as the shape say
function expectAttributes(reply: IReply) {
	for (const header of reply.setCookie) {
		const { name, value, attrs } = parseSetCookie(header)
		const title = `${name}: ${header}`
		expect(attrs.get('path'), title).to.equal('/')
		expect(attrs.get('samesite'), title).to.equal('strict')
		expect(attrs.has('httponly'), title).to.equal(true)
		expect(attrs.has('domain'), title).to.equal(false)
		expect(attrs.has('secure'), title).to.equal(false)
		const expires = new Date(attrs.get('expires') ?? '').getTime()
		if (attrs.get('expires') === EPOCH) {
			// expired cookie carries no value; its .sig does (see shape)
			expect(name.endsWith('.sig') || value === '', title).to.equal(true)
		} else {
			expect(expires, title).to.be.within(Date.now() + 90 * DAY - 120_000, Date.now() + 90 * DAY + 120_000)
		}
	}
}

// signature cookie of each set cookie: signed over `<name>=<value>` with its own name
function expectSignedUnderOwnName(reply: IReply) {
	for (const header of reply.setCookie) {
		const { name, value, attrs } = parseSetCookie(header)
		if (name.endsWith('.sig') || attrs.get('expires') === EPOCH) {
			continue
		}
		const sig = valueOf(reply, `${name}.sig`)
		expect(sig, `${name}.sig present`).to.be.a('string')
		expect(cookieAppKeys.verify(`${name}=${value}`, sig as string), `${name}.sig signed over its own name`).to.equal(true)
		const other = name === HOST ? OLD : HOST
		expect(cookieAppKeys.verify(`${other}=${value}`, sig as string), `${name}.sig fails under the other name`).to.equal(false)
	}
}

const PAIRS = {
	set: [`+${OLD}`, `+${OLD}.sig`],
	setHost: [`+${HOST}`, `+${HOST}.sig`],
	clear: [`-${OLD}`, `-${OLD}.sig`],
	clearHost: [`-${HOST}`, `-${HOST}.sig`]
}

describe('refresh cookie on a real Koa app: Set-Cookie headers per REFRESH_COOKIE_HOST_PREFIX', () => {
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
		process.env['REDIS_KEY'] = 'ck:'
		store = fakeRedisStore()
	})

	afterEach(() => {
		sinon.restore()
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	// login in `mode`, with a jar of `kind`; the jar hold what the browser kept
	async function loggedIn(mode: string | undefined, kind: TJarKind) {
		setRefreshCookieMode(mode)
		const jar = createJar(kind)
		const reply = await app.callWith(jar, '/login')
		expect(reply.status).to.equal(200)
		return { jar, reply }
	}

	describe('login', () => {
		it('off: refresh_token and its signature, as before', async () => {
			const { reply } = await loggedIn(undefined, 'compliant')

			expect(shape(reply)).to.deep.equal(PAIRS.set)
			expectAttributes(reply)
			expectSignedUnderOwnName(reply)
			expect(store.hashes.has(`ck:refresh:${valueOf(reply, OLD)}`), 'session stored under the token').to.equal(true)
		})

		it('off: the same for "" and "false"', async () => {
			for (const value of ['', 'false']) {
				const { reply } = await loggedIn(value, 'compliant')

				expect(shape(reply), value).to.deep.equal(PAIRS.set)
			}
		})

		it('true: the __Host- pair, then the old pair expired', async () => {
			const { reply } = await loggedIn('true', 'compliant')

			expect(shape(reply)).to.deep.equal([...PAIRS.setHost, ...PAIRS.clear])
			expectAttributes(reply)
			expectSignedUnderOwnName(reply)
			expect(store.hashes.has(`ck:refresh:${valueOf(reply, HOST)}`), 'session stored under the token').to.equal(true)
		})

		it('migrate, request with no cookie (not proven): the __Host- pair and the old pair, same token, each signed under its own name', async () => {
			const { reply } = await loggedIn('migrate', 'compliant')

			expect(shape(reply)).to.deep.equal([...PAIRS.setHost, ...PAIRS.set])
			expectAttributes(reply)
			expectSignedUnderOwnName(reply)
			expect(valueOf(reply, OLD)).to.equal(valueOf(reply, HOST))
			expect(valueOf(reply, `${OLD}.sig`)).to.not.equal(valueOf(reply, `${HOST}.sig`))
		})

		it('migrate, request with the old pair only (not proven): the same 4 headers', async () => {
			setRefreshCookieMode('migrate')

			const reply = await app.call('/login', `${OLD}=a; ${OLD}.sig=b`)

			expect(shape(reply)).to.deep.equal([...PAIRS.setHost, ...PAIRS.set])
		})

		it('migrate, request with half a __Host- pair (not proven): the same 4 headers', async () => {
			setRefreshCookieMode('migrate')

			for (const cookie of [`${HOST}=a`, `${HOST}.sig=b`, `${HOST}=a; ${OLD}=a; ${OLD}.sig=b`]) {
				const reply = await app.call('/login', cookie)

				expect(shape(reply), cookie).to.deep.equal([...PAIRS.setHost, ...PAIRS.set])
			}
		})

		it('migrate, request with a complete __Host- pair (proven): the __Host- pair, then the old pair expired', async () => {
			setRefreshCookieMode('migrate')

			const reply = await app.call('/login', `${HOST}=a; ${HOST}.sig=b`)

			expect(shape(reply)).to.deep.equal([...PAIRS.setHost, ...PAIRS.clear])
			expectAttributes(reply)
		})

		it('true: the same 4 headers whatever the request carries', async () => {
			setRefreshCookieMode('true')

			for (const cookie of [undefined, `${OLD}=a; ${OLD}.sig=b`, `${HOST}=a; ${HOST}.sig=b`, `${HOST}=a`]) {
				const reply = await app.call('/login', cookie)

				expect(shape(reply), String(cookie)).to.deep.equal([...PAIRS.setHost, ...PAIRS.clear])
			}
		})

		it('SECURITY: a bad value is a 500 and leaves no session in Redis and no cookie', async () => {
			setRefreshCookieMode('yes')

			const reply = await app.call('/login')

			expect(reply.status).to.equal(500)
			expect(reply.setCookie).to.deep.equal([])
			expect([...store.hashes.keys()].filter((key) => key.startsWith('ck:refresh:'))).to.deep.equal([])
		})
	})

	describe('refresh', () => {
		it('off: refresh_token and its signature, a new token', async () => {
			const { jar, reply: first } = await loggedIn(undefined, 'compliant')

			const reply = await app.callWith(jar, '/refresh')

			expect(reply.status).to.equal(200)
			expect(shape(reply)).to.deep.equal(PAIRS.set)
			expectAttributes(reply)
			expect(valueOf(reply, OLD)).to.not.equal(valueOf(first, OLD))
		})

		it('true: the __Host- pair, then the old pair expired, a new token', async () => {
			const { jar, reply: first } = await loggedIn('true', 'compliant')

			const reply = await app.callWith(jar, '/refresh')

			expect(reply.status).to.equal(200)
			expect(shape(reply)).to.deep.equal([...PAIRS.setHost, ...PAIRS.clear])
			expectAttributes(reply)
			expectSignedUnderOwnName(reply)
			expect(valueOf(reply, HOST)).to.not.equal(valueOf(first, HOST))
		})

		it('migrate, the browser holds the old pair only (not proven): both pairs, same new token', async () => {
			// proxy rule drop the __Host- cookies: user stay on the old cookie, exactly as today
			const { jar } = await loggedIn('migrate', 'dropsHost')
			expect(jar.names()).to.deep.equal([OLD, `${OLD}.sig`])

			const reply = await app.callWith(jar, '/refresh')

			expect(reply.status).to.equal(200)
			expect(shape(reply)).to.deep.equal([...PAIRS.setHost, ...PAIRS.set])
			expectSignedUnderOwnName(reply)
			expect(valueOf(reply, OLD)).to.equal(valueOf(reply, HOST))
		})

		it('migrate, the browser holds both pairs (proven by the __Host- pair): the __Host- pair, then the old pair expired', async () => {
			const { jar } = await loggedIn('migrate', 'compliant')
			expect(jar.names()).to.deep.equal([HOST, `${HOST}.sig`, OLD, `${OLD}.sig`].sort())

			const reply = await app.callWith(jar, '/refresh')

			expect(reply.status).to.equal(200)
			expect(shape(reply)).to.deep.equal([...PAIRS.setHost, ...PAIRS.clear])
			expect(jar.names(), 'the old cookie goes away at the first request that shows the new one').to.deep.equal([HOST, `${HOST}.sig`])
		})
	})

	describe('logout, session found: the logout mutation expires the cookie', () => {
		it('off: refresh_token and its signature only', async () => {
			const { jar } = await loggedIn(undefined, 'compliant')

			const reply = await app.callWith(jar, '/logout')

			expect(reply.status).to.equal(200)
			expect(shape(reply)).to.deep.equal(PAIRS.clear)
			expectAttributes(reply)
		})

		for (const mode of ['migrate', 'true']) {
			it(`${mode}: both pairs, the __Host- pair first`, async () => {
				const { jar } = await loggedIn(mode, 'compliant')

				const reply = await app.callWith(jar, '/logout')

				expect(reply.status).to.equal(200)
				expect(shape(reply)).to.deep.equal([...PAIRS.clearHost, ...PAIRS.clear])
				expectAttributes(reply)
				expect(jar.header(), 'nothing left in the browser').to.equal(undefined)
			})
		}
	})

	describe('logout, session gone: the handler answers 204 and expires the cookie itself', () => {
		it('off: refresh_token and its signature only', async () => {
			const { jar } = await loggedIn(undefined, 'compliant')
			store.hashes.clear()

			const reply = await app.callWith(jar, '/logout')

			expect(reply.status).to.equal(204)
			expect(reply.text).to.equal('')
			expect(shape(reply)).to.deep.equal(PAIRS.clear)
			expectAttributes(reply)
		})

		for (const mode of ['migrate', 'true']) {
			it(`${mode}: both pairs, the __Host- pair first`, async () => {
				const { jar } = await loggedIn(mode, 'compliant')
				store.hashes.clear()

				const reply = await app.callWith(jar, '/logout')

				expect(reply.status).to.equal(204)
				expect(shape(reply)).to.deep.equal([...PAIRS.clearHost, ...PAIRS.clear])
				expectAttributes(reply)
				expect(jar.header(), 'nothing left in the browser').to.equal(undefined)
			})
		}
	})

	describe('reading, on the wire', () => {
		it('true: a planted old pair with duplicates beside the real __Host- pair changes nothing', async () => {
			const { jar } = await loggedIn('true', 'compliant')
			const planted = `${OLD}=x; ${OLD}=y; ${OLD}.sig=z; ${OLD}.sig=w`

			const reply = await app.call('/refresh', `${planted}; ${jar.header()}`)

			expect(reply.status).to.equal(200)
		})

		it('true: a planted pair alone gives no session: 499, nothing set', async () => {
			setRefreshCookieMode('true')

			const reply = await app.call('/refresh', `${OLD}=x; ${OLD}.sig=z`)

			expect(reply.status).to.equal(499)
			expect(reply.setCookie).to.deep.equal([])
		})

		it('off: 2 refresh_token cookies are refused with 401, nothing set', async () => {
			const { jar } = await loggedIn(undefined, 'compliant')

			const reply = await app.call('/refresh', `${jar.header()}; ${OLD}=planted`)

			expect(reply.status).to.equal(401)
			expect(reply.setCookie).to.deep.equal([])
		})

		it('true and migrate: 2 __Host-refresh_token cookies are refused with 401', async () => {
			for (const mode of ['true', 'migrate']) {
				const { jar } = await loggedIn(mode, 'compliant')

				const reply = await app.call('/refresh', `${jar.header()}; ${HOST}=planted`)

				expect(reply.status, mode).to.equal(401)
			}
		})

		it('SECURITY: names that start with U+00A0 are no __Host- pair: 499, nothing set, in true and migrate', async () => {
			// trim() strip U+00A0, Node read header bytes as latin1 → <0xA0>__Host-refresh_token read as __Host- → fixation by sibling subdomain.
			// fetch send bytes 0x00-0xFF only → U+00A0 only on the wire. U+2000, U+FEFF in unit specs.
			for (const mode of ['true', 'migrate']) {
				const { jar } = await loggedIn(mode, 'compliant')
				const token = jar.get(HOST) as string
				const hostSig = cookieAppKeys.sign(`${HOST}=${token}`)

				const reply = await app.call('/refresh', `${NBSP}${HOST}=${token}; ${NBSP}${HOST}.sig=${hostSig}`)

				expect(reply.status, mode).to.equal(499)
				expect(reply.setCookie, mode).to.deep.equal([])
			}
		})

		it('a look-alike pair beside the real __Host- pair is ignored: refresh answers 200, no 401 Duplicate', async () => {
			const { jar } = await loggedIn('true', 'compliant')

			const reply = await app.call('/refresh', `${NBSP}${HOST}=evil; ${NBSP}${HOST}.sig=evil; ${jar.header()}`)

			expect(reply.status).to.equal(200)
		})

		it('SECURITY: a signature made under the other name is refused: old-name signature on a __Host- cookie', async () => {
			const { jar } = await loggedIn('migrate', 'compliant')
			const token = jar.get(HOST) as string
			setRefreshCookieMode('true')
			const oldSig = cookieAppKeys.sign(`${OLD}=${token}`)

			const reply = await app.call('/refresh', `${HOST}=${token}; ${HOST}.sig=${oldSig}`)

			expect(reply.status).to.equal(401)
		})
	})
})
