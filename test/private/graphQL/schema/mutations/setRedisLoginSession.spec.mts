/**
 * Tests for private/graphQL/schema/mutations/setRedisLoginSession.mts
 *
 * Chain: setRedisLoginSession → storeRedisSessionKey (redisClient.multi: hSet + expire per key) / redisClient.del
 * fail → Sentry.captureException → throwInternalError → throwGraphQLError
 */
import { setRedisLoginSession } from '@private/graphQL/schema/mutations/setRedisLoginSession.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import * as Sentry from '@sentry/node'
import { expect } from 'chai'
import sinon from 'sinon'
import { Types } from 'mongoose'

import { expectGraphQLErrorAsync } from '../../../../helpers/assertGraphQLError.mjs'
import { fakeRedisMulti, type ISessionWrite } from '../../../../helpers/fakeRedisMulti.mjs'
import { expectRedisKeyUnset, unsetRedisKey, useRedisKey } from '../../../../helpers/redisKeyEnv.mjs'

// NOTE: Sentry.captureException not stubbable (ESM non-writable export). No init → no-op → assert the
// observable rethrow + Redis cleanup only.

// ---------------------------------------------------------------------------

// Sentry export sealed → not stubbable. Observe via fake client on current scope: Sentry.captureX → scope → client.captureX.
function spyOnSentry() {
	const captureException = sinon.stub()
	const scope = Sentry.getCurrentScope()
	const previous = scope.getClient()
	scope.setClient({ captureException } as never)
	return { captureException, restore: () => scope.setClient(previous as never) }
}

// tokens arg of setRedisLoginSession, stamp fixed → each spec override only what it pin
const STAMP = `r${'ab12'.repeat(8)}`
function tokens(accessToken: string, accTokenExp: number, refreshToken: string, stamp = STAMP) {
	return { accessToken, accTokenExp, refreshToken, stamp }
}

describe('setRedisLoginSession', () => {
	useRedisKey()
	const savedRedisKey = process.env['REDIS_KEY']

	afterEach(() => {
		sinon.restore()
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	it('happy path: stores access + refresh keys, each with its own expiry in one MULTI', async () => {
		const multi = fakeRedisMulti()
		const delStub = sinon.stub(redisClient, 'del').resolves(0)

		const id = new Types.ObjectId()
		const accessToken = 'access-uuid'
		const refreshToken = 'refresh-uuid'
		const accTokenExp = 3600

		await setRedisLoginSession(id, tokens(accessToken, accTokenExp, refreshToken))

		const [accessWrite, refreshWrite] = multi.sessionWrites() as [ISessionWrite, ISessionWrite]
		expect(accessWrite.key).to.include(`access:${accessToken}`)
		expect(accessWrite.data).to.deep.equal({ id: id.toString(), stamp: STAMP })
		expect(accessWrite.expireKey).to.equal(accessWrite.key)
		expect(accessWrite.ttl).to.equal(accTokenExp)
		expect(refreshWrite.key).to.include(`refresh:${refreshToken}`)
		expect(refreshWrite.data).to.deep.equal({ id: id.toString(), access: accessToken, stamp: STAMP })
		expect(refreshWrite.expireKey).to.equal(refreshWrite.key)
		expect(refreshWrite.ttl).to.equal(90 * 24 * 60 * 60)

		expect(delStub.called).to.equal(false)
	})

	it('SECURITY: writes no hash outside a MULTI, so no hash can exist without its expiry', async () => {
		// hSet then expire as 2 awaited commands: connection drop or kill between them → access:/refresh:
		// hash with TTL -1 for ever, outside volatile-* eviction. One MULTI per key → both or none.
		fakeRedisMulti()
		const hSetStub = sinon.stub(redisClient, 'hSet').resolves(1)
		const expireStub = sinon.stub(redisClient, 'expire').resolves(1)

		await setRedisLoginSession(new Types.ObjectId(), tokens('access-uuid', 3600, 'refresh-uuid'))

		expect(hSetStub.called).to.equal(false)
		expect(expireStub.called).to.equal(false)
	})

	it('writes only strings: the ObjectId is stringified before it reaches the encoder', async () => {
		const multi = fakeRedisMulti()

		await setRedisLoginSession(new Types.ObjectId(), tokens('access-uuid', 3600, 'refresh-uuid'))

		for (const exec of multi.execs) {
			expect(Object.values(exec[0]?.args[1] as Record<string, unknown>).every((v) => typeof v === 'string')).to.equal(true)
		}
	})

	it('exec rejection: deletes both keys and throws 500 Internal Server Error', async () => {
		fakeRedisMulti(() => Promise.reject(new Error('redis down')))
		const delStub = sinon.stub(redisClient, 'del').resolves(1)

		const id = new Types.ObjectId()

		const err = await expectGraphQLErrorAsync(
			() => setRedisLoginSession(id, tokens('access-uuid', 3600, 'refresh-uuid')),
			500,
			'Internal Server Error'
		)

		expect((err.extensions as { description?: string }).description).to.equal('Error reported to Dev Team.')
		expect(delStub.calledTwice).to.equal(true)
		expect(delStub.firstCall.args[0]).to.include('access:access-uuid')
		expect(delStub.secondCall.args[0]).to.include('refresh:refresh-uuid')
	})

	it('rejection of only the refresh exec: still deletes both keys and throws 500', async () => {
		// access key written, refresh write failed → the access key must not stay behind
		const multi = fakeRedisMulti((ops) =>
			(ops[0]?.args[0] as string).includes('refresh:') ? Promise.reject(new Error('refresh exec failed')) : Promise.resolve([1, 1])
		)
		const delStub = sinon.stub(redisClient, 'del').resolves(1)

		await expectGraphQLErrorAsync(
			() => setRedisLoginSession(new Types.ObjectId(), tokens('access-uuid2', 1800, 'refresh-uuid2')),
			500,
			'Internal Server Error'
		)

		// both writes were attempted: the access exec succeeded and must be rolled back too
		expect(multi.execs).to.have.lengthOf(2)
		expect(delStub.calledTwice).to.equal(true)
	})

	it('SECURITY: both hashes carry the stamp it is given, and it is the only stamp: each new stamp reaches both hashes', async () => {
		// stamp field in both hashes = what isStampCurrent compare at every use. Drop it from one → that
		// half of the session never validate (or, worse, validate as legacy).
		const multi = fakeRedisMulti()
		const id = new Types.ObjectId()

		await setRedisLoginSession(id, tokens('acc-s1', 60, 'ref-s1', 'sstamp-one'))
		await setRedisLoginSession(id, tokens('acc-s2', 60, 'ref-s2', 'rstamp-two'))

		const writes = multi.sessionWrites()
		expect(writes.map((w) => (w.data as { stamp: string }).stamp)).to.deep.equal(['sstamp-one', 'sstamp-one', 'rstamp-two', 'rstamp-two'])
	})

	it('writes the stamp as a string even when it is the empty string: no field is dropped', async () => {
		// caller job to give non-empty stamp. Helper write what it get, no coercion, no default.
		const multi = fakeRedisMulti()

		await setRedisLoginSession(new Types.ObjectId(), tokens('acc-e', 60, 'ref-e', ''))

		for (const write of multi.sessionWrites()) {
			expect(write.data).to.have.property('stamp', '')
		}
	})

	it('keys are exact: <REDIS_KEY>access:<token> and <REDIS_KEY>refresh:<token>', async () => {
		// REDIS_KEY set to a known value → mutant reading another env name yields "undefined" prefix, caught.
		process.env['REDIS_KEY'] = 's6-prefix:'
		const prefix = 's6-prefix:'
		const multi = fakeRedisMulti()

		await setRedisLoginSession(new Types.ObjectId(), tokens('acc-1', 60, 'ref-1'))

		const [accessWrite, refreshWrite] = multi.sessionWrites() as [ISessionWrite, ISessionWrite]
		expect(accessWrite.key).to.equal(`${prefix}access:acc-1`)
		expect(refreshWrite.key).to.equal(`${prefix}refresh:ref-1`)
		expect(accessWrite.expireKey).to.equal(`${prefix}access:acc-1`)
		expect(refreshWrite.expireKey).to.equal(`${prefix}refresh:ref-1`)
	})

	it('failure: del gets the exact keys and Sentry gets the original error, once', async () => {
		process.env['REDIS_KEY'] = 's6-prefix:'
		const prefix = 's6-prefix:'
		const boom = new Error('redis down')
		fakeRedisMulti(() => Promise.reject(boom))
		const del = sinon.stub(redisClient, 'del').resolves(1)
		const sentry = spyOnSentry()
		try {
			await expectGraphQLErrorAsync(
				() => setRedisLoginSession(new Types.ObjectId(), tokens('acc-2', 60, 'ref-2')),
				500,
				'Internal Server Error'
			)

			expect(del.firstCall.args[0]).to.equal(`${prefix}access:acc-2`)
			expect(del.secondCall.args[0]).to.equal(`${prefix}refresh:ref-2`)
			expect(sentry.captureException.calledOnce).to.equal(true)
			expect(sentry.captureException.firstCall.args[0]).to.equal(boom)
		} finally {
			sentry.restore()
		}
	})

	it('SECURITY: a failing cleanup neither masks the 500 nor the original error', async () => {
		// Cleanup del rejecting (Redis down) threw before Sentry.captureException + throwInternalError:
		// raw driver error reached the caller, original cause never reported.
		const boom = new Error('redis down')
		fakeRedisMulti(() => Promise.reject(boom))
		const del = sinon.stub(redisClient, 'del').rejects(new Error('The client is closed'))
		const sentry = spyOnSentry()
		try {
			const err = await expectGraphQLErrorAsync(
				() => setRedisLoginSession(new Types.ObjectId(), tokens('acc-4', 60, 'ref-4')),
				500,
				'Internal Server Error'
			)

			expect(err.message).to.not.include('client is closed')
			expect(del.calledTwice).to.equal(true)
			expect(sentry.captureException.calledOnce).to.equal(true)
			expect(sentry.captureException.firstCall.args[0]).to.equal(boom)
		} finally {
			sentry.restore()
		}
	})

	it('SECURITY: an unset REDIS_KEY rejects with the plain error that names the var: nothing written, nothing deleted, no Sentry capture', async () => {
		// Key built before the try → raw error reach the login resolver. Inside the try → 500 + cleanup + report of a deployment mistake.
		unsetRedisKey()
		const multi = fakeRedisMulti()
		const del = sinon.stub(redisClient, 'del').resolves(1)
		const sentry = spyOnSentry()
		let caught: unknown
		try {
			await setRedisLoginSession(new Types.ObjectId(), tokens('acc-5', 60, 'ref-5'))
		} catch (e) {
			caught = e
		} finally {
			sentry.restore()
		}

		expectRedisKeyUnset(caught)
		expect(multi.stub.called).to.equal(false)
		expect(del.called).to.equal(false)
		expect(sentry.captureException.called).to.equal(false)
	})

	it('an empty REDIS_KEY is a real value: the keys carry no prefix', async () => {
		process.env['REDIS_KEY'] = ''
		const multi = fakeRedisMulti()

		await setRedisLoginSession(new Types.ObjectId(), tokens('acc-6', 60, 'ref-6'))

		expect(multi.sessionWrites().map((w) => w.key)).to.deep.equal(['access:acc-6', 'refresh:ref-6'])
	})

	it('success: nothing reported to Sentry', async () => {
		fakeRedisMulti()
		const sentry = spyOnSentry()
		try {
			await setRedisLoginSession(new Types.ObjectId(), tokens('acc-3', 60, 'ref-3'))

			expect(sentry.captureException.called).to.equal(false)
		} finally {
			sentry.restore()
		}
	})
})
