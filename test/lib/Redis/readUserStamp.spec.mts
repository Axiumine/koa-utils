/**
 * Tests for lib/Redis/readUserStamp.mts
 *
 * 1 GET, read only. Key = <REDIS_KEY>stamp:<hex>. Bad id → TypeError before Redis.
 */
import { redisClient } from '@dataSources/Redis.mjs'
import { readUserStamp } from '@lib/Redis/readUserStamp.mjs'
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
const REVOKED = `r${'f'.repeat(32)}`

describe('lib/Redis/readUserStamp', () => {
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
		expect(await envLoadedByImport(path.resolve('dist/lib/Redis/readUserStamp.mjs'))).to.equal('loaded')
	})

	it('returns the value GET answers', async () => {
		const get = sinon.stub(redisClient, 'get').resolves(REVOKED as never)

		expect(await readUserStamp(HEX)).to.equal(REVOKED)
		expect(get.calledOnceWithExactly(`app:stamp:${HEX}`)).to.equal(true)
	})

	it('SECURITY: an unset REDIS_KEY rejects with the plain error that names the var, GET never sent', async () => {
		delete process.env['REDIS_KEY']
		const get = sinon.stub(redisClient, 'get').resolves(null as never)
		let caught: unknown

		try {
			await readUserStamp(HEX)
		} catch (e) {
			caught = e
		}

		expectRedisKeyUnset(caught)
		expect(get.called).to.equal(false)
	})

	it('returns null when there is no mark', async () => {
		sinon.stub(redisClient, 'get').resolves(null as never)

		expect(await readUserStamp(HEX)).to.equal(null)
	})

	it('takes an ObjectId and an upper-case string for the same key', async () => {
		const get = sinon.stub(redisClient, 'get').resolves(null as never)

		await readUserStamp(new Types.ObjectId(HEX))
		await readUserStamp(HEX.toUpperCase())

		expect(get.args).to.deep.equal([[`app:stamp:${HEX}`], [`app:stamp:${HEX}`]])
	})

	it('throws TypeError for a bad id and does not call Redis', async () => {
		const get = sinon.stub(redisClient, 'get').resolves(null as never)

		let caught: unknown
		try {
			await readUserStamp('abc')
		} catch (e) {
			caught = e
		}

		expect(caught).to.be.instanceOf(TypeError)
		expect(get.called).to.equal(false)
	})

	it('rejects with the error of Redis', async () => {
		const cause = new Error('down')
		sinon.stub(redisClient, 'get').rejects(cause)

		let caught: unknown
		try {
			await readUserStamp(HEX)
		} catch (e) {
			caught = e
		}

		expect(caught).to.equal(cause)
	})

	it('RESP3, default of the installed client: HELLO 3 sent, a stored mark is a string, an absent one (`_` null) is null', async () => {
		const server = await startFakeRedisServer({ resp3: true })
		const real = createClient({ url: server.url })
		await real.connect()
		sinon.stub(redisClient, 'get').callsFake(((key: string) => real.get(key)) as never)
		server.strings.set(`app:stamp:${HEX}`, REVOKED)

		try {
			expect(server.commands.find((c) => c[0]?.toUpperCase() === 'HELLO')).to.deep.equal(['HELLO', '3'])
			expect(await readUserStamp(HEX)).to.equal(REVOKED)
			server.strings.delete(`app:stamp:${HEX}`)
			expect(await readUserStamp(HEX)).to.equal(null)
		} finally {
			await closeRedisClient(real) // 4.x client no close() → shared shutdown shim
			await server.close()
		}
	})

	it('sends a plain GET of the key on the wire of a real client, and reads the stored mark', async () => {
		const server = await startFakeRedisServer()
		const real = createClient({ url: server.url })
		await real.connect()
		sinon.stub(redisClient, 'get').callsFake(((key: string) => real.get(key)) as never)
		server.strings.set(`app:stamp:${HEX}`, REVOKED)

		try {
			expect(await readUserStamp(HEX)).to.equal(REVOKED)
			expect(server.commands.filter((c) => c[0]?.toUpperCase() === 'GET')).to.deep.equal([['GET', `app:stamp:${HEX}`]])
			server.strings.delete(`app:stamp:${HEX}`)
			expect(await readUserStamp(HEX)).to.equal(null)
		} finally {
			await closeRedisClient(real) // 4.x client no close() → shared shutdown shim
			await server.close()
		}
	})
})
