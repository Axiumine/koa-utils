/**
 * Tests for private/lib/access/assertVerifyEmailAllowed.mts
 *
 * Pin the ORDER and ARGUMENTS of the email-verification guard chain — the part that
 * lived inline in routerVerifyEmail, unreachable by any test. Each handleIf* guard was
 * already unit-tested; missing was proof the chain call them, with the account's real
 * values, before granting access.
 *
 * Mutation testing found 6 ways to break this with the suite green. Every test below
 * = 1 of them.
 */
import {
	assertVerifyEmailAllowed,
	createAssertVerifyEmailAllowed
} from '../../../../dist/private/lib/access/assertVerifyEmailAllowed.mjs'
import { DEFAULT_VERIFY_EMAIL_PATHS } from '@lib/access/accessPaths.mjs'
import { EMAIL_CHECK_LINK } from '@private/lib/access/Constants.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import { Types } from 'mongoose'

import { STORED_A, TOKEN_A } from '../../../helpers/tokenFixtures.mjs'

const EMAIL = 'user@test.com'
// GOOD_HASH = raw token in mailed link. STORED_HASH = row value (digest). Chain pass both on, unchanged.
const GOOD_HASH = TOKEN_A
const STORED_HASH = STORED_A

function makeUser(overrides: Record<string, unknown> = {}) {
	const { emailOverrides, ...accountOverrides } = overrides as {
		emailOverrides?: Record<string, unknown>
	} & Record<string, unknown>
	return {
		_id: new Types.ObjectId(),
		account: {
			email: {
				hash: STORED_HASH,
				valid: false,
				dateLastReq: new Date(),
				requestTimes: 1,
				...emailOverrides
			},
			deleted: false,
			disabled: false,
			...accountOverrides
		}
	} as never
}

async function expectRejects(fn: () => Promise<unknown>) {
	let caught: unknown
	try {
		await fn()
	} catch (e) {
		caught = e
	}
	expect(caught, 'the guard chain must reject').to.exist
	return caught
}

describe('assertVerifyEmailAllowed', () => {
	// Guards send mail + touch the DB on their rejection paths. Stub both, else each
	// rejecting test wait on a real SocketLabs call until it times out.
	beforeEach(() => {
		for (const m of [
			'wrongHash',
			'wrongHashNotice',
			'tooMuchVerifyRequests',
			'hashReqTooOld',
			'emailAlreadyValid',
			'accountDisabled',
			'accountDeleted'
		]) {
			const proto = SocketLabsLib.prototype as unknown as Record<string, unknown>
			if (typeof proto[m] === 'function') {
				sinon.stub(proto as Record<string, () => Promise<void>>, m).resolves()
			}
		}
		sinon.stub(UserBase, 'updateOne').resolves({ modifiedCount: 1 } as never)
		sinon.stub(UserBase, 'deleteOne').resolves({ deletedCount: 1 } as never)
	})

	afterEach(() => {
		sinon.restore()
	})

	it('returns the user id when every guard passes', async () => {
		const user = makeUser()
		const uId = await assertVerifyEmailAllowed(user, EMAIL, GOOD_HASH)
		expect(String(uId)).to.equal(String((user as unknown as { _id: Types.ObjectId })._id))
	})

	it('rejects a DISABLED account', async () => {
		// Mutation: handleIfAccountDisabled call deleted outright.
		await expectRejects(() => assertVerifyEmailAllowed(makeUser({ disabled: true }), EMAIL, GOOD_HASH))
	})

	it('rejects a DELETED account, and passes the flag un-negated', async () => {
		// Mutation: handleIfAccountDeleted(email, !deleted). Negation block healthy accounts,
		// let deleted ones through → both directions asserted.
		await expectRejects(() => assertVerifyEmailAllowed(makeUser({ deleted: true }), EMAIL, GOOD_HASH))

		const uId = await assertVerifyEmailAllowed(makeUser({ deleted: false }), EMAIL, GOOD_HASH)
		expect(uId, 'a non-deleted account must not be blocked').to.exist
	})

	it('compares the supplied hash against the STORED hash, not against itself', async () => {
		// Mutation: dbHash: hash instead of dbHash: userAccountEmail.hash → comparison
		// trivially true → ANY hash in the URL validate the account.
		await expectRejects(() => assertVerifyEmailAllowed(makeUser(), EMAIL, 'attacker-supplied-hash'))
	})

	it('halts the chain on a bad hash — the guard must be awaited', async () => {
		// Mutation: the `await` dropped → rejection detached from the caller → execution fall
		// through the remaining guards on to enableEmailAccess. A floating rejection would
		// let this resolve instead of throw.
		await expectRejects(() => assertVerifyEmailAllowed(makeUser(), EMAIL, 'wrong-hash'))
	})

	it('a stored strike count of 5 or more refuses nothing: the right hash still passes', async () => {
		// Strike guard removed (B-01): wrong hash never dispose of registration, count only measure.
		// Old chain threw here before the hash was looked at.
		const user = makeUser({ emailOverrides: { requestTimes: 9 } })

		const uId = await assertVerifyEmailAllowed(user, EMAIL, GOOD_HASH)

		expect(String(uId)).to.equal(String((user as unknown as { _id: Types.ObjectId })._id))
	})

	it('forwards the account real requestTimes to the hash guard', async () => {
		// Mutation: requestTimes: 0 hard-coded → strike counted from 0 every time → the
		// wrong-hash mail never reach its cap of 5.
		const handleIfHashBad = sinon.stub().resolves()
		const chain = createAssertVerifyEmailAllowed({
			paths: DEFAULT_VERIFY_EMAIL_PATHS,
			handleIfEmailAlreadyValid: sinon.stub().resolves(),
			handleIfHashBad,
			handleIfMoreThan3DaysPassed: sinon.stub().resolves(),
			handleIfAccountDeleted: sinon.stub().resolves(),
			handleIfAccountDisabled: sinon.stub().resolves()
		} as never)

		await chain(makeUser({ emailOverrides: { requestTimes: 4 } }), EMAIL, GOOD_HASH)

		expect(handleIfHashBad.firstCall.args[0]).to.deep.include({ requestTimes: 4 })
	})

	it('rejects an already-valid email', async () => {
		await expectRejects(() =>
			assertVerifyEmailAllowed(makeUser({ emailOverrides: { valid: true } }), EMAIL, GOOD_HASH)
		)
	})

	it('rejects a link older than the 3-day window', async () => {
		const old = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)
		await expectRejects(() =>
			assertVerifyEmailAllowed(makeUser({ emailOverrides: { dateLastReq: old } }), EMAIL, GOOD_HASH)
		)
	})

	it('runs the injected guards, in order, on the values it read from the document', async () => {
		// 5 guards are deps (handleBadDB direct import, writes nothing, mails nobody). Were 4 injected + 3
		// hard-imported, and each hard-imported one built its own SocketLabs client → no caller reach those
		// branches without mailing for real. Order pinned whole here, then pair by pair in 'order' block below.
		const calls: string[] = []
		const spy = (name: string) => sinon.stub().callsFake(async () => void calls.push(name))
		const guards = {
			handleIfEmailAlreadyValid: spy('alreadyValid'),
			handleIfHashBad: spy('hashBad'),
			handleIfMoreThan3DaysPassed: spy('tooOld'),
			handleIfAccountDeleted: spy('deleted'),
			handleIfAccountDisabled: spy('disabled')
		}
		const chain = createAssertVerifyEmailAllowed({ paths: DEFAULT_VERIFY_EMAIL_PATHS, ...guards } as never)
		const user = makeUser()

		const uId = await chain(user, EMAIL, GOOD_HASH)

		expect(calls).to.deep.equal(['alreadyValid', 'hashBad', 'deleted', 'disabled', 'tooOld'])
		expect(guards.handleIfEmailAlreadyValid.firstCall.args).to.deep.equal([EMAIL, false])
		expect(guards.handleIfHashBad.firstCall.args[0]).to.deep.include({ uEmail: EMAIL, hash: GOOD_HASH, dbHash: STORED_HASH })
		expect(guards.handleIfMoreThan3DaysPassed.firstCall.args[0]).to.equal(EMAIL)
		expect(guards.handleIfMoreThan3DaysPassed.firstCall.args[1]).to.be.instanceOf(Date)
		expect(guards.handleIfAccountDeleted.firstCall.args).to.deep.equal([EMAIL, false])
		expect(guards.handleIfAccountDisabled.firstCall.args).to.deep.equal([EMAIL, false])
		expect(String(uId)).to.equal(String((user as unknown as { _id: Types.ObjectId })._id))
	})

	// Order: already valid, bad DB, hash, deleted, disabled, 3 days. 1 spec per adjacent pair. Both guards of the pair
	// reject, with names → the error says which ran first, the other's stub must stay untouched. Swap of the pair → fail.
	describe('order: each guard runs before the next one', () => {
		type TGuardName = 'handleIfEmailAlreadyValid' | 'handleIfHashBad' | 'handleIfAccountDeleted' | 'handleIfAccountDisabled' | 'handleIfMoreThan3DaysPassed'

		/** Every injected guard resolves, except the ones named: those reject with `new Error(<their name>)`. */
		function chainRejecting(...rejecting: TGuardName[]) {
			const guard = (name: TGuardName) => (rejecting.includes(name) ? sinon.stub().rejects(new Error(name)) : sinon.stub().resolves())
			const guards = {
				handleIfEmailAlreadyValid: guard('handleIfEmailAlreadyValid'),
				handleIfHashBad: guard('handleIfHashBad'),
				handleIfAccountDeleted: guard('handleIfAccountDeleted'),
				handleIfAccountDisabled: guard('handleIfAccountDisabled'),
				handleIfMoreThan3DaysPassed: guard('handleIfMoreThan3DaysPassed')
			}
			return { guards, chain: createAssertVerifyEmailAllowed({ paths: DEFAULT_VERIFY_EMAIL_PATHS, ...guards } as never) }
		}

		it('already valid before bad database: an already valid row with a missing counter is refused by the first', async () => {
			const { guards, chain } = chainRejecting('handleIfEmailAlreadyValid')

			const caught = (await expectRejects(() =>
				chain(makeUser({ emailOverrides: { requestTimes: undefined, valid: true } }), EMAIL, GOOD_HASH)
			)) as Error

			// handleBadDB first → EMAIL_CHECK_LINK and the guard never called
			expect(caught.message).to.equal('handleIfEmailAlreadyValid')
			expect(guards.handleIfEmailAlreadyValid.calledOnce).to.equal(true)
		})

		it('bad database before hash: a row with a missing counter never reaches the hash guard', async () => {
			const { guards, chain } = chainRejecting('handleIfHashBad')

			const caught = (await expectRejects(() =>
				chain(makeUser({ emailOverrides: { requestTimes: undefined } }), EMAIL, GOOD_HASH)
			)) as Error

			// hash first → its own error and the guard called
			expect(caught.message).to.equal(EMAIL_CHECK_LINK)
			expect(guards.handleIfHashBad.called).to.equal(false)
		})

		it('hash before deleted: a deleted row with a wrong hash is refused by the hash guard, the flag guard is never called', async () => {
			// nobody without the link can make the package mail the "disabled" notice
			const { guards, chain } = chainRejecting('handleIfHashBad', 'handleIfAccountDeleted')

			const caught = (await expectRejects(() => chain(makeUser({ deleted: true }), EMAIL, 'wrong'))) as Error

			expect(caught.message).to.equal('handleIfHashBad')
			expect(guards.handleIfAccountDeleted.called).to.equal(false)
		})

		it('deleted before disabled: a row with both flags is refused by the deleted guard, the disabled guard is never called', async () => {
			const { guards, chain } = chainRejecting('handleIfAccountDeleted', 'handleIfAccountDisabled')

			const caught = (await expectRejects(() => chain(makeUser({ deleted: true, disabled: true }), EMAIL, GOOD_HASH))) as Error

			expect(caught.message).to.equal('handleIfAccountDeleted')
			expect(guards.handleIfAccountDisabled.called).to.equal(false)
		})

		it('disabled before 3 days: a disabled row with an expired link is refused by the disabled guard, the disposal guard is never called', async () => {
			// B-02: the only guard that still disposes of a row runs last → flagged pending address never freed by an expired link
			const { guards, chain } = chainRejecting('handleIfAccountDisabled', 'handleIfMoreThan3DaysPassed')
			const old = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)

			const caught = (await expectRejects(() =>
				chain(makeUser({ disabled: true, emailOverrides: { dateLastReq: old } }), EMAIL, GOOD_HASH)
			)) as Error

			expect(caught.message).to.equal('handleIfAccountDisabled')
			expect(guards.handleIfMoreThan3DaysPassed.called).to.equal(false)
		})
	})

	it('does not enable the account itself — that stays with the caller', async () => {
		// Mutation: enableEmailAccess moved ahead of the remaining guards → access granted
		// even when a later guard would still have thrown. Keeping the irreversible side
		// effect outside this fn makes that reordering impossible, not merely untested: all
		// this can do is return an id.
		const uId = await assertVerifyEmailAllowed(makeUser(), EMAIL, GOOD_HASH)
		expect(uId).to.be.instanceOf(Types.ObjectId)
	})

	for (const [label, emailOverrides] of [
		['requestTimes', { requestTimes: undefined }],
		['dateLastReq', { dateLastReq: undefined }]
	] as const) {
		it(`stored hash without ${label} → handleBadDB halts the chain with EMAIL_CHECK_LINK before the hash guard`, async () => {
			// Mutation: handleBadDB call deleted → incomplete row flows into the guards (all stubbed here) and is honoured.
			const spy = () => sinon.stub().resolves()
			const guards = {
				handleIfEmailAlreadyValid: spy(),
				handleIfHashBad: spy(),
				handleIfMoreThan3DaysPassed: spy(),
				handleIfAccountDeleted: spy(),
				handleIfAccountDisabled: spy()
			}
			const chain = createAssertVerifyEmailAllowed({ paths: DEFAULT_VERIFY_EMAIL_PATHS, ...guards } as never)

			const caught = (await expectRejects(() => chain(makeUser({ emailOverrides }), EMAIL, GOOD_HASH))) as Error

			expect(caught.message).to.equal(EMAIL_CHECK_LINK)
			expect(guards.handleIfEmailAlreadyValid.calledOnce).to.equal(true)
			expect(guards.handleIfHashBad.called).to.equal(false)
		})
	}
})
