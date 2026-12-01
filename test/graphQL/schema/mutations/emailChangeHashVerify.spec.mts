/**
 * Tests for graphQL/schema/mutations/emailChangeHashVerify.mts
 *
 * Branches:
 * - email empty / > 255 chars → 400 before any DB call (checkEmailLen); padded + mixed case → normalised
 * - user === null (email not found) → return false
 * - hash match + dateLastReq undefined → throw 500
 * - hash match + link too old (> 3 days) → return false, mail hashReqTooOld
 * - hash match + link fresh + account.deleted → return false
 * - hash match + link fresh + account.disabled → return false, mail accountDisabled
 * - hash match + link fresh + valid + qty > 0 (email taken) → return false
 * - hash match + link fresh + valid + qty = 0 → confirmNewEmail → return true
 * - hash mismatch + requestTimes undefined → throw 500
 * - hash mismatch + requestTimes defined → incReqTimes + mail wrongHash(requestTimes + 1) → return false
 * - strike > 5 → no wrongHash mail (builder throw past 5)
 * - sent hash not a string (direct call) → wrong hash, 1 strike + 1 mail, false, no TypeError
 * - stored hash '' → never match, even for sent ''
 * - stored = digest (new rows) or raw 50 chars (rows before upgrade) → right token matches; other shape → never matches
 * - SECURITY: stored digest submitted as the hash → no match, strike (digest never accepted through raw compare)
 * - several rows share newEmailTmp → row whose stored hash match is the one confirmed; none match → first struck
 * - read has NO sort (index walk costs more than scan), cap 100 examined (101 read), rows put in _id order in memory
 * - at cap → as before; past cap → Sentry (fixed text), a miss strikes nobody
 * - mailer reject / sync throw (wrongHash, hashReqTooOld, accountDisabled) → still false, Sentry, no unhandledRejection
 * - projection cover every field resolve() read (regression: requestTimes was missing)
 *
 * emailChangeHashVerify use NO mongoose.startSession — direct model calls.
 */
import {
	createEmailChangeHashVerifyMutation,
	emailChangeHashVerify
} from '../../../../dist/graphQL/schema/mutations/emailChangeHashVerify.mjs'
import { DEFAULT_VERIFY_EMAIL_PATHS } from '@lib/access/accessPaths.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import { Types } from 'mongoose'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { probeDigestInputs } from '../../../helpers/digestInputProbe.mjs'
import { fakeVerifyEmailMailer } from '../../../helpers/fakeVerifyEmailMailer.mjs'
import { flushDetached } from '../../../helpers/flushDetached.mjs'
import { probeSentry } from '../../../helpers/sentryProbe.mjs'
import { STORED_A, STORED_B, TOKEN_A, TOKEN_B } from '../../../helpers/tokenFixtures.mjs'
import { expectOneDigestCompare, releaseTimingSafeEqual, stubTimingSafeEqual } from '../../../helpers/timingSafeEqualProbe.mjs'

// ---------------------------------------------------------------------------

/** Chain for countDocuments */
function makeCountQuery(count: number) {
	return Promise.resolve(count)
}

/** Chain for UserBase.updateOne (used by confirmNewEmail and incReqTimes — no session chaining) */
function makeExecChain() {
	const q = {
		exec: () => Promise.resolve({ modifiedCount: 1 })
	}
	return q
}

/** Projection handed to .select(), every .sort() call, cap handed to .limit(): last resolve() call, captured by makeFindChain. */
let selectedFields = ''
let sortCalls: unknown[] = []
let limitUsed: number | undefined

/**
 * Build the rows returned by:
 *   UserBase.find({ 'account.email.newEmailTmp': uEmail })
 *     .select('_id account.email.hash account.email.dateLastReq account.email.requestTimes account.deleted account.disabled')
 *     .limit(101)
 *     .lean()
 *
 * Chain is find().select().limit().lean() → several rows can share one pending address, resolver pick the one
 * whose hash match. Like the server, the chain hand back at most `cap` rows of what it was given, in the order given
 * (server natural order, NOT _id order). `.sort()` still exist on the stage, only to record the call: resolver
 * must not call it, a sort without an index walk the whole _id index.
 *
 * Projection + sort + limit args recorded, not discarded. A stub handing back a hand-built doc whatever was selected
 * cannot see a field missing from the projection — exactly how the requestTimes omission survived a
 * green 100% gate.
 */
function makeFindChain(rows: unknown[]) {
	const stage = {
		sort: (order: unknown) => {
			sortCalls.push(order)
			return stage
		},
		limit: (cap: number) => {
			limitUsed = cap
			return { lean: () => Promise.resolve(rows.slice(0, cap)) }
		}
	}
	return {
		select: (fields: string) => {
			selectedFields = fields
			return stage
		}
	}
}

/** One pending row, or none (null). */
function makeFindOneChain(value: unknown) {
	return makeFindChain(value === null ? [] : [value])
}

// `hash` = raw token owner hold → row store its digest (shape package write). `stored` = exact stored value:
// legacy raw token, planted digest, empty or odd shape.
function fakeUser(overrides: {
	hash?: string
	stored?: string
	dateLastReq?: Date
	requestTimes?: number
	deleted?: boolean
	disabled?: boolean
} = {}) {
	return {
		_id: new Types.ObjectId(),
		account: {
			email: {
				hash: overrides.stored ?? tokenDigest(overrides.hash ?? 'correctHash'),
				dateLastReq: overrides.dateLastReq ?? new Date(),
				requestTimes: overrides.requestTimes ?? 1
			},
			deleted: overrides.deleted ?? false,
			disabled: overrides.disabled ?? false
		}
	}
}

/** Same row with a fixed ObjectId, `n` as its last bytes: byte order of the id text follow `n`. */
function withId<T extends object>(row: T, n: number) {
	return Object.assign(row, { _id: new Types.ObjectId(n.toString(16).padStart(24, '0')) })
}

// ---------------------------------------------------------------------------

describe('emailChangeHashVerify — resolve', () => {
	let findStub: sinon.SinonStub
	let countDocumentsStub: sinon.SinonStub
	let updateOneStub: sinon.SinonStub
	let hashReqTooOldStub: sinon.SinonStub
	let accountDisabledStub: sinon.SinonStub
	let wrongHashStub: sinon.SinonStub

	beforeEach(() => {
		selectedFields = ''
		sortCalls = []
		limitUsed = undefined
		findStub = sinon.stub(UserBase, 'find')
		countDocumentsStub = sinon.stub(UserBase, 'countDocuments')
		updateOneStub = sinon.stub(UserBase, 'updateOne').returns(makeExecChain() as never)
		hashReqTooOldStub = sinon.stub(SocketLabsLib.prototype, 'hashReqTooOld').resolves()
		accountDisabledStub = sinon.stub(SocketLabsLib.prototype, 'accountDisabled').resolves()
		wrongHashStub = sinon.stub(SocketLabsLib.prototype, 'wrongHash').resolves()
	})

	afterEach(() => {
		releaseTimingSafeEqual()
	})

	// -------------------------------------------------------------------------
	// email not found
	// -------------------------------------------------------------------------

	it('user not found → returns false', async () => {
		findStub.returns(makeFindOneChain(null))

		const result = await emailChangeHashVerify.resolve(null, { email: 'x@test.com', hash: 'h' })

		expect(result).to.equal(false)
	})

	// -------------------------------------------------------------------------
	// hash matches
	// -------------------------------------------------------------------------

	it('hash matches + dateLastReq undefined → throws 500 Internal Server Error', async () => {
		const user = fakeUser({ hash: 'correctHash' })
		// remove dateLastReq so it is undefined
		delete (user.account.email as { dateLastReq?: Date }).dateLastReq
		findStub.returns(makeFindOneChain(user))

		await expectGraphQLErrorAsync(
			() => emailChangeHashVerify.resolve(null, { email: 'u@test.com', hash: 'correctHash' }),
			500,
			'Internal Server Error'
		)
	})

	it('hash matches + link too old (> 3 days) → returns false and sends hashReqTooOld', async () => {
		// 4 days ago — must be a Date object (isoToTimestamp calls .getTime())
		const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)
		findStub.returns(makeFindOneChain(fakeUser({ hash: 'correctHash', dateLastReq: fourDaysAgo })))

		const result = await emailChangeHashVerify.resolve(null, { email: 'u@test.com', hash: 'correctHash' })
		await flushDetached()

		expect(result).to.equal(false)
		expect(hashReqTooOldStub.calledOnce).to.equal(true)
	})

	it('hash matches + fresh link + account.deleted → returns false', async () => {
		findStub.returns(makeFindOneChain(fakeUser({ hash: 'correctHash', deleted: true })))

		const result = await emailChangeHashVerify.resolve(null, { email: 'u@test.com', hash: 'correctHash' })
		await flushDetached()

		expect(result).to.equal(false)
		expect(accountDisabledStub.called).to.equal(false)
	})

	it('hash matches + fresh link + account.disabled → returns false and sends accountDisabled', async () => {
		findStub.returns(makeFindOneChain(fakeUser({ hash: 'correctHash', disabled: true })))

		const result = await emailChangeHashVerify.resolve(null, { email: 'u@test.com', hash: 'correctHash' })
		await flushDetached()

		expect(result).to.equal(false)
		expect(accountDisabledStub.calledOnce).to.equal(true)
	})

	it('hash matches + fresh link + valid + email already taken (qty > 0) → returns false', async () => {
		findStub.returns(makeFindOneChain(fakeUser({ hash: 'correctHash' })))
		countDocumentsStub.returns(makeCountQuery(1))

		const result = await emailChangeHashVerify.resolve(null, { email: 'taken@test.com', hash: 'correctHash' })

		expect(result).to.equal(false)
		expect(updateOneStub.called).to.equal(false)
	})

	it('hash matches + fresh link + valid + email free (qty = 0) → confirmNewEmail → returns true', async () => {
		findStub.returns(makeFindOneChain(fakeUser({ hash: 'correctHash' })))
		countDocumentsStub.returns(makeCountQuery(0))

		const result = await emailChangeHashVerify.resolve(null, { email: 'free@test.com', hash: 'correctHash' })

		expect(result).to.equal(true)
		expect(updateOneStub.calledOnce).to.equal(true)
	})

	// -------------------------------------------------------------------------
	// hash mismatch
	// -------------------------------------------------------------------------

	it('hash mismatch + requestTimes undefined → throws 500 Internal Server Error', async () => {
		const user = fakeUser({ hash: 'differentHash' })
		delete (user.account.email as { requestTimes?: number }).requestTimes
		findStub.returns(makeFindOneChain(user))

		await expectGraphQLErrorAsync(
			() => emailChangeHashVerify.resolve(null, { email: 'u@test.com', hash: 'wrongHash' }),
			500,
			'Internal Server Error'
		)
	})

	it('hash mismatch + requestTimes defined → incReqTimes + sends wrongHash with the strike this attempt makes → returns false', async () => {
		findStub.returns(makeFindOneChain(fakeUser({ hash: 'differentHash', requestTimes: 2 })))

		const result = await emailChangeHashVerify.resolve(null, { email: 'u@test.com', hash: 'wrongHash' })
		await flushDetached()

		expect(result).to.equal(false)
		expect(updateOneStub.calledOnce).to.equal(true) // incReqTimes
		expect(wrongHashStub.calledOnce).to.equal(true)
		// stored counter 2 + this attempt = strike 3, same figure handleIfHashBad mail (requestTimes + 1)
		expect(wrongHashStub.firstCall.args[1]).to.equal(3)
	})

	it('near-miss hash (prefix, longer, empty) → strike path like any wrong hash, never confirms', async () => {
		// Compare via safeEqualSecret (constant time): exact equality only.
		// Own address per iteration: default mailer debounce per address + template, process-wide.
		// last: stored digest itself, off DB copy
		for (const [i, sent] of ['differentHas', 'differentHash!', '', tokenDigest('differentHash')].entries()) {
			wrongHashStub.resetHistory()
			findStub.returns(makeFindOneChain(fakeUser({ hash: 'differentHash', requestTimes: 2 })))

			const result = await emailChangeHashVerify.resolve(null, { email: `near-miss-${i}@test.com`, hash: sent })
			await flushDetached()

			expect(result, sent).to.equal(false)
			expect(wrongHashStub.calledOnce, sent).to.equal(true)
		}
		expect(countDocumentsStub.called, 'confirm path never reached').to.equal(false)
	})

	it('a hash that is not a string (direct call) is a wrong hash: one strike, one wrong-hash mail, false, never a TypeError', async () => {
		// GraphQL type `String!` → only direct caller reach this. `prepareToken` throw TypeError on non-string → would be 500.
		// Same as `handleIfHashBad` + `assertResetAllowed`: guard `typeof` before. Own address per iteration (mailer debounce).
		const sentValues: unknown[] = [undefined, 42, { toString: () => TOKEN_A }, Buffer.from(TOKEN_A)]
		for (const [i, sent] of sentValues.entries()) {
			updateOneStub.resetHistory()
			wrongHashStub.resetHistory()
			findStub.returns(makeFindOneChain(fakeUser({ hash: TOKEN_A, requestTimes: 2 })))

			const result = await emailChangeHashVerify.resolve(null, { email: `non-string-${i}@test.com`, hash: sent as string })
			await flushDetached()

			expect(result, String(i)).to.equal(false)
			expect(updateOneStub.calledOnce, `strike ${i}`).to.equal(true)
			expect(wrongHashStub.calledOnce, `mail ${i}`).to.equal(true)
			expect(wrongHashStub.firstCall.args[1], `strike figure ${i}`).to.equal(3)
		}
		expect(countDocumentsStub.called, 'confirm path never reached').to.equal(false)
	})

	it('stored hash absent → every sent hash is a mismatch, even the literal "undefined"', async () => {
		const user = fakeUser({ requestTimes: 2 })
		delete (user.account.email as { hash?: string }).hash
		findStub.returns(makeFindOneChain(user))

		const result = await emailChangeHashVerify.resolve(null, { email: 'no-stored-hash@test.com', hash: 'undefined' })
		await flushDetached()

		expect(result).to.equal(false)
		expect(wrongHashStub.calledOnce).to.equal(true)
	})

	// -------------------------------------------------------------------------
	// stored shapes: digest (new rows), raw 50 chars (pre-upgrade rows), other
	// -------------------------------------------------------------------------

	describe('SECURITY: what the row stores', () => {
		it('a row that holds the digest of the token confirms that token, and the stored value is a 43-char digest', async () => {
			const user = fakeUser({ hash: TOKEN_A })
			findStub.returns(makeFindOneChain(user))
			countDocumentsStub.returns(makeCountQuery(0))

			const result = await emailChangeHashVerify.resolve(null, { email: 'digest-row@test.com', hash: TOKEN_A })

			expect(user.account.email.hash).to.equal(STORED_A)
			expect(result).to.equal(true)
		})

		it('a row from before the upgrade (raw 50-char token) still confirms the same token, and not another', async () => {
			findStub.returns(makeFindOneChain(fakeUser({ stored: TOKEN_A, requestTimes: 2 })))
			countDocumentsStub.returns(makeCountQuery(0))
			expect(await emailChangeHashVerify.resolve(null, { email: 'legacy-row@test.com', hash: TOKEN_A })).to.equal(true)

			findStub.returns(makeFindOneChain(fakeUser({ stored: TOKEN_A, requestTimes: 2 })))
			expect(await emailChangeHashVerify.resolve(null, { email: 'legacy-row-2@test.com', hash: TOKEN_B })).to.equal(false)
			await flushDetached()
			expect(wrongHashStub.calledOnce).to.equal(true)
		})

		// digest read off DB copy, submitted as token → raw compare would confirm change
		it('the stored digest submitted as the hash is a wrong hash: strike, never confirmed', async () => {
			findStub.returns(makeFindOneChain(fakeUser({ stored: STORED_A, requestTimes: 2 })))

			const result = await emailChangeHashVerify.resolve(null, { email: 'planted-digest@test.com', hash: STORED_A })
			await flushDetached()

			expect(result).to.equal(false)
			expect(wrongHashStub.calledOnce).to.equal(true)
			expect(countDocumentsStub.called).to.equal(false)
		})

		it('the stored digest is a wrong hash among several rows too: nobody confirmed, the first row struck', async () => {
			const { first, second } = { first: withId(fakeUser({ stored: STORED_A }), 1), second: withId(fakeUser({ stored: STORED_B }), 2) }
			const incReqTimes = sinon.stub().resolves()
			const confirmNewEmail = sinon.stub().resolves()
			const mutation = createEmailChangeHashVerifyMutation({
				model: UserBase as never,
				paths: DEFAULT_VERIFY_EMAIL_PATHS,
				confirmNewEmail: confirmNewEmail as never,
				incReqTimes: incReqTimes as never,
				mailer: fakeVerifyEmailMailer()
			})
			findStub.returns(makeFindChain([first, second]))

			expect(await mutation.resolve(null, { email: 'y@x.com', hash: STORED_B })).to.equal(false)
			expect(confirmNewEmail.called).to.equal(false)
			expect(incReqTimes.calledOnceWithExactly(first._id)).to.equal(true)
		})

		for (const [label, stored] of [
			['49 characters of the token alphabet', TOKEN_A.slice(0, 49)],
			['51 characters of the token alphabet', TOKEN_A + 'a'],
			['42 characters of base64url', STORED_A.slice(0, 42)],
			['44 characters of base64url', STORED_A + 'A'],
			['the literal "undefined"', 'undefined']
		] as const) {
			it(`a stored value of another shape (${label}) never matches, even the same text sent`, async () => {
				const timing = stubTimingSafeEqual(true)
				findStub.returns(makeFindOneChain(fakeUser({ stored, requestTimes: 2 })))

				const result = await emailChangeHashVerify.resolve(null, { email: 'odd-shape@test.com', hash: stored })
				await flushDetached()

				expect(result).to.equal(false)
				expect(timing.callCount).to.equal(0)
				expect(countDocumentsStub.called).to.equal(false)
			})
		}
	})

	// -------------------------------------------------------------------------
	// constant-time compare
	// -------------------------------------------------------------------------

	// Revert of the compare in loadVerifyContext to `hash === <stored>` keep every spec above green: same verdict
	// per input, and eslint security/detect-possible-timing-attacks miss a member expression. Forced verdict
	// split them → compare MUST go through matchesStoredToken → timingSafeEqual. Legacy raw row: same pair.
	it('constant-time compare (legacy raw row): forced "equal" verdict confirms the change on a different hash', async () => {
		const probe = stubTimingSafeEqual(true)
		findStub.returns(makeFindOneChain(fakeUser({ stored: TOKEN_A })))
		countDocumentsStub.returns(makeCountQuery(0))

		const result = await emailChangeHashVerify.resolve(null, { email: 'legacy-forced-eq@test.com', hash: TOKEN_B })

		expect(result).to.equal(true)
		expectOneDigestCompare(probe)
	})

	it('constant-time compare (legacy raw row): forced "different" verdict strikes the identical token', async () => {
		const probe = stubTimingSafeEqual(false)
		findStub.returns(makeFindOneChain(fakeUser({ stored: TOKEN_A, requestTimes: 2 })))

		const result = await emailChangeHashVerify.resolve(null, { email: 'legacy-forced-ne@test.com', hash: TOKEN_A })
		await flushDetached()

		expect(result).to.equal(false)
		expectOneDigestCompare(probe)
		expect(wrongHashStub.calledOnce).to.equal(true)
	})

	it('constant-time compare: forced "equal" verdict confirms the change on a different hash, via 2 digests', async () => {
		const probe = stubTimingSafeEqual(true)
		findStub.returns(makeFindOneChain(fakeUser({ hash: 'correctHash' })))
		countDocumentsStub.returns(makeCountQuery(0))

		const result = await emailChangeHashVerify.resolve(null, { email: 'forced-equal@test.com', hash: 'wrongHash' })
		await flushDetached()

		expect(result).to.equal(true)
		expectOneDigestCompare(probe)
		expect(wrongHashStub.called).to.equal(false)
	})

	it('constant-time compare: forced "different" verdict strikes the identical hash', async () => {
		const probe = stubTimingSafeEqual(false)
		findStub.returns(makeFindOneChain(fakeUser({ hash: 'correctHash', requestTimes: 2 })))

		const result = await emailChangeHashVerify.resolve(null, { email: 'forced-different@test.com', hash: 'correctHash' })
		await flushDetached()

		expect(result).to.equal(false)
		expectOneDigestCompare(probe)
		expect(wrongHashStub.calledOnce).to.equal(true)
		expect(countDocumentsStub.called).to.equal(false)
	})

	// -------------------------------------------------------------------------
	// empty stored hash
	// -------------------------------------------------------------------------

	// safeEqualSecret('', '') is true and the GraphQL `hash: String!` arg accept ''. Layout / migration storing ''
	// → anyone confirm the email change by sending ''. Empty stored hash = no secret = mismatch.
	describe('SECURITY: stored hash is empty', () => {
		it('sent "" does not confirm the change: strike + wrongHash, never confirmNewEmail', async () => {
			findStub.returns(makeFindOneChain(fakeUser({ stored: '', requestTimes: 2 })))
			countDocumentsStub.returns(makeCountQuery(0))

			const result = await emailChangeHashVerify.resolve(null, { email: 'empty-stored@test.com', hash: '' })
			await flushDetached()

			expect(result).to.equal(false)
			expect(updateOneStub.calledOnce).to.equal(true) // incReqTimes only
			expect(updateOneStub.firstCall.args[1]).to.deep.equal({ $inc: { 'account.email.requestTimes': 1 } })
			expect(wrongHashStub.calledOnce).to.equal(true)
			expect(countDocumentsStub.called).to.equal(false)
		})

		it('a forced "equal" verdict cannot rescue it: the empty stored hash is refused before the compare', async () => {
			const probe = stubTimingSafeEqual(true)
			findStub.returns(makeFindOneChain(fakeUser({ stored: '', requestTimes: 2 })))

			const result = await emailChangeHashVerify.resolve(null, { email: 'empty-forced@test.com', hash: 'anything' })

			expect(result).to.equal(false)
			expect(probe.called).to.equal(false)
		})
	})

	// -------------------------------------------------------------------------
	// email normalisation
	// -------------------------------------------------------------------------

	it('trims and lower-cases the address before the lookup: padded mixed-case input confirms', async () => {
		// stored newEmailTmp never carry spaces → padded input never matched, link never confirmed
		findStub.returns(makeFindOneChain(fakeUser({ hash: 'correctHash' })))
		countDocumentsStub.returns(makeCountQuery(0))

		const result = await emailChangeHashVerify.resolve(null, { email: '  New@Example.COM \t', hash: 'correctHash' })

		expect(result).to.equal(true)
		expect(findStub.firstCall.args[0]).to.deep.equal({ [DEFAULT_VERIFY_EMAIL_PATHS.newEmailTmp]: 'new@example.com' })
		expect(countDocumentsStub.firstCall.args[0]).to.deep.equal({ [DEFAULT_VERIFY_EMAIL_PATHS.email]: 'new@example.com' })
	})

	it('an empty address (or only spaces) → 400 before any DB call', async () => {
		for (const email of ['', '   ']) {
			await expectGraphQLErrorAsync(
				() => emailChangeHashVerify.resolve(null, { email, hash: 'h' }),
				400,
				'Bad Request',
				'Email cannot be empty'
			)
		}
		expect(findStub.called).to.equal(false)
	})

	it('an address over 255 characters → 400 before any DB call, 255 still reaches the lookup', async () => {
		await expectGraphQLErrorAsync(
			() => emailChangeHashVerify.resolve(null, { email: `${'a'.repeat(250)}@x.com`, hash: 'h' }),
			400,
			'Bad Request',
			'Email cannot exceed 255 characters'
		)
		expect(findStub.called).to.equal(false)

		findStub.returns(makeFindOneChain(null))
		const result = await emailChangeHashVerify.resolve(null, { email: `${'a'.repeat(249)}@x.com`, hash: 'h' })
		expect(result).to.equal(false)
		expect(findStub.calledOnce).to.equal(true)
	})

	// -------------------------------------------------------------------------
	// several rows share one pending address
	// -------------------------------------------------------------------------

	// Nothing keep newEmailTmp unique. Two users ask for the same new address → only the first natural-order row
	// was ever compared → second owner's valid link counted as wrong hash on the FIRST row (strike + warning
	// mail to the wrong person) and never confirmed. Pick the row whose stored hash match.
	describe('several accounts hold the same pending address', () => {
		function twoRows() {
			// fixed ids: squatter sorts before owner, no ObjectId counter wrap to flip it
			const squatter = withId(fakeUser({ hash: 'squatterHash', requestTimes: 1 }), 1)
			const owner = withId(fakeUser({ hash: 'ownerHash', requestTimes: 1 }), 2)
			return { squatter, owner }
		}

		it('the owner whose hash matches the second row is confirmed, the first row is not struck or mailed', async () => {
			const { squatter, owner } = twoRows()
			const mailer = fakeVerifyEmailMailer()
			const confirmNewEmail = sinon.stub().resolves()
			const incReqTimes = sinon.stub().resolves()
			const mutation = createEmailChangeHashVerifyMutation({
				model: UserBase as never,
				paths: DEFAULT_VERIFY_EMAIL_PATHS,
				confirmNewEmail: confirmNewEmail as never,
				incReqTimes: incReqTimes as never,
				mailer
			})
			findStub.returns(makeFindChain([squatter, owner]))
			countDocumentsStub.returns(makeCountQuery(0))

			const result = await mutation.resolve(null, { email: 'y@x.com', hash: 'ownerHash' })
			await flushDetached()

			expect(result).to.equal(true)
			expect(confirmNewEmail.calledOnceWithExactly(owner._id, 'y@x.com')).to.equal(true)
			expect(incReqTimes.called).to.equal(false)
			expect(mailer.wrongHash.called).to.equal(false)
		})

		it('the freshness and account checks run on the matched row, not on the first one', async () => {
			const { squatter, owner } = twoRows()
			const mailer = fakeVerifyEmailMailer()
			const confirmNewEmail = sinon.stub().resolves()
			const mutation = createEmailChangeHashVerifyMutation({
				model: UserBase as never,
				paths: DEFAULT_VERIFY_EMAIL_PATHS,
				confirmNewEmail: confirmNewEmail as never,
				incReqTimes: sinon.stub().resolves() as never,
				mailer
			})
			// first row fresh and enabled, matched row disabled → must be refused on the matched row's flag
			owner.account.disabled = true
			findStub.returns(makeFindChain([squatter, owner]))

			const result = await mutation.resolve(null, { email: 'y@x.com', hash: 'ownerHash' })
			await flushDetached()

			expect(result).to.equal(false)
			expect(mailer.accountDisabled.calledOnceWithExactly('y@x.com')).to.equal(true)
			expect(confirmNewEmail.called).to.equal(false)
		})

		it('no row matches → the first row takes the strike and the warning, as with a single row', async () => {
			const { squatter, owner } = twoRows()
			const mailer = fakeVerifyEmailMailer()
			const incReqTimes = sinon.stub().resolves()
			const mutation = createEmailChangeHashVerifyMutation({
				model: UserBase as never,
				paths: DEFAULT_VERIFY_EMAIL_PATHS,
				confirmNewEmail: sinon.stub().resolves() as never,
				incReqTimes: incReqTimes as never,
				mailer
			})
			findStub.returns(makeFindChain([squatter, owner]))

			const result = await mutation.resolve(null, { email: 'y@x.com', hash: 'guess' })
			await flushDetached()

			expect(result).to.equal(false)
			expect(incReqTimes.calledOnceWithExactly(squatter._id)).to.equal(true)
			expect(mailer.wrongHash.calledOnceWithExactly('y@x.com', 2)).to.equal(true)
		})

		it('reads the candidates with no sort, one past the cap of 100, and keeps the hash out of the query', async () => {
			findStub.returns(makeFindOneChain(null))

			await emailChangeHashVerify.resolve(null, { email: 'y@x.com', hash: 'secretHash' })

			expect(sortCalls).to.deep.equal([])
			expect(limitUsed).to.equal(101)
			expect(findStub.firstCall.args[0]).to.deep.equal({ [DEFAULT_VERIFY_EMAIL_PATHS.newEmailTmp]: 'y@x.com' })
			expect(JSON.stringify(findStub.firstCall.args)).to.not.contain('secretHash')
		})

		// Server natural order not _id order, no sort in query → resolver order rows itself. Ids fixed, handed back high first.
		it('rows come back in any order → the same hash on two rows confirms the lowest _id', async () => {
			const low = withId(fakeUser({ hash: 'sharedHash' }), 0xa1)
			const high = withId(fakeUser({ hash: 'sharedHash' }), 0xc2)
			const confirmNewEmail = sinon.stub().resolves()
			const mutation = createEmailChangeHashVerifyMutation({
				model: UserBase as never,
				paths: DEFAULT_VERIFY_EMAIL_PATHS,
				confirmNewEmail: confirmNewEmail as never,
				incReqTimes: sinon.stub().resolves() as never,
				mailer: fakeVerifyEmailMailer()
			})
			findStub.returns(makeFindChain([high, low]))
			countDocumentsStub.returns(makeCountQuery(0))

			const result = await mutation.resolve(null, { email: 'y@x.com', hash: 'sharedHash' })

			expect(result).to.equal(true)
			expect(confirmNewEmail.calledOnceWithExactly(low._id, 'y@x.com')).to.equal(true)
		})

		it('rows come back in any order → no match strikes the lowest _id, not the first one returned', async () => {
			const rows = [0xc2, 0xa1, 0xb0].map((n) => withId(fakeUser({ hash: `hash${n}`, requestTimes: 1 }), n))
			const incReqTimes = sinon.stub().resolves()
			const mailer = fakeVerifyEmailMailer()
			const mutation = createEmailChangeHashVerifyMutation({
				model: UserBase as never,
				paths: DEFAULT_VERIFY_EMAIL_PATHS,
				confirmNewEmail: sinon.stub().resolves() as never,
				incReqTimes: incReqTimes as never,
				mailer
			})
			findStub.returns(makeFindChain(rows))

			const result = await mutation.resolve(null, { email: 'y@x.com', hash: 'guess' })
			await flushDetached()

			expect(result).to.equal(false)
			expect(incReqTimes.calledOnceWithExactly(rows[1]?._id)).to.equal(true)
			expect(mailer.wrongHash.calledOnceWithExactly('y@x.com', 2)).to.equal(true)
		})

		it('every candidate is compared in constant time (one digest compare per row until one matches)', async () => {
			const { squatter, owner } = twoRows()
			const probe = stubTimingSafeEqual(false)
			findStub.returns(makeFindChain([squatter, owner]))

			const result = await emailChangeHashVerify.resolve(null, { email: 'y-forced@x.com', hash: 'ownerHash' })
			await flushDetached()

			// forced "different" verdict: both rows judged through timingSafeEqual, none matches → strike
			expect(result).to.equal(false)
			expect(probe.callCount).to.equal(2)
		})
	})

	// -------------------------------------------------------------------------
	// polluted collection: more rows than the cap hold one address
	// -------------------------------------------------------------------------

	// Cap = 100 rows examined, 101 read. Attacker with many accounts on 1 pending address must not hide the owner's
	// row from its own valid hash. Silent cut at the cap = the 11th-squatter hole of the first fix, only farther away.
	// So: no sort in query, rows put in _id order in memory (up to cap every row read + compared; past cap server order
	// pick which 100 examined, highest _id of the 101 read left out), past the cap → loud (Sentry, fixed text, no
	// address) + fail closed (a miss judged against NO row: no strike, no mail, no confirm). A hash that match an
	// examined row stay honoured → hash prove its owner.
	describe('SECURITY: a polluted collection (more rows than the cap hold one address)', () => {
		const POLLUTED = '[emailChangeHashVerify] one pending address is held by more rows than the cap'

		/** `total` rows in _id order (fixed ids, 1-based), all squatters but the owner's at 0-based `ownerAt` (-1 → no owner row). */
		function crowd(total: number, ownerAt: number) {
			return Array.from({ length: total }, (_, i) =>
				withId(fakeUser({ hash: i === ownerAt ? 'ownerHash' : `squatterHash${i}` }), i + 1)
			)
		}

		function bind(rows: unknown[], mailer = fakeVerifyEmailMailer()) {
			const confirmNewEmail = sinon.stub().resolves()
			const incReqTimes = sinon.stub().resolves()
			const mutation = createEmailChangeHashVerifyMutation({
				model: UserBase as never,
				paths: DEFAULT_VERIFY_EMAIL_PATHS,
				confirmNewEmail: confirmNewEmail as never,
				incReqTimes: incReqTimes as never,
				mailer
			})
			findStub.returns(makeFindChain(rows))
			countDocumentsStub.returns(makeCountQuery(0))
			return { mutation, confirmNewEmail, incReqTimes, mailer }
		}

		async function run(mutation: ReturnType<typeof bind>['mutation'], hash: string) {
			let result: unknown
			const events = await probeSentry(async () => {
				result = await mutation.resolve(null, { email: 'y@x.com', hash })
				await flushDetached()
			})
			return { result, events }
		}

		it('exactly 100 rows, the owner is the 100th → confirmed, nothing reported (the cap itself is not pollution)', async () => {
			const rows = crowd(100, 99)
			const { mutation, confirmNewEmail, incReqTimes } = bind(rows)

			const { result, events } = await run(mutation, 'ownerHash')

			expect(result).to.equal(true)
			expect(confirmNewEmail.calledOnceWithExactly(rows[99]?._id, 'y@x.com')).to.equal(true)
			expect(incReqTimes.called).to.equal(false)
			expect(events).to.deep.equal([])
		})

		it('exactly 100 rows, no match → the first row takes the strike and the warning, nothing reported', async () => {
			const rows = crowd(100, -1)
			const { mutation, incReqTimes, mailer } = bind(rows)

			const { result, events } = await run(mutation, 'guess')

			expect(result).to.equal(false)
			expect(incReqTimes.calledOnceWithExactly(rows[0]?._id)).to.equal(true)
			expect(mailer.wrongHash.calledOnceWithExactly('y@x.com', 2)).to.equal(true)
			expect(events).to.deep.equal([])
		})

		it('101 rows, the owner is the 100th (last one examined) → still confirmed, and the pollution is reported once', async () => {
			const rows = crowd(101, 99)
			const { mutation, confirmNewEmail, incReqTimes } = bind(rows)

			const { result, events } = await run(mutation, 'ownerHash')

			expect(result).to.equal(true)
			expect(confirmNewEmail.calledOnceWithExactly(rows[99]?._id, 'y@x.com')).to.equal(true)
			expect(incReqTimes.called).to.equal(false)
			expect(events).to.deep.equal([{ message: POLLUTED, level: 'warning', exceptionMessage: undefined }])
		})

		// server hand back rows high _id first, 101 read, none sorted by it → resolver sort, left out = highest _id
		it('101 rows handed back in reverse, the owner has the highest _id → left out, false, nothing struck, mailed or confirmed', async () => {
			const rows = crowd(101, 100)
			const { mutation, confirmNewEmail, incReqTimes, mailer } = bind(rows.toReversed())

			const { result, events } = await run(mutation, 'ownerHash')

			expect(result).to.equal(false)
			expect(confirmNewEmail.called).to.equal(false)
			expect(incReqTimes.called).to.equal(false)
			expect(mailer.wrongHash.called).to.equal(false)
			expect(events).to.deep.equal([{ message: POLLUTED, level: 'warning', exceptionMessage: undefined }])
		})

		it('101 rows handed back in reverse, the owner has the lowest _id (returned last) → still confirmed', async () => {
			const rows = crowd(101, 0)
			const { mutation, confirmNewEmail, incReqTimes } = bind(rows.toReversed())

			const { result, events } = await run(mutation, 'ownerHash')

			expect(result).to.equal(true)
			expect(confirmNewEmail.calledOnceWithExactly(rows[0]?._id, 'y@x.com')).to.equal(true)
			expect(incReqTimes.called).to.equal(false)
			expect(events).to.deep.equal([{ message: POLLUTED, level: 'warning', exceptionMessage: undefined }])
		})

		it('101 rows, the owner is the 101st (never examined) → false, nothing struck, mailed or confirmed, reported without the address', async () => {
			const rows = crowd(101, 100)
			const { mutation, confirmNewEmail, incReqTimes, mailer } = bind(rows)

			const { result, events } = await run(mutation, 'ownerHash')

			expect(result).to.equal(false)
			expect(confirmNewEmail.called).to.equal(false)
			expect(incReqTimes.called).to.equal(false)
			expect(mailer.wrongHash.called).to.equal(false)
			expect(events).to.deep.equal([{ message: POLLUTED, level: 'warning', exceptionMessage: undefined }])
			expect(POLLUTED).to.not.contain('x.com')
		})

		it('more than 101 rows exist, no match → same: false, no strike on a squatter row, and at most 100 digest compares', async () => {
			const rows = crowd(250, -1)
			const timing = stubTimingSafeEqual(false)
			const { mutation, incReqTimes, mailer } = bind(rows)

			const { result, events } = await run(mutation, 'guess')

			expect(result).to.equal(false)
			expect(incReqTimes.called).to.equal(false)
			expect(mailer.wrongHash.called).to.equal(false)
			expect(events.map((e) => e.message)).to.deep.equal([POLLUTED])
			// work per anonymous request is bounded by the cap, not by the number of squatters
			expect(timing.callCount).to.equal(100)
		})

		// `hash: String!` has no length cap → the requester sizes the value hashed. safeEqualSecret digest BOTH sides per
		// call, so 100 rows meant 100 digests of the submitted value (measured ~50x CPU on a 1M-char hash). Count, not time:
		// the submitted value reach sha256 once, only the stored hashes (short, DB data) once per examined row.
		for (const total of [1, 2, 100, 250]) {
			it(`SECURITY: ${total} row(s) hold the address → the submitted hash is digested once, each examined stored hash once`, async () => {
				const submitted = 'x'.repeat(50_000)
				const rows = crowd(total, -1)
				const { mutation } = bind(rows)
				const fed = probeDigestInputs()

				const { result } = await run(mutation, submitted)

				expect(result).to.equal(false)
				expect(fed.filter((v) => v === submitted)).to.have.length(1)
				// 1 submitted + 1 digest text (43 chars) + 1 per examined row (cap 100) → nothing else hashed
				expect(fed).to.have.length(2 + Math.min(total, 100))
			})
		}

		it('the single digest of the submitted hash still decides each row: owner at the 100th row confirmed, a one-char-off hash is not', async () => {
			const rows = crowd(100, 99)
			const first = bind(rows)
			expect((await run(first.mutation, 'ownerHash')).result).to.equal(true)

			const second = bind(crowd(100, 99))
			expect((await run(second.mutation, 'ownerHasH')).result).to.equal(false)
			expect(second.incReqTimes.calledOnce).to.equal(true)
		})
	})

	// -------------------------------------------------------------------------
	// strike figure + mail cap
	// -------------------------------------------------------------------------

	// wrongHashMessage throws for times > 5. Through 11.0.0 the mail was `void`-ed: the rejection nobody handled
	// ended the Node process (default unhandled-rejections=throw) on the first wrong hash past the cap, once the
	// 15 min debounce lapsed. One unauthenticated request, repeatable after every restart.
	describe('SECURITY: wrong-hash mail past the 5-strike figure', () => {
		const mutationWith = (mailer: ReturnType<typeof fakeVerifyEmailMailer>) =>
			createEmailChangeHashVerifyMutation({
				model: UserBase as never,
				paths: DEFAULT_VERIFY_EMAIL_PATHS,
				confirmNewEmail: sinon.stub().resolves() as never,
				incReqTimes: sinon.stub().resolves() as never,
				mailer
			})

		it('stored counter 4 → strike 5 → the last warning is still mailed', async () => {
			const mailer = fakeVerifyEmailMailer()
			findStub.returns(makeFindOneChain(fakeUser({ hash: 'differentHash', requestTimes: 4 })))

			expect(await mutationWith(mailer).resolve(null, { email: 'u@test.com', hash: 'wrongHash' })).to.equal(false)
			await flushDetached()

			expect(mailer.wrongHash.calledOnceWithExactly('u@test.com', 5)).to.equal(true)
		})

		it('stored counter 5 → strike 6 → no warning is built, answer stays false', async () => {
			const mailer = fakeVerifyEmailMailer()
			findStub.returns(makeFindOneChain(fakeUser({ hash: 'differentHash', requestTimes: 5 })))

			expect(await mutationWith(mailer).resolve(null, { email: 'u@test.com', hash: 'wrongHash' })).to.equal(false)
			await flushDetached()

			expect(mailer.wrongHash.called).to.equal(false)
		})

		it('the real SocketLabs builder past the cap: false, no unhandled rejection, nothing sent', async () => {
			// restore real wrongHash → wrongHashMessage(7) throws inside the async method if it is ever reached
			wrongHashStub.restore()
			const unhandled: unknown[] = []
			const onUnhandled = (reason: unknown): void => void unhandled.push(reason)
			process.on('unhandledRejection', onUnhandled)
			try {
				const mutation = createEmailChangeHashVerifyMutation({
					model: UserBase as never,
					paths: DEFAULT_VERIFY_EMAIL_PATHS,
					confirmNewEmail: sinon.stub().resolves() as never,
					incReqTimes: sinon.stub().resolves() as never,
					mailer: {
						...fakeVerifyEmailMailer(),
						wrongHash: (email: string, times: number) => new SocketLabsLib().wrongHash(email, times)
					}
				})
				findStub.returns(makeFindOneChain(fakeUser({ hash: 'differentHash', requestTimes: 6 })))

				const events = await probeSentry(async () => {
					expect(await mutation.resolve(null, { email: 'u@test.com', hash: 'wrongHash' })).to.equal(false)
					await flushDetached()
				})

				expect(unhandled).to.deep.equal([])
				expect(events).to.deep.equal([])
			} finally {
				process.off('unhandledRejection', onUnhandled)
			}
		})
	})

	// -------------------------------------------------------------------------
	// detached notifications
	// -------------------------------------------------------------------------

	// Mailer is consumer code: its promise can reject, it can throw before returning one. None of it may escape
	// the resolver as an unhandled rejection (process exit) nor change the answer.
	describe('SECURITY: a failing mailer never escapes', () => {
		type TFailure = 'rejects' | 'throws'

		const failing = (method: 'wrongHash' | 'hashReqTooOld' | 'accountDisabled', how: TFailure) => {
			const mailer = fakeVerifyEmailMailer()
			const err = new Error(`${method} ${how}`)
			if (how === 'rejects') mailer[method].rejects(err)
			else mailer[method].throws(err)
			return { mailer, err }
		}

		const scenarios = [
			{
				method: 'wrongHash',
				user: () => fakeUser({ hash: 'differentHash', requestTimes: 2 }),
				hash: 'wrongHash'
			},
			{
				method: 'hashReqTooOld',
				user: () => fakeUser({ hash: 'correctHash', dateLastReq: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000) }),
				hash: 'correctHash'
			},
			{
				method: 'accountDisabled',
				user: () => fakeUser({ hash: 'correctHash', disabled: true }),
				hash: 'correctHash'
			}
		] as const

		for (const { method, user, hash } of scenarios) {
			for (const how of ['rejects', 'throws'] as const) {
				it(`${method} ${how} → resolves false, error reported to Sentry, no unhandled rejection`, async () => {
					const { mailer, err } = failing(method, how)
					const mutation = createEmailChangeHashVerifyMutation({
						model: UserBase as never,
						paths: DEFAULT_VERIFY_EMAIL_PATHS,
						confirmNewEmail: sinon.stub().resolves() as never,
						incReqTimes: sinon.stub().resolves() as never,
						mailer
					})
					findStub.returns(makeFindOneChain(user()))
					const unhandled: unknown[] = []
					const onUnhandled = (reason: unknown): void => void unhandled.push(reason)
					process.on('unhandledRejection', onUnhandled)
					let result: unknown
					try {
						const events = await probeSentry(async () => {
							result = await mutation.resolve(null, { email: 'u@test.com', hash })
							await flushDetached()
						})

						expect(events.map((e) => e.exceptionMessage)).to.deep.equal([err.message])
					} finally {
						process.off('unhandledRejection', onUnhandled)
					}

					expect(result).to.equal(false)
					expect(mailer[method].calledOnce).to.equal(true)
					expect(unhandled).to.deep.equal([])
				})
			}
		}

		it('a mailer that never settles does not hold the answer', async () => {
			const mailer = fakeVerifyEmailMailer()
			mailer.wrongHash.returns(new Promise(() => undefined))
			const mutation = createEmailChangeHashVerifyMutation({
				model: UserBase as never,
				paths: DEFAULT_VERIFY_EMAIL_PATHS,
				confirmNewEmail: sinon.stub().resolves() as never,
				incReqTimes: sinon.stub().resolves() as never,
				mailer
			})
			findStub.returns(makeFindOneChain(fakeUser({ hash: 'differentHash', requestTimes: 2 })))

			// would hang here (mocha timeout) if the resolver awaited the mail
			expect(await mutation.resolve(null, { email: 'u@test.com', hash: 'wrongHash' })).to.equal(false)
		})
	})

	it('looks the pending change up by the lower-cased address', async () => {
		// stored newEmailTmp is lower case → mixed-case input must hit it, else the link never confirms
		findStub.returns(makeFindOneChain(null))

		const result = await emailChangeHashVerify.resolve(null, { email: 'User@Example.COM', hash: 'h' })

		expect(result).to.equal(false)
		expect(findStub.calledOnce).to.equal(true)
		expect(findStub.firstCall.args[0]).to.deep.equal({ [DEFAULT_VERIFY_EMAIL_PATHS.newEmailTmp]: 'user@example.com' })
	})

	// -------------------------------------------------------------------------
	// projection
	// -------------------------------------------------------------------------

	it('REGRESSION: projects every field resolve() reads, requestTimes included', async () => {
		// Projection omitted account.email.requestTimes. On a .lean() read the key is then simply absent →
		// handleHashMismatch hit `typeof requestTimes === 'undefined'` and threw 500 on EVERY wrong hash — the
		// 5-strike counter never advanced, the account owner never warned. It also made a wrong hash (500)
		// distinguishable from an unknown address (false): an oracle for "this address has an email change
		// pending".
		//
		// Asserting the projection, not just the stubbed doc, is the only thing catching this: the stub decide
		// what the doc contain → the doc can never disagree.
		findStub.returns(makeFindOneChain(fakeUser({ hash: 'correctHash' })))
		countDocumentsStub.returns(makeCountQuery(0))

		await emailChangeHashVerify.resolve(null, { email: 'free@test.com', hash: 'correctHash' })

		for (const field of [
			'_id',
			'account.email.hash',
			'account.email.dateLastReq',
			'account.email.requestTimes',
			'account.deleted',
			'account.disabled'
		]) {
			expect(selectedFields.split(/\s+/)).to.include(field)
		}
		expect(limitUsed).to.equal(101)
	})

	// -------------------------------------------------------------------------
	// injected mailer
	// -------------------------------------------------------------------------

	describe('with an injected mailer', () => {
		it('sends every notification through it, and nothing through SocketLabs', async () => {
			const mailer = fakeVerifyEmailMailer()
			const mutation = createEmailChangeHashVerifyMutation({
				model: UserBase as never,
				paths: DEFAULT_VERIFY_EMAIL_PATHS,
				confirmNewEmail: sinon.stub().resolves() as never,
				incReqTimes: sinon.stub().resolves() as never,
				mailer
			})
			const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)

			findStub.returns(makeFindOneChain(fakeUser({ hash: 'correctHash', dateLastReq: fourDaysAgo })))
			expect(await mutation.resolve(null, { email: 'u@test.com', hash: 'correctHash' })).to.equal(false)

			findStub.returns(makeFindOneChain(fakeUser({ hash: 'correctHash', disabled: true })))
			expect(await mutation.resolve(null, { email: 'u@test.com', hash: 'correctHash' })).to.equal(false)

			findStub.returns(makeFindOneChain(fakeUser({ hash: 'differentHash', requestTimes: 2 })))
			expect(await mutation.resolve(null, { email: 'u@test.com', hash: 'wrongHash' })).to.equal(false)
			await flushDetached()

			expect(mailer.hashReqTooOld.calledOnceWithExactly('u@test.com')).to.equal(true)
			expect(mailer.accountDisabled.calledOnceWithExactly('u@test.com')).to.equal(true)
			expect(mailer.wrongHash.calledOnceWithExactly('u@test.com', 3)).to.equal(true)
			expect(hashReqTooOldStub.called).to.equal(false)
			expect(accountDisabledStub.called).to.equal(false)
			expect(wrongHashStub.called).to.equal(false)
		})
	})
})
