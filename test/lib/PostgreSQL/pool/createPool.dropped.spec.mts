import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'
import { expect } from 'chai'

import { fakeDriver, HANG, newWorld } from '../../../helpers/fakePgDriver.mjs'
import { everythingAbout, PASSWORD, setup, URL_WITH_PASSWORD } from '../../../helpers/poolHarness.mjs'

const settled = (promise: Promise<unknown>): Promise<unknown> => promise.catch((error: unknown) => error)

// error pg emit on client after socket reset. Text may quote URL → must not reach error or log
const reset = (): Error => Object.assign(new Error(`read ECONNRESET at ${URL_WITH_PASSWORD}`), { code: 'ECONNRESET' })

describe('createPool: a client whose connection drops before the pool owns it', () => {
	// pg-pool put its own error listener on client only in connect callback. CheckedClient delay callback until SHOW timezone answer.
	// Window between = client live, no listener → 'error' event throw → uncaughtException → process exit

	it('fails the checkout with CONNECT_FAILED when the connection drops during the session check, and does not throw the event', async () => {
		const { pool, world, counts, log } = setup({ timeZone: HANG })
		const caught = settled(pool.checkout())
		const emitter = world.clients[0]?.emitter
		expect(() => emitter?.emit('error', reset())).to.not.throw()
		const error = await caught
		expect(error).to.be.instanceOf(DbConnectError)
		expect((error as DbConnectError).reason).to.equal('CONNECT_FAILED')
		expect((error as DbConnectError).code).to.equal('ECONNRESET')
		expect(counts).to.deep.equal(['db_pool_connect_failures_total'])
		expect(log.calls).to.deep.equal([{ level: 'warn', message: 'database connection refused', fields: { reason: 'CONNECT_FAILED', errorCode: 'ECONNRESET' } }])
		expect(world.clients[0]?.ended).to.equal(1)
		const text = everythingAbout(error, log.calls)
		expect(text).to.not.contain(PASSWORD)
		expect(text).to.not.contain(URL_WITH_PASSWORD)
	})

	it('does the same in the callback form that pg-pool uses', async () => {
		const { pool, world } = setup({ timeZone: HANG })
		const result = new Promise<unknown>((resolve) => {
			pool.checkoutWithCallback((error) => {
				resolve(error)
			})
		})
		world.clients[0]?.emitter.emit('error', reset())
		const error = await result
		expect(error).to.be.instanceOf(DbConnectError)
		expect((error as DbConnectError).reason).to.equal('CONNECT_FAILED')
	})

	it('counts and logs once when the connection drops twice', async () => {
		const { pool, world, counts, log } = setup({ timeZone: HANG })
		const caught = settled(pool.checkout())
		world.clients[0]?.emitter.emit('error', reset())
		expect(() => world.clients[0]?.emitter.emit('error', reset())).to.not.throw()
		await caught
		expect(counts).to.deep.equal(['db_pool_connect_failures_total'])
		expect(log.calls).to.have.lengthOf(1)
	})

	it('has no error listener of its own left once the session check passed, for the pool to own the client', async () => {
		const { pool, world } = setup()
		await pool.checkout()
		expect(world.clients[0]?.emitter.listenerCount('error')).to.equal(0)
	})

	it('has no error listener of its own left after a connect, a login or a check that fails', async () => {
		for (const script of [{ connect: { error: new Error('refused') } }, { timeZone: 'Asia/Tokyo' }, { timeZone: { error: new Error('x') } }]) {
			const { pool, world } = setup(script)
			await settled(pool.checkout())
			expect(world.clients[0]?.emitter.listenerCount('error')).to.equal(0)
		}
	})

	it('has no error listener of its own left after the connection dropped', async () => {
		const { pool, world } = setup({ timeZone: HANG })
		const caught = settled(pool.checkout())
		world.clients[0]?.emitter.emit('error', reset())
		await caught
		expect(world.clients[0]?.emitter.listenerCount('error')).to.equal(0)
	})

	it('ends the client once and destroys its socket once when the connection dropped', async () => {
		const { pool, world } = setup({ timeZone: HANG })
		const caught = settled(pool.checkout())
		world.clients[0]?.emitter.emit('error', reset())
		await caught
		expect(world.clients[0]?.ended).to.equal(1)
		expect(world.clients[0]?.destroyed).to.equal(1)
	})
})

describe('createPool: a driver Client that is no EventEmitter', () => {
	const MESSAGE = 'the Client of the driver must be an EventEmitter: it needs on and removeListener'

	interface ICalls {
		connect: number
		end: number
		on: number
	}

	// hand-written Client: connect, query, end + members chosen by spec. Count what factory did to it
	const handWritten = (membersOf: (calls: ICalls) => Record<string, unknown> = () => ({})) => {
		const calls: ICalls = { connect: 0, end: 0, on: 0 }
		class HandWrittenClient {
			constructor() {
				Object.assign(this, membersOf(calls))
			}

			connect(): Promise<unknown> {
				calls.connect += 1
				return Promise.resolve(this)
			}

			query(): Promise<{ rows: Record<string, unknown>[] }> {
				return Promise.resolve({ rows: [{ TimeZone: 'UTC' }] })
			}

			end(): Promise<void> {
				calls.end += 1
				return Promise.resolve()
			}
		}
		return { calls, driver: { ...fakeDriver(newWorld()), Client: HandWrittenClient } }
	}

	const partials: [string, (calls: ICalls) => Record<string, unknown>][] = [
		['neither on nor removeListener', () => ({})],
		['on but no removeListener', (calls) => ({ on: () => void (calls.on += 1) })],
		['removeListener but no on', () => ({ removeListener: () => undefined })]
	]
	for (const [name, membersOf] of partials) {
		it(`fails the checkout with a TypeError, and starts no connect, for a Client with ${name}`, async () => {
			const { calls, driver } = handWritten(membersOf)
			const { pool, counts, log } = setup({}, { driver })
			const caught = await settled(pool.checkout())
			expect(caught).to.be.instanceOf(TypeError)
			expect((caught as TypeError).message).to.equal(MESSAGE)
			// connect never made → nothing live to leak, nothing to end, on never called. Plain TypeError → no count, no log
			expect(calls).to.deep.equal({ connect: 0, end: 0, on: 0 })
			expect(counts).to.deep.equal([])
			expect(log.calls).to.deep.equal([])
		})
	}

	it('throws the TypeError out of the construction of the client in the callback form, as pg-pool newClient does, before any connect', () => {
		// ctor guard → Client never exists → pg-pool never register it, never call on on it. Throw leave connect sync; checked pool turn it to rejection
		const { calls, driver } = handWritten()
		const { pool } = setup({}, { driver })
		expect(() => {
			pool.checkoutWithCallback(() => undefined)
		}).to.throw(TypeError, MESSAGE)
		expect(calls).to.deep.equal({ connect: 0, end: 0, on: 0 })
	})

	for (const [name, membersOf] of partials) {
		it(`rejects pool.connect() with the TypeError, and with it in the callback form, for a Client with ${name}`, async () => {
			const { calls, driver } = handWritten(membersOf)
			const { pool, counts, log } = setup({}, { driver })
			const caught = await settled(pool.connect())
			expect(caught).to.be.instanceOf(TypeError)
			expect((caught as TypeError).message).to.equal(MESSAGE)
			const viaCallback = await new Promise<unknown>((resolve) => {
				pool.connect((error) => {
					resolve(error)
				})
			})
			expect(viaCallback).to.be.instanceOf(TypeError)
			expect((viaCallback as TypeError).message).to.equal(MESSAGE)
			// fault of a hand-written driver, not of the DB → no count, no log, no connect
			expect(calls).to.deep.equal({ connect: 0, end: 0, on: 0 })
			expect(counts).to.deep.equal([])
			expect(log.calls).to.deep.equal([])
		})
	}

	it('control: a Client with on and removeListener connects, and its listener is taken off afterwards', async () => {
		const added: unknown[] = []
		const removed: unknown[] = []
		const { calls, driver } = handWritten(() => ({
			on: (_event: string, listener: unknown) => void added.push(listener),
			removeListener: (_event: string, listener: unknown) => void removed.push(listener)
		}))
		const { pool } = setup({}, { driver })
		await pool.checkout()
		expect(calls).to.deep.equal({ connect: 1, end: 0, on: 0 })
		expect(added).to.have.lengthOf(1)
		expect(removed).to.deep.equal(added)
	})
})
