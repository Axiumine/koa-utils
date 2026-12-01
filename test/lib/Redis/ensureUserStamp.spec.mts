/**
 * Tests for lib/Redis/ensureUserStamp.mts
 *
 * 1 round trip, 1 key: MULTI SETNX EXPIRE GET EXEC. Reply index 2 = the mark. Order + args pinned (SETNX before GET → seed
 * visible in same exec). Real wire via `fakeRedisServer` → real node-redis encoder + real RESP replies.
 */
import { redisClient } from '@dataSources/Redis.mjs'
import { ensureUserStamp } from '@lib/Redis/ensureUserStamp.mjs'
import { closeRedisClient } from '@private/dataSources/redisShutdown.mjs'
import { expect } from 'chai'
import { Types } from 'mongoose'
import path from 'node:path'
import { createClient } from 'redis'
import sinon from 'sinon'

import { FAKE_SEED_STAMP, fakeRedisMulti } from '../../helpers/fakeRedisMulti.mjs'
import { expectRedisKeyUnset } from '../../helpers/redisKeyEnv.mjs'
import { envLoadedByImport } from '../../helpers/dotenvProbeS2.mjs'
import { startFakeRedisServer } from '../../helpers/fakeRedisServer.mjs'

const HEX = '0123456789abcdef01234567'
const REVOKED = `r${'e'.repeat(32)}`

// reason of the rejection, or fail
const rejectionOf = async (work: Promise<unknown>): Promise<unknown> => {
	try {
		await work
	} catch (e) {
		return e
	}
	return expect.fail('expected a rejection')
}

describe('lib/Redis/ensureUserStamp', () => {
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
		expect(await envLoadedByImport(path.resolve('dist/lib/Redis/ensureUserStamp.mjs'))).to.equal('loaded')
	})

	it('queues setNX, expire, get, in that order, in one exec', async () => {
		const multi = fakeRedisMulti()

		await ensureUserStamp(HEX)

		expect(multi.execs).to.have.lengthOf(1)
		expect(multi.execs[0]?.map((op) => op.command)).to.deep.equal(['setNX', 'expire', 'get'])
	})

	it('routes the transaction by the mark key, for the cluster client', async () => {
		const multi = fakeRedisMulti()

		await ensureUserStamp(HEX)

		expect(multi.routings).to.deep.equal([`app:stamp:${HEX}`])
	})

	it('sends the key to every command, a seed to setNX and the 91 day TTL to expire', async () => {
		const multi = fakeRedisMulti()

		await ensureUserStamp(HEX)

		const [setNX, expire, get] = multi.execs[0] ?? []
		expect(setNX?.args).to.have.lengthOf(2)
		expect(setNX?.args[0]).to.equal(`app:stamp:${HEX}`)
		expect(setNX?.args[1]).to.match(/^s[0-9a-f]{32}$/)
		expect(expire?.args).to.deep.equal([`app:stamp:${HEX}`, 7862400])
		expect(get?.args).to.deep.equal([`app:stamp:${HEX}`])
	})

	it('writes a new random seed on every call', async () => {
		const multi = fakeRedisMulti()

		await ensureUserStamp(HEX)
		await ensureUserStamp(HEX)

		const seeds = multi.execs.map((ops) => ops[0]?.args[1])
		expect(seeds[0]).to.not.equal(seeds[1])
	})

	it('returns reply 2, the GET, and not the SETNX or EXPIRE reply', async () => {
		fakeRedisMulti(() => [1, 1, REVOKED])

		expect(await ensureUserStamp(HEX)).to.equal(REVOKED)
	})

	it('returns the default seed of the fake chain', async () => {
		fakeRedisMulti()

		expect(await ensureUserStamp(HEX)).to.equal(FAKE_SEED_STAMP)
	})

	it('takes an ObjectId and an upper-case string for the same key', async () => {
		const multi = fakeRedisMulti()

		await ensureUserStamp(new Types.ObjectId(HEX))
		await ensureUserStamp(HEX.toUpperCase())

		expect(multi.routings).to.deep.equal([`app:stamp:${HEX}`, `app:stamp:${HEX}`])
	})

	it('issues no command outside the transaction', async () => {
		fakeRedisMulti()
		const get = sinon.stub(redisClient, 'get').resolves(null as never)
		const expire = sinon.stub(redisClient, 'expire').resolves(1)

		await ensureUserStamp(HEX)

		expect(get.called).to.equal(false)
		expect(expire.called).to.equal(false)
	})

	for (const [label, replies] of [
		['null', [1, 1, null]],
		['a number', [1, 1, 7]],
		['an object', [1, 1, { a: 1 }]],
		['a Buffer', [1, 1, Buffer.from('s')]],
		['an error reply', [1, 1, new Error('NOPERM')]],
		['absent (a reply list that is too short)', [1, 1]]
	] as const) {
		it(`throws TypeError when the mark reply is ${label}`, async () => {
			fakeRedisMulti(() => [...replies])

			const error = await rejectionOf(ensureUserStamp(HEX))

			expect(error).to.be.instanceOf(TypeError)
			expect((error as Error).message).to.equal('Redis did not answer the user stamp as a string')
		})
	}

	it('accepts the empty string as a mark reply', async () => {
		fakeRedisMulti(() => [1, 1, ''])

		expect(await ensureUserStamp(HEX)).to.equal('')
	})

	it('throws TypeError for a bad id before any Redis call', async () => {
		const multi = fakeRedisMulti()

		const error = await rejectionOf(ensureUserStamp('not-an-id'))

		expect(error).to.be.instanceOf(TypeError)
		expect(multi.stub.called).to.equal(false)
	})

	it('rejects with the error of the exec', async () => {
		const cause = new Error('exec failed')
		fakeRedisMulti(() => Promise.reject(cause))

		expect(await rejectionOf(ensureUserStamp(HEX))).to.equal(cause)
	})

	describe('on the wire of a real client', () => {
		const withRealClient = async (
			options: Parameters<typeof startFakeRedisServer>[0],
			body: (server: Awaited<ReturnType<typeof startFakeRedisServer>>) => Promise<void>
		) => {
			const server = await startFakeRedisServer(options)
			const real = createClient({ url: server.url })
			await real.connect()
			sinon.stub(redisClient, 'multi').callsFake((() => real.multi()) as never)
			try {
				await body(server)
			} finally {
				await closeRedisClient(real) // 4.x client no close() → shared shutdown shim
				await server.close()
			}
		}

		it('sends MULTI, SETNX, EXPIRE, GET, EXEC with the right arguments and returns the stored mark', async () => {
			await withRealClient({}, async (server) => {
				const mark = await ensureUserStamp(HEX)

				const wire = server.commands.map((c) => c[0]?.toUpperCase())
				const start = wire.indexOf('MULTI')
				expect(wire.slice(start, start + 5)).to.deep.equal(['MULTI', 'SETNX', 'EXPIRE', 'GET', 'EXEC'])
				expect(server.commands[start + 1]?.slice(0, 2)).to.deep.equal(['SETNX', `app:stamp:${HEX}`])
				expect(server.commands[start + 1]?.[2]).to.match(/^s[0-9a-f]{32}$/)
				expect(server.commands[start + 2]).to.deep.equal(['EXPIRE', `app:stamp:${HEX}`, '7862400'])
				expect(server.commands[start + 3]).to.deep.equal(['GET', `app:stamp:${HEX}`])
				expect(mark).to.equal(server.commands[start + 1]?.[2])
				expect(server.strings.get(`app:stamp:${HEX}`)).to.equal(mark)
			})
		})

		it('returns the existing mark and keeps it when the key is already set (SETNX loses)', async () => {
			await withRealClient({}, async (server) => {
				server.strings.set(`app:stamp:${HEX}`, REVOKED)

				expect(await ensureUserStamp(HEX)).to.equal(REVOKED)
				expect(server.strings.get(`app:stamp:${HEX}`)).to.equal(REVOKED)
			})
		})

		it('returns the same mark on the second call', async () => {
			await withRealClient({}, async () => {
				const first = await ensureUserStamp(HEX)

				expect(await ensureUserStamp(HEX)).to.equal(first)
			})
		})

		it('RESP3, default of the installed client: HELLO 3 sent, reply 2 of the exec is the mark string', async () => {
			await withRealClient({ resp3: true }, async (server) => {
				const mark = await ensureUserStamp(HEX)

				expect(server.commands.find((c) => c[0]?.toUpperCase() === 'HELLO')).to.deep.equal(['HELLO', '3'])
				expect(mark).to.match(/^s[0-9a-f]{32}$/)
				expect(server.strings.get(`app:stamp:${HEX}`)).to.equal(mark)
			})
		})

		it('RESP3: an existing mark still wins over the seed, SETNX loses', async () => {
			await withRealClient({ resp3: true }, async (server) => {
				server.strings.set(`app:stamp:${HEX}`, REVOKED)

				expect(await ensureUserStamp(HEX)).to.equal(REVOKED)
			})
		})

		it('rejects when the server refuses MULTI', async () => {
			await withRealClient({ refuseMulti: true }, async () => {
				const error = await rejectionOf(ensureUserStamp(HEX))

				expect(error).to.be.instanceOf(Error)
			})
		})
	})

	describe('deadline of REDIS_COMMAND_TIMEOUT', () => {
		let saved: string | undefined

		beforeEach(() => {
			saved = process.env['REDIS_COMMAND_TIMEOUT']
		})

		afterEach(() => {
			if (saved === undefined) delete process.env['REDIS_COMMAND_TIMEOUT']
			else process.env['REDIS_COMMAND_TIMEOUT'] = saved
		})

		it('rejects when the chain never answers: the refresh guard has no other deadline, node-redis 6.3 put none on a chain', async () => {
			process.env['REDIS_COMMAND_TIMEOUT'] = '20'
			fakeRedisMulti(() => new Promise(() => {}))

			const error = await rejectionOf(ensureUserStamp(HEX))

			expect((error as Error).message).to.equal('Redis did not answer in 20 ms')
		})

		it('gives the mark of a chain that answers in time', async () => {
			process.env['REDIS_COMMAND_TIMEOUT'] = '2000'
			fakeRedisMulti()

			expect(await ensureUserStamp(HEX)).to.equal(FAKE_SEED_STAMP)
		})

		it('0 means no bound: a slow chain is waited for', async () => {
			process.env['REDIS_COMMAND_TIMEOUT'] = '0'
			fakeRedisMulti(() => new Promise((resolve) => setTimeout(() => resolve([1, 1, FAKE_SEED_STAMP]), 60)))

			expect(await ensureUserStamp(HEX)).to.equal(FAKE_SEED_STAMP)
		})
	})

	describe('REDIS_KEY unset', () => {
		it('SECURITY: rejects with the plain error that names the var, before the chain is built', async () => {
			// stamp key built from the prefix → unset must never give 'undefinedstamp:<id>'
			delete process.env['REDIS_KEY']
			const multi = fakeRedisMulti()

			const error = await rejectionOf(ensureUserStamp(HEX))

			expectRedisKeyUnset(error)
			expect(multi.stub.called).to.equal(false)
		})

		it('a bad user id still answers the TypeError first', async () => {
			delete process.env['REDIS_KEY']

			const error = await rejectionOf(ensureUserStamp('xyz'))

			expect(error).to.be.instanceOf(TypeError)
		})
	})
})
