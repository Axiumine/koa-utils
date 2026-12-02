/**
 * Tests for koa/router/verifyEmail.mts
 *
 * Handler was untestable: first statement an ESM live binding sinon cannot stub → every
 * call rejected on the DB read → only the catch branch reached, try-body under `c8 ignore`.
 * Now reader, guard chain, writer injected → happy path + both catch branches exercised
 * for real, ignore block gone.
 */
import { DEFAULT_VERIFY_EMAIL_PATHS } from '../../../dist/lib/access/accessPaths.mjs'
import { createMailThrottle } from '../../../dist/lib/access/createMailThrottle.mjs'
import { createVerifyEmailFlow } from '../../../dist/lib/access/createVerifyEmailFlow.mjs'
import { throttleMailer } from '../../../dist/lib/access/verifyEmailMailer.mjs'
import { createVerifyEmailRouter, routerVerifyEmail } from '../../../dist/koa/router/verifyEmail.mjs'
import { createEnableEmailAccess } from '../../../dist/private/lib/access/db/enableEmailAccess.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'
import sinon from 'sinon'

import { fakeVerifyEmailMailer } from '../../helpers/fakeVerifyEmailMailer.mjs'
import { flushDetached } from '../../helpers/flushDetached.mjs'
import { STORED_A, TOKEN_A } from '../../helpers/tokenFixtures.mjs'

const EMAIL = 'User@Example.com'
const HASH = 'abc'

function makeCtx(email = EMAIL, hash = HASH) {
	const redirects: string[] = []
	return {
		ctx: { params: { email, hash }, redirect: (url: string) => redirects.push(url) } as never,
		redirects
	}
}

describe('createVerifyEmailRouter', () => {
	afterEach(() => sinon.restore())

	it('happy path: reads the user lowercased, runs the guards, enables access and redirects to registration-done', async () => {
		const uId = new Types.ObjectId()
		const user = { _id: uId }
		const userData4VerifyEmail = sinon.stub().resolves(user)
		const assertVerifyEmailAllowed = sinon.stub().resolves(uId)
		const enableEmailAccess = sinon.stub().resolves()

		const mw = createVerifyEmailRouter({ userData4VerifyEmail, assertVerifyEmailAllowed, enableEmailAccess } as never)()
		const { ctx, redirects } = makeCtx()
		await mw(ctx)

		// lookup + guards + writer all get the lowercased address, enable get the returned id
		expect(userData4VerifyEmail.calledOnceWithExactly('user@example.com')).to.equal(true)
		expect(assertVerifyEmailAllowed.calledOnceWithExactly(user, 'user@example.com', HASH)).to.equal(true)
		expect(enableEmailAccess.calledOnceWithExactly(uId, 'user@example.com')).to.equal(true)
		expect(redirects).to.deep.equal(['/x/registration-done'])
	})

	// Router lowercased the URL address for the DB read only, then handed the RAW spelling to the guards. Guards mail
	// it and throttle on `<kind>:<address>` → every case variant of one address = own 15 min window = own mail
	// (R6 "cannot mail-bomb" false), and disposal keyed on a spelling nobody stored matched nothing.
	describe('SECURITY: case variants of one address are one address for the guards', () => {
		const stubs = () => ({
			userData4VerifyEmail: sinon.stub().resolves({ _id: new Types.ObjectId() }),
			assertVerifyEmailAllowed: sinon.stub().rejects(new Error('/x/email-check')),
			enableEmailAccess: sinon.stub().resolves()
		})

		it('every spelling reaches the guards as the same lowercased string', async () => {
			const deps = stubs()
			const mw = createVerifyEmailRouter(deps as never)()

			for (const spelling of ['ALICE@X.COM', 'aLiCe@x.com', 'alice@x.com', 'Alice@X.com']) {
				const { ctx } = makeCtx(spelling)
				await mw(ctx)
			}

			expect(deps.assertVerifyEmailAllowed.getCalls().map((c) => c.args[1])).to.deep.equal(Array(4).fill('alice@x.com'))
			expect(deps.userData4VerifyEmail.getCalls().map((c) => c.args[0])).to.deep.equal(Array(4).fill('alice@x.com'))
		})

		it('six spellings of a verified address through the real chain send ONE "already valid" mail', async () => {
			const uId = new Types.ObjectId()
			const user = { _id: uId, account: { email: { valid: true, requestTimes: 1, dateLastReq: new Date(), hash: 'h' } } }
			const model = { findOne: () => ({ select: () => ({ lean: () => Promise.resolve(user) }) }) }
			const mailer = fakeVerifyEmailMailer()
			const flow = createVerifyEmailFlow({ model: model as never, mailer: throttleMailer(mailer, createMailThrottle()) })
			const mw = flow.routerVerifyEmail()

			const redirects: string[] = []
			for (const spelling of ['ALICE@x.com', 'aLICE@x.com', 'alICE@x.com', 'alicE@x.com', 'ALICe@x.com', 'alice@x.com']) {
				await mw({ params: { email: spelling, hash: 'h' }, redirect: (url: string) => redirects.push(url) } as never)
			}
			await flushDetached()

			expect(redirects).to.deep.equal(Array(6).fill('/x/email-check'))
			expect(mailer.emailAlreadyValid.calledOnceWithExactly('alice@x.com')).to.equal(true)
		})

		it('an expired pending row is disposed of by the lowercased address, whatever the link spelling', async () => {
			const user = {
				_id: new Types.ObjectId(),
				account: { email: { valid: false, requestTimes: 1, dateLastReq: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000), hash: STORED_A } }
			}
			const deleteOne = sinon.stub().resolves({ deletedCount: 1 })
			const model = { findOne: () => ({ select: () => ({ lean: () => Promise.resolve(user) }) }), deleteOne }
			const flow = createVerifyEmailFlow({ model: model as never, mailer: fakeVerifyEmailMailer() })
			const { ctx, redirects } = makeCtx('BOB@X.com', TOKEN_A)

			await flow.routerVerifyEmail()(ctx)

			expect(redirects).to.deep.equal(['/x/email-check'])
			expect(deleteOne.calledOnce).to.equal(true)
			expect((deleteOne.firstCall.args[0] as Record<string, unknown>)['login.email']).to.equal('bob@x.com')
		})
	})

	it('enables access only after the guards pass — a rejecting guard leaves the account untouched', async () => {
		const enableEmailAccess = sinon.stub().resolves()
		const mw = createVerifyEmailRouter({
			userData4VerifyEmail: sinon.stub().resolves({ _id: new Types.ObjectId() }),
			assertVerifyEmailAllowed: sinon.stub().rejects(new Error('/x/email-already-valid')),
			enableEmailAccess
		} as never)()
		const { ctx, redirects } = makeCtx()
		await mw(ctx)

		expect(enableEmailAccess.called).to.equal(false)
		expect(redirects).to.deep.equal(['/x/email-already-valid'])
	})

	it('redirects to /x/error when the thrown message is not a safe redirect target', async () => {
		const mw = createVerifyEmailRouter({
			userData4VerifyEmail: sinon.stub().rejects(new Error('connection refused')),
			assertVerifyEmailAllowed: sinon.stub().resolves(),
			enableEmailAccess: sinon.stub().resolves()
		} as never)()
		const { ctx, redirects } = makeCtx()
		await mw(ctx)

		expect(redirects).to.deep.equal(['/x/error'])
	})

	it('SECURITY: a write that activated nothing (another request got there first) redirects like any refused link, no welcome', async () => {
		// Real writer, fake model: updateOne matched 0 (row already verified or gone) → /x/email-check, not registration-done.
		const uId = new Types.ObjectId()
		const updateOne = sinon.stub().resolves({ acknowledged: true, matchedCount: 0, modifiedCount: 0 })
		const sendWelcome = sinon.stub().resolves()
		const enableEmailAccess = createEnableEmailAccess({ updateOne } as never, DEFAULT_VERIFY_EMAIL_PATHS, { sendWelcome } as never)

		const mw = createVerifyEmailRouter({
			userData4VerifyEmail: sinon.stub().resolves({ _id: uId }),
			assertVerifyEmailAllowed: sinon.stub().resolves(uId),
			enableEmailAccess
		} as never)()
		const { ctx, redirects } = makeCtx()
		await mw(ctx)

		expect(updateOne.calledOnce).to.equal(true)
		expect(sendWelcome.called).to.equal(false)
		expect(redirects).to.deep.equal(['/x/email-check'])
	})

	it('a failing enableEmailAccess still lands in the catch branch', async () => {
		const mw = createVerifyEmailRouter({
			userData4VerifyEmail: sinon.stub().resolves({ _id: new Types.ObjectId() }),
			assertVerifyEmailAllowed: sinon.stub().resolves(new Types.ObjectId()),
			enableEmailAccess: sinon.stub().rejects(new Error('write failed'))
		} as never)()
		const { ctx, redirects } = makeCtx()
		await mw(ctx)

		expect(redirects).to.deep.equal(['/x/error'])
	})

	it('a rejecting welcome mail after the commit does not undo the activation: still redirects to registration-done', async () => {
		// Real writer, fake model + mailer. updateOne commit first → account active, hash gone.
		// Welcome reject (APP_DOMAIN not http(s) → 500) must not reach catch → /x/error, no link left to retry.
		const uId = new Types.ObjectId()
		const updateOne = sinon.stub().resolves({ acknowledged: true, matchedCount: 1, modifiedCount: 1 })
		const sendWelcome = sinon.stub().rejects(new Error('Internal Server Error'))
		const enableEmailAccess = createEnableEmailAccess({ updateOne } as never, DEFAULT_VERIFY_EMAIL_PATHS, {
			sendWelcome
		} as never)

		const mw = createVerifyEmailRouter({
			userData4VerifyEmail: sinon.stub().resolves({ _id: uId }),
			assertVerifyEmailAllowed: sinon.stub().resolves(uId),
			enableEmailAccess
		} as never)()
		const { ctx, redirects } = makeCtx()
		await mw(ctx)

		expect(updateOne.calledOnce).to.equal(true)
		expect(sendWelcome.calledOnce).to.equal(true)
		expect(redirects).to.deep.equal(['/x/registration-done'])
	})
})

describe('routerVerifyEmail (UserBase-bound default)', () => {
	it('returns a middleware function', () => {
		expect(routerVerifyEmail()).to.be.a('function')
	})

	it('redirects to /x/error when the DB is unavailable', async () => {
		const mw = routerVerifyEmail()
		const { ctx, redirects } = makeCtx()
		// No DB conn → userData4VerifyEmail reject → catch redirect to /x/error
		await mw(ctx)
		expect(redirects).to.deep.equal(['/x/error'])
	})
})
