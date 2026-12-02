import { format, inspect } from 'node:util'

import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'
import { createPool } from '@lib/PostgreSQL/pool/createPool.mjs'
import { expect } from 'chai'
import pg from 'pg'

import { captureUncaught } from '../../../helpers/captureUncaught.mjs'
import { type IFakePgServer, startFakePgServer, type TFakePgBehaviour } from '../../../helpers/fakePgServer.mjs'
import { everythingAbout } from '../../../helpers/poolHarness.mjs'
import { recordingLogger } from '../../../helpers/recordingLogger.mjs'

// real pg Pool + Client. fake driver can't: no 'error' emit, no socket, no inspect output

const SECRET = 'S3cret-Pw'
const settled = (promise: Promise<unknown>): Promise<unknown> => promise.catch((error: unknown) => error)
const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => {
		setTimeout(resolve, ms)
	})
const until = async (done: () => boolean, limitMs: number): Promise<void> => {
	for (let waited = 0; !done() && waited < limitMs; waited += 10) await sleep(10)
}

describe('createPool on the real node-postgres driver', () => {
	describe('what the returned pool shows when it is logged', () => {
		const made = () =>
			createPool({
				driver: pg,
				url: `postgres://app_role:${SECRET}@db.example:5432/appdb?sslmode=verify-full`,
				max: 2,
				applicationName: 'app-test',
				logger: recordingLogger().logger
			})

		it('SECURITY: prints no URL and no password through inspect, JSON.stringify or a logger payload', async () => {
			const pool = made()
			try {
				const options = pool.options
				expect(Object.keys(options)).to.not.include('connectionString')
				for (const text of [
					inspect(pool, { depth: 8 }),
					inspect(options, { depth: 8 }),
					format('%O', pool),
					JSON.stringify(options),
					JSON.stringify({ pool: { options } })
				]) {
					expect(text).to.not.contain(SECRET)
					expect(text).to.not.contain('postgres://')
				}
			} finally {
				await pool.end()
			}
		})

		it('documented limit: the hiding is from default enumeration only, so showHidden, %o and own-property reads still reach the URL', async () => {
			const pool = made()
			try {
				const options = pool.options
				// pins docs claim: hiding ≠ erasing. Same reach as pg-pool hidden password
				for (const text of [
					inspect(pool, { depth: 8, showHidden: true }),
					inspect(options, { showHidden: true }),
					format('%o', pool),
					Object.getOwnPropertyNames(options)
						.map((key) => `${key}=${String(Reflect.get(options, key))}`)
						.join(),
					Reflect.ownKeys(options)
						.map((key) => `${String(key)}=${String(Reflect.get(options, key))}`)
						.join(),
					inspect(Object.getOwnPropertyDescriptors(options), { depth: 3 })
				]) {
					expect(text).to.contain(SECRET)
				}
			} finally {
				await pool.end()
			}
		})

		it('a copy of the options has no connectionString, so a client built from it ignores the URL and uses the driver defaults', async () => {
			const pool = made()
			try {
				const options = pool.options
				expect(Object.keys({ ...options })).to.not.include('connectionString')
				expect(Object.keys(Object.assign({}, options))).to.not.include('connectionString')
				// cast: pg.Pool has Client member, @types/pg no declare → read it to build client from copied options
				const Client = (pool as unknown as { Client: new (config: unknown) => Record<string, unknown> }).Client
				const copied = new Client({ ...options })
				// host/user/database come from libpq defaults + PG* env → value host-dependent, so assert only "not the URL"
				expect(copied['host']).to.not.equal('db.example')
				expect(copied['user']).to.not.equal('app_role')
				expect(copied['database']).to.not.equal('appdb')
				expect(copied['password']).to.not.equal(SECRET)
				// documented fix: copy connectionString by name, still readable
				const explicit = new Client({ ...options, connectionString: options.connectionString })
				expect([explicit['host'], explicit['user'], explicit['database'], explicit['password']]).to.deep.equal([
					'db.example',
					'app_role',
					'appdb',
					SECRET
				])
			} finally {
				await pool.end()
			}
		})

		it('still gives every client the host, user, database and password of the URL', async () => {
			const pool = made()
			try {
				const options = pool.options
				expect(options.connectionString).to.equal(`postgres://app_role:${SECRET}@db.example:5432/appdb?sslmode=verify-full`)
				// cast: pg.Pool has Client member, @types/pg no declare → read it to build client from pool options
				const Client = (pool as unknown as { Client: new (config: unknown) => Record<string, unknown> }).Client
				const client = new Client(options)
				expect([client['host'], client['port'], client['user'], client['database'], client['password']]).to.deep.equal([
					'db.example',
					5432,
					'app_role',
					'appdb',
					SECRET
				])
			} finally {
				await pool.end()
			}
		})
	})

	describe('a Client that the driver cannot build', () => {
		// real pg read the sslrootcert file inside new Client() → unreadable file throws ENOENT with the path, out of pg-pool newClient, no socket needed
		const PATH = '/nonexistent-dir/db-ca.crt'
		const made = () => {
			const log = recordingLogger()
			const counts: string[] = []
			const pool = createPool({
				driver: pg,
				url: `postgres://app_role:${SECRET}@127.0.0.1:5432/appdb?sslmode=verify-full&sslrootcert=${PATH}`,
				max: 1,
				applicationName: 'app-test',
				logger: log.logger,
				counter: (name) => void counts.push(name)
			})
			return { pool, log, counts }
		}

		const expectTyped = (caught: unknown, text: string): void => {
			expect(caught).to.be.instanceOf(DbConnectError)
			expect((caught as DbConnectError).reason).to.equal('CONNECT_FAILED')
			expect((caught as DbConnectError).code).to.equal('ENOENT')
			for (const piece of [PATH, 'db-ca', 'no such file', SECRET]) expect(text).to.not.contain(piece)
		}

		it('is made without opening the file: createPool does not throw for a path that is not there yet', async () => {
			const { pool, counts, log } = made()
			expect(counts).to.deep.equal([])
			expect(log.calls).to.deep.equal([])
			await pool.end()
		})

		it('rejects pool.connect() with a typed CONNECT_FAILED, counted and logged, with no path in the error or the log', async () => {
			const { pool, counts, log } = made()
			const result = pool.connect()
			expect(result).to.be.instanceOf(Promise)
			const caught = await settled(result)
			expectTyped(caught, everythingAbout(caught, log.calls))
			expect(counts).to.deep.equal(['db_pool_connect_failures_total'])
			expect(log.calls.map((call) => call.fields)).to.deep.equal([{ reason: 'CONNECT_FAILED', errorCode: 'ENOENT' }])
			expect(pool.totalCount).to.equal(0)
			await pool.end()
		})

		it('rejects pool.query() the same way, and gives the callback form of pool.connect() the same error instead of throwing', async () => {
			const { pool, counts, log } = made()
			const queried = await settled(pool.query('SELECT 1'))
			expectTyped(queried, everythingAbout(queried, log.calls))
			let outcome: unknown = 'not called'
			const called = await new Promise<unknown>((resolve) => {
				outcome = pool.connect((error) => {
					resolve(error)
				})
			})
			expect(outcome).to.equal(undefined)
			expectTyped(called, everythingAbout(called, log.calls))
			expect(counts).to.deep.equal(['db_pool_connect_failures_total', 'db_pool_connect_failures_total'])
			await pool.end()
		})
	})

	describe('a Client that is no EventEmitter, under the real Pool', () => {
		// before: pg-pool called client.on in its connect callback → unhandled rejection, checkout never settle, slot leaked. Now the ctor refuses it
		const MESSAGE = 'the Client of the driver must be an EventEmitter: it needs on and removeListener'

		class NoEmitterClient {
			connect(): Promise<void> {
				return Promise.resolve()
			}

			query(): Promise<{ rows: Record<string, unknown>[] }> {
				return Promise.resolve({ rows: [{ TimeZone: 'UTC' }] })
			}

			end(): Promise<void> {
				return Promise.resolve()
			}
		}

		class OnlyOnClient extends NoEmitterClient {
			on(): this {
				return this
			}
		}

		for (const [name, Client] of [
			['no on and no removeListener', NoEmitterClient],
			['on but no removeListener', OnlyOnClient]
		] as const) {
			it(`rejects the checkout with the TypeError of the kit, and leaks no slot, for a Client with ${name}`, async () => {
				const log = recordingLogger()
				const counts: string[] = []
				const pool = createPool({
					driver: { Pool: pg.Pool, Client, types: pg.types },
					url: 'postgres://app_role@127.0.0.1:5432/appdb?sslmode=disable',
					max: 1,
					applicationName: 'app-test',
					logger: log.logger,
					counter: (counter) => void counts.push(counter)
				})
				const caught = await settled(pool.connect())
				expect(caught).to.be.instanceOf(TypeError)
				expect((caught as TypeError).message).to.equal(MESSAGE)
				expect(pool.totalCount).to.equal(0)
				// fault of a hand-written driver → no count, no log
				expect(counts).to.deep.equal([])
				expect(log.calls).to.deep.equal([])
				await pool.end()
			})
		}
	})

	describe('against a fake server', () => {
		let server: IFakePgServer | undefined

		afterEach(async () => {
			await server?.stop()
			server = undefined
		})

		const poolOn = async (behaviour: TFakePgBehaviour, extra: Record<string, unknown> = {}) => {
			server = await startFakePgServer(behaviour)
			const log = recordingLogger()
			const counts: string[] = []
			const clients: pg.Client[] = []
			class SpyClient extends pg.Client {
				constructor(config: pg.ClientConfig) {
					super(config)
					clients.push(this)
				}
			}
			const pool = createPool({
				driver: { Pool: pg.Pool, Client: SpyClient, types: pg.types },
				url: `postgres://app_role@127.0.0.1:${server.port}/app?sslmode=disable`,
				max: 1,
				applicationName: 'app-test',
				logger: log.logger,
				counter: (name) => void counts.push(name),
				...extra
			})
			return { pool, log, counts, clients, fake: server }
		}

		describe('a connection that drops in the window before the pool owns the client', () => {
			it('control: the fake server answers UTC and the checkout succeeds', async () => {
				const { pool, log } = await poolOn('utc')
				const client = await pool.connect()
				client.release()
				await pool.end()
				expect(log.calls).to.deep.equal([])
			})

			for (const behaviour of ['reset', 'fin'] as const) {
				it(`fails the checkout with CONNECT_FAILED and does not raise an unhandled error event: ${behaviour} on the session check`, async () => {
					const { pool, log, clients } = await poolOn(behaviour)
					const caught = await settled(pool.connect())
					expect(caught).to.be.instanceOf(DbConnectError)
					expect((caught as DbConnectError).reason).to.equal('CONNECT_FAILED')
					expect(log.calls).to.have.lengthOf(1)
					expect(log.calls[0]?.fields?.['reason']).to.equal('CONNECT_FAILED')
					// wait → late events of dead socket arrive. 'error' w/o listener → throw here
					await sleep(50)
					// pg-pool put own idle listener on client even after failed connect → late events go to pool, no throw
					expect(clients[0]?.listenerCount('error')).to.be.greaterThan(0)
					await pool.end()
				})
			}
		})

		describe('a peer that accepts the connection and never answers', () => {
			it('times out with CONNECT_TIMEOUT and destroys the socket, so no descriptor is held until the peer closes', async () => {
				const { pool, clients } = await poolOn('silent', { connectTimeoutMs: 150 })
				const caught = await settled(pool.connect())
				expect((caught as DbConnectError).reason).to.equal('CONNECT_TIMEOUT')
				expect(clients).to.have.lengthOf(1)
				// cast: connection.stream not in @types/pg → read stream.destroyed
				const stream = (clients[0] as unknown as { connection: { stream: { destroyed: boolean } } }).connection.stream
				expect(stream.destroyed).to.equal(true)
				await pool.end()
			})

			it('still times out with CONNECT_TIMEOUT, not the driver Error, when checkoutTimeoutMs is set and is the larger', async () => {
				const { pool } = await poolOn('silent', { connectTimeoutMs: 150, checkoutTimeoutMs: 5000 })
				const caught = await settled(pool.connect())
				expect(caught).to.be.instanceOf(DbConnectError)
				expect((caught as DbConnectError).reason).to.equal('CONNECT_TIMEOUT')
				await pool.end()
			})
		})

		describe('a checkout that waits behind a full pool', () => {
			it('without checkoutTimeoutMs waits with no limit, and is served when a client is released', async () => {
				const { pool } = await poolOn('utc')
				const held = await pool.connect()
				const waiter = pool.connect()
				const state = await Promise.race([
					waiter.then(
						() => 'settled',
						() => 'settled'
					),
					sleep(300).then(() => 'pending')
				])
				expect(state).to.equal('pending')
				held.release()
				const served = await waiter
				served.release()
				await pool.end()
			})

			it('with checkoutTimeoutMs rejects with a DbConnectError CHECKOUT_TIMEOUT, counted under its own counter and logged once', async () => {
				// held connect must succeed → connect deadline far above any loaded-machine delay. Only checkout timeout fire here
				const { pool, log, counts } = await poolOn('utc', { connectTimeoutMs: 1000, checkoutTimeoutMs: 1200 })
				const held = await pool.connect()
				const caught = await settled(pool.connect())
				expect(caught).to.be.instanceOf(DbConnectError)
				expect((caught as DbConnectError).reason).to.equal('CHECKOUT_TIMEOUT')
				expect((caught as DbConnectError).message).to.equal('database connection refused: CHECKOUT_TIMEOUT')
				expect(counts).to.deep.equal(['db_pool_checkout_timeouts_total'])
				expect(log.calls).to.have.lengthOf(1)
				expect(log.calls[0]?.fields).to.deep.equal({ reason: 'CHECKOUT_TIMEOUT' })
				held.release()
				await pool.end()
			})

			it('with checkoutTimeoutMs gives pool.query and the callback form of pool.connect the same DbConnectError', async () => {
				// pool.query call this.connect(cb) inside pg-pool → override must see it. One wait for both requests
				const { pool, counts } = await poolOn('utc', { connectTimeoutMs: 500, checkoutTimeoutMs: 600 })
				const held = await pool.connect()
				const queried = settled(pool.query('SELECT 1'))
				const called = new Promise<unknown>((resolve) => {
					pool.connect((error) => {
						resolve(error)
					})
				})
				for (const caught of [await queried, await called]) {
					expect(caught).to.be.instanceOf(DbConnectError)
					expect((caught as DbConnectError).reason).to.equal('CHECKOUT_TIMEOUT')
				}
				expect(counts).to.deep.equal(['db_pool_checkout_timeouts_total', 'db_pool_checkout_timeouts_total'])
				held.release()
				await pool.end()
			})

			it('with checkoutTimeoutMs gives CHECKOUT_TIMEOUT to a waiter whose connect is still running, and the connect fails on its own deadline', async () => {
				// timer of driver run from queueing, through connect. waiter wait 500 ms → connect begin at 500 → own deadline at 1500, driver timer at 1250
				// held connect must succeed → 1000 ms deadline, far above any loaded-machine delay
				const { pool, log, counts, fake } = await poolOn('utc', { connectTimeoutMs: 1000, checkoutTimeoutMs: 1250 })
				const held = await pool.connect()
				const waiter = settled(pool.connect())
				await sleep(500)
				fake.setBehaviour('silent')
				// release(true) → destroy client → slot free → pool open new client for waiter → silent peer
				held.release(true)
				const caught = await waiter
				expect(caught).to.be.instanceOf(DbConnectError)
				expect((caught as DbConnectError).reason).to.equal('CHECKOUT_TIMEOUT')
				// connect still running → own deadline fire later → count + log as usual, 2nd line
				await until(() => log.calls.length > 1, 5000)
				expect(log.calls.map((call) => call.fields)).to.deep.equal([{ reason: 'CHECKOUT_TIMEOUT' }, { reason: 'CONNECT_TIMEOUT' }])
				expect(counts).to.deep.equal(['db_pool_checkout_timeouts_total', 'db_pool_connect_failures_total'])
				await pool.end()
			})

			it('with checkoutTimeoutMs gives CHECKOUT_TIMEOUT to a waiter whose connect then finishes: the client goes idle and the connect counts nothing', async () => {
				// timer of driver at 1250 from queueing. connect begin at 500, session check answer at 500 + 1000 (fake SLOW_ANSWER_MS) → after driver timer, before own deadline at 1740
				// → pg-pool release client whose request timed out → idle, no connect failure → only the checkout line. 250 ms slack each side
				const { pool, log, counts, fake } = await poolOn('utc', { connectTimeoutMs: 1240, checkoutTimeoutMs: 1250 })
				const held = await pool.connect()
				const waiter = settled(pool.connect())
				await sleep(500)
				fake.setBehaviour('slow')
				// release(true) → destroy client → slot free → pool open new client for waiter → slow peer
				held.release(true)
				const caught = await waiter
				expect(caught).to.be.instanceOf(DbConnectError)
				expect((caught as DbConnectError).reason).to.equal('CHECKOUT_TIMEOUT')
				// connect still running at timeout → finish later → client idle, pool keep it
				await until(() => pool.idleCount === 1, 5000)
				expect([pool.idleCount, pool.totalCount, pool.waitingCount]).to.deep.equal([1, 1, 0])
				// own deadline long past → still no connect failure line, no connect count
				await sleep(600)
				expect(log.calls.map((call) => call.fields)).to.deep.equal([{ reason: 'CHECKOUT_TIMEOUT' }])
				expect(counts).to.deep.equal(['db_pool_checkout_timeouts_total'])
				await pool.end()
			})
		})

		describe('a client that the driver cannot build, where pg-pool builds it outside connect', () => {
			// pg-pool build a client in newClient: from connect, and from _pulseQueue for a request that waited (after a release,
			// a removal, an idle expiry or a failed connect of another client). CheckedPool.newClient answer the request with the
			// error → no uncaught exception, no lost waiter, checkoutTimeoutMs NOT set, pool counts right
			const flakyPool = async (okBuilds: number, behaviour: TFakePgBehaviour, max: number) => {
				server = await startFakePgServer(behaviour)
				const log = recordingLogger()
				const counts: string[] = []
				let built = 0
				class FlakyClient extends pg.Client {
					constructor(config: pg.ClientConfig) {
						built += 1
						// first okBuilds fine, then as an sslrootcert file that went away
						if (built > okBuilds) throw Object.assign(new Error(`ENOENT: no such file or directory, open '/gone/ca.crt'`), { code: 'ENOENT' })
						super(config)
					}
				}
				const pool = createPool({
					driver: { Pool: pg.Pool, Client: FlakyClient, types: pg.types },
					url: `postgres://app_role@127.0.0.1:${server.port}/app?sslmode=disable`,
					max,
					applicationName: 'app-test',
					logger: log.logger,
					counter: (name) => void counts.push(name)
				})
				return { pool, log, counts, built: () => built }
			}

			// callback form: every call of the callback is kept → an answer given twice shows
			const ask = (pool: pg.Pool) => {
				const calls: unknown[][] = []
				pool.connect((...args) => void calls.push(args))
				return calls
			}
			// a waiter that is never answered shows as 'unanswered' after 2 s, not as a 20 s mocha timeout
			const within = <T,>(promise: Promise<T>) => Promise.race([promise, sleep(2000).then(() => 'unanswered' as const)])

			it('answers the request that waited behind a removed connection with the DbConnectError, once, and leaves no slot taken', async () => {
				const { pool, counts, built } = await flakyPool(1, 'utc', 1)
				const held = await pool.connect()
				const waiter = settled(pool.connect())
				const probe = captureUncaught()
				let caught: unknown
				try {
					// release(true) → client destroyed → end callback → _pulseQueue → newClient → ctor throw
					held.release(true)
					caught = await within(waiter)
					await sleep(50)
				} finally {
					probe.restore()
				}
				expect(probe.errors).to.deep.equal([])
				expect(caught).to.be.instanceOf(DbConnectError)
				expect((caught as DbConnectError).reason).to.equal('CONNECT_FAILED')
				expect((caught as DbConnectError).code).to.equal('ENOENT')
				expect(counts).to.deep.equal(['db_pool_connect_failures_total'])
				expect(built()).to.equal(2)
				expect([pool.totalCount, pool.idleCount, pool.waitingCount]).to.deep.equal([0, 0, 0])
				await pool.end()
			})

			it('answers every one of several waiters, each once, one after the other', async () => {
				const { pool, counts } = await flakyPool(1, 'utc', 1)
				const held = await pool.connect()
				const waiters = [ask(pool), ask(pool), ask(pool)]
				const probe = captureUncaught()
				try {
					held.release(true)
					await until(() => waiters.every((calls) => calls.length > 0), 2000)
					await sleep(50)
				} finally {
					probe.restore()
				}
				expect(probe.errors).to.deep.equal([])
				for (const calls of waiters) {
					expect(calls).to.have.lengthOf(1)
					expect(calls[0]?.[0]).to.be.instanceOf(DbConnectError)
					expect((calls[0]?.[0] as DbConnectError).code).to.equal('ENOENT')
					expect(calls[0]?.[1]).to.equal(undefined)
				}
				expect(counts).to.deep.equal(Array<string>(3).fill('db_pool_connect_failures_total'))
				expect([pool.totalCount, pool.waitingCount]).to.deep.equal([0, 0])
				await pool.end()
			})

			it('a callback of the first request that throws does not keep the second request from being answered', async () => {
				const { pool } = await flakyPool(1, 'utc', 1)
				const held = await pool.connect()
				const refused = new Error('callback of the first request threw')
				let first = 0
				pool.connect(() => {
					first += 1
					throw refused
				})
				const second = ask(pool)
				const probe = captureUncaught()
				try {
					// 1st callback throw → leave end callback of removed client → uncaught, caller's own.
					// Pulse scheduled before it → 2nd request still answered
					held.release(true)
					await until(() => second.length > 0, 2000)
					await sleep(50)
				} finally {
					probe.restore()
				}
				expect(probe.errors).to.deep.equal([refused])
				expect(first).to.equal(1)
				expect(second).to.have.lengthOf(1)
				expect((second[0]?.[0] as DbConnectError).code).to.equal('ENOENT')
				expect([pool.totalCount, pool.waitingCount]).to.deep.equal([0, 0])
				await pool.end()
			})

			it('one idle client and two requests at once: one gets the idle client, the other the DbConnectError, each answered once', async () => {
				const { pool, counts } = await flakyPool(1, 'utc', 3)
				const first = await pool.connect()
				first.release()
				const probe = captureUncaught()
				let calls: unknown[][][] = []
				try {
					calls = [ask(pool), ask(pool)]
					await until(() => calls.every((made) => made.length > 0), 2000)
					await sleep(50)
				} finally {
					probe.restore()
				}
				expect(probe.errors).to.deep.equal([])
				expect(calls.map((made) => made.length)).to.deep.equal([1, 1])
				const [served, refused] = calls.map((made) => made[0] ?? [])
				expect(served?.[0]).to.equal(undefined)
				expect(typeof (served?.[1] as pg.PoolClient).release).to.equal('function')
				expect(refused?.[0]).to.be.instanceOf(DbConnectError)
				expect((refused?.[0] as DbConnectError).code).to.equal('ENOENT')
				expect(counts).to.deep.equal(['db_pool_connect_failures_total'])
				;(served?.[1] as pg.PoolClient).release()
				expect([pool.totalCount, pool.idleCount, pool.waitingCount]).to.deep.equal([1, 1, 0])
				await pool.end()
			})

			it('a connect that fails while another request waits: both are answered once, the waiter with the DbConnectError of its own client', async () => {
				// 1st client connect, then the server reset on the session check → CONNECT_FAILED. pg-pool pulse the queue → 2nd client → ctor throw
				const { pool, counts } = await flakyPool(1, 'reset', 1)
				const probe = captureUncaught()
				let first: unknown[][] = []
				let second: unknown[][] = []
				try {
					first = ask(pool)
					second = ask(pool)
					await until(() => first.length > 0 && second.length > 0, 3000)
					await sleep(50)
				} finally {
					probe.restore()
				}
				expect(probe.errors).to.deep.equal([])
				expect([first.length, second.length]).to.deep.equal([1, 1])
				expect((first[0]?.[0] as DbConnectError).reason).to.equal('CONNECT_FAILED')
				expect((first[0]?.[0] as DbConnectError).code).to.not.equal('ENOENT')
				expect((second[0]?.[0] as DbConnectError).reason).to.equal('CONNECT_FAILED')
				expect((second[0]?.[0] as DbConnectError).code).to.equal('ENOENT')
				expect(counts).to.deep.equal(['db_pool_connect_failures_total', 'db_pool_connect_failures_total'])
				expect([pool.totalCount, pool.waitingCount]).to.deep.equal([0, 0])
				await pool.end()
			})

			it('leaves a request that timed out alone: it got CHECKOUT_TIMEOUT, and the failed build does not answer it again', async () => {
				const { pool, counts } = await flakyPool(1, 'utc', 1)
				const held = await pool.connect()
				const waiter = ask(pool)
				// no checkoutTimeoutMs on this pool → mark by hand as pg-pool does when its timer runs out
				const pending = (pool as unknown as { _pendingQueue: { callback: unknown; timedOut?: boolean }[] })._pendingQueue
				expect(pending).to.have.lengthOf(1)
				;(pending[0] as { timedOut?: boolean }).timedOut = true
				held.release(true)
				await sleep(150)
				expect(waiter).to.deep.equal([])
				// the failed build is counted by the client, once; the request is not answered
				expect(counts).to.deep.equal(['db_pool_connect_failures_total'])
				expect([pool.totalCount, pool.waitingCount]).to.deep.equal([0, 0])
				await pool.end()
			})
		})
	})
})
