/**
 * Tests for dataSources/Redis.mts: connect + shutdown of `redisClient` on a real socket.
 *
 * Stubs of Redis.spec.mts never open a socket → the shutdown method of the installed client (`close` / `destroy` on node-redis
 * 5 and 6, `quit` / `disconnect` on 4.x) never run for real there. Here real client talks to the fake server, so the same file
 * run against another major of the npm client package `redis` (12.2, copy of the tree) show whether connect + shutdown work.
 */
import net from 'node:net'

import { expect } from 'chai'
import sinon from 'sinon'

import { startFakeRedisServer } from '../helpers/fakeRedisServer.mjs'
import { useRedisKey } from '../helpers/redisKeyEnv.mjs'

type TFresh = {
	redisClient: { isOpen: boolean }
	RedisConnect: () => Promise<void>
	RedisDisconnect: () => Promise<void>
}

const KEYS = ['REDIS_URL', 'REDIS_CONNECT_TIMEOUT', 'REDIS_IS_CLUSTER']

// port nobody listens on: bind 0, read the port, close again
const closedPort = () =>
	new Promise<number>((resolve, reject) => {
		const probe = net.createServer()
		probe.once('error', reject)
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address() as net.AddressInfo
			probe.close(() => resolve(port))
		})
	})

describe('Redis — connect and shutdown on a real socket', () => {
	useRedisKey()
	let saved: Record<string, string | undefined>
	let seq = 0

	beforeEach(() => {
		saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
		for (const k of KEYS) delete process.env[k]
		sinon.stub(console, 'info')
		sinon.stub(console, 'error')
	})

	afterEach(() => {
		sinon.restore()
		for (const k of KEYS) {
			if (saved[k] === undefined) delete process.env[k]
			else process.env[k] = saved[k]
		}
	})

	// fresh module instance → own client, own listeners, singleton of the other specs untouched
	const loadFresh = async () => {
		seq += 1
		return (await import(`../../dist/dataSources/Redis.mjs?lifecycle=${seq}`)) as TFresh
	}

	it('RedisConnect opens the socket of a real client and RedisDisconnect closes it, whichever shutdown method the client has', async () => {
		const server = await startFakeRedisServer()
		process.env['REDIS_URL'] = server.url
		const { redisClient, RedisConnect, RedisDisconnect } = await loadFresh()

		try {
			await RedisConnect()
			expect(redisClient.isOpen).to.equal(true)

			await RedisDisconnect()
			expect(redisClient.isOpen).to.equal(false)
		} finally {
			await server.close()
		}
	})

	it('RedisDisconnect on a client that is already closed resolves: the closed-client error is swallowed', async () => {
		const server = await startFakeRedisServer()
		process.env['REDIS_URL'] = server.url
		const { redisClient, RedisConnect, RedisDisconnect } = await loadFresh()

		try {
			await RedisConnect()
			await RedisDisconnect()
			await RedisDisconnect()
			expect(redisClient.isOpen).to.equal(false)
		} finally {
			await server.close()
		}
	})

	it('RedisConnect against a closed port gives up after REDIS_CONNECT_TIMEOUT, drops the real client and throws the shutdown object', async () => {
		process.env['REDIS_URL'] = `redis://127.0.0.1:${await closedPort()}`
		process.env['REDIS_CONNECT_TIMEOUT'] = '300'
		const { redisClient, RedisConnect, RedisDisconnect } = await loadFresh()

		let caught: unknown
		try {
			await RedisConnect()
		} catch (e) {
			caught = e
		}

		expect(caught).to.deep.equal({ message: '[Redis] FAIL: Unable to connect to the database', shutdown: true })
		// drop = `destroy`, or `disconnect` on 4.x: no reconnect timer left, a later shutdown finds the client closed
		expect(redisClient.isOpen).to.equal(false)
		await RedisDisconnect()
	})
})
