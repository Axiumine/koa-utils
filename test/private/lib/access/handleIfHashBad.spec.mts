/**
 * Tests for private/lib/access/handleIfHashBad.mts
 *
 * Chain: incReqTimes (injected writer) → mailer.wrongHash → throw Error(EMAIL_CHECK_LINK)
 *
 * Branches:
 * - token not matching dbHash → incReqTimes + wrongHash(uEmail, requestTimes + 1) → throw Error(EMAIL_CHECK_LINK)
 * - token not matching dbHash, requestTimes omitted → wrongHash called with 1
 * - token matching dbHash → resolve, no side effects. dbHash = digest (new rows) or raw 50 chars (rows before upgrade)
 * - dbHash '' (stored empty) → never match, even for hash '' → strike + mail + throw
 * - dbHash any other shape (not 50 `[0-9a-v]`, not 43 base64url) → never match, even for hash equal to it
 * - SECURITY: stored digest submitted as the hash → strike, never match (digest never accepted through raw compare)
 * - mailer reject / throw / hang → still strike + throw EMAIL_CHECK_LINK at once (mail detached via notify)
 * - near-miss hash (prefix, longer, empty, 'undefined') + undefined dbHash → strike like any wrong hash
 *
 * Compare go through matchesStoredToken → safeEqualSecret / safeEqualToDigest (constant time), 1 timingSafeEqual per call.
 * Same outcome as old `!==` per input, except wrong-shape stored value → never match.
 */
import { createHandleIfHashBad, handleIfHashBad } from '@private/lib/access/handleIfHashBad.mjs'
import { EMAIL_CHECK_LINK } from '@private/lib/access/Constants.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import { Types } from 'mongoose'

import { breakMailerStub, MAILER_FAILURES, runWithBrokenMailer } from '../../../helpers/brokenMailer.mjs'
import { fakeVerifyEmailMailer, IFakeVerifyEmailMailer } from '../../../helpers/fakeVerifyEmailMailer.mjs'
import { flushDetached } from '../../../helpers/flushDetached.mjs'
import { STORED_A, STORED_B, TOKEN_A, TOKEN_B } from '../../../helpers/tokenFixtures.mjs'
import { expectOneDigestCompare, releaseTimingSafeEqual, stubTimingSafeEqual } from '../../../helpers/timingSafeEqualProbe.mjs'

// ---------------------------------------------------------------------------

describe('handleIfHashBad', () => {
	let incReqTimesFake: sinon.SinonStub
	let mailer: IFakeVerifyEmailMailer
	let guard: ReturnType<typeof createHandleIfHashBad>

	beforeEach(() => {
		incReqTimesFake = sinon.stub().resolves()
		mailer = fakeVerifyEmailMailer()
		guard = createHandleIfHashBad(incReqTimesFake as never, mailer)
	})

	afterEach(() => {
		releaseTimingSafeEqual()
	})

	it('hash mismatch → increments requestTimes, sends wrongHash email, throws EMAIL_CHECK_LINK error', async () => {
		const uId = new Types.ObjectId()

		let caught: unknown
		try {
			await guard({ uId, uEmail: 'user@test.com', hash: TOKEN_B, requestTimes: 3, dbHash: STORED_A })
		} catch (e) {
			caught = e
		}

		expect(caught).to.be.instanceOf(Error)
		expect((caught as Error).message).to.equal(EMAIL_CHECK_LINK)
		await flushDetached()

		expect(incReqTimesFake.calledOnceWith(uId)).to.equal(true)
		expect(mailer.wrongHash.calledOnce).to.equal(true)
		expect(mailer.wrongHash.firstCall.args).to.deep.equal(['user@test.com', 4])
	})

	for (const how of MAILER_FAILURES) {
		it(`SECURITY: mailer ${how} → strike still counted, still throws EMAIL_CHECK_LINK at once, nothing unhandled`, async () => {
			const reported = breakMailerStub(mailer.wrongHash, how)
			const uId = new Types.ObjectId()

			const { thrown, events, unhandled } = await runWithBrokenMailer(() =>
				guard({ uId, uEmail: 'broken@test.com', hash: TOKEN_B, requestTimes: 1, dbHash: STORED_A })
			)

			// strike is a DB write, awaited and done before the mail is even queued
			expect(incReqTimesFake.calledOnceWith(uId)).to.equal(true)
			expect((thrown as Error).message).to.equal(EMAIL_CHECK_LINK)
			expect(events.map((e) => e.exceptionMessage)).to.deep.equal(reported === undefined ? [] : [reported])
			expect(unhandled).to.deep.equal([])
		})
	}

	// safeEqualSecret('', '') is true: a stored '' (consumer default, legacy migration) would accept a link
	// whose hash is '' → account activated with no secret. Empty stored hash = no secret = strike.
	it('SECURITY: stored dbHash "" never matches, even for an empty hash in the link', async () => {
		const uId = new Types.ObjectId()

		let caught: unknown
		try {
			await guard({ uId, uEmail: 'user@test.com', hash: '', requestTimes: 1, dbHash: '' })
		} catch (e) {
			caught = e
		}
		await flushDetached()

		expect((caught as Error).message).to.equal(EMAIL_CHECK_LINK)
		expect(incReqTimesFake.calledOnceWith(uId)).to.equal(true)
		expect(mailer.wrongHash.firstCall.args).to.deep.equal(['user@test.com', 2])
	})

	it('SECURITY: stored dbHash "" is refused before the compare, a forced "equal" verdict cannot accept it', async () => {
		const probe = stubTimingSafeEqual(true)

		let caught: unknown
		try {
			await guard({ uId: new Types.ObjectId(), uEmail: 'user@test.com', hash: 'anything', dbHash: '' })
		} catch (e) {
			caught = e
		}

		expect((caught as Error).message).to.equal(EMAIL_CHECK_LINK)
		expect(probe.called).to.equal(false)
		expect(incReqTimesFake.calledOnce).to.equal(true)
	})

	it('hash mismatch with dbHash undefined → still throws and sends wrongHash email', async () => {
		const uId = new Types.ObjectId()

		let caught: unknown
		try {
			await guard({ uId, uEmail: 'user@test.com', hash: 'someHash', requestTimes: 0, dbHash: undefined })
		} catch (e) {
			caught = e
		}

		await flushDetached()

		expect(caught).to.be.instanceOf(Error)
		expect((caught as Error).message).to.equal(EMAIL_CHECK_LINK)
		expect(mailer.wrongHash.firstCall.args).to.deep.equal(['user@test.com', 1])
	})

	it('hash mismatch with requestTimes omitted (default 0) → wrongHash called with 1', async () => {
		const uId = new Types.ObjectId()

		let caught: unknown
		try {
			await guard({ uId, uEmail: 'user@test.com', hash: TOKEN_B, requestTimes: undefined, dbHash: STORED_A })
		} catch (e) {
			caught = e
		}

		await flushDetached()

		expect(caught).to.be.instanceOf(Error)
		expect(mailer.wrongHash.firstCall.args).to.deep.equal(['user@test.com', 1])
	})

	// SECURITY: digest read off DB copy, submitted as hash → raw compare would accept it.
	for (const [label, sent] of [
		['strict prefix of the token', TOKEN_A.slice(0, 49)],
		['token with 1 extra char', TOKEN_A + 'a'],
		['empty hash', ''],
		['literal "undefined"', 'undefined'],
		['the stored digest itself', STORED_A],
		['the stored digest hashed once more', tokenDigest(STORED_A)]
	] as const) {
		it(`near-miss hash (${label}) → still strike + wrongHash mail + throw`, async () => {
			const uId = new Types.ObjectId()

			let caught: unknown
			try {
				await guard({ uId, uEmail: 'user@test.com', hash: sent, requestTimes: 1, dbHash: STORED_A })
			} catch (e) {
				caught = e
			}

			await flushDetached()

			expect((caught as Error).message).to.equal(EMAIL_CHECK_LINK)
			expect(incReqTimesFake.calledOnceWith(uId)).to.equal(true)
			expect(mailer.wrongHash.firstCall.args).to.deep.equal(['user@test.com', 2])
		})
	}

	it('dbHash undefined never matches: literal "undefined" + empty hash both strike', async () => {
		for (const sent of ['undefined', '']) {
			incReqTimesFake.resetHistory()
			let caught: unknown
			try {
				await guard({ uId: new Types.ObjectId(), uEmail: 'user@test.com', hash: sent, dbHash: undefined })
			} catch (e) {
				caught = e
			}

			expect((caught as Error).message, sent).to.equal(EMAIL_CHECK_LINK)
			expect(incReqTimesFake.calledOnce, sent).to.equal(true)
		}
	})

	it('the token matches the stored digest → resolves without throwing and without side effects', async () => {
		const uId = new Types.ObjectId()

		const result = await guard({ uId, uEmail: 'user@test.com', hash: TOKEN_A, requestTimes: 2, dbHash: STORED_A })

		expect(result).to.equal(undefined)
		expect(incReqTimesFake.called).to.equal(false)
		expect(mailer.wrongHash.called).to.equal(false)
	})

	it('a raw 50-character token stored before the upgrade still matches the same token', async () => {
		const result = await guard({ uId: new Types.ObjectId(), uEmail: 'user@test.com', hash: TOKEN_A, requestTimes: 2, dbHash: TOKEN_A })

		expect(result).to.equal(undefined)
		expect(incReqTimesFake.called).to.equal(false)
		expect(mailer.wrongHash.called).to.equal(false)
	})

	it('SECURITY: the stored digest, submitted as the hash, strikes: a digest never matches through a raw compare', async () => {
		let caught: unknown
		try {
			await guard({ uId: new Types.ObjectId(), uEmail: 'user@test.com', hash: STORED_A, requestTimes: 2, dbHash: STORED_A })
		} catch (e) {
			caught = e
		}
		await flushDetached()

		expect((caught as Error).message).to.equal(EMAIL_CHECK_LINK)
		expect(incReqTimesFake.calledOnce).to.equal(true)
		expect(mailer.wrongHash.firstCall.args).to.deep.equal(['user@test.com', 3])
	})

	// stored value neither shape → no token: same text submitted never match.
	for (const [label, stored] of [
		['49 characters of the token alphabet', TOKEN_A.slice(0, 49)],
		['51 characters of the token alphabet', TOKEN_A + 'a'],
		['50 characters with one outside [0-9a-v]', 'w' + TOKEN_A.slice(1)],
		['42 characters of base64url', STORED_A.slice(0, 42)],
		['44 characters of base64url', STORED_A + 'A'],
		['the literal "undefined"', 'undefined']
	] as const) {
		it(`SECURITY: a stored value of another shape (${label}) never matches, even the same text`, async () => {
			let caught: unknown
			try {
				await guard({ uId: new Types.ObjectId(), uEmail: 'user@test.com', hash: stored, requestTimes: 1, dbHash: stored })
			} catch (e) {
				caught = e
			}
			await flushDetached()

			expect((caught as Error).message).to.equal(EMAIL_CHECK_LINK)
			expect(incReqTimesFake.calledOnce).to.equal(true)
		})
	}

	// revert call site to `hash !== dbHash` → every spec above stay green: same verdict per input.
	// Forced verdict split them → compare MUST go through matchesStoredToken → timingSafeEqual. Both stored shapes.
	for (const [label, stored] of [
		['digest', STORED_B],
		['raw token from before the upgrade', TOKEN_B]
	] as const) {
		it(`constant-time compare (stored ${label}): forced "equal" verdict accepts a different hash, via 2 digests`, async () => {
			const probe = stubTimingSafeEqual(true)

			const result = await guard({ uId: new Types.ObjectId(), uEmail: 'user@test.com', hash: TOKEN_A, dbHash: stored })

			expect(result).to.equal(undefined)
			expectOneDigestCompare(probe)
			expect(incReqTimesFake.called).to.equal(false)
			expect(mailer.wrongHash.called).to.equal(false)
		})

		it(`constant-time compare (stored ${label}): forced "different" verdict rejects the identical token`, async () => {
			const probe = stubTimingSafeEqual(false)

			let caught: unknown
			try {
				await guard({ uId: new Types.ObjectId(), uEmail: 'user@test.com', hash: TOKEN_B, dbHash: stored })
			} catch (e) {
				caught = e
			}

			await flushDetached()

			expect((caught as Error).message).to.equal(EMAIL_CHECK_LINK)
			expectOneDigestCompare(probe)
			expect(incReqTimesFake.calledOnce).to.equal(true)
			expect(mailer.wrongHash.calledOnce).to.equal(true)
		})
	}

	it('a stored value of another shape reaches no compare at all: a forced "equal" verdict cannot accept it', async () => {
		const probe = stubTimingSafeEqual(true)

		let caught: unknown
		try {
			await guard({ uId: new Types.ObjectId(), uEmail: 'user@test.com', hash: 'anything', dbHash: 'anything' })
		} catch (e) {
			caught = e
		}

		expect((caught as Error).message).to.equal(EMAIL_CHECK_LINK)
		expect(probe.called).to.equal(false)
	})

	it('the bound default writes through UserBase and reaches SocketLabs wrongHash', async () => {
		const updateOneStub = sinon.stub(UserBase, 'updateOne').resolves({ modifiedCount: 1 } as never)
		const wrongHashStub = sinon.stub(SocketLabsLib.prototype, 'wrongHash').resolves()
		const uId = new Types.ObjectId()
		// Address used by this test only — default binding debounce per address + template.
		const email = 'bound-wrong-hash@test.com'

		let caught: unknown
		try {
			await handleIfHashBad({ uId, uEmail: email, hash: 'wrong', requestTimes: 3, dbHash: 'right' })
		} catch (e) {
			caught = e
		}

		expect((caught as Error).message).to.equal(EMAIL_CHECK_LINK)
		expect(updateOneStub.calledOnce).to.equal(true)
		await flushDetached()

		expect(updateOneStub.firstCall.args[0]).to.deep.equal({ _id: uId })
		expect(wrongHashStub.calledOnceWith(email, 4)).to.equal(true)
	})
})
