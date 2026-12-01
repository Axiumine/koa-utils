import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'
import type { IPendingItem } from '@private/lib/PostgreSQL/IPendingItem.mjs'
import type { IPoolConnectCallback } from '@private/lib/PostgreSQL/IPoolConnectCallback.mjs'
import type { IPoolConstructor } from '@private/lib/PostgreSQL/IPoolConstructor.mjs'
import { checkedPool } from '@private/lib/PostgreSQL/checkedPool.mjs'
import { expect } from 'chai'

import { recordingLogger } from '../../../helpers/recordingLogger.mjs'

// text pg-pool 3 give a request whose queue timer ran out. Mapping depend on exact text
const TIMEOUT = 'timeout exceeded when trying to connect'

interface IBehaviour {
	// promise form: what super.connect() do
	promise: () => Promise<unknown>
	// callback form: what super.connect(cb) do
	callback: (callback: IPoolConnectCallback) => void
	// what super.newClient(item) do
	newClient: (item: IPendingItem) => void
}

const unused = (): never => {
	throw new Error('behaviour not used by this spec')
}

// base pool class. cast: one impl signature stand for the two overloads of the driver pool. Default has newClient + _pulseQueue
// like pg-pool 3. 'pulses' count the calls of _pulseQueue
const baseOf = (behaviour: Partial<IBehaviour>, shape: { newClient?: boolean; pulse?: boolean } = {}): IPoolConstructor => {
	class Base {
		pulses = 0
		connect(callback?: IPoolConnectCallback): Promise<unknown> | void {
			return callback === undefined ? (behaviour.promise ?? unused)() : (behaviour.callback ?? unused)(callback)
		}
		newClient(item: IPendingItem): void {
			;(behaviour.newClient ?? unused)(item)
		}
		_pulseQueue(): void {
			this.pulses += 1
		}
	}
	if (shape.newClient === false) delete (Base.prototype as Partial<Base>).newClient
	if (shape.pulse === false) delete (Base.prototype as Partial<Base>)._pulseQueue
	return Base as unknown as IPoolConstructor
}

function made(behaviour: Partial<IBehaviour>, shape: { newClient?: boolean; pulse?: boolean } = {}) {
	const log = recordingLogger()
	const counts: string[] = []
	const Pool = checkedPool(baseOf(behaviour, shape), { logger: log.logger, count: (name) => void counts.push(name) })
	return { pool: new Pool({}), log, counts, Pool }
}

const settled = (promise: Promise<unknown>): Promise<unknown> => promise.catch((error: unknown) => error)
const nextTick = (): Promise<void> => new Promise((resolve) => process.nextTick(resolve))

describe('checkedPool: the promise form of connect', () => {
	it('answers what the driver answers, and counts and logs nothing', async () => {
		const client = { id: 1 }
		const { pool, log, counts } = made({ promise: () => Promise.resolve(client) })
		expect(await pool.connect()).to.equal(client)
		expect(counts).to.deep.equal([])
		expect(log.calls).to.deep.equal([])
	})

	it('turns the plain Error of the driver queue timer into a DbConnectError CHECKOUT_TIMEOUT, counted and logged once', async () => {
		const { pool, log, counts } = made({ promise: () => Promise.reject(new Error(TIMEOUT)) })
		const caught = await settled(pool.connect())
		expect(caught).to.be.instanceOf(DbConnectError)
		expect((caught as DbConnectError).reason).to.equal('CHECKOUT_TIMEOUT')
		expect((caught as DbConnectError).code).to.equal(undefined)
		expect((caught as DbConnectError).message).to.equal('database connection refused: CHECKOUT_TIMEOUT')
		// own counter, not connect-failure one: full pool is not failing DB
		expect(counts).to.deep.equal(['db_pool_checkout_timeouts_total'])
		expect(log.calls).to.deep.equal([{ level: 'warn', message: 'database connection refused', fields: { reason: 'CHECKOUT_TIMEOUT' } }])
	})

	it('hands on a DbConnectError of the driver side as it is, without a second count or log', async () => {
		const failure = new DbConnectError('CONNECT_TIMEOUT')
		const { pool, log, counts } = made({ promise: () => Promise.reject(failure) })
		expect(await settled(pool.connect())).to.equal(failure)
		expect(counts).to.deep.equal([])
		expect(log.calls).to.deep.equal([])
	})

	it('hands on every other rejection as it is: other text, other class with the same text, no Error at all', async () => {
		const subclass = new TypeError(TIMEOUT)
		const lookalike = { message: TIMEOUT }
		const others: unknown[] = [new Error('Cannot use a pool after calling end on the pool'), subclass, lookalike, TIMEOUT, null, undefined]
		for (const other of others) {
			// cast: rejection of non-Error value on purpose
			// eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
			const { pool, log, counts } = made({ promise: () => Promise.reject(other) })
			expect(await settled(pool.connect()), String(other)).to.equal(other)
			expect(counts).to.deep.equal([])
			expect(log.calls).to.deep.equal([])
		}
	})

	it('turns a throw out of the driver connect into a rejection, with the same error', async () => {
		// pg-pool build Client inside connect → ctor throw leave connect sync
		const boom = new DbConnectError('CONNECT_FAILED', 'ENOENT')
		const { pool, counts } = made({
			promise: () => {
				throw boom
			}
		})
		const result = pool.connect()
		expect(result).to.be.instanceOf(Promise)
		expect(await settled(result)).to.equal(boom)
		expect(counts).to.deep.equal([])
	})

	it('also maps the timeout text when the driver throws it, and still counts once', async () => {
		const { pool, counts } = made({
			promise: () => {
				throw new Error(TIMEOUT)
			}
		})
		expect(((await settled(pool.connect())) as DbConnectError).reason).to.equal('CHECKOUT_TIMEOUT')
		expect(counts).to.deep.equal(['db_pool_checkout_timeouts_total'])
	})
})

describe('checkedPool: the callback form of connect', () => {
	it('is a subclass of the driver pool', () => {
		const Base = baseOf({})
		const Pool = checkedPool(Base, { logger: recordingLogger().logger, count: () => undefined })
		expect(new Pool({})).to.be.instanceOf(Base)
	})

	it('gives the callback the error, the client and the release function of the driver, and returns nothing', () => {
		const client = { id: 1 }
		const done = (): void => undefined
		const got: unknown[][] = []
		const { pool, log, counts } = made({ callback: (callback) => void callback(undefined, client, done) })
		const returned = pool.connect((...args) => void got.push(args))
		expect(returned).to.equal(undefined)
		expect(got).to.have.lengthOf(1)
		expect(got[0]?.[0]).to.equal(undefined)
		expect(got[0]?.[1]).to.equal(client)
		expect(got[0]?.[2]).to.equal(done)
		expect(counts).to.deep.equal([])
		expect(log.calls).to.deep.equal([])
	})

	it('turns the plain Error of the driver queue timer into a DbConnectError CHECKOUT_TIMEOUT, counted and logged once', () => {
		const { pool, log, counts } = made({ callback: (callback) => void callback(new Error(TIMEOUT)) })
		const got: unknown[][] = []
		pool.connect((...args) => void got.push(args))
		expect(got).to.have.lengthOf(1)
		expect(got[0]?.[0]).to.be.instanceOf(DbConnectError)
		expect((got[0]?.[0] as DbConnectError).reason).to.equal('CHECKOUT_TIMEOUT')
		expect(got[0]?.[1]).to.equal(undefined)
		expect(counts).to.deep.equal(['db_pool_checkout_timeouts_total'])
		expect(log.calls).to.deep.equal([{ level: 'warn', message: 'database connection refused', fields: { reason: 'CHECKOUT_TIMEOUT' } }])
	})

	it('hands on every other error as it is, and a null error too', () => {
		const failure = new DbConnectError('CONNECT_FAILED', 'ECONNREFUSED')
		const others: (Error | null | undefined)[] = [failure, new TypeError(TIMEOUT), new Error('other'), null, undefined]
		for (const other of others) {
			const { pool, counts } = made({ callback: (callback) => void callback(other) })
			const got: unknown[] = []
			pool.connect((error) => void got.push(error))
			expect(got, String(other)).to.deep.equal([other])
			expect(got[0]).to.equal(other)
			expect(counts).to.deep.equal([])
		}
	})

	it('gives a throw out of the driver connect to the callback, once, and does not throw', () => {
		const boom = new TypeError('the Client of the driver must be an EventEmitter: it needs on and removeListener')
		const { pool, counts } = made({
			callback: () => {
				throw boom
			}
		})
		const got: unknown[][] = []
		expect(() => pool.connect((...args) => void got.push(args))).to.not.throw()
		expect(got).to.have.lengthOf(1)
		expect(got[0]).to.deep.equal([boom])
		expect(counts).to.deep.equal([])
	})

	it('does not call the callback a second time when the callback itself throws, and lets that throw out', () => {
		// pg-pool call cb sync when pool ending. User cb throw → must not be taken for ctor throw, else cb run twice
		const oops = new Error('callback failed')
		const { pool } = made({ callback: (callback) => void callback(new Error('Cannot use a pool after calling end on the pool')) })
		let calls = 0
		expect(() =>
			pool.connect(() => {
				calls += 1
				throw oops
			})
		).to.throw(oops)
		expect(calls).to.equal(1)
	})
})

describe('checkedPool: connect with no callback', () => {
	it('is the promise form for null, 0 and the empty string too, as in pg-pool (`cb ? callback : promise`)', async () => {
		for (const nothing of [undefined, null, 0, '']) {
			const client = { id: 1 }
			const { pool } = made({ promise: () => Promise.resolve(client) })
			// cast: plain JavaScript caller passes a falsy non-function
			const result = (pool.connect as (callback?: unknown) => unknown).call(pool, nothing)
			expect(result, String(nothing)).to.be.instanceOf(Promise)
			expect(await (result as Promise<unknown>)).to.equal(client)
		}
	})
})

describe('checkedPool: newClient of the driver pool', () => {
	// pg-pool build the client first in newClient: ctor throw → nothing registered, nothing answered. Pool answer the item
	const item = () => {
		const answers: unknown[][] = []
		return { answers, item: { callback: (...args: unknown[]) => void answers.push(args) } as IPendingItem }
	}
	const boom = new DbConnectError('CONNECT_FAILED', 'ENOENT')
	const throwing = (): void => {
		throw boom
	}

	it('answers the request with the error that the driver throws, once, with no client and a release that does nothing', () => {
		const { pool } = made({ newClient: throwing })
		const { answers, item: pending } = item()
		expect(() => pool.newClient(pending)).to.not.throw()
		expect(answers).to.have.lengthOf(1)
		expect(answers[0]?.[0]).to.equal(boom)
		expect(answers[0]?.[1]).to.equal(undefined)
		const release = answers[0]?.[2] as () => unknown
		expect(release()).to.equal(undefined)
	})

	it('counts and logs nothing for it: the error is the one the client already counted', () => {
		const { pool, counts, log } = made({ newClient: throwing })
		pool.newClient(item().item)
		expect(counts).to.deep.equal([])
		expect(log.calls).to.deep.equal([])
	})

	it('goes on with the next waiting request on the next tick, once, not at once', async () => {
		const { pool } = made({ newClient: throwing })
		pool.newClient(item().item)
		expect((pool as unknown as { pulses: number }).pulses).to.equal(0)
		await nextTick()
		expect((pool as unknown as { pulses: number }).pulses).to.equal(1)
	})

	it('does not answer a request whose timer ran out, and goes on with the next one', async () => {
		const { pool } = made({ newClient: throwing })
		const { answers, item: pending } = item()
		pool.newClient({ ...pending, timedOut: true })
		await nextTick()
		expect(answers).to.deep.equal([])
		expect((pool as unknown as { pulses: number }).pulses).to.equal(1)
	})

	it('schedules the pulse before it answers: a callback that throws cannot keep the next request from being served', async () => {
		const { pool } = made({ newClient: throwing })
		const refused = new Error('callback of the request threw')
		expect(() => pool.newClient({ callback: () => { throw refused } } as IPendingItem)).to.throw(refused)
		expect((pool as unknown as { pulses: number }).pulses).to.equal(0)
		await nextTick()
		expect((pool as unknown as { pulses: number }).pulses).to.equal(1)
	})

	it('answers a request whose timedOut flag is false', () => {
		const { pool } = made({ newClient: throwing })
		const { answers, item: pending } = item()
		pool.newClient({ ...pending, timedOut: false })
		expect(answers).to.have.lengthOf(1)
	})

	it('hands on any value that is thrown, an Error or not', () => {
		for (const thrown of [new TypeError('the Client of the driver must be an EventEmitter: it needs on and removeListener'), 'text', undefined]) {
			const { pool } = made({
				newClient: () => {
					throw thrown
				}
			})
			const { answers, item: pending } = item()
			pool.newClient(pending)
			expect(answers[0]?.[0]).to.equal(thrown)
		}
	})

	it('does nothing when the driver builds the client: no answer, no pulse', async () => {
		const seen: IPendingItem[] = []
		const { pool } = made({ newClient: (pending) => void seen.push(pending) })
		const { answers, item: pending } = item()
		pool.newClient(pending)
		await nextTick()
		expect(seen).to.deep.equal([pending])
		expect(answers).to.deep.equal([])
		expect((pool as unknown as { pulses: number }).pulses).to.equal(0)
	})

	it('does not fail on the next tick when the driver pool has no _pulseQueue', async () => {
		const { pool } = made({ newClient: throwing }, { pulse: false })
		const { answers, item: pending } = item()
		pool.newClient(pending)
		await nextTick()
		expect(answers).to.have.lengthOf(1)
	})
})

describe('checkedPool: a driver pool with no newClient', () => {
	it('warns once for the pool, with a closed reason and no text of the driver, and counts nothing', () => {
		const { log, counts } = made({}, { newClient: false })
		expect(log.calls).to.deep.equal([
			{ level: 'warn', message: 'database pool driver is not fully supported', fields: { reason: 'POOL_NEW_CLIENT_MISSING' } }
		])
		expect(counts).to.deep.equal([])
	})

	it('warns again for the next pool made from it, and not when the method is there', () => {
		const log = recordingLogger()
		const Base = baseOf({}, { newClient: false })
		checkedPool(Base, { logger: log.logger, count: () => undefined })
		checkedPool(Base, { logger: log.logger, count: () => undefined })
		expect(log.calls).to.have.lengthOf(2)
		expect(made({}).log.calls).to.deep.equal([])
	})

	it('still turns a throw out of connect into a rejection, and into the error of the callback', async () => {
		const boom = new DbConnectError('CONNECT_FAILED', 'ENOENT')
		const throwing = (): never => {
			throw boom
		}
		const { pool } = made({ promise: throwing, callback: throwing }, { newClient: false })
		expect(await settled(pool.connect())).to.equal(boom)
		const got: unknown[] = []
		pool.connect((error) => void got.push(error))
		expect(got).to.deep.equal([boom])
	})
})

describe('checkedPool: the newClient of the installed pg-pool', () => {
	// whole fix lean on 3 facts of pg-pool 3: newClient exist, it build the client BEFORE it register it or touch the item, and
	// pool pulse queue itself. Spec FAIL when an upgrade of pg-pool lose one → look at the override before bump
	const requireFromPg = createRequire(createRequire(import.meta.url).resolve('pg'))

	it('has a newClient method and a _pulseQueue method on the Pool class', () => {
		const Pool = requireFromPg('pg-pool') as { prototype: Record<string, unknown> }
		expect(typeof Pool.prototype['newClient']).to.equal('function')
		expect(typeof Pool.prototype['_pulseQueue']).to.equal('function')
	})

	it('builds the client first in newClient, before it registers it, and gives it the pending item as the only argument', () => {
		const source = readFileSync(requireFromPg.resolve('pg-pool'), 'utf8')
		expect(source).to.match(/\n {2}newClient\(pendingItem\) \{\n {4}const client = new this\.Client\(this\.options\)\n {4}this\._clients\.push\(client\)/)
	})

	it('answers a request with the callback of its PendingItem, with a NOOP release, when the client fails to connect', () => {
		const source = readFileSync(requireFromPg.resolve('pg-pool'), 'utf8')
		expect(source).to.contain('pendingItem.callback(err, undefined, NOOP)')
		expect(source).to.contain('pendingItem.timedOut = true')
		expect(source).to.match(/const NOOP = function \(\) \{\}/)
	})

	it('calls newClient from connect and from _pulseQueue, which is what the override has to cover', () => {
		const source = readFileSync(requireFromPg.resolve('pg-pool'), 'utf8')
		expect(source.match(/this\.newClient\(/g)).to.have.lengthOf(2)
	})
})

describe('checkedPool: the text of the driver it depends on', () => {
	it('is still the text of the installed pg-pool, and the mapping takes exactly that text', async () => {
		// pg-pool is a dependency of pg, not of this package → resolve it from pg
		const requireFromPg = createRequire(createRequire(import.meta.url).resolve('pg'))
		const source = readFileSync(requireFromPg.resolve('pg-pool'), 'utf8')
		const found = /new Error\('(timeout exceeded[^']*)'\)/.exec(source)
		expect(found?.[1]).to.equal(TIMEOUT)
		const { pool } = made({ promise: () => Promise.reject(new Error(found?.[1])) })
		expect(((await settled(pool.connect())) as DbConnectError).reason).to.equal('CHECKOUT_TIMEOUT')
	})
})
