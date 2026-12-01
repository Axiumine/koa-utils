/**
 * Tests for private/graphQL/schema/mutations/storeRedisSessionKey.mts
 *
 * Hash + TTL must travel in ONE MULTI/EXEC per key. Two awaited commands → crash between them leave a
 * hash with no TTL, for ever.
 */
import { storeRedisSessionKey } from '@private/graphQL/schema/mutations/storeRedisSessionKey.mjs'
import { redisClient } from '@dataSources/Redis.mjs'
import { expect } from 'chai'
import { createClient } from 'redis'
import sinon from 'sinon'

import { fakeRedisMulti } from '../../../../helpers/fakeRedisMulti.mjs'
import { startFakeRedisServer } from '../../../../helpers/fakeRedisServer.mjs'

describe('storeRedisSessionKey', () => {
	afterEach(() => {
		sinon.restore()
	})

	it('queues hSet then expire for the key in a single exec', async () => {
		const multi = fakeRedisMulti()

		await storeRedisSessionKey('pfx:access:abc', { id: '1' }, 1800)

		expect(multi.execs).to.have.lengthOf(1)
		expect(multi.execs[0]).to.deep.equal([
			{ command: 'hSet', args: ['pfx:access:abc', { id: '1' }] },
			{ command: 'expire', args: ['pfx:access:abc', 1800] }
		])
	})

	it('passes the key as the routing argument of multi, for the cluster client', async () => {
		const multi = fakeRedisMulti()

		await storeRedisSessionKey('pfx:refresh:xyz', { id: '1' }, 60)

		expect(multi.routings).to.deep.equal(['pfx:refresh:xyz'])
	})

	it('never issues hSet or expire outside the transaction', async () => {
		fakeRedisMulti()
		const hSet = sinon.stub(redisClient, 'hSet').resolves(1)
		const expire = sinon.stub(redisClient, 'expire').resolves(1)

		await storeRedisSessionKey('pfx:access:abc', { id: '1' }, 60)

		expect(hSet.called).to.equal(false)
		expect(expire.called).to.equal(false)
	})

	it('rejects when the exec rejects', async () => {
		fakeRedisMulti(() => Promise.reject(new Error('exec failed')))

		let caught: unknown
		try {
			await storeRedisSessionKey('pfx:access:abc', { id: '1' }, 60)
		} catch (e) {
			caught = e
		}

		expect((caught as Error).message).to.equal('exec failed')
	})

	it('puts HSET and EXPIRE between MULTI and EXEC on the wire of a real client', async () => {
		const server = await startFakeRedisServer()
		const real = createClient({ url: server.url })
		await real.connect()
		sinon.stub(redisClient, 'multi').callsFake((() => real.multi()) as never)

		try {
			await storeRedisSessionKey('pfx:access:abc', { id: '1' }, 1800)

			const wire = server.commands.map((c) => c[0]?.toUpperCase())
			const start = wire.indexOf('MULTI')
			expect(wire.slice(start, start + 4)).to.deep.equal(['MULTI', 'HSET', 'EXPIRE', 'EXEC'])
			expect(server.commands[start + 1]).to.deep.equal(['HSET', 'pfx:access:abc', 'id', '1'])
			expect(server.commands[start + 2]).to.deep.equal(['EXPIRE', 'pfx:access:abc', '1800'])
		} finally {
			await real.close()
			await server.close()
		}
	})
})
