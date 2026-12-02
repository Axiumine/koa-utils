/**
 * Tests for private/lib/access/handleIfAccountDeleted.mts
 *
 * Chain: createHandleIfAccountDeleted(mailer) → (if deleted) mailer.accountDisabled(email) → throw Error(EMAIL_CHECK_LINK)
 *
 * Branches:
 * - deleted === true → mail accountDisabled → throw Error(EMAIL_CHECK_LINK)
 * - deleted === false → no mail, resolve
 * - deleted omitted (default false) → no mail, resolve
 *
 * Mail detached (notify) → guard throw at once, whatever the mailer do: reject, throw, hang.
 *
 * Template really is accountDisabled: SocketLabsLib have none for a deleted account → this guard borrow
 * the disabled one. Asserted, not assumed — a future accountDeleted template must update both.
 */
import { createHandleIfAccountDeleted, handleIfAccountDeleted } from '@private/lib/access/handleIfAccountDeleted.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { EMAIL_CHECK_LINK } from '@private/lib/access/Constants.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

import { breakMailerStub, MAILER_FAILURES, runWithBrokenMailer } from '../../../helpers/brokenMailer.mjs'
import { fakeVerifyEmailMailer, IFakeVerifyEmailMailer } from '../../../helpers/fakeVerifyEmailMailer.mjs'
import { flushDetached } from '../../../helpers/flushDetached.mjs'

// ---------------------------------------------------------------------------

describe('handleIfAccountDeleted', () => {
	let mailer: IFakeVerifyEmailMailer
	let guard: ReturnType<typeof createHandleIfAccountDeleted>

	beforeEach(() => {
		mailer = fakeVerifyEmailMailer()
		guard = createHandleIfAccountDeleted(mailer)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('deleted = true → sends accountDisabled email and throws EMAIL_CHECK_LINK error', async () => {
		let thrown: Error | undefined

		try {
			await guard('deleted@test.com', true)
		} catch (e) {
			thrown = e as Error
		}

		await flushDetached()

		expect(thrown).to.be.instanceOf(Error)
		expect(thrown?.message).to.equal('/x/email-check')
		expect(mailer.accountDisabled.calledOnceWith('deleted@test.com')).to.equal(true)
	})

	for (const how of MAILER_FAILURES) {
		it(`SECURITY: mailer ${how} → still throws EMAIL_CHECK_LINK at once, failure reported, nothing unhandled`, async () => {
			const reported = breakMailerStub(mailer.accountDisabled, how)

			const { thrown, events, unhandled } = await runWithBrokenMailer(() => guard('broken@test.com', true))

			expect((thrown as Error).message).to.equal(EMAIL_CHECK_LINK)
			expect(events.map((e) => e.exceptionMessage)).to.deep.equal(reported === undefined ? [] : [reported])
			expect(unhandled).to.deep.equal([])
		})
	}

	it('deleted = false → does not send email and does not throw', async () => {
		const result = await guard('active@test.com', false)

		expect(result).to.equal(undefined)
		expect(mailer.accountDisabled.called).to.equal(false)
	})

	it('deleted omitted → defaults to false, does not send email and does not throw', async () => {
		const result = await guard('nodefault@test.com')

		expect(result).to.equal(undefined)
		expect(mailer.accountDisabled.called).to.equal(false)
	})

	it('the bound default reaches SocketLabs accountDisabled', async () => {
		const stub = sinon.stub(SocketLabsLib.prototype, 'accountDisabled').resolves()
		// Address used by this test only — default binding debounce per address + template.
		const email = 'bound-deleted@test.com'

		let thrown: Error | undefined
		try {
			await handleIfAccountDeleted(email, true)
		} catch (e) {
			thrown = e as Error
		}

		await flushDetached()

		expect(thrown?.message).to.equal('/x/email-check')
		expect(stub.calledOnceWith(email)).to.equal(true)
	})
})
