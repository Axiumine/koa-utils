/**
 * Tests for graphQL/schema/mutations/signUp.mts
 *
 * signUp import: userExist (via UserBase.findOne), registerNewUser (via UserBase.create +
 * encryptPassword/bcrypt.hash), SocketLabsLib, mongoose.startSession.
 * Local ESM named exports non-stubbable → stub the underlying Mongoose model methods + the
 * bcrypt default import.
 */
import { signUp } from '../../../../dist/graphQL/schema/mutations/signUp.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { defaultVerifyEmailMailer } from '@lib/access/verifyEmailMailer.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import mongoose from 'mongoose'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { probeSentry } from '../../../helpers/sentryProbe.mjs'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Return a minimal mongoose-session-like double */
function makeSession() {
	const session = {
		withTransaction: async (fn: () => Promise<void>) => { await fn() },
		endSession: sinon.stub().resolves()
	}
	return session
}

/**
 * Session double logging each phase in `events`. fn run `attempts` times (transient-retry sim),
 * 'commit' logged once after last run → order of mail vs commit observable.
 */
function makeLoggedSession(events: string[], attempts = 1) {
	return {
		withTransaction: async (fn: () => Promise<void>) => {
			for (let i = 0; i < attempts; i++) {
				events.push('begin')
				await fn()
			}
			events.push('commit')
		},
		endSession: sinon.stub().resolves()
	}
}

/** Return a chainable query double resolving to `value` */
function makeQuery(value: unknown) {
	const q = {
		select: () => q,
		session: () => q,
		lean: () => Promise.resolve(value),
		exec: () => Promise.resolve(value)
	}
	return q
}

// ---------------------------------------------------------------------------

describe('signUp — resolve (deep stubs)', () => {
	let startSessionStub: sinon.SinonStub
	let findOneStub: sinon.SinonStub
	let createStub: sinon.SinonStub
	let emailAlreadyValidStub: sinon.SinonStub
	let sendEmailVerifyStub: sinon.SinonStub

	beforeEach(async () => {
		// default import → configurable → sinon can stub it
		startSessionStub = sinon.stub(mongoose, 'startSession').resolves(makeSession() as never)
		findOneStub = sinon.stub(UserBase, 'findOne')
		createStub = sinon.stub(UserBase, 'create').resolves([] as never)
		emailAlreadyValidStub = sinon.stub(SocketLabsLib.prototype, 'emailAlreadyValid').resolves()
		sendEmailVerifyStub = sinon.stub(SocketLabsLib.prototype, 'sendEmailVerify').resolves(true)

		// bcrypt.hash used inside encryptPassword (CJS default import — stubbable)
		const bcrypt = (await import('@node-rs/bcrypt')).default
		sinon.stub(bcrypt, 'hash').resolves('$hashed$')
	})

	afterEach(() => {
		sinon.restore()
	})

	it('happy path: new user → returns true, creates user, sends verify email', async () => {
		// userExist: findOne return null → uExist = false
		findOneStub.returns(makeQuery(null))

		const result = await signUp.resolve(null, { email: 'New@Test.com', password: 'validpass12' })

		expect(result).to.equal(true)
		expect(createStub.calledOnce).to.equal(true)
		expect(sendEmailVerifyStub.calledOnce).to.equal(true)
		// email lowercased + trimmed
		expect(sendEmailVerifyStub.firstCall.args[0]).to.equal('new@test.com')
		expect(emailAlreadyValidStub.called).to.equal(false)
		// Session must be closed on the SUCCESS path too, not only when the transaction throws.
		// Moving endSession() out of `finally` into `catch` leak a mongoose ClientSession on every
		// successful call, and the error-path test still pass because tryCatchRethrow always throws.
		const session = (await startSessionStub.returnValues[0]) as { endSession: sinon.SinonStub }
		expect(session.endSession.called, 'session must be ended on the success path').to.equal(true)
	})

	it('existing user → throws 409 Conflict and sends emailAlreadyValid email', async () => {
		// userExist: findOne return a doc → uExist = true
		findOneStub.returns(makeQuery({ _id: 'uid1' }))

		await expectGraphQLErrorAsync(
			() => signUp.resolve(null, { email: 'exists@test.com', password: 'validpass12' }),
			409,
			'Conflict'
		)

		expect(emailAlreadyValidStub.calledOnce).to.equal(true)
		expect(createStub.called).to.equal(false)
	})

	it('endSession called even when inner transaction throws', async () => {
		const session = makeSession()
		startSessionStub.resolves(session as never)
		findOneStub.returns(makeQuery({ _id: 'uid1' }))

		await expectGraphQLErrorAsync(
			() => signUp.resolve(null, { email: 'x@x.com', password: 'validpass12' }),
			409,
			'Conflict'
		)

		expect((session.endSession as sinon.SinonStub).calledOnce).to.equal(true)
	})

	describe('verification mail', () => {
		// hash stored by nth create() call = hash mailed by that attempt
		const storedHash = (call: number) =>
			(createStub.getCall(call).args[0] as { account: { email: { hash: string } } }[])[0]!.account.email.hash

		it('is sent after the transaction commits, never inside it', async () => {
			const events: string[] = []
			startSessionStub.resolves(makeLoggedSession(events) as never)
			findOneStub.returns(makeQuery(null))
			createStub.callsFake(async () => {
				events.push('create')
				return [] as never
			})
			sendEmailVerifyStub.callsFake(async () => {
				events.push('send')
				return true
			})

			await signUp.resolve(null, { email: 'order@a10.test', password: 'validpass12' })

			expect(events).to.deep.equal(['begin', 'create', 'commit', 'send'])
		})

		it('is sent once, with the hash of the attempt that committed, when the transaction is retried', async () => {
			startSessionStub.resolves(makeLoggedSession([], 2) as never)
			findOneStub.returns(makeQuery(null))

			await signUp.resolve(null, { email: 'retry@a10.test', password: 'validpass12' })

			expect(createStub.callCount).to.equal(2)
			expect(storedHash(0)).to.not.equal(storedHash(1))
			expect(sendEmailVerifyStub.calledOnce).to.equal(true)
			// SECURITY: row hold digest, mail carry raw token of committed attempt
			const [to, mailed] = sendEmailVerifyStub.firstCall.args as [string, string]
			expect(to).to.equal('retry@a10.test')
			expect(mailed).to.match(/^[0-9a-v]{50}$/)
			expect(tokenDigest(mailed)).to.equal(storedHash(1))
			expect(mailed).to.not.equal(storedHash(1))
		})

		it('is not sent when the transaction fails', async () => {
			findOneStub.returns(makeQuery(null))
			createStub.rejects(new Error('db down'))

			await expectGraphQLErrorAsync(
				() => signUp.resolve(null, { email: 'dbdown@a10.test', password: 'validpass12' }),
				500,
				'Internal Server Error'
			)

			expect(sendEmailVerifyStub.called).to.equal(false)
		})

		it('is not sent, and signUp still answers true, when the transaction ends without having run its callback', async () => {
			// no hash exists → nothing to mail
			startSessionStub.resolves({ withTransaction: async () => undefined, endSession: sinon.stub().resolves() } as never)

			const result = await signUp.resolve(null, { email: 'norun@a10.test', password: 'validpass12' })

			expect(result).to.equal(true)
			expect(sendEmailVerifyStub.called).to.equal(false)
		})

		it('reports to Sentry, and signUp still answers true, when the send resolves false', async () => {
			findOneStub.returns(makeQuery(null))
			sendEmailVerifyStub.resolves(false)
			let result: unknown

			const events = await probeSentry(async () => {
				result = await signUp.resolve(null, { email: 'false@a10.test', password: 'validpass12' })
			})

			expect(result).to.equal(true)
			expect(createStub.calledOnce).to.equal(true)
			expect(events).to.deep.equal([
				{ message: '[signUp] verification mail not sent', level: 'error', exceptionMessage: undefined }
			])
		})

		it('reports to Sentry, and signUp still answers true, when the send rejects', async () => {
			findOneStub.returns(makeQuery(null))
			sendEmailVerifyStub.rejects(new Error('smtp down'))
			let result: unknown

			const events = await probeSentry(async () => {
				result = await signUp.resolve(null, { email: 'reject@a10.test', password: 'validpass12' })
			})

			expect(result).to.equal(true)
			expect(events).to.deep.equal([{ message: undefined, level: 'error', exceptionMessage: 'smtp down' }])
		})

		for (const domain of ['javascript:alert(1)', 'example.com']) {
			it(`commits the account, reports to Sentry and answers true when APP_DOMAIN is unusable (${domain}), real SocketLabsLib`, async () => {
				// documented change: bad APP_DOMAIN → row stays, signUp true, failure only in Sentry. Before: 500 + rollback.
				// Real sendEmailVerify, not stub → link builder reject on base check before any send. Later A-10 policy change must trip this.
				sendEmailVerifyStub.restore()
				findOneStub.returns(makeQuery(null))
				const savedDomain = process.env['APP_DOMAIN']
				process.env['APP_DOMAIN'] = domain
				let result: unknown

				let events: Awaited<ReturnType<typeof probeSentry>>
				try {
					events = await probeSentry(async () => {
						result = await signUp.resolve(null, { email: 'baddomain@a10.test', password: 'validpass12' })
					})
				} finally {
					if (savedDomain === undefined) {
						delete process.env['APP_DOMAIN']
					} else {
						process.env['APP_DOMAIN'] = savedDomain
					}
				}

				expect(result).to.equal(true)
				expect(createStub.calledOnce).to.equal(true)
				expect(events).to.deep.equal([{ message: undefined, level: 'error', exceptionMessage: 'Internal Server Error' }])
			})
		}

		it('reports nothing when the send succeeds', async () => {
			findOneStub.returns(makeQuery(null))

			const events = await probeSentry(async () => {
				await signUp.resolve(null, { email: 'ok@a10.test', password: 'validpass12' })
			})

			expect(events).to.deep.equal([])
		})
	})

	describe('"already valid" notice', () => {
		// default mailer debounce = process-wide → each spec own address
		it('SECURITY: a registered address is mailed once per window however often signUp is called, and every call still answers 409', async () => {
			findOneStub.returns(makeQuery({ _id: 'uid1' }))

			for (let i = 0; i < 3; i++) {
				await expectGraphQLErrorAsync(
					() => signUp.resolve(null, { email: 'victim@a09.test', password: 'validpass12' }),
					409,
					'Conflict'
				)
			}

			expect(emailAlreadyValidStub.calledOnce).to.equal(true)
			expect(emailAlreadyValidStub.firstCall.args[0]).to.equal('victim@a09.test')
			expect(createStub.called).to.equal(false)
		})

		it('SECURITY: case and whitespace variants of one registered address share one notice, every call answers 409', async () => {
			findOneStub.returns(makeQuery({ _id: 'uid1' }))

			// key = normalised addr → variant no extra window
			for (const email of ['Variant@A09.test', 'VARIANT@a09.TEST', ' variant@a09.test\t', 'variant@a09.test']) {
				await expectGraphQLErrorAsync(() => signUp.resolve(null, { email, password: 'validpass12' }), 409, 'Conflict')
			}

			expect(emailAlreadyValidStub.args).to.deep.equal([['variant@a09.test']])
		})

		it('docs advice: stubbing defaultVerifyEmailMailer.emailAlreadyValid bypasses the debounce, signUp reads it at call time', async () => {
			// lib-access.md tell consumer spec: repeat signUp same addr → stub this method, not SocketLabsLib. Pin it.
			const mailerStub = sinon.stub(defaultVerifyEmailMailer, 'emailAlreadyValid').resolves()
			findOneStub.returns(makeQuery({ _id: 'uid1' }))

			for (let i = 0; i < 2; i++) {
				await expectGraphQLErrorAsync(
					() => signUp.resolve(null, { email: 'stubbed@a09.test', password: 'validpass12' }),
					409,
					'Conflict'
				)
			}

			expect(mailerStub.args).to.deep.equal([['stubbed@a09.test'], ['stubbed@a09.test']])
			expect(emailAlreadyValidStub.called).to.equal(false)
		})

		it('SECURITY: the debounce is per address, a second registered address is mailed on its own', async () => {
			findOneStub.returns(makeQuery({ _id: 'uid1' }))

			for (const email of ['one@a09.test', 'two@a09.test', 'one@a09.test', 'two@a09.test']) {
				await expectGraphQLErrorAsync(() => signUp.resolve(null, { email, password: 'validpass12' }), 409, 'Conflict')
			}

			expect(emailAlreadyValidStub.args).to.deep.equal([['one@a09.test'], ['two@a09.test']])
		})
	})

	describe('email check', () => {
		const wrongFormat = [
			['no @', 'john.gmail.com'],
			['space inside', 'a b@example.com'],
			['two @', 'a@b@example.com'],
			['empty local part', '@example.com'],
			['empty domain', 'john@'],
			['control character', 'x\u0007y@example.com']
		] as const

		for (const [label, email] of wrongFormat) {
			it(`rejects an address with ${label} with 400 before any session or insert`, async () => {
				await expectGraphQLErrorAsync(
					() => signUp.resolve(null, { email, password: 'validpass12' }),
					400,
					'Bad Request',
					'Email format is invalid'
				)

				expect(startSessionStub.called).to.equal(false)
				expect(createStub.called).to.equal(false)
				expect(sendEmailVerifyStub.called).to.equal(false)
			})
		}

		it('SECURITY: rejects a lone surrogate with 400 instead of a 500 from the link builder', async () => {
			await expectGraphQLErrorAsync(
				() => signUp.resolve(null, { email: '\ud800@example.com', password: 'validpass12' }),
				400,
				'Bad Request',
				'Email contains invalid characters'
			)

			expect(startSessionStub.called).to.equal(false)
			expect(createStub.called).to.equal(false)
		})

		it('checks the address before the password', async () => {
			await expectGraphQLErrorAsync(
				() => signUp.resolve(null, { email: 'john.gmail.com', password: 'short' }),
				400,
				'Bad Request',
				'Email format is invalid'
			)
		})

		for (const email of ['a#b@example.com', "o'brien&co@example.com", 'john+tag@gmail.com', 'a/b@example.com', 'a?b@example.com']) {
			it(`accepts the legal address ${email}`, async () => {
				findOneStub.returns(makeQuery(null))

				const result = await signUp.resolve(null, { email, password: 'validpass12' })

				expect(result).to.equal(true)
				expect(sendEmailVerifyStub.firstCall.args[0]).to.equal(email)
			})
		}
	})
})
