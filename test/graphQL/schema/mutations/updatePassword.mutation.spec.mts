/**
 * Mutation-testing guards for graphQL/schema/mutations/updatePassword.mts
 *
 * Pin: arg schema types, email normalisation, orphan-state Sentry reports (reset pending + hash gone /
 * resetDateReq null) with fixed text, no report for the ordinary "no reset pending" state, 60 min
 * boundary, string / Number `resetDateReq` from a custom reader, unparsable date → 403, write failure → 500
 * with no cleanup, confirmation-mail failure → Sentry + still true.
 * Revoke wiring: `revokeSessions` false / function / omitted, REV0 inside the transaction (after the cleanup), REV1
 * after the commit and before the mail, a REV0 failure aborts, a REV1 failure still mails and answers true.
 *
 * Deps injected → no mongoose model stubs. Only `mongoose.startSession` + the mailer prototype stubbed.
 */
import { createUpdatePasswordMutation } from '../../../../dist/graphQL/schema/mutations/updatePassword.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { SocketLabsLib } from '@email/SocketLabsLib.mjs'
import { expect } from 'chai'
import sinon from 'sinon'
import mongoose, { Types } from 'mongoose'

import { expectGraphQLErrorAsync } from '../../../helpers/assertGraphQLError.mjs'
import { ISentryProbe, startSentryProbe } from '../../../helpers/sentryProbeS2.mjs'
import { STORED_A, TOKEN_A } from '../../../helpers/tokenFixtures.mjs'

const NOW = new Date('2025-06-15T12:00:00.000Z')
// ARGS.hash = raw token from mail, record().resetHash = row value (digest)
const ARGS = { email: 'u@test.com', hash: TOKEN_A, password: 'newpassword1' }

function makeSession() {
	return {
		withTransaction: async (fn: () => Promise<void>) => {
			await fn()
		},
		endSession: sinon.stub().resolves()
	}
}

// revokeSessions option as the caller writes it; `'stub'` → a resolving stub the spec reads back, `'omit'` → key absent
type TRevokeOption = 'stub' | 'omit' | false | ((id: Types.ObjectId) => Promise<unknown>)

function build(record: unknown, updatePasswordDbResult: unknown = { modifiedCount: 1 }, revokeOption: TRevokeOption = 'stub') {
	const getResetPwd = sinon.stub().resolves(record)
	const updatePasswordDb = sinon.stub().resolves(updatePasswordDbResult)
	const removeResetReq = sinon.stub().resolves()
	const revoke = sinon.stub().resolves(undefined)
	const option = revokeOption === 'stub' ? revoke : revokeOption
	const mutation = createUpdatePasswordMutation({
		getResetPwd: getResetPwd as never,
		updatePasswordDb: updatePasswordDb as never,
		removeResetReq: removeResetReq as never,
		...(option === 'omit' ? {} : { revokeSessions: option })
	})
	return { mutation, getResetPwd, updatePasswordDb, removeResetReq, revoke }
}

function record(resetDateReq: unknown, resetHash: string | null = STORED_A) {
	return { _id: new Types.ObjectId(), resetDateReq, resetHash, name: 'Ann' }
}

const minutesAgo = (min: number) => new Date(NOW.getTime() - min * 60 * 1000)

describe('updatePassword — mutation guards', () => {
	let clock: sinon.SinonFakeTimers
	let probe: ISentryProbe
	let confirmStub: sinon.SinonStub

	beforeEach(async () => {
		clock = sinon.useFakeTimers({ now: NOW, toFake: ['Date'] })
		sinon.stub(mongoose, 'startSession').resolves(makeSession() as never)
		confirmStub = sinon.stub(SocketLabsLib.prototype, 'sendResetPwdConfirmation').resolves()
		probe = await startSentryProbe()
	})

	afterEach(async () => {
		await probe.stop()
		clock.restore()
		sinon.restore()
	})

	it('declares email, hash and password as non-null scalars, nothing else', () => {
		const { mutation } = build(null)
		expect(Object.keys(mutation.args).sort()).to.deep.equal(['email', 'hash', 'password'])
		expect(mutation.args.email.type.toString()).to.equal('String!')
		expect(mutation.args.hash.type.toString()).to.equal('String!')
		expect(mutation.args.password.type.toString()).to.equal('String!')
	})

	it('trims + lowercases the email before lookup and before the confirmation mail', async () => {
		const { mutation, getResetPwd } = build(record(minutesAgo(1)))

		await mutation.resolve(null, { ...ARGS, email: '  U@Test.COM \t' })

		expect(getResetPwd.firstCall.args[1]).to.equal('u@test.com')
		expect(confirmStub.firstCall.args).to.deep.equal(['u@test.com', 'Ann'])
	})

	it('SECURITY: reset pending but no usable hash: 403 and the orphan reported to Sentry, no address in it', async () => {
		const { mutation, updatePasswordDb } = build(record(minutesAgo(1), null))

		await expectGraphQLErrorAsync(() => mutation.resolve(null, { ...ARGS, hash: 'anything' }), 403, 'Forbidden')
		await probe.flush()

		expect(probe.texts()).to.deep.equal(['[updatePassword] reset pending but no usable resetHash'])
		expect(updatePasswordDb.called).to.equal(false)
	})

	it('SECURITY: a registered account with no reset pending: 403 and NOTHING reported (anonymous probing burns no Sentry quota)', async () => {
		// getResetPwd answer {resetDateReq: undefined, resetHash: null} for nearly every live account
		const { mutation, updatePasswordDb } = build(record(undefined, null))

		await expectGraphQLErrorAsync(() => mutation.resolve(null, { ...ARGS, hash: 'anything' }), 403, 'Forbidden')
		await probe.flush()

		expect(probe.texts()).to.deep.equal([])
		expect(updatePasswordDb.called).to.equal(false)
	})

	it('hash set but resetDateReq null: 403 and the inconsistency reported to Sentry', async () => {
		const { mutation, updatePasswordDb } = build(record(null))

		await expectGraphQLErrorAsync(() => mutation.resolve(null, ARGS), 403, 'Forbidden')
		await probe.flush()

		expect(probe.texts()).to.deep.equal(['[updatePassword] resetHash set but resetDateReq missing'])
		expect(updatePasswordDb.called).to.equal(false)
	})

	it('a link exactly 60 minutes old is still valid', async () => {
		const { mutation, updatePasswordDb } = build(record(minutesAgo(60)))

		const result = await mutation.resolve(null, ARGS)

		expect(result).to.equal(true)
		expect(updatePasswordDb.calledOnce).to.equal(true)
	})

	it('a link 61 minutes old is expired: 403, nothing written', async () => {
		const { mutation, updatePasswordDb } = build(record(minutesAgo(61)))

		await expectGraphQLErrorAsync(() => mutation.resolve(null, ARGS), 403, 'Forbidden')

		expect(updatePasswordDb.called).to.equal(false)
	})

	it('parses a string resetDateReq from a custom reader: 70 min old ISO → expired', async () => {
		const { mutation, updatePasswordDb } = build(record(minutesAgo(70).toISOString()))

		await expectGraphQLErrorAsync(() => mutation.resolve(null, ARGS), 403, 'Forbidden')

		expect(updatePasswordDb.called).to.equal(false)
	})

	it('parses a string resetDateReq from a custom reader: 5 min old ISO → accepted', async () => {
		const { mutation } = build(record(minutesAgo(5).toISOString()))

		expect(await mutation.resolve(null, ARGS)).to.equal(true)
	})

	it('parses a Number resetDateReq (epoch ms, custom Number-typed layout): 5 min old → accepted, 70 min old → expired', async () => {
		expect(await build(record(minutesAgo(5).getTime())).mutation.resolve(null, ARGS)).to.equal(true)

		const { mutation, updatePasswordDb } = build(record(minutesAgo(70).getTime()))
		await expectGraphQLErrorAsync(() => mutation.resolve(null, ARGS), 403, 'Forbidden')
		expect(updatePasswordDb.called).to.equal(false)
	})

	it('SECURITY: an unparsable resetDateReq fails closed: 403, nothing written (no link that never expires)', async () => {
		for (const stored of ['garbage', Number.NaN, new Date('garbage')]) {
			const { mutation, updatePasswordDb } = build(record(stored))

			await expectGraphQLErrorAsync(() => mutation.resolve(null, ARGS), 403, 'Forbidden')

			expect(updatePasswordDb.called, String(stored)).to.equal(false)
		}
	})

	it('password write returns falsy: 500, reset request not cleared, no mail', async () => {
		const { mutation, removeResetReq } = build(record(minutesAgo(1)), null)

		await expectGraphQLErrorAsync(() => mutation.resolve(null, ARGS), 500, 'Internal Server Error')

		expect(removeResetReq.called).to.equal(false)
		expect(confirmStub.called).to.equal(false)
	})

	it('confirmation mail failure: still true, the delivery error reported to Sentry', async () => {
		const { mutation } = build(record(minutesAgo(1)))
		confirmStub.rejects(new Error('socketlabs down'))

		const result = await mutation.resolve(null, ARGS)
		await probe.flush()

		expect(result).to.equal(true)
		expect(probe.texts()).to.deep.equal(['socketlabs down'])
	})

	describe('revoke wiring', () => {
		it('SECURITY: REV0 runs after the cleanup, REV1 after the commit and before the mail, both with the account _id', async () => {
			// REV0 before cleanup → wider gap to commit. REV1 after mail → slow mailer delays it. REV1 missing → login
			// that read mark between REV0 and commit keeps session. Order below fails each.
			const rec = record(minutesAgo(1))
			const { mutation, updatePasswordDb, removeResetReq, revoke } = build(rec)
			const events: string[] = []
			removeResetReq.callsFake(async () => void events.push('clear'))
			revoke.callsFake(async () => void events.push(events.includes('commit') ? 'REV1' : 'REV0'))
			confirmStub.callsFake(async () => void events.push('mail'))
			const session = makeSession()
			session.withTransaction = async (fn) => {
				await fn()
				events.push('commit')
			}
			;(mongoose.startSession as sinon.SinonStub).resolves(session as never)

			expect(await mutation.resolve(null, ARGS)).to.equal(true)

			expect(events).to.deep.equal(['clear', 'REV0', 'commit', 'REV1', 'mail'])
			expect(updatePasswordDb.calledBefore(removeResetReq)).to.equal(true)
			expect(revoke.callCount).to.equal(2)
			for (const call of revoke.getCalls()) {
				expect(call.args).to.deep.equal([rec._id])
			}
		})

		it('SECURITY: a re-run of the transaction callback runs REV0 again: 2 runs → 3 calls in all', async () => {
			const { mutation, revoke } = build(record(minutesAgo(1)))
			const session = makeSession()
			session.withTransaction = async (fn) => {
				await fn()
				await fn()
			}
			;(mongoose.startSession as sinon.SinonStub).resolves(session as never)

			await mutation.resolve(null, ARGS)

			expect(revoke.callCount).to.equal(3)
			expect(confirmStub.callCount, 'one mail however often the callback ran').to.equal(1)
		})

		it('SECURITY: a REV0 failure aborts the reset: 500, no second revoke, no mail, the link stays valid', async () => {
			// REV0 in the callback → reject rethrown by withTransaction → driver aborts → password + cleanup rolled back
			const { mutation, revoke } = build(record(minutesAgo(1)))
			revoke.rejects(new Error('redis down'))

			await expectGraphQLErrorAsync(() => mutation.resolve(null, ARGS), 500, 'Internal Server Error')

			expect(revoke.callCount, 'REV1 must not run after an aborted transaction').to.equal(1)
			expect(confirmStub.called).to.equal(false)
			const session = (await (mongoose.startSession as sinon.SinonStub).returnValues[0]) as { endSession: sinon.SinonStub }
			expect(session.endSession.calledOnce).to.equal(true)
		})

		it('SECURITY: a REV1 failure still answers true and mails, and the failure is reported to Sentry', async () => {
			const { mutation, revoke } = build(record(minutesAgo(1)))
			revoke.onFirstCall().resolves(undefined).onSecondCall().rejects(new Error('redis down at REV1'))

			const result = await mutation.resolve(null, ARGS)
			await probe.flush()

			expect(result).to.equal(true)
			expect(confirmStub.calledOnce, 'the mail follows the failed REV1').to.equal(true)
			expect(probe.texts()).to.deep.equal(['redis down at REV1'])
		})

		it('a custom function is called with the account _id and nothing else', async () => {
			const rec = record(minutesAgo(1))
			const mine = sinon.stub().resolves(undefined)
			const { mutation } = build(rec, { modifiedCount: 1 }, mine)

			await mutation.resolve(null, ARGS)

			expect(mine.callCount).to.equal(2)
			expect(mine.firstCall.args).to.deep.equal([rec._id])
		})

		it('deps read at call time: a member replaced on the deps object after creation is the one that runs, revokeSessions included', async () => {
			// 11.0.0 read deps inside resolve. A consumer spec or hot swap relies on it. Spec red → changelog line needed.
			const rec = record(minutesAgo(1))
			const originalReader = sinon.stub().resolves(null)
			const originalRevoke = sinon.stub().resolves(undefined)
			const deps = {
				getResetPwd: originalReader as never,
				updatePasswordDb: sinon.stub().resolves({ modifiedCount: 1 }) as never,
				removeResetReq: sinon.stub().resolves() as never,
				revokeSessions: originalRevoke as (id: Types.ObjectId) => Promise<unknown>
			}
			const mutation = createUpdatePasswordMutation(deps)
			const swappedReader = sinon.stub().resolves(rec)
			const swappedRevoke = sinon.stub().resolves(undefined)
			deps.getResetPwd = swappedReader as never
			deps.revokeSessions = swappedRevoke

			expect(await mutation.resolve(null, ARGS)).to.equal(true)

			expect(originalReader.called, 'the original reader never runs').to.equal(false)
			expect(swappedReader.calledOnce).to.equal(true)
			expect(originalRevoke.called).to.equal(false)
			expect(swappedRevoke.callCount, 'REV0 and REV1').to.equal(2)
		})

		it('SECURITY: false means no revoke at all: neither the function nor the package default runs', async () => {
			const setEx = sinon.stub(redisClient, 'setEx').resolves('OK')
			const { mutation, revoke } = build(record(minutesAgo(1)), { modifiedCount: 1 }, false)

			expect(await mutation.resolve(null, ARGS)).to.equal(true)

			expect(revoke.called).to.equal(false)
			expect(setEx.called, 'false must not fall through to the default adapter').to.equal(false)
			expect(confirmStub.calledOnce).to.equal(true)
		})

		it('SECURITY: an omitted option uses the package default: one SETEX of a revoke mark per call, REV0 and REV1', async () => {
			const savedKey = process.env['REDIS_KEY']
			process.env['REDIS_KEY'] = 'wire-test:'
			const setEx = sinon.stub(redisClient, 'setEx').resolves('OK')
			const rec = record(minutesAgo(1))
			const { mutation } = build(rec, { modifiedCount: 1 }, 'omit')
			try {
				expect(await mutation.resolve(null, ARGS)).to.equal(true)
			} finally {
				if (savedKey === undefined) delete process.env['REDIS_KEY']
				else process.env['REDIS_KEY'] = savedKey
			}

			expect(setEx.callCount).to.equal(2)
			for (const call of setEx.getCalls()) {
				expect(call.args[0]).to.equal(`wire-test:stamp:${rec._id.toHexString()}`)
				expect(call.args[1]).to.equal(7862400)
				expect(call.args[2]).to.match(/^r[0-9a-f]{32}$/)
			}
			expect(setEx.firstCall.args[2], 'each write is a fresh mark').to.not.equal(setEx.secondCall.args[2])
		})

		it('SECURITY: a rejected hash never reaches the revoke: an anonymous caller cannot log a victim out', async () => {
			const { mutation, revoke } = build(record(minutesAgo(1)))

			await expectGraphQLErrorAsync(() => mutation.resolve(null, { ...ARGS, hash: 'wrong' }), 403, 'Forbidden')

			expect(revoke.called).to.equal(false)
		})
	})
})
