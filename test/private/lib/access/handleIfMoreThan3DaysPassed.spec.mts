/**
 * Tests for private/lib/access/handleIfMoreThan3DaysPassed.mts
 *
 * Chain: createHandleIfMoreThan3DaysPassed(disposeFn, mailer)(uEmail, dateLastReq)
 * → StringLib.isoToTimestamp (compare dateLastReq vs "3 days ago")
 * → too old → mailer.hashReqTooOld(uEmail) → disposeFn(uEmail) → throw new Error(EMAIL_CHECK_LINK)
 * → else → resolve, no return value
 *
 * Mail detached (notify), disposal awaited: mailer reject / throw / hang → disposal still run, guard still throw.
 * Disposal writer told why ('expired') → default writers delete only a row still last requested > 3 days ago.
 *
 * Disposal writer injected → what it does is the caller's policy (delete, tombstone, nothing).
 * Guard must throw either way — asserted here, not left to the flow factory.
 */
import { createHandleIfMoreThan3DaysPassed, handleIfMoreThan3DaysPassed } from '@private/lib/access/handleIfMoreThan3DaysPassed.mjs'
import { EMAIL_CHECK_LINK } from '@private/lib/access/Constants.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { expect } from 'chai'
import sinon from 'sinon'

import { breakMailerStub, MAILER_FAILURES, runWithBrokenMailer } from '../../../helpers/brokenMailer.mjs'
import { fakeVerifyEmailMailer, IFakeVerifyEmailMailer } from '../../../helpers/fakeVerifyEmailMailer.mjs'
import { flushDetached } from '../../../helpers/flushDetached.mjs'

// ---------------------------------------------------------------------------

describe('handleIfMoreThan3DaysPassed', () => {
	let disposeFake: sinon.SinonStub
	let mailer: IFakeVerifyEmailMailer
	let guard: ReturnType<typeof createHandleIfMoreThan3DaysPassed>

	beforeEach(() => {
		disposeFake = sinon.stub().resolves()
		mailer = fakeVerifyEmailMailer()
		guard = createHandleIfMoreThan3DaysPassed(disposeFake as never, mailer)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('dateLastReq is fresh (now) → resolves without throwing, no email sent, no disposal', async () => {
		const result = await guard('fresh@test.com', new Date())

		expect(result).to.equal(undefined)
		expect(mailer.hashReqTooOld.called).to.equal(false)
		expect(disposeFake.called).to.equal(false)
	})

	it('dateLastReq older than 3 days → sends hashReqTooOld, disposes of the user and throws EMAIL_CHECK_LINK', async () => {
		const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)

		let thrown: Error | undefined
		try {
			await guard('stale@test.com', fourDaysAgo)
		} catch (e) {
			thrown = e as Error
		}

		await flushDetached()

		expect(thrown).to.be.instanceOf(Error)
		expect(thrown?.message).to.equal(EMAIL_CHECK_LINK)
		expect(mailer.hashReqTooOld.calledOnce).to.equal(true)
		expect(mailer.hashReqTooOld.firstCall.args[0]).to.equal('stale@test.com')
		expect(disposeFake.calledOnceWithExactly('stale@test.com', 'expired')).to.equal(true)
	})

	for (const how of MAILER_FAILURES) {
		it(`SECURITY: mailer ${how} → row still disposed of, still throws EMAIL_CHECK_LINK at once, nothing unhandled`, async () => {
			const reported = breakMailerStub(mailer.hashReqTooOld, how)
			const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)

			const { thrown, events, unhandled } = await runWithBrokenMailer(() => guard('broken@test.com', fourDaysAgo))

			expect(disposeFake.calledOnceWithExactly('broken@test.com', 'expired')).to.equal(true)
			expect((thrown as Error).message).to.equal(EMAIL_CHECK_LINK)
			expect(events.map((e) => e.exceptionMessage)).to.deep.equal(reported === undefined ? [] : [reported])
			expect(unhandled).to.deep.equal([])
		})
	}

	it('a no-op disposal writer (onAbandon: keep) still rejects the link', async () => {
		const keep = sinon.stub().resolves()
		const keeping = createHandleIfMoreThan3DaysPassed(keep as never, mailer)
		const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)

		let thrown: Error | undefined
		try {
			await keeping('kept@test.com', fourDaysAgo)
		} catch (e) {
			thrown = e as Error
		}

		expect(thrown?.message).to.equal(EMAIL_CHECK_LINK)
		expect(keep.calledOnce).to.equal(true)
	})

	it('dateLastReq omitted → defaults to "now" → resolves without throwing', async () => {
		const result = await guard('nodate@test.com')

		expect(result).to.equal(undefined)
		expect(mailer.hashReqTooOld.called).to.equal(false)
		expect(disposeFake.called).to.equal(false)
	})

	it('dateLastReq just under the 3-day threshold (2.5 days ago) → resolves without throwing', async () => {
		// 12h below the 3-day boundary → comparison deterministic whatever the few ms between
		// building this date and the fn computing its own "now" internally.
		const twoAndHalfDaysAgo = new Date(Date.now() - 2.5 * 24 * 60 * 60 * 1000)

		const result = await guard('boundary@test.com', twoAndHalfDaysAgo)

		expect(result).to.equal(undefined)
		expect(mailer.hashReqTooOld.called).to.equal(false)
	})

	it('the bound default deletes through UserBase and reaches SocketLabs hashReqTooOld', async () => {
		const deleteOneStub: sinon.SinonStub = sinon.stub(UserBase, 'deleteOne').resolves({ acknowledged: true, deletedCount: 1 } as never)
		const hashReqTooOldStub = sinon.stub(SocketLabsLib.prototype, 'hashReqTooOld').resolves()
		const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)
		// Address used by this test only — default binding debounce per address + template.
		const email = 'bound-too-old@test.com'

		let thrown: Error | undefined
		try {
			await handleIfMoreThan3DaysPassed(email, fourDaysAgo)
		} catch (e) {
			thrown = e as Error
		}

		await flushDetached()

		expect(thrown?.message).to.equal(EMAIL_CHECK_LINK)
		expect(hashReqTooOldStub.calledOnceWith(email)).to.equal(true)
		// expired reason → the delete only touches a row still unverified and still last requested before the cutoff
		expect(deleteOneStub.calledOnce).to.equal(true)
		const filter = deleteOneStub.firstCall.args[0] as Record<string, unknown>
		expect(Object.keys(filter)).to.deep.equal(['login.email', 'account.email.valid', 'account.email.dateLastReq'])
		expect(filter['login.email']).to.equal(email)
		// JSON drops the `trusted()` marker symbol mongoose put on the operator object
		expect(JSON.parse(JSON.stringify(filter['account.email.valid']))).to.deep.equal({ $ne: true })
		const cutoff = (filter['account.email.dateLastReq'] as { $lt: Date }).$lt
		expect(cutoff).to.be.instanceOf(Date)
	})

	it('dateLastReq exactly on the 3-day boundary → still honoured (strict >): no email, no disposal', async () => {
		// Frozen clock → "3 days ago" computed in guard === boundary below to the ms. Mutant `>=` → boundary link rejected.
		const clock = sinon.useFakeTimers({ now: new Date('2024-06-15T12:00:00.000Z'), toFake: ['Date'] })
		try {
			const boundary = new Date()
			boundary.setDate(boundary.getDate() - 3)

			const result = await guard('edge@test.com', boundary)

			expect(result).to.equal(undefined)
			expect(mailer.hashReqTooOld.called).to.equal(false)
			expect(disposeFake.called).to.equal(false)
		} finally {
			clock.restore()
		}
	})

	it('dateLastReq 1 ms past the 3-day boundary → rejected', async () => {
		// Pair of the boundary test: proves the comparison still fires right next to the edge.
		const clock = sinon.useFakeTimers({ now: new Date('2024-06-15T12:00:00.000Z'), toFake: ['Date'] })
		try {
			const justOver = new Date()
			justOver.setDate(justOver.getDate() - 3)
			justOver.setTime(justOver.getTime() - 1)

			let thrown: Error | undefined
			try {
				await guard('edge@test.com', justOver)
			} catch (e) {
				thrown = e as Error
			}

			expect(thrown?.message).to.equal(EMAIL_CHECK_LINK)
			expect(disposeFake.calledOnceWithExactly('edge@test.com', 'expired')).to.equal(true)
		} finally {
			clock.restore()
		}
	})
})
