import { setLoginCookies } from '@lib/setLoginCookies.mjs'
import { refreshTokenOptions } from '@lib/tokenOptions.mjs'
import { REFRESH_TOKEN_EXPIRY } from '@lib/tokens.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

import { setRefreshCookieMode } from '../helpers/refreshCookieEnv.mjs'

describe('setLoginCookies', () => {
	it('calls ctx.cookies.set with refresh_token and correct options', () => {
		const setCookie = sinon.stub()
		const ctx = {
			cookies: {
				set: setCookie,
				get: sinon.stub()
			}
		}

		setLoginCookies(ctx as never, 'my-refresh-token')

		expect(setCookie.calledOnce).to.equal(true)
		const [key, value, opts] = setCookie.firstCall.args as [string, string, Record<string, unknown>]
		expect(key).to.equal('refresh_token')
		expect(value).to.equal('my-refresh-token')
		expect(opts['httpOnly']).to.equal(refreshTokenOptions.httpOnly)
		expect(opts['sameSite']).to.equal(refreshTokenOptions.sameSite)
		expect(opts['secure']).to.equal(refreshTokenOptions.secure)
		expect(opts['maxAge']).to.equal(REFRESH_TOKEN_EXPIRY * 1000)
	})

	it('maxAge equals 90 days in milliseconds', () => {
		const setCookie = sinon.stub()
		const ctx = { cookies: { set: setCookie, get: sinon.stub() } }

		setLoginCookies(ctx as never, 'token')

		const opts = setCookie.firstCall.args[2] as Record<string, unknown>
		expect(opts['maxAge']).to.equal(90 * 24 * 60 * 60 * 1000)
	})

	describe('REFRESH_COOKIE_HOST_PREFIX', () => {
		const TOKEN = 'my-refresh-token'
		const MAX_AGE = REFRESH_TOKEN_EXPIRY * 1000
		const HOST_PAIR = '__Host-refresh_token=a; __Host-refresh_token.sig=b'
		const OLD_PAIR = 'refresh_token=o; refresh_token.sig=p'

		// ctx as Koa hand it: `cookies` + the request `Cookie` header. `cookie` undefined → header absent.
		function makeCtx(cookie?: string) {
			const set = sinon.stub()
			const header = cookie === undefined ? {} : { cookie }
			return { set, ctx: { cookies: { set, get: sinon.stub() }, request: { header } } as never }
		}
		const calls = (set: sinon.SinonStub) => set.getCalls().map((c) => c.args as [string, string, Record<string, unknown>])
		const written = { ...refreshTokenOptions, maxAge: MAX_AGE }

		describe('off (unset, empty, "false")', () => {
			for (const value of [undefined, '', 'false']) {
				it(`sets refresh_token in 1 call and nothing else (${JSON.stringify(value)})`, () => {
					setRefreshCookieMode(value)
					const { set, ctx } = makeCtx(HOST_PAIR)

					setLoginCookies(ctx, TOKEN)

					expect(calls(set)).to.deep.equal([['refresh_token', TOKEN, written]])
				})
			}
		})

		describe('true', () => {
			beforeEach(() => setRefreshCookieMode('true'))

			it('sets the __Host- pair and expires the old pair, whatever the request carries', () => {
				for (const cookie of [undefined, OLD_PAIR, HOST_PAIR, `${OLD_PAIR}; ${HOST_PAIR}`, '__Host-refresh_token=a']) {
					const { set, ctx } = makeCtx(cookie)

					setLoginCookies(ctx, TOKEN)

					expect(calls(set), String(cookie)).to.deep.equal([
						['__Host-refresh_token', TOKEN, written],
						['refresh_token', '', refreshTokenOptions]
					])
				}
			})

			it('a context with no request at all still works', () => {
				const set = sinon.stub()

				setLoginCookies({ cookies: { set, get: sinon.stub() } } as never, TOKEN)

				expect(calls(set)).to.have.lengthOf(2)
			})
		})

		describe('migrate, not proven: no complete __Host- pair in the request', () => {
			beforeEach(() => setRefreshCookieMode('migrate'))

			const notProven: Array<[string, string | undefined]> = [
				['no Cookie header', undefined],
				['the old pair only', OLD_PAIR],
				['a __Host- token with no signature', `__Host-refresh_token=a; ${OLD_PAIR}`],
				['a __Host- signature with no token', `__Host-refresh_token.sig=b; ${OLD_PAIR}`],
				['an unrelated cookie', 'other=1']
			]
			for (const [title, cookie] of notProven) {
				it(`sets the __Host- pair and the old pair with the same value (${title})`, () => {
					const { set, ctx } = makeCtx(cookie)

					setLoginCookies(ctx, TOKEN)

					expect(calls(set)).to.deep.equal([
						['__Host-refresh_token', TOKEN, written],
						['refresh_token', TOKEN, written]
					])
				})
			}

			it('a context with no request at all counts as not proven', () => {
				const set = sinon.stub()

				setLoginCookies({ cookies: { set, get: sinon.stub() } } as never, TOKEN)

				expect(calls(set)).to.deep.equal([
					['__Host-refresh_token', TOKEN, written],
					['refresh_token', TOKEN, written]
				])
			})

			it('a request with no header object counts as not proven', () => {
				const set = sinon.stub()

				setLoginCookies({ cookies: { set, get: sinon.stub() }, request: {} } as never, TOKEN)

				expect(calls(set).map((c) => c[1])).to.deep.equal([TOKEN, TOKEN])
			})
		})

		describe('migrate, proven: the request carries a complete __Host- pair', () => {
			beforeEach(() => setRefreshCookieMode('migrate'))

			it('sets the __Host- pair and expires the old pair', () => {
				for (const cookie of [HOST_PAIR, `${OLD_PAIR}; ${HOST_PAIR}`, `__Host-refresh_token.sig=b; x=1; __Host-refresh_token=a`]) {
					const { set, ctx } = makeCtx(cookie)

					setLoginCookies(ctx, TOKEN)

					expect(calls(set), cookie).to.deep.equal([
						['__Host-refresh_token', TOKEN, written],
						['refresh_token', '', refreshTokenOptions]
					])
				}
			})
		})

		it('the cookie options never ask for Secure in source, in any mode', () => {
			for (const value of [undefined, 'migrate', 'true']) {
				setRefreshCookieMode(value)
				const { set, ctx } = makeCtx()

				setLoginCookies(ctx, TOKEN)

				for (const [, , options] of calls(set)) {
					expect(options['secure']).to.equal(false)
				}
			}
		})

		it('SECURITY: a bad value throws an Error that names the variable and sets no cookie', () => {
			setRefreshCookieMode('yes')
			const { set, ctx } = makeCtx()

			expect(() => setLoginCookies(ctx, TOKEN)).to.throw(Error, 'REFRESH_COOKIE_HOST_PREFIX')
			expect(set.called).to.equal(false)
		})

		it('reads the variable at each call', () => {
			const first = makeCtx()
			setLoginCookies(first.ctx, TOKEN)
			setRefreshCookieMode('true')
			const second = makeCtx()
			setLoginCookies(second.ctx, TOKEN)

			expect(calls(first.set)).to.have.lengthOf(1)
			expect(calls(second.set)).to.have.lengthOf(2)
		})
	})
})
