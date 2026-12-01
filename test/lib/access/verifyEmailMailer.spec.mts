/**
 * Tests for lib/access/verifyEmailMailer.mts
 *
 * 3 things pinned:
 * - socketLabsVerifyEmailMailer forward each of the 6 methods to the matching SocketLabs
 * template, args untouched. Wrong mapping → wrong copy from every guard at once.
 * - throttleMailer debounce per template AND per address, pass the delivery result through.
 * - throttle key = <method>:<address lower-cased + trimmed>; mail still go to the address as given.
 *   Case variants of one address shared no window → R6 "no mail-bomb" held for one spelling only.
 * - optional notices: offered iff wrapped mailer has them at build; member that runs read at send (swap / removal after build)
 * - sendWelcome never debounced: fire once per account, on the one path already requiring
 * a valid hash → suppress it = a real user lose their welcome mail.
 */
import { ALWAYS_MAIL, createMailThrottle } from '@lib/access/createMailThrottle.mjs'
import {
	defaultVerifyEmailMailer,
	IVerifyEmailMailer,
	socketLabsVerifyEmailMailer,
	throttleMailer
} from '@lib/access/verifyEmailMailer.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

import { createHandleIfHashBad } from '@private/lib/access/handleIfHashBad.mjs'
import { Types } from 'mongoose'

import {
	fakeLegacyVerifyEmailMailer,
	fakeVerifyEmailMailer,
	IFakeVerifyEmailMailer
} from '../../helpers/fakeVerifyEmailMailer.mjs'
import { STORED_A, TOKEN_B } from '../../helpers/tokenFixtures.mjs'

// ---------------------------------------------------------------------------

describe('socketLabsVerifyEmailMailer', () => {
	afterEach(() => sinon.restore())

	it('forwards every method to the SocketLabs template of the same name', async () => {
		const stubs = {
			emailAlreadyValid: sinon.stub(SocketLabsLib.prototype, 'emailAlreadyValid').resolves(),
			wrongHash: sinon.stub(SocketLabsLib.prototype, 'wrongHash').resolves(),
			tooMuchVerifyRequests: sinon.stub(SocketLabsLib.prototype, 'tooMuchVerifyRequests').resolves(),
			hashReqTooOld: sinon.stub(SocketLabsLib.prototype, 'hashReqTooOld').resolves(),
			accountDisabled: sinon.stub(SocketLabsLib.prototype, 'accountDisabled').resolves(),
			sendWelcome: sinon.stub(SocketLabsLib.prototype, 'sendWelcome').resolves(),
			registrationPending: sinon.stub(SocketLabsLib.prototype, 'registrationPending').resolves(),
			wrongHashNotice: sinon.stub(SocketLabsLib.prototype, 'wrongHashNotice').resolves(),
			emailChangeRequestTooOld: sinon.stub(SocketLabsLib.prototype, 'emailChangeRequestTooOld').resolves()
		}

		await socketLabsVerifyEmailMailer.emailAlreadyValid('a@test.com')
		await socketLabsVerifyEmailMailer.wrongHash('b@test.com', 3)
		await socketLabsVerifyEmailMailer.tooMuchVerifyRequests('c@test.com')
		await socketLabsVerifyEmailMailer.hashReqTooOld('d@test.com')
		await socketLabsVerifyEmailMailer.accountDisabled('e@test.com')
		await socketLabsVerifyEmailMailer.sendWelcome('f@test.com')
		await socketLabsVerifyEmailMailer.registrationPending?.('g@test.com')
		await socketLabsVerifyEmailMailer.wrongHashNotice?.('h@test.com')
		await socketLabsVerifyEmailMailer.emailChangeRequestTooOld?.('i@test.com')

		expect(stubs.emailAlreadyValid.calledOnceWithExactly('a@test.com')).to.equal(true)
		expect(stubs.wrongHash.calledOnceWithExactly('b@test.com', 3)).to.equal(true)
		expect(stubs.tooMuchVerifyRequests.calledOnceWithExactly('c@test.com')).to.equal(true)
		expect(stubs.hashReqTooOld.calledOnceWithExactly('d@test.com')).to.equal(true)
		expect(stubs.accountDisabled.calledOnceWithExactly('e@test.com')).to.equal(true)
		expect(stubs.sendWelcome.calledOnceWithExactly('f@test.com')).to.equal(true)
		expect(stubs.registrationPending.calledOnceWithExactly('g@test.com')).to.equal(true)
		expect(stubs.wrongHashNotice.calledOnceWithExactly('h@test.com')).to.equal(true)
		expect(stubs.emailChangeRequestTooOld.calledOnceWithExactly('i@test.com')).to.equal(true)
	})

	it('has all three optional notices: the default SocketLabs mailer implements them', () => {
		expect(socketLabsVerifyEmailMailer.registrationPending).to.be.a('function')
		expect(socketLabsVerifyEmailMailer.wrongHashNotice).to.be.a('function')
		expect(socketLabsVerifyEmailMailer.emailChangeRequestTooOld).to.be.a('function')
	})

	it('names every member of the mailer: the method list is pinned', () => {
		expect(Object.keys(socketLabsVerifyEmailMailer).sort()).to.deep.equal([
			'accountDisabled',
			'emailAlreadyValid',
			'emailChangeRequestTooOld',
			'hashReqTooOld',
			'registrationPending',
			'sendWelcome',
			'tooMuchVerifyRequests',
			'wrongHash',
			'wrongHashNotice'
		])
	})

	it('returns what the SocketLabs client returns', async () => {
		sinon.stub(SocketLabsLib.prototype, 'sendWelcome').resolves(true as never)

		expect(await socketLabsVerifyEmailMailer.sendWelcome('f@test.com')).to.equal(true)
	})
})

describe('throttleMailer', () => {
	let inner: IFakeVerifyEmailMailer
	let clock: sinon.SinonFakeTimers

	beforeEach(() => {
		inner = fakeVerifyEmailMailer()
		clock = sinon.useFakeTimers()
	})

	afterEach(() => {
		clock.restore()
		sinon.restore()
	})

	it('sends the first mail of each kind and drops repeats inside the window', async () => {
		const mailer = throttleMailer(inner, createMailThrottle({ windowMs: 1000 }))

		await mailer.emailAlreadyValid('user@test.com')
		await mailer.emailAlreadyValid('user@test.com')

		expect(inner.emailAlreadyValid.calledOnce).to.equal(true)

		clock.tick(1000)
		await mailer.emailAlreadyValid('user@test.com')
		expect(inner.emailAlreadyValid.calledTwice).to.equal(true)
	})

	it('debounces per template and per address, not globally', async () => {
		const mailer = throttleMailer(inner, createMailThrottle({ windowMs: 1000 }))

		await mailer.emailAlreadyValid('a@test.com')
		await mailer.emailAlreadyValid('b@test.com')
		await mailer.accountDisabled('a@test.com')
		await mailer.wrongHash('a@test.com', 1)
		await mailer.tooMuchVerifyRequests('a@test.com')
		await mailer.hashReqTooOld('a@test.com')

		expect(inner.emailAlreadyValid.calledTwice).to.equal(true)
		expect(inner.accountDisabled.calledOnce).to.equal(true)
		expect(inner.wrongHash.calledOnceWithExactly('a@test.com', 1)).to.equal(true)
		expect(inner.tooMuchVerifyRequests.calledOnce).to.equal(true)
		expect(inner.hashReqTooOld.calledOnce).to.equal(true)
	})

	it('every debounced kind drops its repeat', async () => {
		const mailer = throttleMailer(inner, createMailThrottle({ windowMs: 1000 }))

		for (let i = 0; i < 2; i++) {
			await mailer.emailAlreadyValid('a@test.com')
			await mailer.wrongHash('a@test.com', i)
			await mailer.tooMuchVerifyRequests('a@test.com')
			await mailer.hashReqTooOld('a@test.com')
			await mailer.accountDisabled('a@test.com')
		}

		expect(inner.emailAlreadyValid.callCount).to.equal(1)
		expect(inner.wrongHash.callCount).to.equal(1)
		expect(inner.tooMuchVerifyRequests.callCount).to.equal(1)
		expect(inner.hashReqTooOld.callCount).to.equal(1)
		expect(inner.accountDisabled.callCount).to.equal(1)
	})

	it('keys each debounced kind as <method>:<address>', async () => {
		const seen: string[] = []
		const mailer = throttleMailer(inner, (key) => {
			seen.push(key)
			return true
		})

		await mailer.emailAlreadyValid('a@test.com')
		await mailer.wrongHash('a@test.com', 2)
		await mailer.tooMuchVerifyRequests('a@test.com')
		await mailer.hashReqTooOld('a@test.com')
		await mailer.accountDisabled('a@test.com')
		await mailer.sendWelcome('a@test.com')

		// sendWelcome bypasses the throttle → absent from the keys
		expect(seen).to.deep.equal([
			'emailAlreadyValid:a@test.com',
			'wrongHash:a@test.com',
			'tooMuchVerifyRequests:a@test.com',
			'hashReqTooOld:a@test.com',
			'accountDisabled:a@test.com'
		])
	})

	describe('the three optional notices (registrationPending, wrongHashNotice, emailChangeRequestTooOld)', () => {
		it('are debounced per address, each under its own key kind', async () => {
			const seen: string[] = []
			const mailer = throttleMailer(inner, (key) => {
				seen.push(key)
				return true
			})

			await mailer.registrationPending?.('a@test.com')
			await mailer.wrongHashNotice?.('a@test.com')
			await mailer.emailChangeRequestTooOld?.('a@test.com')

			expect(seen).to.deep.equal([
				'registrationPending:a@test.com',
				'wrongHashNotice:a@test.com',
				'emailChangeRequestTooOld:a@test.com'
			])
			expect(inner.registrationPending.calledOnceWithExactly('a@test.com')).to.equal(true)
			expect(inner.wrongHashNotice.calledOnceWithExactly('a@test.com')).to.equal(true)
			expect(inner.emailChangeRequestTooOld.calledOnceWithExactly('a@test.com')).to.equal(true)
		})

		it('drop a repeat inside the window and send again after it, key lower-cased and trimmed', async () => {
			const mailer = throttleMailer(inner, createMailThrottle({ windowMs: 1000 }))

			for (const spelling of ['Alice@x.com', ' alice@x.com ']) {
				await mailer.registrationPending?.(spelling)
				await mailer.wrongHashNotice?.(spelling)
				await mailer.emailChangeRequestTooOld?.(spelling)
			}

			expect(inner.registrationPending.callCount).to.equal(1)
			expect(inner.wrongHashNotice.callCount).to.equal(1)
			expect(inner.emailChangeRequestTooOld.callCount).to.equal(1)

			clock.tick(1000)
			await mailer.registrationPending?.('alice@x.com')
			await mailer.wrongHashNotice?.('alice@x.com')
			await mailer.emailChangeRequestTooOld?.('alice@x.com')

			expect(inner.registrationPending.callCount).to.equal(2)
			expect(inner.wrongHashNotice.callCount).to.equal(2)
			expect(inner.emailChangeRequestTooOld.callCount).to.equal(2)
		})

		it('share no window with the older notices of the same address', async () => {
			const mailer = throttleMailer(inner, createMailThrottle({ windowMs: 1000 }))

			await mailer.emailAlreadyValid('a@test.com')
			await mailer.registrationPending?.('a@test.com')
			await mailer.wrongHash('a@test.com', 1)
			await mailer.wrongHashNotice?.('a@test.com')
			await mailer.hashReqTooOld('a@test.com')
			await mailer.emailChangeRequestTooOld?.('a@test.com')

			expect(inner.emailAlreadyValid.calledOnce).to.equal(true)
			expect(inner.registrationPending.calledOnce).to.equal(true)
			expect(inner.wrongHash.calledOnce).to.equal(true)
			expect(inner.wrongHashNotice.calledOnce).to.equal(true)
			expect(inner.hashReqTooOld.calledOnce).to.equal(true)
			expect(inner.emailChangeRequestTooOld.calledOnce).to.equal(true)
		})

		it('pass the delivery result through, and resolve undefined when suppressed', async () => {
			inner.registrationPending.resolves('sent')
			const mailer = throttleMailer(inner, createMailThrottle({ windowMs: 1000 }))

			expect(await mailer.registrationPending?.('a@test.com')).to.equal('sent')
			expect(await mailer.registrationPending?.('a@test.com')).to.equal(undefined)
		})

		it('are called on the wrapped mailer: a class whose methods read this keeps working', async () => {
			class ClassMailer {
				seen: string[] = []
				emailAlreadyValid = sinon.stub().resolves()
				wrongHash = sinon.stub().resolves()
				tooMuchVerifyRequests = sinon.stub().resolves()
				hashReqTooOld = sinon.stub().resolves()
				accountDisabled = sinon.stub().resolves()
				sendWelcome = sinon.stub().resolves()
				registrationPending(email: string) {
					this.seen.push(`pending:${email}`)
					return Promise.resolve()
				}
				wrongHashNotice(email: string) {
					this.seen.push(`wrong:${email}`)
					return Promise.resolve()
				}
				emailChangeRequestTooOld(email: string) {
					this.seen.push(`tooOld:${email}`)
					return Promise.resolve()
				}
			}
			const wrapped = new ClassMailer()
			const mailer = throttleMailer(wrapped, createMailThrottle({ windowMs: 1000 }))

			await mailer.registrationPending?.('a@test.com')
			await mailer.wrongHashNotice?.('a@test.com')
			await mailer.emailChangeRequestTooOld?.('a@test.com')

			expect(wrapped.seen).to.deep.equal(['pending:a@test.com', 'wrong:a@test.com', 'tooOld:a@test.com'])
		})

		it('the member that runs is read when the notice is sent: one replaced or removed after the wrapper was built', async () => {
			// offered-or-not decided at build. Which fn runs decided at send → stub swap after build = swapped one called.
			const mailer = throttleMailer(inner, createMailThrottle({ windowMs: 1000 }))
			const original = { pending: inner.registrationPending, wrong: inner.wrongHashNotice, tooOld: inner.emailChangeRequestTooOld }
			const replacedPending = sinon.stub().resolves('replaced-pending')
			const replacedWrong = sinon.stub().resolves('replaced-wrong')
			const replacedTooOld = sinon.stub().resolves('replaced-too-old')
			inner.registrationPending = replacedPending
			inner.wrongHashNotice = replacedWrong
			inner.emailChangeRequestTooOld = replacedTooOld

			expect(await mailer.registrationPending?.('swap@test.com')).to.equal('replaced-pending')
			expect(await mailer.wrongHashNotice?.('swap@test.com')).to.equal('replaced-wrong')
			expect(await mailer.emailChangeRequestTooOld?.('swap@test.com')).to.equal('replaced-too-old')
			expect(replacedPending.calledOnceWithExactly('swap@test.com')).to.equal(true)
			expect(replacedWrong.calledOnceWithExactly('swap@test.com')).to.equal(true)
			expect(replacedTooOld.calledOnceWithExactly('swap@test.com')).to.equal(true)
			expect(original.pending.called).to.equal(false)
			expect(original.wrong.called).to.equal(false)
			expect(original.tooOld.called).to.equal(false)

			// removed after build → still offered (decided at build), nothing to call → undefined, no throw
			delete (inner as { registrationPending?: unknown }).registrationPending
			delete (inner as { wrongHashNotice?: unknown }).wrongHashNotice
			delete (inner as { emailChangeRequestTooOld?: unknown }).emailChangeRequestTooOld

			expect(await mailer.registrationPending?.('gone@test.com')).to.equal(undefined)
			expect(await mailer.wrongHashNotice?.('gone@test.com')).to.equal(undefined)
			expect(await mailer.emailChangeRequestTooOld?.('gone@test.com')).to.equal(undefined)
			expect(replacedPending.callCount).to.equal(1)
			expect(replacedWrong.callCount).to.equal(1)
			expect(replacedTooOld.callCount).to.equal(1)
		})

		describe('a mailer written before they existed', () => {
			it('stays without them: the throttled mailer does not offer what the wrapped one lacks', () => {
				const mailer = throttleMailer(fakeLegacyVerifyEmailMailer(), createMailThrottle({ windowMs: 1000 }))

				expect(mailer.registrationPending).to.equal(undefined)
				expect(mailer.wrongHashNotice).to.equal(undefined)
				expect(mailer.emailChangeRequestTooOld).to.equal(undefined)
				expect(Object.keys(mailer).sort()).to.deep.equal([
					'accountDisabled',
					'emailAlreadyValid',
					'hashReqTooOld',
					'sendWelcome',
					'tooMuchVerifyRequests',
					'wrongHash'
				])
			})

			it('each notice is offered only when the wrapped mailer has that one', () => {
				const onlyPending = { ...fakeLegacyVerifyEmailMailer(), registrationPending: sinon.stub().resolves() }
				const onlyWrong = { ...fakeLegacyVerifyEmailMailer(), wrongHashNotice: sinon.stub().resolves() }
				const onlyTooOld = { ...fakeLegacyVerifyEmailMailer(), emailChangeRequestTooOld: sinon.stub().resolves() }

				const offered = (mailer: IVerifyEmailMailer) =>
					[mailer.registrationPending, mailer.wrongHashNotice, mailer.emailChangeRequestTooOld].map((member) => typeof member)

				expect(offered(throttleMailer(onlyPending, createMailThrottle()))).to.deep.equal(['function', 'undefined', 'undefined'])
				expect(offered(throttleMailer(onlyWrong, createMailThrottle()))).to.deep.equal(['undefined', 'function', 'undefined'])
				expect(offered(throttleMailer(onlyTooOld, createMailThrottle()))).to.deep.equal(['undefined', 'undefined', 'function'])
			})

			it('the older method of a mailer without emailChangeRequestTooOld is still called, debounced under its own key', async () => {
				const legacy = fakeLegacyVerifyEmailMailer()
				const mailer = throttleMailer(legacy, createMailThrottle({ windowMs: 1000 }))

				await mailer.hashReqTooOld('old@test.com')
				await mailer.hashReqTooOld('old@test.com')

				expect(legacy.hashReqTooOld.calledOnceWithExactly('old@test.com')).to.equal(true)
			})

			it('a guard built on the throttled mailer still gets the old call, debounced under its own key', async () => {
				const legacy = fakeLegacyVerifyEmailMailer()
				const guard = createHandleIfHashBad(sinon.stub().resolves() as never, throttleMailer(legacy, createMailThrottle({ windowMs: 1000 })))
				const wrong = async () => {
					try {
						await guard({ uId: new Types.ObjectId(), uEmail: 'old@test.com', hash: TOKEN_B, requestTimes: 1, dbHash: STORED_A })
					} catch {
						// guard always throws EMAIL_CHECK_LINK
					}
					// fake timers on → setImmediate frozen, flushDetached would hang: drain microtasks through the clock
					await clock.tickAsync(0)
				}

				await wrong()
				await wrong()

				// 2nd request inside the window → mail dropped by the throttle, strike counted by the guard
				expect(legacy.wrongHash.calledOnceWithExactly('old@test.com', 2)).to.equal(true)
			})
		})
	})

	// Router passed the raw URL spelling to the guards → every case variant of one address = own key = own mail.
	// Key normalised here too: custom flow / direct caller of the exported guards covered, not only the router.
	describe('SECURITY: case and padding variants of one address share one window', () => {
		it('keys on the lower-cased, trimmed address', async () => {
			const seen: string[] = []
			const mailer = throttleMailer(inner, (key) => {
				seen.push(key)
				return true
			})

			await mailer.emailAlreadyValid('  Alice@X.COM \t')
			await mailer.wrongHash('ALICE@x.com', 2)

			expect(seen).to.deep.equal(['emailAlreadyValid:alice@x.com', 'wrongHash:alice@x.com'])
		})

		it('six spellings of one address mail once; the mail goes to the address as given', async () => {
			const mailer = throttleMailer(inner, createMailThrottle({ windowMs: 1000 }))

			for (const spelling of ['Alice@x.com', 'ALICE@x.com', 'aLICE@x.com', 'alice@X.com', ' alice@x.com', 'alice@x.com ']) {
				await mailer.accountDisabled(spelling)
			}

			expect(inner.accountDisabled.calledOnceWithExactly('Alice@x.com')).to.equal(true)
		})

		it('different addresses still get their own window', async () => {
			const mailer = throttleMailer(inner, createMailThrottle({ windowMs: 1000 }))

			await mailer.tooMuchVerifyRequests('alice@x.com')
			await mailer.tooMuchVerifyRequests('bob@x.com')

			expect(inner.tooMuchVerifyRequests.calledTwice).to.equal(true)
		})
	})

	it('never debounces sendWelcome', async () => {
		const mailer = throttleMailer(inner, createMailThrottle({ windowMs: 1000 }))

		await mailer.sendWelcome('user@test.com')
		await mailer.sendWelcome('user@test.com')

		expect(inner.sendWelcome.calledTwice).to.equal(true)
	})

	it('passes the delivery result through, and resolves undefined when suppressed', async () => {
		inner.emailAlreadyValid.resolves('sent')
		const mailer = throttleMailer(inner, createMailThrottle({ windowMs: 1000 }))

		expect(await mailer.emailAlreadyValid('user@test.com')).to.equal('sent')
		expect(await mailer.emailAlreadyValid('user@test.com')).to.equal(undefined)
	})

	it('accepts an async throttle, such as a Redis-backed one', async () => {
		const seen: string[] = []
		const asyncThrottle = async (key: string) => {
			seen.push(key)
			return seen.length === 1
		}
		const mailer = throttleMailer(inner, asyncThrottle)

		await mailer.accountDisabled('user@test.com')
		await mailer.accountDisabled('user@test.com')

		expect(seen).to.deep.equal(['accountDisabled:user@test.com', 'accountDisabled:user@test.com'])
		expect(inner.accountDisabled.calledOnce).to.equal(true)
	})

	it('ALWAYS_MAIL restores send-every-time', async () => {
		const mailer = throttleMailer(inner, ALWAYS_MAIL)

		await mailer.emailAlreadyValid('user@test.com')
		await mailer.emailAlreadyValid('user@test.com')

		expect(inner.emailAlreadyValid.calledTwice).to.equal(true)
	})
})

describe('defaultVerifyEmailMailer', () => {
	afterEach(() => sinon.restore())

	it('is debounced: a second identical send in the same window never reaches SocketLabs', async () => {
		const stub = sinon.stub(SocketLabsLib.prototype, 'emailAlreadyValid').resolves()
		// Address used by this test only. Default binding is module-level → window shared by
		// every spec in the run — why guard specs inject their own mailer instead.
		const email = 'default-mailer-probe@test.com'
		const mailer: IVerifyEmailMailer = defaultVerifyEmailMailer

		await mailer.emailAlreadyValid(email)
		await mailer.emailAlreadyValid(email)

		expect(stub.calledOnceWithExactly(email)).to.equal(true)
	})
})
