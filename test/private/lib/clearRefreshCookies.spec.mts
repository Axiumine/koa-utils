/**
 * Tests for private/lib/clearRefreshCookies.mts
 *
 * off → 1 `cookies.set` call, as before the `__Host-` prefix. migrate + host → both names expired, `__Host-` first.
 */
import { refreshTokenOptions } from '@lib/tokenOptions.mjs'
import { clearRefreshCookies } from '@private/lib/clearRefreshCookies.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

describe('private/lib/clearRefreshCookies', () => {
	const makeCtx = () => ({ cookies: { set: sinon.stub(), get: sinon.stub() } })

	it('off: expires refresh_token only, in exactly 1 call, with the preset options', () => {
		const ctx = makeCtx()

		clearRefreshCookies(ctx, 'off')

		expect(ctx.cookies.set.callCount).to.equal(1)
		expect(ctx.cookies.set.firstCall.args).to.deep.equal(['refresh_token', '', refreshTokenOptions])
	})

	it('migrate: expires both names, __Host- first', () => {
		const ctx = makeCtx()

		clearRefreshCookies(ctx, 'migrate')

		expect(ctx.cookies.set.getCalls().map((c) => c.args)).to.deep.equal([
			['__Host-refresh_token', '', refreshTokenOptions],
			['refresh_token', '', refreshTokenOptions]
		])
	})

	it('host: expires both names, __Host- first', () => {
		const ctx = makeCtx()

		clearRefreshCookies(ctx, 'host')

		expect(ctx.cookies.set.getCalls().map((c) => c.args)).to.deep.equal([
			['__Host-refresh_token', '', refreshTokenOptions],
			['refresh_token', '', refreshTokenOptions]
		])
	})

	it('never asks for Secure in source: the proxy adds it (Koa throws on secure over plain HTTP)', () => {
		const ctx = makeCtx()

		clearRefreshCookies(ctx, 'host')

		for (const call of ctx.cookies.set.getCalls()) {
			expect((call.args[2] as { secure: boolean }).secure).to.equal(false)
		}
	})
})
