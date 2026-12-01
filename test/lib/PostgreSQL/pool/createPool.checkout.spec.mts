import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'
import { expect } from 'chai'

import { DRIVER_QUEUE_TIMEOUT } from '../../../helpers/fakePgDriver.mjs'
import { everythingAbout, PASSWORD, setup, URL_WITH_PASSWORD } from '../../../helpers/poolHarness.mjs'

const settled = (promise: Promise<unknown>): Promise<unknown> => promise.catch((error: unknown) => error)

// callback form as pool.query use it: (error, client, done)
const viaCallback = (connect: (callback: (error?: Error | null, client?: unknown) => void) => unknown): Promise<unknown[]> =>
	new Promise((resolve) => {
		connect((...args) => {
			resolve(args)
		})
	})

describe('createPool: the checkout of the returned pool', () => {
	describe('control', () => {
		it('hands out the connected client in both forms, and counts and logs nothing', async () => {
			const { pool, world, counts, log } = setup()
			const client = await pool.connect()
			expect(client).to.equal(world.clients[0]?.emitter)
			const [error, second] = await viaCallback((callback) => pool.connect(callback))
			expect(error).to.equal(undefined)
			expect(second).to.equal(world.clients[1]?.emitter)
			expect(counts).to.deep.equal([])
			expect(log.calls).to.deep.equal([])
		})
	})

	describe('the timer of the driver for a request that waits in the queue', () => {
		// driver text → closed reason. Own counter: full pool ≠ failing DB. No client is built for a request that timed out
		it('rejects pool.connect() with CHECKOUT_TIMEOUT, counts db_pool_checkout_timeouts_total once and logs once', async () => {
			const { pool, world, counts, log } = setup({ queue: 'timeout' })
			const caught = await settled(pool.connect())
			expect(caught).to.be.instanceOf(DbConnectError)
			expect((caught as DbConnectError).reason).to.equal('CHECKOUT_TIMEOUT')
			expect(counts).to.deep.equal(['db_pool_checkout_timeouts_total'])
			expect(log.calls).to.deep.equal([{ level: 'warn', message: 'database connection refused', fields: { reason: 'CHECKOUT_TIMEOUT' } }])
			expect(world.clients).to.have.lengthOf(0)
			expect(everythingAbout(caught, log.calls)).to.not.contain(DRIVER_QUEUE_TIMEOUT)
		})

		it('gives the callback of pool.connect(callback) the same error, counted and logged once', async () => {
			const { pool, counts, log } = setup({ queue: 'timeout' })
			const [error, client] = await viaCallback((callback) => pool.connect(callback))
			expect(error).to.be.instanceOf(DbConnectError)
			expect((error as DbConnectError).reason).to.equal('CHECKOUT_TIMEOUT')
			expect(client).to.equal(undefined)
			expect(counts).to.deep.equal(['db_pool_checkout_timeouts_total'])
			expect(log.calls).to.have.lengthOf(1)
		})

		it('counts the checkout under its own counter and a refused connect under the connect-failure counter, never both', async () => {
			const refused = setup({ connect: { error: new Error('refused') } })
			expect(((await settled(refused.pool.connect())) as DbConnectError).reason).to.equal('CONNECT_FAILED')
			expect(refused.counts).to.deep.equal(['db_pool_connect_failures_total'])
			const waited = setup({ queue: 'timeout' })
			await settled(waited.pool.connect())
			expect(waited.counts).to.deep.equal(['db_pool_checkout_timeouts_total'])
		})

		it('keeps the password out of the error and the log', async () => {
			const { pool, log } = setup({ queue: 'timeout' })
			const caught = await settled(pool.connect())
			const text = everythingAbout(caught, log.calls)
			expect(text).to.not.contain(PASSWORD)
			expect(text).to.not.contain(URL_WITH_PASSWORD)
		})
	})

	describe('a client that the driver cannot build', () => {
		// real pg: new Client() read the sslrootcert file → ENOENT with the path, thrown out of pool.connect() sync (pg-pool newClient)
		const PATH = '/run/secrets/db-ca.crt'
		const unreadable = (): Error => Object.assign(new Error(`ENOENT: no such file or directory, open '${PATH}'`), { code: 'ENOENT' })

		it('rejects pool.connect() with CONNECT_FAILED and the code, counted and logged, with no path anywhere', async () => {
			const { pool, world, counts, log } = setup({ construct: { error: unreadable() } })
			const result = pool.connect()
			expect(result).to.be.instanceOf(Promise)
			const caught = await settled(result)
			expect(caught).to.be.instanceOf(DbConnectError)
			expect((caught as DbConnectError).reason).to.equal('CONNECT_FAILED')
			expect((caught as DbConnectError).code).to.equal('ENOENT')
			expect((caught as DbConnectError).cause).to.equal(undefined)
			expect(counts).to.deep.equal(['db_pool_connect_failures_total'])
			expect(log.calls).to.deep.equal([
				{ level: 'warn', message: 'database connection refused', fields: { reason: 'CONNECT_FAILED', errorCode: 'ENOENT' } }
			])
			expect(world.clients).to.have.lengthOf(0)
			const text = everythingAbout(caught, log.calls)
			for (const piece of [PATH, 'db-ca', 'no such file', PASSWORD]) expect(text).to.not.contain(piece)
		})

		it('gives the callback the same error, once, and does not throw out of pool.connect(callback)', async () => {
			const { pool, counts, log } = setup({ construct: { error: unreadable() } })
			const calls: unknown[][] = []
			let outcome: unknown
			expect(() => {
				outcome = pool.connect((...args) => void calls.push(args))
			}).to.not.throw()
			expect(outcome).to.equal(undefined)
			expect(calls).to.have.lengthOf(1)
			expect(calls[0]?.[0]).to.be.instanceOf(DbConnectError)
			expect((calls[0]?.[0] as DbConnectError).code).to.equal('ENOENT')
			expect(counts).to.deep.equal(['db_pool_connect_failures_total'])
			expect(log.calls).to.have.lengthOf(1)
		})

		it('keeps no errorCode for a throw that has no short code: an Error without code, and a value that is no Error', async () => {
			for (const error of [new Error('no code here'), 'a string', undefined, { code: 42 }]) {
				const { pool, counts, log } = setup({ construct: { error } })
				const caught = await settled(pool.connect())
				expect((caught as DbConnectError).reason).to.equal('CONNECT_FAILED')
				expect((caught as DbConnectError).code).to.equal(undefined)
				expect(counts).to.deep.equal(['db_pool_connect_failures_total'])
				expect(log.calls[0]?.fields).to.deep.equal({ reason: 'CONNECT_FAILED' })
			}
		})

		it('does not let a code with free text through: the code is the short safe word or nothing', async () => {
			const { pool, log } = setup({ construct: { error: Object.assign(new Error('x'), { code: `open '${PATH}'` }) } })
			const caught = await settled(pool.connect())
			expect((caught as DbConnectError).code).to.equal(undefined)
			expect(everythingAbout(caught, log.calls)).to.not.contain(PATH)
		})

		it('is the same error for every checkout: each new client counts and logs once', async () => {
			const { pool, counts } = setup({ construct: { error: unreadable() } })
			await settled(pool.connect())
			await settled(pool.connect())
			expect(counts).to.deep.equal(['db_pool_connect_failures_total', 'db_pool_connect_failures_total'])
		})
	})
})
