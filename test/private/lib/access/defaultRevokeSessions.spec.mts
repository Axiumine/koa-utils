/**
 * Tests for private/lib/access/defaultRevokeSessions.mts
 *
 * Adapter between reset flow and revokeUserSessions. `redis` absent → no-op, but loud ONCE per adapter (Sentry message +
 * console.warn). Other load error + revoke error → rethrown (reset aborted by caller). Absent peer proved on a real copy of
 * dist/ without `redis`: no mock.
 */
import { redisClient } from '@dataSources/Redis.mjs'
import { createDefaultRevokeSessions, defaultRevokeSessions } from '@private/lib/access/defaultRevokeSessions.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'
import sinon from 'sinon'

import { distClosure } from '../../../helpers/distClosure.mjs'
import { copyDistToTemp } from '../../../helpers/isolatedDist.mjs'
import { probeSentry } from '../../../helpers/sentryProbe.mjs'

const ID = new Types.ObjectId('0123456789abcdef01234567')
const WARNING_START = 'The `redis` peer is not installed, so the sessions of this account were not ended by the password reset.'

describe('private/lib/access/defaultRevokeSessions', () => {
	const savedRedisKey = process.env['REDIS_KEY']
	let warn: sinon.SinonStub

	beforeEach(() => {
		process.env['REDIS_KEY'] = 'app:'
		warn = sinon.stub(console, 'warn')
	})

	afterEach(() => {
		sinon.restore()
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	describe('redis not installed (loader answers null)', () => {
		it('is a no-op: resolves with nothing and the reset can go on', async () => {
			const revoke = createDefaultRevokeSessions(() => Promise.resolve(null))

			expect(await revoke(ID)).to.equal(undefined)
		})

		it('says so once on console.warn: what happened and what to do', async () => {
			const revoke = createDefaultRevokeSessions(() => Promise.resolve(null))

			await revoke(ID)

			expect(warn.callCount).to.equal(1)
			const text = warn.firstCall.args[0] as string
			expect(text).to.contain(WARNING_START)
			expect(text).to.contain('Install `redis` and call `RedisConnect()` in this process')
			expect(text).to.contain('`revokeSessions: false`')
			expect(text).to.contain('`createResetPwdFlow` / `createUpdatePasswordMutation`')
		})

		it('reports once to Sentry with the same text', async () => {
			const revoke = createDefaultRevokeSessions(() => Promise.resolve(null))

			const events = await probeSentry(async () => {
				await revoke(ID)
			})

			expect(events.map((e) => e.message)).to.deep.equal([warn.firstCall.args[0]])
		})

		it('reports only the first time one adapter meets it', async () => {
			const revoke = createDefaultRevokeSessions(() => Promise.resolve(null))

			const events = await probeSentry(async () => {
				await revoke(ID)
				await revoke(ID)
				await revoke(ID)
			})

			expect(warn.callCount).to.equal(1)
			expect(events).to.have.lengthOf(1)
		})

		it('reports again for another adapter: the flag lives in the closure', async () => {
			const first = createDefaultRevokeSessions(() => Promise.resolve(null))
			const second = createDefaultRevokeSessions(() => Promise.resolve(null))

			const events = await probeSentry(async () => {
				await first(ID)
				await second(ID)
			})

			expect(warn.callCount).to.equal(2)
			expect(events).to.have.lengthOf(2)
		})

		it('asks the loader again on every call, so an install is seen without a restart', async () => {
			const load = sinon.stub().resolves(null)
			const revoke = createDefaultRevokeSessions(load)

			await revoke(ID)
			await revoke(ID)

			expect(load.callCount).to.equal(2)
		})
	})

	describe('redis installed (loader answers the module)', () => {
		it('calls revokeUserSessions once with the account id', async () => {
			const revokeUserSessions = sinon.stub().resolves(undefined)
			const revoke = createDefaultRevokeSessions(() => Promise.resolve({ revokeUserSessions }))

			expect(await revoke(ID)).to.equal(undefined)
			expect(revokeUserSessions.args).to.deep.equal([[ID]])
		})

		it('says nothing', async () => {
			const revoke = createDefaultRevokeSessions(() => Promise.resolve({ revokeUserSessions: sinon.stub().resolves(undefined) }))

			const events = await probeSentry(async () => {
				await revoke(ID)
			})

			expect(warn.called).to.equal(false)
			expect(events).to.deep.equal([])
		})

		it('rejects with the error of revokeUserSessions', async () => {
			const cause = new Error('NOPERM')
			const revoke = createDefaultRevokeSessions(() => Promise.resolve({ revokeUserSessions: sinon.stub().rejects(cause) }))

			let caught: unknown
			try {
				await revoke(ID)
			} catch (e) {
				caught = e
			}

			expect(caught).to.equal(cause)
		})
	})

	describe('any other load failure', () => {
		it('is rethrown and is not reported as a missing peer', async () => {
			const cause = new Error('broken module')
			const revoke = createDefaultRevokeSessions(() => Promise.reject(cause))

			let caught: unknown
			try {
				await revoke(ID)
			} catch (e) {
				caught = e
			}

			expect(caught).to.equal(cause)
			expect(warn.called).to.equal(false)
		})
	})

	describe('the real loader', () => {
		it('createDefaultRevokeSessions() loads lib/Redis/revokeUserSessions and ends the sessions through redis', async () => {
			const setEx = sinon.stub(redisClient, 'setEx').resolves('OK' as never)

			await createDefaultRevokeSessions()(ID)

			expect(setEx.callCount).to.equal(1)
			expect(setEx.firstCall.args[0]).to.equal(`app:stamp:${ID.toHexString()}`)
			expect(warn.called).to.equal(false)
		})

		it('defaultRevokeSessions is that adapter', async () => {
			const setEx = sinon.stub(redisClient, 'setEx').resolves('OK' as never)

			await defaultRevokeSessions(ID)

			expect(setEx.callCount).to.equal(1)
			expect(setEx.firstCall.args[0]).to.equal(`app:stamp:${ID.toHexString()}`)
		})
	})

	// real resolution, no mock: copy of the closure in a dir where `redis` cannot be resolved → Node's own ERR_MODULE_NOT_FOUND
	describe('redis really not installed (a copy of dist/ without the peer)', () => {
		it('the default adapter is a no-op that warns once', async () => {
			const isolated = copyDistToTemp(distClosure(['private/lib/access/defaultRevokeSessions.mjs', 'lib/Redis/revokeUserSessions.mjs']))
			try {
				const copy = (await import(isolated.urlOf('private/lib/access/defaultRevokeSessions.mjs'))) as typeof import('@private/lib/access/defaultRevokeSessions.mjs')

				expect(await copy.defaultRevokeSessions(ID)).to.equal(undefined)
				expect(await copy.defaultRevokeSessions(ID)).to.equal(undefined)

				expect(warn.callCount).to.equal(1)
				expect(warn.firstCall.args[0]).to.contain(WARNING_START)
			} finally {
				isolated.cleanup()
			}
		})
	})
})
