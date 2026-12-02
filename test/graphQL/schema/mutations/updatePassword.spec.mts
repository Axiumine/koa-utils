/**
 * Tests for graphQL/schema/mutations/updatePassword.mts
 *
 * updatePassword uses getResetPwd (→ UserBase.findOne), updatePasswordDb (→ UserBase.updateOne + real bcrypt.hash),
 * removeResetReq (→ UserBase.updateOne.session.exec), SocketLabsLib.sendResetPwdConfirmation.
 *
 * NOTE: updatePasswordDb call `import { hash } from '@node-rs/bcrypt'` — captured named binding, not
 * stubbable via sinon. Happy-path test let real bcrypt run (salt=14, ~1-2s).
 *
 * Branches:
 *   - email not in DB → 403 Forbidden
 *   - resetHash is null (no prior resetDateReq in DB) → 403 Forbidden
 *   - resetHash is null (resetDateReq set but hash cleared) + caller sends 'undefined' → 403, no write
 *   - resetDateReq is null → 403 Forbidden
 *   - hash mismatch → 403 Forbidden
 *   - link expired (> 60 min) → 403 Forbidden
 *   - updatePasswordDb returns falsy → 500 Internal Server Error
 *   - happy path → true, sessions ended twice (REV0 in the transaction, REV1 after the commit) by the package default
 *
 * Every pre-write rejection answers the SAME 403 on purpose: the status code must not tell an
 * unauthenticated caller whether the address is registered. See the enumeration-oracle test below.
 *
 * The confirmation email is sent after the transaction commits, so a retried commit cannot mail the
 * user twice and a delivery failure cannot roll the new password back.
 */
import { updatePassword } from '../../../../dist/graphQL/schema/mutations/updatePassword.mjs'
import { UserBase } from '@models/MongoDB/UserBase.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { tokenDigest } from '@lib/access/tokenDigest.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import mongoose, { Types } from 'mongoose'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { useRedisKey } from '../../../helpers/redisKeyEnv.mjs'
import { STORED_A, TOKEN_A, TOKEN_B } from '../../../helpers/tokenFixtures.mjs'

// ---------------------------------------------------------------------------

function makeSession() {
	return {
		withTransaction: async (fn: () => Promise<void>) => { await fn() },
		endSession: sinon.stub().resolves()
	}
}

/**
 * mongoose session.withTransaction re-run its callback on a transient error. Anything with a side
 * effect outside the DB must therefore sit outside the callback.
 */
function makeRetryingSession() {
	return {
		withTransaction: async (fn: () => Promise<void>) => { await fn(); await fn() },
		endSession: sinon.stub().resolves()
	}
}

/** Chain for getResetPwd: findOne().select().session().lean() */
function makeSelectSessionLeanQuery(value: unknown) {
	const q = {
		select: () => q,
		session: () => q,
		lean: () => Promise.resolve(value),
		exec: () => Promise.resolve(value)
	}
	return q
}

/** Chain for removeResetReq: updateOne().session().exec() */
function makeSessionExecChain() {
	const q = {
		session: () => q,
		exec: () => Promise.resolve({ modifiedCount: 1 })
	}
	return q
}

/**
 * Raw DB document shape as returned by UserBase.findOne in getResetPwd.
 * getResetPwd selects: '_id personalData.name account.resetDateReq account.resetHash'
 */
function rawDbDoc(overrides: Partial<{
	resetDateReq: Date | undefined
	hash: string | undefined
}> = {}) {
	return {
		_id: new Types.ObjectId(),
		personalData: { name: 'Test User' },
		account: {
			resetDateReq: overrides.resetDateReq ?? new Date(),
			resetHash: overrides.hash ?? STORED_A
		}
	}
}

// ---------------------------------------------------------------------------

describe('updatePassword — resolve', () => {
	useRedisKey()
	let startSessionStub: sinon.SinonStub
	let findOneStub: sinon.SinonStub
	let updateOneStub: sinon.SinonStub
	let sendResetConfirmationStub: sinon.SinonStub
	let setExStub: sinon.SinonStub

	beforeEach(() => {
		startSessionStub = sinon.stub(mongoose, 'startSession').resolves(makeSession() as never)
		findOneStub = sinon.stub(UserBase, 'findOne')
		sendResetConfirmationStub = sinon.stub(SocketLabsLib.prototype, 'sendResetPwdConfirmation').resolves()
		// bound `updatePassword` use the package default revoke → one SETEX per call, no live Redis
		setExStub = sinon.stub(redisClient, 'setEx').resolves('OK')
	})

	afterEach(() => {
		sinon.restore()
	})

	it('email not in DB → throws 403 Forbidden', async () => {
		findOneStub.returns(makeSelectSessionLeanQuery(null))

		await expectGraphQLErrorAsync(
			() => updatePassword.resolve(null, { email: 'no@test.com', hash: 'h', password: 'newpassword1' }),
			403,
			'Forbidden'
		)
	})

	it('resetHash is null (no resetDateReq in DB) → throws 403 Forbidden', async () => {
		// account.resetDateReq undefined in the raw doc → getResetPwd set resetHash = null.
		// rawDbDoc() unusable here: `?? new Date()` fill in undefined. Build the raw doc by hand, with
		// resetDateReq literally absent from the object.
		const docWithNoResetDate = {
			_id: new Types.ObjectId(),
			personalData: { name: 'Test User' },
			account: {
				// resetDateReq deliberately omitted → undefined → getResetPwd sets resetHash = null
				resetHash: STORED_A
			}
		}
		findOneStub.returns(makeSelectSessionLeanQuery(docWithNoResetDate))

		await expectGraphQLErrorAsync(
			() => updatePassword.resolve(null, { email: 'u@test.com', hash: 'h', password: 'newpassword1' }),
			403,
			'Forbidden'
		)
	})

	it('SECURITY: a registered address without a pending reset is indistinguishable from an unknown one', async () => {
		// This is the whole point of the branch above answering 403 instead of 500. getResetPwd yields
		// resetHash === null for every account whose account.resetDateReq is undefined — that is nearly
		// the entire user base at any given moment. While that case answered 500 and an unknown address
		// answered 403, an unauthenticated caller could enumerate registered addresses one request at a
		// time, with no rate limit on this mutation and no timing difference to hide behind: send any
		// hash, read the status code. Both cases must be byte-identical, title and description included.
		const registeredWithoutReset = {
			_id: new Types.ObjectId(),
			personalData: { name: 'Test User' },
			account: {
				// no resetDateReq: this account never asked for a password reset
				resetHash: STORED_A
			}
		}

		findOneStub.returns(makeSelectSessionLeanQuery(registeredWithoutReset))
		const registered = await expectGraphQLErrorAsync(
			() => updatePassword.resolve(null, { email: 'registered@test.com', hash: 'h', password: 'newpassword1' }),
			403,
			'Forbidden'
		)

		findOneStub.returns(makeSelectSessionLeanQuery(null))
		const unknown = await expectGraphQLErrorAsync(
			() => updatePassword.resolve(null, { email: 'unknown@test.com', hash: 'h', password: 'newpassword1' }),
			403,
			'Forbidden'
		)

		expect(registered.message, 'title must not differ').to.equal(unknown.message)
		expect(registered.extensions, 'status and description must not differ').to.deep.equal(unknown.extensions)
	})

	it('SECURITY: reset pending but hash cleared, caller sends the literal "undefined" → 403, password untouched', async () => {
		// Orphan state: account.resetDateReq present, account.resetHash absent. getResetPwd used to
		// render that missing hash as the string 'undefined' via `'' + hash`, which cleared the null
		// check here and then compared equal to a caller sending that same literal — an account
		// takeover requiring only the victim's email address and a 60-minute window.
		const docWithClearedHash = {
			_id: new Types.ObjectId(),
			personalData: { name: 'Victim' },
			account: {
				resetDateReq: new Date() // reset still pending, resetHash gone
			}
		}
		findOneStub.returns(makeSelectSessionLeanQuery(docWithClearedHash))
		updateOneStub = sinon.stub(UserBase, 'updateOne')

		await expectGraphQLErrorAsync(
			() => updatePassword.resolve(null, { email: 'victim@test.com', hash: 'undefined', password: 'attacker12345' }),
			403,
			'Forbidden'
		)

		expect(updateOneStub.called, 'no write may reach the DB on this path').to.equal(false)
		expect(sendResetConfirmationStub.called, 'no confirmation email may be sent').to.equal(false)
	})

	it('resetDateReq is null (no resetDateReq in result) → throws 403 Forbidden', async () => {
		// getResetPwd keep resetHash only when resetDateReq !== undefined. Stored explicit `null` pass that
		// test → resetHash set + resetDateReq null → guard in assertResetAllowed fire. Reachable from real doc.
		const docWithNullDate = {
			_id: new Types.ObjectId(),
			personalData: { name: 'Test User' },
			account: { resetDateReq: null, resetHash: STORED_A }
		}
		findOneStub.returns(makeSelectSessionLeanQuery(docWithNullDate))
		updateOneStub = sinon.stub(UserBase, 'updateOne')

		await expectGraphQLErrorAsync(
			() => updatePassword.resolve(null, { email: 'u@test.com', hash: TOKEN_A, password: 'newpassword1' }),
			403,
			'Forbidden'
		)

		expect(updateOneStub.called, 'no write may reach the DB on this path').to.equal(false)
	})

	it('SECURITY: near-miss hashes (prefix, longer, empty) are all 403, only the exact hash passes', async () => {
		// Compare is constant time via digests: length must not matter, equality must stay exact.
		updateOneStub = sinon.stub(UserBase, 'updateOne')
		// last two: stored digest off DB copy, its own digest. digest never match as raw token.
		for (const sent of [TOKEN_A.slice(0, 49), TOKEN_A + 'a', '', TOKEN_A.toUpperCase(), STORED_A, tokenDigest(STORED_A)]) {
			findOneStub.returns(makeSelectSessionLeanQuery(rawDbDoc()))

			await expectGraphQLErrorAsync(
				() => updatePassword.resolve(null, { email: 'u@test.com', hash: sent, password: 'newpassword1' }),
				403,
				'Forbidden'
			)
		}

		expect(updateOneStub.called, 'no write may reach the DB on this path').to.equal(false)
		expect(sendResetConfirmationStub.called, 'no confirmation email may be sent').to.equal(false)
	})

	it('SECURITY: an email-verification hash cannot reset a password even with a reset pending', async () => {
		// While both flows shared account.email.hash, the hash a user received in their activation or
		// email-change link was byte-identical to the one updatePassword compared against. Anyone
		// holding one could set a new password, and the reset link could conversely validate an email
		// address. Separate fields make the verification hash simply invisible here.
		const docWithVerificationHashOnly = {
			_id: new Types.ObjectId(),
			personalData: { name: 'Victim' },
			account: {
				resetDateReq: new Date(),
				email: { hash: 'verification-hash' } // issued by signUp / emailChange, not by resetPwd
			}
		}
		findOneStub.returns(makeSelectSessionLeanQuery(docWithVerificationHashOnly))
		updateOneStub = sinon.stub(UserBase, 'updateOne')

		await expectGraphQLErrorAsync(
			() =>
				updatePassword.resolve(null, {
					email: 'victim@test.com',
					hash: 'verification-hash',
					password: 'attacker12345'
				}),
			403,
			'Forbidden'
		)

		expect(updateOneStub.called, 'no write may reach the DB on this path').to.equal(false)
		expect(sendResetConfirmationStub.called, 'no confirmation email may be sent').to.equal(false)
	})

	it('hash mismatch → throws 403 Forbidden', async () => {
		findOneStub.returns(makeSelectSessionLeanQuery(rawDbDoc()))

		await expectGraphQLErrorAsync(
			() =>
				updatePassword.resolve(null, {
					email: 'u@test.com',
					hash: TOKEN_B,
					password: 'newpassword1'
				}),
			403,
			'Forbidden'
		)
	})

	it('link expired (> 60 min) → throws 403 Forbidden', async () => {
		const seventyMinsAgo = new Date(Date.now() - 70 * 60 * 1000)
		findOneStub.returns(makeSelectSessionLeanQuery(rawDbDoc({ resetDateReq: seventyMinsAgo })))

		await expectGraphQLErrorAsync(
			() =>
				updatePassword.resolve(null, {
					email: 'u@test.com',
					hash: TOKEN_A,
					password: 'newpassword1'
				}),
			403,
			'Forbidden'
		)
	})

	it('updatePasswordDb returns falsy → throws 500 Internal Server Error', async () => {
		findOneStub.returns(makeSelectSessionLeanQuery(rawDbDoc()))
		// updatePasswordDb return await UserBase.updateOne(...) — make it return null (falsy)
		updateOneStub = sinon.stub(UserBase, 'updateOne').returns(null as never)

		await expectGraphQLErrorAsync(
			() =>
				updatePassword.resolve(null, {
					email: 'u@test.com',
					hash: TOKEN_A,
					password: 'newpassword1'
				}),
			500,
			'Internal Server Error'
		)
	})

	it('happy path: valid hash within 60 min → returns true and sends confirmation email', async () => {
		findOneStub.returns(makeSelectSessionLeanQuery(rawDbDoc()))
		// First call: updatePasswordDb use updateOne → return truthy
		// Second call: removeResetReq use the updateOne().session().exec() chain
		updateOneStub = sinon.stub(UserBase, 'updateOne')
			.onFirstCall().resolves({ modifiedCount: 1 } as never)
			.onSecondCall().returns(makeSessionExecChain() as never)

		const result = await updatePassword.resolve(null, {
			email: 'user@test.com',
			hash: TOKEN_A,
			password: 'newpassword1'
		})

		expect(result).to.equal(true)
		expect(sendResetConfirmationStub.calledOnce).to.equal(true)
		expect(sendResetConfirmationStub.firstCall.args[0]).to.equal('user@test.com')
		// Session must be closed on the SUCCESS path too. The existing 'endSession always called in
		// finally' test only drive the 403 branch, where endSession still run even when moved out of
		// `finally` into `catch`.
		const session = (await startSessionStub.returnValues[0]) as { endSession: sinon.SinonStub }
		expect(session.endSession.called, 'session must be ended on the success path').to.equal(true)
	})

	it('SECURITY: the bound default ends the sessions of the account that was reset: REV0 and REV1, one SETEX each', async () => {
		const doc = rawDbDoc()
		findOneStub.returns(makeSelectSessionLeanQuery(doc))
		updateOneStub = sinon.stub(UserBase, 'updateOne').returns(makeSessionExecChain() as never)

		await updatePassword.resolve(null, { email: 'user@test.com', hash: TOKEN_A, password: 'newpassword1' })

		expect(setExStub.callCount).to.equal(2)
		for (const call of setExStub.getCalls()) {
			expect(call.args[0]).to.equal(`${process.env['REDIS_KEY']}stamp:${doc._id.toHexString()}`)
			expect(call.args[2]).to.match(/^r[0-9a-f]{32}$/)
		}
	})

	it('SECURITY: a bad hash revokes nothing', async () => {
		findOneStub.returns(makeSelectSessionLeanQuery(rawDbDoc()))

		await expectGraphQLErrorAsync(
			() => updatePassword.resolve(null, { email: 'u@test.com', hash: TOKEN_B, password: 'newpassword1' }),
			403,
			'Forbidden'
		)

		expect(setExStub.called).to.equal(false)
	})

	it('a retried transaction writes twice but mails one confirmation', async () => {
		// withTransaction re-runs its callback on a transient error. While the send lived inside the
		// callback, a retried commit told the user twice that their password had changed — the second
		// notice indistinguishable from someone else resetting it again.
		startSessionStub.resolves(makeRetryingSession() as never)
		findOneStub.returns(makeSelectSessionLeanQuery(rawDbDoc()))
		// one stub serves both updatePasswordDb (awaits the return) and removeResetReq (.session().exec())
		updateOneStub = sinon.stub(UserBase, 'updateOne').returns(makeSessionExecChain() as never)

		const result = await updatePassword.resolve(null, {
			email: 'user@test.com',
			hash: TOKEN_A,
			password: 'newpassword1'
		})

		expect(result).to.equal(true)
		expect(updateOneStub.callCount, 'the callback itself ran twice, two writes each').to.equal(4)
		expect(sendResetConfirmationStub.callCount, 'only one confirmation may reach the user').to.equal(1)
		expect(setExStub.callCount, 'REV0 twice (once per run) + REV1 once').to.equal(3)
	})

	it('a failed confirmation email does not undo the reset: still returns true', async () => {
		// The send used to sit inside the transaction, so a SocketLabs outage aborted it and rolled the
		// new password back with a 500. Consistent, but it made the mail provider a hard dependency of
		// the operation: while SocketLabs was down nobody could complete a reset at all. The password is
		// committed before the send now; a delivery failure is a Sentry concern, not a reason to fail a
		// reset that already happened.
		findOneStub.returns(makeSelectSessionLeanQuery(rawDbDoc()))
		updateOneStub = sinon.stub(UserBase, 'updateOne').returns(makeSessionExecChain() as never)
		sendResetConfirmationStub.rejects(new Error('socketlabs down'))

		const result = await updatePassword.resolve(null, {
			email: 'user@test.com',
			hash: TOKEN_A,
			password: 'newpassword1'
		})

		expect(result).to.equal(true)
		expect(sendResetConfirmationStub.calledOnce, 'the send must have been attempted').to.equal(true)
	})

	it('endSession always called in finally', async () => {
		const session = makeSession()
		startSessionStub.resolves(session as never)
		findOneStub.returns(makeSelectSessionLeanQuery(null))

		await expectGraphQLErrorAsync(
			() => updatePassword.resolve(null, { email: 'u@test.com', hash: 'h', password: 'newpassword1' }),
			403,
			'Forbidden'
		)

		expect((session.endSession as sinon.SinonStub).calledOnce).to.equal(true)
	})
})
