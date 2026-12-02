/**
 * Tests for private/lib/access/optionalNotice.mts
 *
 * Optional notice of a mailer → bound fn, or undefined when mailer lack it → caller fall back to older method.
 * Bound = called ON the mailer → class mailer whose method read `this` keep working.
 */
import { optionalNotice } from '@private/lib/access/optionalNotice.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

import { fakeLegacyVerifyEmailMailer, fakeVerifyEmailMailer } from '../../../helpers/fakeVerifyEmailMailer.mjs'

describe('optionalNotice', () => {
	it('mailer without the member → undefined', () => {
		const mailer = fakeLegacyVerifyEmailMailer()

		expect(optionalNotice(mailer, (m) => m.registrationPending)).to.equal(undefined)
		expect(optionalNotice(mailer, (m) => m.wrongHashNotice)).to.equal(undefined)
	})

	it('mailer with the member → fn that calls it with the address and returns what it returns', async () => {
		const mailer = fakeVerifyEmailMailer()
		mailer.registrationPending.resolves('pending sent')
		mailer.wrongHashNotice.resolves('wrong sent')

		const pending = optionalNotice(mailer, (m) => m.registrationPending)
		const wrong = optionalNotice(mailer, (m) => m.wrongHashNotice)

		expect(await pending?.('a@test.com')).to.equal('pending sent')
		expect(await wrong?.('b@test.com')).to.equal('wrong sent')
		expect(mailer.registrationPending.calledOnceWithExactly('a@test.com')).to.equal(true)
		expect(mailer.wrongHashNotice.calledOnceWithExactly('b@test.com')).to.equal(true)
	})

	it('selects the member `pick` names, never another one', async () => {
		const mailer = fakeVerifyEmailMailer()

		await optionalNotice(mailer, (m) => m.wrongHashNotice)?.('a@test.com')

		expect(mailer.registrationPending.called).to.equal(false)
		expect(mailer.wrongHashNotice.calledOnce).to.equal(true)
	})

	it('calls the member on the mailer itself: a class whose method reads this keeps working', async () => {
		class ClassMailer {
			seen: string[] = []
			emailAlreadyValid = sinon.stub().resolves()
			wrongHash = sinon.stub().resolves()
			tooMuchVerifyRequests = sinon.stub().resolves()
			hashReqTooOld = sinon.stub().resolves()
			accountDisabled = sinon.stub().resolves()
			sendWelcome = sinon.stub().resolves()
			registrationPending(email: string) {
				this.seen.push(email)
				return Promise.resolve()
			}
		}
		const mailer = new ClassMailer()

		await optionalNotice(mailer, (m) => m.registrationPending)?.('a@test.com')

		expect(mailer.seen).to.deep.equal(['a@test.com'])
	})

	it('reads the member when asked: one added or removed meanwhile is seen on the next ask', () => {
		const mailer: Parameters<typeof optionalNotice>[0] = fakeLegacyVerifyEmailMailer()
		expect(optionalNotice(mailer, (m) => m.registrationPending)).to.equal(undefined)

		mailer.registrationPending = sinon.stub().resolves()
		expect(optionalNotice(mailer, (m) => m.registrationPending)).to.be.a('function')

		delete mailer.registrationPending
		expect(optionalNotice(mailer, (m) => m.registrationPending)).to.equal(undefined)
	})
})
