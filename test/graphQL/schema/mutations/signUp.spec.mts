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

// real method, read at load → before any spec stub it. A spec that need the real lib behind the stub call it
const REAL_SEND_EMAIL_VERIFY = SocketLabsLib.prototype.sendEmailVerify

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

/** Row as the reader sees it (lean, projection of 3 paths): confirmed / flags set by overrides */
function makeRow(over: { valid?: unknown; disabled?: unknown; deleted?: unknown } = {}) {
	const { valid, disabled, deleted } = over
	return {
		_id: 'uid1',
		account: {
			email: { ...(valid === undefined ? {} : { valid }) },
			...(disabled === undefined ? {} : { disabled }),
			...(deleted === undefined ? {} : { deleted })
		}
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
	let registrationPendingStub: sinon.SinonStub
	let sendEmailVerifyStub: sinon.SinonStub
	let bcryptHashStub: sinon.SinonStub
	let savedDomain: string | undefined

	beforeEach(async () => {
		// signUp check APP_DOMAIN before any write → every spec need a good one, whatever the env file hold
		savedDomain = process.env['APP_DOMAIN']
		process.env['APP_DOMAIN'] = 'https://test.example.com'

		// default import → configurable → sinon can stub it
		startSessionStub = sinon.stub(mongoose, 'startSession').resolves(makeSession() as never)
		findOneStub = sinon.stub(UserBase, 'findOne')
		createStub = sinon.stub(UserBase, 'create').resolves([] as never)
		emailAlreadyValidStub = sinon.stub(SocketLabsLib.prototype, 'emailAlreadyValid').resolves()
		registrationPendingStub = sinon.stub(SocketLabsLib.prototype, 'registrationPending').resolves()
		sendEmailVerifyStub = sinon.stub(SocketLabsLib.prototype, 'sendEmailVerify').resolves(true)

		// bcrypt.hash used inside encryptPassword (CJS default import — stubbable)
		const bcrypt = (await import('@node-rs/bcrypt')).default
		bcryptHashStub = sinon.stub(bcrypt, 'hash').resolves('$hashed$')
	})

	afterEach(() => {
		sinon.restore()
		if (savedDomain === undefined) delete process.env['APP_DOMAIN']
		else process.env['APP_DOMAIN'] = savedDomain
	})

	it('happy path: new user → returns true, creates user, sends verify email', async () => {
		// reader: findOne return null → no row → create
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

	it('existing confirmed user → throws 409 Conflict and sends emailAlreadyValid email', async () => {
		// reader: findOne return a confirmed row → "already valid" notice, then 409
		findOneStub.returns(makeQuery(makeRow({ valid: true })))

		await expectGraphQLErrorAsync(
			() => signUp.resolve(null, { email: 'exists@test.com', password: 'validpass12' }),
			409,
			'Conflict'
		)

		expect(emailAlreadyValidStub.calledOnce).to.equal(true)
		expect(registrationPendingStub.called).to.equal(false)
		expect(createStub.called).to.equal(false)
	})

	it('endSession called even when the address is taken', async () => {
		const session = makeSession()
		startSessionStub.resolves(session as never)
		findOneStub.returns(makeQuery(makeRow({ valid: true })))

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

		it('reports nothing when the send succeeds', async () => {
			findOneStub.returns(makeQuery(null))

			const events = await probeSentry(async () => {
				await signUp.resolve(null, { email: 'ok@a10.test', password: 'validpass12' })
			})

			expect(events).to.deep.equal([])
		})

		// decision U-MINOR: keep both. Exception (from the mail lib, cause, no signUp context) + message (names signUp, no cause).
		// Dropping either loses what the other cannot say. Stub `false` give 1 event only → real lib send needed to see 2.
		it('keeps both Sentry events when the real mail library fails: its exception first, then the signUp message', async () => {
			findOneStub.returns(makeQuery(null))
			sendEmailVerifyStub.callsFake(function (this: SocketLabsLib, ...args: Parameters<SocketLabsLib['sendEmailVerify']>) {
				;(this as unknown as { client: unknown }).client = { send: sinon.stub().rejects(new Error('provider refused')) }
				return REAL_SEND_EMAIL_VERIFY.apply(this, args)
			})
			let result: unknown

			const events = await probeSentry(async () => {
				result = await signUp.resolve(null, { email: 'both@a10.test', password: 'validpass12' })
			})

			expect(result).to.equal(true)
			expect(events).to.deep.equal([
				{ message: undefined, level: 'error', exceptionMessage: 'provider refused' },
				{ message: '[signUp] verification mail not sent', level: 'error', exceptionMessage: undefined }
			])
		})
	})

	describe('"already valid" notice', () => {
		// default mailer debounce = process-wide → each spec own address
		it('SECURITY: a registered address is mailed once per window however often signUp is called, and every call still answers 409', async () => {
			findOneStub.returns(makeQuery(makeRow({ valid: true })))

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
			findOneStub.returns(makeQuery(makeRow({ valid: true })))

			// key = normalised addr → variant no extra window
			for (const email of ['Variant@A09.test', 'VARIANT@a09.TEST', ' variant@a09.test\t', 'variant@a09.test']) {
				await expectGraphQLErrorAsync(() => signUp.resolve(null, { email, password: 'validpass12' }), 409, 'Conflict')
			}

			expect(emailAlreadyValidStub.args).to.deep.equal([['variant@a09.test']])
		})

		it('docs advice: stubbing defaultVerifyEmailMailer.emailAlreadyValid bypasses the debounce, signUp reads it at call time', async () => {
			// lib-access.md tell consumer spec: repeat signUp same addr → stub this method, not SocketLabsLib. Pin it.
			const mailerStub = sinon.stub(defaultVerifyEmailMailer, 'emailAlreadyValid').resolves()
			findOneStub.returns(makeQuery(makeRow({ valid: true })))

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
			findOneStub.returns(makeQuery(makeRow({ valid: true })))

			for (const email of ['one@a09.test', 'two@a09.test', 'one@a09.test', 'two@a09.test']) {
				await expectGraphQLErrorAsync(() => signUp.resolve(null, { email, password: 'validpass12' }), 409, 'Conflict')
			}

			expect(emailAlreadyValidStub.args).to.deep.equal([['one@a09.test'], ['two@a09.test']])
		})
	})

	// A-19: signUp never change an existing row. Taken address → 409 always. Notice by what the row is.
	describe('taken address: which notice, and what never happens', () => {
		const EXPECT_409 = (email: string) =>
			expectGraphQLErrorAsync(() => signUp.resolve(null, { email, password: 'validpass12' }), 409, 'Conflict')

		// default mailer debounce = process-wide, per notice kind + address → each spec own address (a19.test)
		for (const [label, row, kind] of [
			['confirmed', makeRow({ valid: true }), 'confirmed'],
			['unconfirmed and disabled', makeRow({ valid: false, disabled: true }), 'confirmed'],
			['unconfirmed and deleted (true)', makeRow({ valid: false, deleted: true }), 'confirmed'],
			['unconfirmed and deleted (a Date tombstone)', makeRow({ valid: false, deleted: new Date() }), 'confirmed'],
			['unconfirmed, disabled is the legacy string "false" (truthy, read raw, never coerced)', makeRow({ valid: false, disabled: 'false' }), 'confirmed'],
			['confirmed and disabled', makeRow({ valid: true, disabled: true }), 'confirmed'],
			['unconfirmed, no flag', makeRow({ valid: false }), 'pending'],
			['unconfirmed, flags false', makeRow({ valid: false, disabled: false, deleted: false }), 'pending'],
			['no valid field at all', makeRow({}), 'pending'],
			['no account at all', { _id: 'uid1' }, 'pending']
		] as const) {
			it(`${label} → 409, the ${kind === 'confirmed' ? '"already valid"' : '"not confirmed yet"'} notice, nothing written`, async () => {
				// resolver lower-cases the address → lower-case here too
				const email = `${kind}-${label.replace(/\W+/g, '-')}@a19.test`.toLowerCase()
				findOneStub.returns(makeQuery(row))

				await EXPECT_409(email)

				expect(emailAlreadyValidStub.args).to.deep.equal(kind === 'confirmed' ? [[email]] : [])
				expect(registrationPendingStub.args).to.deep.equal(kind === 'pending' ? [[email]] : [])
				// no row written: no insert, no hash, no bcrypt, no activation mail
				expect(createStub.called).to.equal(false)
				expect(bcryptHashStub.called).to.equal(false)
				expect(sendEmailVerifyStub.called).to.equal(false)
			})
		}

		it('reads the row by address with a projection of the three paths it judges, inside the session', async () => {
			const query = makeQuery(makeRow({ valid: true }))
			const sessionSpy = sinon.spy(query, 'session')
			findOneStub.returns(query)

			await EXPECT_409('projection@a19.test')

			expect(findOneStub.firstCall.args).to.deep.equal([
				{ 'login.email': 'projection@a19.test' },
				'_id account.email.valid account.disabled account.deleted'
			])
			expect(sessionSpy.calledOnce).to.equal(true)
		})

		it('SECURITY: the notice of an unconfirmed row never leaves the notice of a confirmed one unsent, and each has its own window', async () => {
			const email = 'windows@a19.test'

			findOneStub.returns(makeQuery(makeRow({ valid: false })))
			await EXPECT_409(email)
			await EXPECT_409(email)
			findOneStub.returns(makeQuery(makeRow({ valid: true })))
			await EXPECT_409(email)

			// pending: debounced to one per window; the confirmed notice is its own kind, so its first still goes out
			expect(registrationPendingStub.args).to.deep.equal([[email]])
			expect(emailAlreadyValidStub.args).to.deep.equal([[email]])
		})

		it('SECURITY: case and whitespace variants of an unconfirmed address share one notice, every call answers 409', async () => {
			findOneStub.returns(makeQuery(makeRow({ valid: false })))

			for (const email of ['Pend@A19.test', 'PEND@a19.TEST', ' pend@a19.test\t']) {
				await EXPECT_409(email)
			}

			expect(registrationPendingStub.args).to.deep.equal([['pend@a19.test']])
		})

		it('the notice goes out after the transaction ended and the session was closed, then the 409', async () => {
			const events: string[] = []
			startSessionStub.resolves({
				...makeLoggedSession(events),
				endSession: sinon.stub().callsFake(async () => void events.push('end'))
			} as never)
			findOneStub.returns(makeQuery(makeRow({ valid: false })))
			registrationPendingStub.callsFake(async () => void events.push('notice'))

			await EXPECT_409('order@a19.test')

			expect(events).to.deep.equal(['begin', 'commit', 'end', 'notice'])
		})

		for (const [label, row, stub] of [
			['unconfirmed', makeRow({ valid: false }), () => registrationPendingStub],
			['confirmed', makeRow({ valid: true }), () => emailAlreadyValidStub]
		] as const) {
			it(`SECURITY: a mailer that rejects (${label} address) still ends in 409, never a 500, and goes to Sentry only`, async () => {
				stub().rejects(new Error('smtp down'))
				findOneStub.returns(makeQuery(row))
				const events = await probeSentry(async () => {
					await EXPECT_409(`reject-${label}@a19.test`)
				})

				expect(events).to.deep.equal([{ message: undefined, level: 'error', exceptionMessage: 'smtp down' }])
			})

			it(`SECURITY: a mailer that throws before it returns a promise (${label} address) still ends in 409`, async () => {
				stub().throws(new Error('ctor refused'))
				findOneStub.returns(makeQuery(row))

				const events = await probeSentry(async () => {
					await EXPECT_409(`throw-${label}@a19.test`)
				})

				expect(events).to.deep.equal([{ message: undefined, level: 'error', exceptionMessage: 'ctor refused' }])
			})
		}

		it('a failed send (resolves false) is not an error either: 409, nothing reported', async () => {
			registrationPendingStub.resolves(false)
			findOneStub.returns(makeQuery(makeRow({ valid: false })))

			const events = await probeSentry(async () => {
				await EXPECT_409('false@a19.test')
			})

			expect(events).to.deep.equal([])
		})

		it('the 409 answer is the same for every kind of taken address (status, title, description)', async () => {
			const answers: unknown[] = []
			for (const [email, row] of [
				['same1@a19.test', makeRow({ valid: true })],
				['same2@a19.test', makeRow({ valid: false })],
				['same3@a19.test', makeRow({ valid: false, disabled: true })]
			] as const) {
				findOneStub.returns(makeQuery(row))
				try {
					await signUp.resolve(null, { email, password: 'validpass12' })
				} catch (e) {
					const err = e as { message: string; extensions: unknown }
					answers.push([err.message, err.extensions])
				}
			}

			expect(answers).to.have.length(3)
			expect(answers[1]).to.deep.equal(answers[0])
			expect(answers[2]).to.deep.equal(answers[0])
		})

		describe('a mailer without registrationPending (optional member left out)', () => {
			const mailer = defaultVerifyEmailMailer as { registrationPending?: unknown }
			let saved: unknown

			beforeEach(() => {
				saved = mailer.registrationPending
				delete mailer.registrationPending
			})

			afterEach(() => {
				mailer.registrationPending = saved
			})

			it('an unconfirmed address gets the older "already valid" notice instead, read at call time', async () => {
				findOneStub.returns(makeQuery(makeRow({ valid: false })))

				await EXPECT_409('fallback@a19.test')

				expect(emailAlreadyValidStub.args).to.deep.equal([['fallback@a19.test']])
				expect(registrationPendingStub.called).to.equal(false)
			})
		})

		describe('the transaction callback runs again after a write conflict', () => {
			it('a run that found the row after an earlier run created one: only the notice, never the activation mail of the rolled back hash', async () => {
				startSessionStub.resolves(makeLoggedSession([], 2) as never)
				findOneStub.onFirstCall().returns(makeQuery(null))
				findOneStub.onSecondCall().returns(makeQuery(makeRow({ valid: false })))

				await EXPECT_409('retry-taken@a19.test')

				expect(createStub.calledOnce).to.equal(true)
				expect(registrationPendingStub.args).to.deep.equal([['retry-taken@a19.test']])
				expect(sendEmailVerifyStub.called).to.equal(false)
			})

			it('a run that found no row after an earlier run found one: the sign-up goes on, no notice, true', async () => {
				startSessionStub.resolves(makeLoggedSession([], 2) as never)
				findOneStub.onFirstCall().returns(makeQuery(makeRow({ valid: false })))
				findOneStub.onSecondCall().returns(makeQuery(null))

				const result = await signUp.resolve(null, { email: 'retry-new@a19.test', password: 'validpass12' })

				expect(result).to.equal(true)
				expect(createStub.calledOnce).to.equal(true)
				expect(sendEmailVerifyStub.calledOnce).to.equal(true)
				expect(registrationPendingStub.called).to.equal(false)
				expect(emailAlreadyValidStub.called).to.equal(false)
			})
		})
	})

	// U-DOMAIN: bad APP_DOMAIN → certain non-delivery → refuse before any write
	describe('APP_DOMAIN check, before any write', () => {
		const SENTRY_TEXT = '[signUp] APP_DOMAIN is not an absolute http(s) URL: sign-up refused before any write'

		const BAD_DOMAINS: [string, string | undefined][] = [
			['unset', undefined],
			['empty', ''],
			['no scheme', 'example.com'],
			['javascript: scheme', 'javascript:alert(1)'],
			['credentials in the URL', 'https://user:hunter2@example.com']
		]

		for (const [label, domain] of BAD_DOMAINS) {
			it(`${label}: 500, no session, no read, no row, no bcrypt, no mail, one fixed Sentry text without the value`, async () => {
				if (domain === undefined) delete process.env['APP_DOMAIN']
				else process.env['APP_DOMAIN'] = domain
				findOneStub.returns(makeQuery(null))

				const events = await probeSentry(async () => {
					await expectGraphQLErrorAsync(
						() => signUp.resolve(null, { email: 'baddomain@a41.test', password: 'validpass12' }),
						500,
						'Internal Server Error',
						'Error reported to Dev Team.'
					)
				})

				expect(startSessionStub.called).to.equal(false)
				expect(findOneStub.called).to.equal(false)
				expect(createStub.called).to.equal(false)
				expect(bcryptHashStub.called).to.equal(false)
				expect(sendEmailVerifyStub.called).to.equal(false)
				expect(events).to.deep.equal([{ message: SENTRY_TEXT, level: 'error', exceptionMessage: undefined }])
				// SECURITY: value can hold credentials → never in the report
				if (domain !== undefined && domain !== '') expect(JSON.stringify(events)).to.not.contain(domain)
				expect(JSON.stringify(events)).to.not.contain('hunter2')
			})
		}

		it('a good APP_DOMAIN reaches the session, the row and the mail, and reports nothing', async () => {
			findOneStub.returns(makeQuery(null))

			const events = await probeSentry(async () => {
				expect(await signUp.resolve(null, { email: 'gooddomain@a41.test', password: 'validpass12' })).to.equal(true)
			})

			expect(startSessionStub.calledOnce).to.equal(true)
			expect(createStub.calledOnce).to.equal(true)
			expect(sendEmailVerifyStub.calledOnce).to.equal(true)
			expect(events).to.deep.equal([])
		})

		it('runs after the password check: a short password with a bad APP_DOMAIN answers the 400 of the password', async () => {
			process.env['APP_DOMAIN'] = 'example.com'

			await expectGraphQLErrorAsync(
				() => signUp.resolve(null, { email: 'order@a41.test', password: 'short' }),
				400,
				'Bad Request'
			)
		})

		it('runs after the address checks: a bad address with a bad APP_DOMAIN answers the 400 of the address', async () => {
			process.env['APP_DOMAIN'] = 'example.com'

			await expectGraphQLErrorAsync(
				() => signUp.resolve(null, { email: 'john.gmail.com', password: 'validpass12' }),
				400,
				'Bad Request',
				'Email format is invalid'
			)
		})

		it('reads the variable on every call: a fixed APP_DOMAIN lets the next sign-up through', async () => {
			process.env['APP_DOMAIN'] = 'example.com'
			findOneStub.returns(makeQuery(null))
			await expectGraphQLErrorAsync(
				() => signUp.resolve(null, { email: 'again@a41.test', password: 'validpass12' }),
				500,
				'Internal Server Error'
			)

			process.env['APP_DOMAIN'] = 'https://fixed.example.com'

			expect(await signUp.resolve(null, { email: 'again@a41.test', password: 'validpass12' })).to.equal(true)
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
