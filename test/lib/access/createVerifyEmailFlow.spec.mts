/**
 * Tests for lib/access/createVerifyEmailFlow.mts
 *
 * Same contract as createResetPwdFlow: whole chain driven against a model sharing no
 * field path with UserBase, every read, projection, write asserted against the map.
 *
 * Guards wired to the same model too — the disposal of an expired link must hit the caller's
 * collection, not `user`. A wrong hash never disposes of anything, whatever the count.
 */
import { createVerifyEmailFlow } from '../../../dist/lib/access/createVerifyEmailFlow.mjs'
import type { TAccessModel } from '@lib/access/accessPaths.mjs'
import { ALWAYS_MAIL } from '@lib/access/createMailThrottle.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'
import sinon from 'sinon'

import { fakeVerifyEmailMailer } from '../../helpers/fakeVerifyEmailMailer.mjs'
import { flushDetached } from '../../helpers/flushDetached.mjs'
import { STORED_A, TOKEN_A } from '../../helpers/tokenFixtures.mjs'

/** What mongo would receive: JSON drops the `trusted()` marker symbol mongoose puts on operator objects. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

const EMAIL = 'user@example.com'
// HASH = raw token from mailed link. STORED_A = row value (digest).
const HASH = TOKEN_A

/** Layout with no field in common with UserBase + 1 container path to clear. */
const PATHS = {
	email: 'mail',
	valid: 'verified',
	hash: 'verification.hash',
	dateLastReq: 'verification.dateLastReq',
	requestTimes: 'verification.requestTimes',
	newEmailTmp: 'verification.pending',
	deleted: 'flags.deleted',
	disabled: 'flags.disabled',
	verifyClear: ['verification'],
	emailChangeClear: ['verification']
}

// fake model: real Model type + stub members spec reads back
type TFakeModel = TAccessModel & {
	query: { selected: string }
	findOne: sinon.SinonStub
	find: sinon.SinonStub
	updateOne: sinon.SinonStub
	countDocuments: sinon.SinonStub
	deleteOne: sinon.SinonStub
}

function makeModel(doc: unknown, qty = 0) {
	const query = {
		selected: '',
		select(fields: string) {
			query.selected = fields
			return query
		},
		session: () => query,
		lean: () => Promise.resolve(doc),
		exec: () => Promise.resolve(doc)
	}
	// `find().select().limit().lean()` → rows, for the email-change lookup. No `sort`: resolver must not call one → TypeError if it does
	const findQuery = {
		select(fields: string) {
			query.selected = fields
			return findQuery
		},
		limit: () => findQuery,
		lean: () => Promise.resolve(doc === null ? [] : [doc])
	}
	// awaited directly by enableEmailAccess (reads matchedCount), through .exec() by the others
	const updateQuery = {
		session: () => updateQuery,
		exec: () => Promise.resolve({ modifiedCount: 1 }),
		matchedCount: 1,
		modifiedCount: 1
	}
	return {
		query,
		findOne: sinon.stub().returns(query),
		find: sinon.stub().returns(findQuery),
		updateOne: sinon.stub().returns(updateQuery),
		countDocuments: sinon.stub().resolves(qty),
		deleteOne: sinon.stub().resolves({ deletedCount: 1 })
	} as unknown as TFakeModel // deliberate: plain object stands in for Model
}

/** Stored doc, custom layout. */
function makeDoc(overrides: Record<string, unknown> = {}) {
	return {
		_id: new Types.ObjectId(),
		verified: false,
		verification: { hash: STORED_A, dateLastReq: new Date(), requestTimes: 1, pending: EMAIL },
		flags: { deleted: false, disabled: false },
		...overrides
	}
}

function makeCtx(email = EMAIL, hash = HASH) {
	const redirects: string[] = []
	return {
		ctx: { params: { email, hash }, redirect: (url: string) => redirects.push(url) } as never,
		redirects
	}
}

describe('createVerifyEmailFlow', () => {
	let sendWelcome: sinon.SinonStub
	let wrongHash: sinon.SinonStub
	let wrongHashNotice: sinon.SinonStub
	let hashReqTooOld: sinon.SinonStub
	let alreadyValid: sinon.SinonStub

	beforeEach(() => {
		sendWelcome = sinon.stub(SocketLabsLib.prototype, 'sendWelcome').resolves()
		wrongHash = sinon.stub(SocketLabsLib.prototype, 'wrongHash').resolves()
		wrongHashNotice = sinon.stub(SocketLabsLib.prototype, 'wrongHashNotice').resolves()
		hashReqTooOld = sinon.stub(SocketLabsLib.prototype, 'hashReqTooOld').resolves()
		alreadyValid = sinon.stub(SocketLabsLib.prototype, 'emailAlreadyValid').resolves()
	})

	afterEach(() => sinon.restore())

	it('exposes the whole chain', () => {
		const flow = createVerifyEmailFlow({ model: makeModel(null), paths: PATHS })

		for (const key of [
			'userData4VerifyEmail',
			'setEmailHash',
			'enableEmailAccess',
			'confirmNewEmail',
			'deleteUserByEmail',
			'incReqTimes',
			'assertVerifyEmailAllowed',
			'routerVerifyEmail'
		]) {
			expect(flow[key as keyof typeof flow]).to.be.a('function')
		}
		expect(flow.emailChangeHashVerify.resolve).to.be.a('function')
	})

	it('with no paths at all falls back to the UserBase layout', async () => {
		const model = makeModel(makeDoc())
		const flow = createVerifyEmailFlow({ model })

		await flow.userData4VerifyEmail(EMAIL)

		expect(model.findOne.calledOnceWithExactly({ 'login.email': EMAIL })).to.equal(true)
		expect(model.query.selected).to.equal(
			'_id account.email.hash account.email.valid account.email.dateLastReq account.email.requestTimes account.deleted account.disabled'
		)
	})

	describe('routerVerifyEmail', () => {
		it('happy path: reads and enables through the supplied paths', async () => {
			const model = makeModel(makeDoc())
			const flow = createVerifyEmailFlow({ model, paths: PATHS })
			const { ctx, redirects } = makeCtx()

			await flow.routerVerifyEmail()(ctx)

			expect(model.findOne.calledOnceWithExactly({ mail: EMAIL })).to.equal(true)
			expect(model.query.selected).to.equal(
				'_id verification.hash verified verification.dateLastReq verification.requestTimes flags.deleted flags.disabled'
			)

			const [, update] = model.updateOne.firstCall.args
			// container unset, not its members
			expect(update).to.deep.equal({ $set: { verified: true }, $unset: { verification: '' } })
			expect(sendWelcome.calledOnceWithExactly(EMAIL)).to.equal(true)
			expect(redirects).to.deep.equal(['/x/registration-done'])
		})

		it('a wrong hash bumps the strike counter on the custom path and never enables the account', async () => {
			const model = makeModel(makeDoc())
			const flow = createVerifyEmailFlow({ model, paths: PATHS })
			const { ctx, redirects } = makeCtx(EMAIL, 'wrong')

			await flow.routerVerifyEmail()(ctx)

			await flushDetached()

			const [, update] = model.updateOne.firstCall.args
			expect(update).to.deep.equal({ $inc: { 'verification.requestTimes': 1 } })
			// default mailer has the notice without a count → it is sent in place of wrongHash
			expect(wrongHashNotice.calledOnceWithExactly(EMAIL)).to.equal(true)
			expect(wrongHash.called).to.equal(false)
			expect(sendWelcome.called).to.equal(false)
			expect(redirects).to.deep.equal(['/x/email-check'])
		})

		it('SECURITY: a wrong hash at 5 strikes or more is counted but disposes of nothing, and the right hash still activates', async () => {
			const model = makeModel(makeDoc({ verification: { hash: STORED_A, dateLastReq: new Date(), requestTimes: 9 } }))
			const flow = createVerifyEmailFlow({ model, paths: PATHS })
			const wrong = makeCtx(EMAIL, 'wrong')

			await flow.routerVerifyEmail()(wrong.ctx)
			await flushDetached()

			// strike counted, row kept, no mail at strike 10 (cap 5), no tooMuch notice
			expect(plain(model.updateOne.firstCall.args[1])).to.deep.equal({ $inc: { 'verification.requestTimes': 1 } })
			expect(model.deleteOne.called).to.equal(false)
			expect(wrongHashNotice.called).to.equal(false)
			expect(wrong.redirects).to.deep.equal(['/x/email-check'])

			const right = makeCtx()
			await flow.routerVerifyEmail()(right.ctx)

			expect(right.redirects).to.deep.equal(['/x/registration-done'])
			expect(model.deleteOne.called).to.equal(false)
		})

		it('a link older than 3 days deletes the pending account', async () => {
			const old = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)
			const model = makeModel(makeDoc({ verification: { hash: STORED_A, dateLastReq: old, requestTimes: 1 } }))
			const flow = createVerifyEmailFlow({ model, paths: PATHS })
			const { ctx } = makeCtx()

			await flow.routerVerifyEmail()(ctx)

			await flushDetached()

			expect(hashReqTooOld.calledOnceWithExactly(EMAIL)).to.equal(true)
			// reason 'expired' → delete only a row still unverified and still last requested before the cutoff
			expect(model.deleteOne.calledOnce).to.equal(true)
			const filter = model.deleteOne.firstCall.args[0] as Record<string, unknown>
			expect(Object.keys(filter)).to.deep.equal(['mail', 'verified', 'verification.dateLastReq'])
			expect(plain(filter['verified'])).to.deep.equal({ $ne: true })
			expect((filter['verification.dateLastReq'] as { $lt: Date }).$lt).to.be.instanceOf(Date)
			expect(sendWelcome.called).to.equal(false)
		})

		it('an unknown address redirects to the generic check page and enables nothing', async () => {
			const model = makeModel(null)
			const flow = createVerifyEmailFlow({ model, paths: PATHS })
			const { ctx, redirects } = makeCtx()

			await flow.routerVerifyEmail()(ctx)

			expect(model.updateOne.called).to.equal(false)
			// same answer as every other rejection — router never say which one
			expect(redirects).to.deep.equal(['/x/email-check'])
		})
	})

	describe('emailChangeHashVerify', () => {
		it('accepts a free address: writes the custom email path and clears the container', async () => {
			const model = makeModel(makeDoc(), 0)
			const flow = createVerifyEmailFlow({ model, paths: PATHS })

			const ret = await flow.emailChangeHashVerify.resolve(null, { email: EMAIL, hash: HASH })

			expect(ret).to.equal(true)
			expect(model.find.calledOnceWithExactly({ 'verification.pending': EMAIL })).to.equal(true)
			expect(model.query.selected).to.equal(
				'_id verification.hash verification.dateLastReq verification.requestTimes flags.deleted flags.disabled'
			)
			expect(model.countDocuments.calledOnceWithExactly({ mail: EMAIL })).to.equal(true)

			const [, update] = model.updateOne.firstCall.args
			expect(update).to.deep.equal({ $set: { mail: EMAIL }, $unset: { verification: '' } })
		})

		it('refuses when the address got taken meanwhile', async () => {
			const model = makeModel(makeDoc(), 1)
			const flow = createVerifyEmailFlow({ model, paths: PATHS })

			expect(await flow.emailChangeHashVerify.resolve(null, { email: EMAIL, hash: HASH })).to.equal(false)
			expect(model.updateOne.called).to.equal(false)
		})

		it('a wrong hash bumps the strike counter on the custom path', async () => {
			const model = makeModel(makeDoc())
			const flow = createVerifyEmailFlow({ model, paths: PATHS })

			expect(await flow.emailChangeHashVerify.resolve(null, { email: EMAIL, hash: 'wrong' })).to.equal(false)
			await flushDetached()

			const [, update] = model.updateOne.firstCall.args
			expect(update).to.deep.equal({ $inc: { 'verification.requestTimes': 1 } })
			// stored counter 1 + this attempt = strike 2
			expect(wrongHash.calledOnceWithExactly(EMAIL, 2)).to.equal(true)
		})
	})

	describe('onAbandon', () => {
		// Abandonment guard hard-coded deleteOne. For a row other collections hang off
		// that is data loss, no cascade to undo it — and the returned flow member could not
		// change it: the guard had already closed over the internal writer.
		// Only the expired link disposes now → doc = link 4 days old, 1 strike.
		const staleDoc = () =>
			makeDoc({ verification: { hash: STORED_A, dateLastReq: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000), requestTimes: 1 } })

		it("defaults to 'delete', unchanged from before the option existed", async () => {
			const model = makeModel(staleDoc())
			const flow = createVerifyEmailFlow({ model, paths: PATHS, mailer: fakeVerifyEmailMailer() })

			await flow.routerVerifyEmail()(makeCtx().ctx)

			expect(model.deleteOne.calledOnce).to.equal(true)
			expect((model.deleteOne.firstCall.args[0] as Record<string, unknown>)['mail']).to.equal(EMAIL)
		})

		it("'soft-delete' writes the deleted path and never calls deleteOne", async () => {
			const model = makeModel(staleDoc())
			const flow = createVerifyEmailFlow({
				model,
				paths: PATHS,
				onAbandon: 'soft-delete',
				mailer: fakeVerifyEmailMailer()
			})
			const { ctx, redirects } = makeCtx()

			await flow.routerVerifyEmail()(ctx)

			expect(model.deleteOne.called).to.equal(false)
			expect(model.updateOne.calledOnce).to.equal(true)
			expect(model.updateOne.firstCall.args[1]).to.deep.equal({ $set: { 'flags.deleted': true } })
			// same conditional filter as the hard delete: only a row still unverified, still last requested before the cutoff
			const filter = model.updateOne.firstCall.args[0] as Record<string, unknown>
			expect(Object.keys(filter)).to.deep.equal(['mail', 'verified', 'verification.dateLastReq'])
			expect(plain(filter['verified'])).to.deep.equal({ $ne: true })
			expect((filter['verification.dateLastReq'] as { $lt: Date }).$lt).to.be.instanceOf(Date)
			// disposal policy never decide whether the link is honoured
			expect(redirects).to.deep.equal(['/x/email-check'])
		})

		it("'soft-delete' with a deletedValue factory stores a timestamp rather than a boolean", async () => {
			const model = makeModel(staleDoc())
			const stamp = new Date('2026-03-03T00:00:00.000Z')
			const flow = createVerifyEmailFlow({
				model,
				paths: PATHS,
				onAbandon: 'soft-delete',
				deletedValue: () => stamp,
				mailer: fakeVerifyEmailMailer()
			})

			await flow.routerVerifyEmail()(makeCtx().ctx)

			expect(model.updateOne.firstCall.args[1]).to.deep.equal({ $set: { 'flags.deleted': stamp } })
		})

		it("'keep' disposes of nothing but still refuses the link", async () => {
			const model = makeModel(staleDoc())
			const flow = createVerifyEmailFlow({ model, paths: PATHS, onAbandon: 'keep', mailer: fakeVerifyEmailMailer() })
			const { ctx, redirects } = makeCtx()

			await flow.routerVerifyEmail()(ctx)

			expect(model.deleteOne.called).to.equal(false)
			expect(model.updateOne.called).to.equal(false)
			expect(redirects).to.deep.equal(['/x/email-check'])
		})

		it('an explicit deleteUserByEmail wins over onAbandon, and is what the guards actually call', async () => {
			const model = makeModel(staleDoc())
			const custom = sinon.stub().resolves()
			const flow = createVerifyEmailFlow({
				model,
				paths: PATHS,
				onAbandon: 'soft-delete',
				deleteUserByEmail: custom as never,
				mailer: fakeVerifyEmailMailer()
			})

			await flow.routerVerifyEmail()(makeCtx().ctx)

			expect(custom.calledOnceWithExactly(EMAIL, 'expired')).to.equal(true)
			expect(model.deleteOne.called).to.equal(false)
			expect(model.updateOne.called).to.equal(false)
			// Returned member = the same writer the guards hold → report the policy in force,
			// not a second ignored copy.
			expect(flow.deleteUserByEmail).to.equal(custom)
		})

		it('the returned deleteUserByEmail is the writer the guards run, not a separate default', async () => {
			const model = makeModel(staleDoc())
			const flow = createVerifyEmailFlow({ model, paths: PATHS, onAbandon: 'soft-delete', mailer: fakeVerifyEmailMailer() })

			await flow.deleteUserByEmail(EMAIL)

			// soft-delete, like the guard path above — not the hard delete of the old internal writer
			expect(model.deleteOne.called).to.equal(false)
			expect(model.updateOne.calledOnceWith({ mail: EMAIL })).to.equal(true)
		})
	})

	describe('mailer and mailThrottle', () => {
		it('routes every guard notification through an injected mailer', async () => {
			const mailer = fakeVerifyEmailMailer()
			const model = makeModel(makeDoc({ verified: true }))
			const flow = createVerifyEmailFlow({ model, paths: PATHS, mailer })

			await flow.routerVerifyEmail()(makeCtx().ctx)
			await flushDetached()

			expect(mailer.emailAlreadyValid.calledOnceWithExactly(EMAIL)).to.equal(true)
			// nothing reach the real client
			expect(sendWelcome.called).to.equal(false)
		})

		it('debounces a repeated notification by default', async () => {
			const model = makeModel(makeDoc({ verified: true }))
			const flow = createVerifyEmailFlow({ model, paths: PATHS })

			await flow.routerVerifyEmail()(makeCtx().ctx)
			await flow.routerVerifyEmail()(makeCtx().ctx)
			await flushDetached()

			// Same address, same template, same window: the 2nd GET must not mail the owner
			// again. Unauthenticated callers used to get 1 mail per request, unbounded.
			expect(alreadyValid.calledOnce).to.equal(true)
		})

		it('a per-flow throttle is not shared between flows', async () => {
			const first = createVerifyEmailFlow({ model: makeModel(makeDoc({ verified: true })), paths: PATHS })
			const second = createVerifyEmailFlow({ model: makeModel(makeDoc({ verified: true })), paths: PATHS })

			await first.routerVerifyEmail()(makeCtx().ctx)
			await second.routerVerifyEmail()(makeCtx().ctx)
			await flushDetached()

			expect(alreadyValid.calledTwice).to.equal(true)
		})

		it('mailThrottle: ALWAYS_MAIL restores one mail per request', async () => {
			const model = makeModel(makeDoc({ verified: true }))
			const flow = createVerifyEmailFlow({ model, paths: PATHS, mailThrottle: ALWAYS_MAIL })

			await flow.routerVerifyEmail()(makeCtx().ctx)
			await flow.routerVerifyEmail()(makeCtx().ctx)
			await flushDetached()

			expect(alreadyValid.calledTwice).to.equal(true)
		})
	})

	describe('setEmailHash', () => {
		it('writes hash, counter and date on the supplied paths', async () => {
			const model = makeModel(null)
			const flow = createVerifyEmailFlow({ model, paths: PATHS })
			const uId = new Types.ObjectId()

			const hash = await flow.setEmailHash(null as never, uId)

			expect(hash).to.be.a('string')
			const [filter, update, opts] = model.updateOne.firstCall.args
			expect(filter).to.deep.equal({ _id: uId })
			// SECURITY: row hold digest of returned (mailed) token, never token itself
			expect(update.$set['verification.hash']).to.equal(tokenDigest(hash))
			expect(update.$set['verification.hash']).to.not.equal(hash)
			expect(update.$set['verification.requestTimes']).to.equal(1)
			expect(update.$set['verification.dateLastReq']).to.be.instanceOf(Date)
			expect(opts.runValidators).to.equal(true)
		})
	})
})
