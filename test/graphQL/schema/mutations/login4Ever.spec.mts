/**
 * Tests for graphQL/schema/mutations/login4Ever.mts
 *
 * Same chain as loginRememberme, no rememberMe flag, use updateLoginStats4ever.
 */
import { login4Ever } from '../../../../dist/graphQL/schema/mutations/login4Ever.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import type { IContextLogin } from '@context/IContextLogin.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import mongoose, { Types } from 'mongoose'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { FAKE_SEED_STAMP, fakeRedisMulti, type IFakeMulti } from '../../../helpers/fakeRedisMulti.mjs'
import { useRedisKey } from '../../../helpers/redisKeyEnv.mjs'
import '../../../helpers/refreshCookieEnv.mjs'

// ---------------------------------------------------------------------------

function makeSession() {
	return {
		withTransaction: async (fn: () => Promise<void>) => { await fn() },
		endSession: sinon.stub().resolves()
	}
}

function makeQuery(value: unknown) {
	const q = {
		select: () => q,
		session: () => q,
		lean: () => Promise.resolve(value),
		exec: () => Promise.resolve(value)
	}
	return q as never // deliberate: partial fake stands in for mongoose Query
}

// deliberate: partial fake stands in for the Koa ctx, cookies.set kept as stub → spec reads calls back
type TCtx = IContextLogin & { cookies: { set: sinon.SinonStub } }

function makeCtx() {
	return { cookies: { set: sinon.stub() } } as unknown as TCtx
}

function fakeUser(overrides: Partial<{ account: object; login: object }> = {}) {
	return {
		_id: new Types.ObjectId(),
		login: { password: 'hashedpwd', lastLogin: null, ...((overrides.login as object | undefined) ?? {}) },
		account: {
			email: { valid: true },
			deleted: false,
			disabled: false,
			...((overrides.account as object | undefined) ?? {})
		}
	}
}

// ---------------------------------------------------------------------------

describe('login4Ever — resolve (deep stubs)', () => {
	useRedisKey()
	let startSessionStub: sinon.SinonStub
	let findOneStub: sinon.SinonStub
	let updateOneStub: sinon.SinonStub
	let multi: IFakeMulti
	let accountDisabledStub: sinon.SinonStub

	beforeEach(async () => {
		startSessionStub = sinon.stub(mongoose, 'startSession').resolves(makeSession() as never)
		findOneStub = sinon.stub(UserBase, 'findOne')
		updateOneStub = sinon.stub(UserBase, 'updateOne').resolves({ modifiedCount: 1 } as never)
		multi = fakeRedisMulti()
		sinon.stub(redisClient, 'del').resolves(0)
		accountDisabledStub = sinon.stub(SocketLabsLib.prototype, 'accountDisabled').resolves()

		const bcryptMod = (await import('@node-rs/bcrypt')).default
		sinon.stub(bcryptMod, 'compare').resolves(true)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('happy path: valid credentials → returns { accessToken } string', async () => {
		findOneStub.returns(makeQuery(fakeUser()))
		const ctx = makeCtx()

		const result = await login4Ever.resolve(
			null,
			{ email: 'user@test.com', password: 'validpass12' },
			ctx
		) as { accessToken: string }

		expect(result).to.have.property('accessToken').that.is.a('string').and.not.equal('')
		expect(multi.sessionWrites(), 'access + refresh session written').to.have.lengthOf(2)
		// both hashes carry ensure's mark (fake: FAKE_SEED_STAMP). Ensure ran first.
		expect(multi.sessionWrites().map((w) => (w.data as { stamp?: string }).stamp)).to.deep.equal([FAKE_SEED_STAMP, FAKE_SEED_STAMP])
		expect(multi.execs[0]?.map((op) => op.command), 'the stamp ensure is the first Redis transaction').to.deep.equal(['setNX', 'expire', 'get'])
		expect((ctx.cookies.set as sinon.SinonStub).calledWith('refresh_token')).to.equal(true)
		// Session must be closed on the SUCCESS path too, not only when the transaction throws.
		// Moving endSession() out of `finally` into `catch` leak a mongoose ClientSession on every
		// successful call, and the error-path test still pass because tryCatchRethrow always throws.
		const session = (await startSessionStub.returnValues[0]) as { endSession: sinon.SinonStub }
		expect(session.endSession.called, 'session must be ended on the success path').to.equal(true)
	})

	it('user not found → throws 401 Unauthorized', async () => {
		findOneStub.returns(makeQuery(null))

		await expectGraphQLErrorAsync(
			() => login4Ever.resolve(null, { email: 'no@test.com', password: 'validpass12' }, makeCtx()),
			401,
			'Unauthorized'
		)
	})

	it('email not validated → throws 403 Forbidden', async () => {
		findOneStub.returns(makeQuery(fakeUser({ account: { email: { valid: false }, deleted: false, disabled: false } })))

		await expectGraphQLErrorAsync(
			() => login4Ever.resolve(null, { email: 'u@test.com', password: 'validpass12' }, makeCtx()),
			403,
			'Forbidden'
		)
	})

	it('wrong password → throws 403 Forbidden', async () => {
		findOneStub.returns(makeQuery(fakeUser()))
		sinon.restore()
		sinon.stub(mongoose, 'startSession').resolves(makeSession() as never)
		sinon.stub(UserBase, 'findOne').returns(makeQuery(fakeUser()))
		sinon.stub(UserBase, 'updateOne').resolves({ modifiedCount: 1 } as never)
		fakeRedisMulti()
		sinon.stub(redisClient, 'del').resolves(0)
		sinon.stub(SocketLabsLib.prototype, 'accountDisabled').resolves()
		const bcryptMod = (await import('@node-rs/bcrypt')).default
		sinon.stub(bcryptMod, 'compare').resolves(false)

		await expectGraphQLErrorAsync(
			() => login4Ever.resolve(null, { email: 'u@test.com', password: 'wrongpass1' }, makeCtx()),
			403,
			'Forbidden'
		)
	})

	it('account deleted → throws 403 Forbidden', async () => {
		findOneStub.returns(makeQuery(fakeUser({ account: { email: { valid: true }, deleted: true, disabled: false } })))

		await expectGraphQLErrorAsync(
			() => login4Ever.resolve(null, { email: 'del@test.com', password: 'validpass12' }, makeCtx()),
			403,
			'Forbidden'
		)
	})

	it('account disabled → throws 403 Forbidden and sends accountDisabled email', async () => {
		findOneStub.returns(makeQuery(fakeUser({ account: { email: { valid: true }, deleted: false, disabled: true } })))

		await expectGraphQLErrorAsync(
			() => login4Ever.resolve(null, { email: 'dis@test.com', password: 'validpass12' }, makeCtx()),
			403,
			'Forbidden'
		)
		expect(accountDisabledStub.calledOnce).to.equal(true)
	})

	it('firstLogin scenario: lastLogin=null sets firstLogin in updateOne', async () => {
		findOneStub.returns(makeQuery(fakeUser({ login: { password: 'hashedpwd', lastLogin: null } })))
		const ctx = makeCtx()

		const result = await login4Ever.resolve(
			null,
			{ email: 'first@test.com', password: 'validpass12' },
			ctx
		) as { accessToken: string }

		expect(result.accessToken).to.be.a('string').and.not.equal('')
		const setArg = updateOneStub.firstCall.args[1].$set
		expect(setArg).to.have.property('login.firstLogin')
	})

	it('existing lastLogin: only lastLogin updated in updateOne', async () => {
		findOneStub.returns(makeQuery(fakeUser({ login: { password: 'hashedpwd', lastLogin: new Date('2024-01-01') } })))

		const result = await login4Ever.resolve(
			null,
			{ email: 'old@test.com', password: 'validpass12' },
			makeCtx()
		) as { accessToken: string }

		expect(result.accessToken).to.be.a('string')
		const setArg = updateOneStub.firstCall.args[1].$set
		expect(setArg).to.not.have.property('login.firstLogin')
		expect(setArg).to.have.property('login.lastLogin')
	})
})
