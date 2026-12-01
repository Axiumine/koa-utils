/**
 * Tests for private/lib/access/applyPasswordReset.mts
 *
 * Chain: getResetPwd → assertResetAllowed → updatePasswordDb → removeResetReq → revokeSessions → return { name, id }
 *
 * Branches:
 * - assertResetAllowed throw → propagate, no write, no cleanup, no revoke
 * - updatePasswordDb falsy → 500, cleanup skipped, no revoke
 * - happy → writer get (session, _id, password), cleanup get (session, uEmail), revoke get (_id), return { name, id }
 * - revokeSessions undefined → no revoke call; rejecting → propagate (the caller's transaction aborts); hung → cut at 3000 ms
 *
 * Rejection reasons themselves pinned in assertResetAllowed.spec.mts.
 */
import { applyPasswordReset } from '@private/lib/access/applyPasswordReset.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import { ClientSession, Types } from 'mongoose'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { STORED_A, STORED_B, TOKEN_A } from '../../../helpers/tokenFixtures.mjs'

// ---------------------------------------------------------------------------

const session = { id: 'fake-session' } as unknown as ClientSession
// INPUT.hash = raw token from mail, record.resetHash = row value (digest)
const INPUT = { uEmail: 'u@test.com', hash: TOKEN_A, password: 'newpassword1' }

function build(record: unknown, writeResult: unknown = { modifiedCount: 1 }) {
	const getResetPwd = sinon.stub().resolves(record)
	const updatePasswordDb = sinon.stub().resolves(writeResult)
	const removeResetReq = sinon.stub().resolves()
	const revokeSessions = sinon.stub().resolves(undefined)
	const deps = {
		getResetPwd: getResetPwd as never,
		updatePasswordDb: updatePasswordDb as never,
		removeResetReq: removeResetReq as never,
		revokeSessions: revokeSessions as never
	}
	return { deps, getResetPwd, updatePasswordDb, removeResetReq, revokeSessions }
}

const goodRecord = () => ({ _id: new Types.ObjectId(), resetDateReq: new Date(), resetHash: STORED_A, name: 'Ann' })

describe('applyPasswordReset', () => {
	it('reads the record with session + email, writes, clears, returns the holder name', async () => {
		const _id = new Types.ObjectId()
		const { deps, getResetPwd, updatePasswordDb, removeResetReq } = build({
			_id,
			resetDateReq: new Date(),
			resetHash: STORED_A,
			name: 'Ann'
		})

		const out = await applyPasswordReset(deps, session, INPUT)

		expect(out).to.deep.equal({ name: 'Ann', id: _id })
		expect(getResetPwd.firstCall.args).to.deep.equal([session, 'u@test.com'])
		expect(updatePasswordDb.firstCall.args).to.deep.equal([session, _id, 'newpassword1'])
		expect(removeResetReq.firstCall.args).to.deep.equal([session, 'u@test.com'])
	})

	it('wrong hash → 403, nothing written, nothing cleared, nothing revoked', async () => {
		const { deps, updatePasswordDb, removeResetReq, revokeSessions } = build({
			_id: new Types.ObjectId(),
			resetDateReq: new Date(),
			resetHash: STORED_B,
			name: 'Ann'
		})

		await expectGraphQLErrorAsync(() => applyPasswordReset(deps, session, INPUT), 403, 'Forbidden')

		expect(updatePasswordDb.called).to.equal(false)
		expect(removeResetReq.called).to.equal(false)
		expect(revokeSessions.called, 'a bad hash must never reach the revoke: anonymous caller cannot log a victim out').to.equal(false)
	})

	it('unknown address → 403, nothing written, nothing revoked', async () => {
		const { deps, updatePasswordDb, revokeSessions } = build(null)

		await expectGraphQLErrorAsync(() => applyPasswordReset(deps, session, INPUT), 403, 'Forbidden')

		expect(updatePasswordDb.called).to.equal(false)
		expect(revokeSessions.called).to.equal(false)
	})

	it('writer resolves falsy → 500, cleanup skipped, nothing revoked', async () => {
		const { deps, removeResetReq, revokeSessions } = build(
			{ _id: new Types.ObjectId(), resetDateReq: new Date(), resetHash: STORED_A, name: 'Ann' },
			null
		)

		await expectGraphQLErrorAsync(() => applyPasswordReset(deps, session, INPUT), 500, 'Internal Server Error')

		expect(removeResetReq.called).to.equal(false)
		expect(revokeSessions.called).to.equal(false)
	})

	describe('revoke (REV0)', () => {
		afterEach(() => {
			sinon.restore()
		})

		it('SECURITY: runs once, as the LAST step, after removeResetReq, with the account _id', async () => {
			// order pin: revoke before clear → wider gap between revoke and commit. Revoke before write → same, wider.
			// In the gap only 2nd revoke (after commit) ends a login that read the mark, and it can fail. Both fail this spec.
			const record = goodRecord()
			const { deps, getResetPwd, updatePasswordDb, removeResetReq, revokeSessions } = build(record)

			await applyPasswordReset(deps, session, INPUT)

			expect(revokeSessions.calledOnceWithExactly(record._id)).to.equal(true)
			sinon.assert.callOrder(getResetPwd, updatePasswordDb, removeResetReq, revokeSessions)
		})

		it('SECURITY: no revokeSessions in the deps → no revoke call, the reset still returns { name, id }', async () => {
			const record = goodRecord()
			const { deps } = build(record)
			delete (deps as { revokeSessions?: unknown }).revokeSessions

			const out = await applyPasswordReset(deps, session, INPUT)

			expect(out).to.deep.equal({ name: 'Ann', id: record._id })
		})

		it('SECURITY: a rejecting revoke rejects the whole call, so the transaction around it aborts', async () => {
			// the cleanup already ran in the same callback: abort must undo it → link stays valid
			const { deps, removeResetReq, revokeSessions } = build(goodRecord())
			revokeSessions.rejects(new Error('redis down'))

			let caught: unknown
			try {
				await applyPasswordReset(deps, session, INPUT)
			} catch (e) {
				caught = e
			}

			expect((caught as Error).message).to.equal('redis down')
			expect(removeResetReq.calledOnce).to.equal(true)
		})

		it('SECURITY: a revoke that never answers is cut at 3000 ms, not waited for inside the transaction', async () => {
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			const { deps, revokeSessions } = build(goodRecord())
			revokeSessions.returns(new Promise(() => undefined))

			const outcome = applyPasswordReset(deps, session, INPUT).then(
				() => 'resolved',
				(e: unknown) => (e as Error).message
			)
			await clock.tickAsync(2999)
			let early = 'pending'
			void outcome.then((v) => {
				early = v
			})
			await clock.tickAsync(0)
			expect(early).to.equal('pending')
			await clock.tickAsync(1)

			expect(await outcome).to.equal('revokeSessions timed out')
		})
	})
})
