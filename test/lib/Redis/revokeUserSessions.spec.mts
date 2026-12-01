/**
 * Tests for lib/Redis/revokeUserSessions.mts
 *
 * 1 SETEX, nothing else: key, 91 d TTL, fresh 'r' + 32 hex each call. Bad id → TypeError before Redis. Redis error → reject.
 */
import { redisClient } from '@dataSources/Redis.mjs'
import { revokeUserSessions } from '@lib/Redis/revokeUserSessions.mjs'
import { closeRedisClient } from '@private/dataSources/redisShutdown.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'
import path from 'node:path'
import { createClient } from 'redis'
import sinon from 'sinon'

import { envLoadedByImport } from '../../helpers/dotenvProbeS2.mjs'
import { startFakeRedisServer } from '../../helpers/fakeRedisServer.mjs'
import { expectRedisKeyUnset } from '../../helpers/redisKeyEnv.mjs'

const HEX = '0123456789abcdef01234567'

describe('lib/Redis/revokeUserSessions', () => {
	const savedRedisKey = process.env['REDIS_KEY']

	beforeEach(() => {
		process.env['REDIS_KEY'] = 'app:'
	})

	afterEach(() => {
		sinon.restore()
		if (savedRedisKey === undefined) delete process.env['REDIS_KEY']
		else process.env['REDIS_KEY'] = savedRedisKey
	})

	it('loads the env file at import time (dotenv.config), so REDIS_KEY is set before the first call', async () => {
		expect(await envLoadedByImport(path.resolve('dist/lib/Redis/revokeUserSessions.mjs'))).to.equal('loaded')
	})

	it('makes one SETEX with the key, the 91 day TTL and a revoke mark', async () => {
		const setEx = sinon.stub(redisClient, 'setEx').resolves('OK' as never)

		await revokeUserSessions(HEX)

		expect(setEx.calledOnce).to.equal(true)
		const [key, ttl, value] = setEx.firstCall.args as unknown as [string, number, string]
		expect(key).to.equal(`app:stamp:${HEX}`)
		expect(ttl).to.equal(7862400)
		expect(value).to.match(/^r[0-9a-f]{32}$/)
	})

	it('SECURITY: an unset REDIS_KEY rejects with the plain error that names the var, SETEX never sent', async () => {
		// a revoke written under 'undefinedstamp:<id>' ends nothing the session process reads → loud, not silent
		delete process.env['REDIS_KEY']
		const setEx = sinon.stub(redisClient, 'setEx').resolves('OK' as never)
		let caught: unknown

		try {
			await revokeUserSessions(HEX)
		} catch (e) {
			caught = e
		}

		expectRedisKeyUnset(caught)
		expect(setEx.called).to.equal(false)
	})

	it('resolves with nothing', async () => {
		sinon.stub(redisClient, 'setEx').resolves('OK' as never)

		expect(await revokeUserSessions(HEX)).to.equal(undefined)
	})

	it('writes a new value on every call', async () => {
		const setEx = sinon.stub(redisClient, 'setEx').resolves('OK' as never)

		await revokeUserSessions(HEX)
		await revokeUserSessions(HEX)

		expect(setEx.firstCall.args[2]).to.not.equal(setEx.secondCall.args[2])
	})

	it('takes an ObjectId and an upper-case string for the same key', async () => {
		const setEx = sinon.stub(redisClient, 'setEx').resolves('OK' as never)

		await revokeUserSessions(new Types.ObjectId(HEX))
		await revokeUserSessions(HEX.toUpperCase())

		expect(setEx.args.map((call) => call[0])).to.deep.equal([`app:stamp:${HEX}`, `app:stamp:${HEX}`])
	})

	it('touches no other command', async () => {
		sinon.stub(redisClient, 'setEx').resolves('OK' as never)
		const del = sinon.stub(redisClient, 'del').resolves(0)
		const multi = sinon.stub(redisClient, 'multi')

		await revokeUserSessions(HEX)

		expect(del.called).to.equal(false)
		expect(multi.called).to.equal(false)
	})

	it('throws TypeError for a bad id and calls nothing', async () => {
		const setEx = sinon.stub(redisClient, 'setEx').resolves('OK' as never)

		let caught: unknown
		try {
			await revokeUserSessions('xyz')
		} catch (e) {
			caught = e
		}

		expect(caught).to.be.instanceOf(TypeError)
		expect(setEx.called).to.equal(false)
	})

	it('rejects with the error of Redis', async () => {
		const cause = new Error('NOPERM')
		sinon.stub(redisClient, 'setEx').rejects(cause)

		let caught: unknown
		try {
			await revokeUserSessions(HEX)
		} catch (e) {
			caught = e
		}

		expect(caught).to.equal(cause)
	})

	it('RESP3, default of the installed client: HELLO 3 sent, the same SETEX arrives and the key is overwritten', async () => {
		const server = await startFakeRedisServer({ resp3: true })
		const real = createClient({ url: server.url })
		await real.connect()
		sinon.stub(redisClient, 'setEx').callsFake(((key: string, ttl: number, value: string) => real.setEx(key, ttl, value)) as never)
		server.strings.set(`app:stamp:${HEX}`, `s${'0'.repeat(32)}`)

		try {
			await revokeUserSessions(HEX)

			expect(server.commands.find((c) => c[0]?.toUpperCase() === 'HELLO')).to.deep.equal(['HELLO', '3'])
			expect(server.strings.get(`app:stamp:${HEX}`)).to.match(/^r[0-9a-f]{32}$/)
		} finally {
			await closeRedisClient(real) // 4.x client no close() → shared shutdown shim
			await server.close()
		}
	})

	it('sends SETEX key 7862400 r... on the wire of a real client, overwriting whatever the key held', async () => {
		const server = await startFakeRedisServer()
		const real = createClient({ url: server.url })
		await real.connect()
		sinon.stub(redisClient, 'setEx').callsFake(((key: string, ttl: number, value: string) => real.setEx(key, ttl, value)) as never)
		server.strings.set(`app:stamp:${HEX}`, `s${'0'.repeat(32)}`)

		try {
			await revokeUserSessions(HEX)

			const sent = server.commands.filter((c) => c[0]?.toUpperCase() === 'SETEX')
			expect(sent).to.have.lengthOf(1)
			expect(sent[0]?.slice(0, 3)).to.deep.equal(['SETEX', `app:stamp:${HEX}`, '7862400'])
			expect(sent[0]?.[3]).to.match(/^r[0-9a-f]{32}$/)
			expect(server.strings.get(`app:stamp:${HEX}`)).to.equal(sent[0]?.[3])
		} finally {
			await closeRedisClient(real) // 4.x client no close() → shared shutdown shim
			await server.close()
		}
	})
})
