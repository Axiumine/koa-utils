import { format, inspect } from 'node:util'

import { DbConnectError } from '@lib/PostgreSQL/error/DbConnectError.mjs'
import { createPool } from '@lib/PostgreSQL/pool/createPool.mjs'
import { expect } from 'chai'
import pg from 'pg'

import { type IFakePgServer, startFakePgServer, type TFakePgBehaviour } from '../../../helpers/fakePgServer.mjs'
import { recordingLogger } from '../../../helpers/recordingLogger.mjs'

// real pg Pool + Client. fake driver can't: no 'error' emit, no socket, no inspect output

const SECRET = 'S3cret-Pw'
const DRIVER_TIMEOUT = 'timeout exceeded when trying to connect'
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

	describe('against a fake server', () => {
		let server: IFakePgServer | undefined

		afterEach(async () => {
			await server?.stop()
			server = undefined
		})

		const poolOn = async (behaviour: TFakePgBehaviour, extra: Record<string, unknown> = {}) => {
			server = await startFakePgServer(behaviour)
			const log = recordingLogger()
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
				...extra
			})
			return { pool, log, clients, fake: server }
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

			it('with checkoutTimeoutMs rejects with the plain driver Error, which is no DbConnectError and holds no reason', async () => {
				// held connect must succeed → connect deadline far above any loaded-machine delay. Only checkout timeout fire here
				const { pool } = await poolOn('utc', { connectTimeoutMs: 1000, checkoutTimeoutMs: 1200 })
				const held = await pool.connect()
				const caught = await settled(pool.connect())
				expect(caught).to.be.instanceOf(Error)
				expect(caught).to.not.be.instanceOf(DbConnectError)
				expect((caught as Error).message).to.equal(DRIVER_TIMEOUT)
				held.release()
				await pool.end()
			})

			it('with checkoutTimeoutMs gives the plain driver Error to a waiter whose connect is still running, and the connect fails on its own deadline', async () => {
				// timer of driver run from queueing, through connect. waiter wait 500 ms → connect begin at 500 → own deadline at 1500, driver timer at 1250
				// held connect must succeed → 1000 ms deadline, far above any loaded-machine delay
				const { pool, log, fake } = await poolOn('utc', { connectTimeoutMs: 1000, checkoutTimeoutMs: 1250 })
				const held = await pool.connect()
				const waiter = settled(pool.connect())
				await sleep(500)
				fake.setBehaviour('silent')
				// release(true) → destroy client → slot free → pool open new client for waiter → silent peer
				held.release(true)
				const caught = await waiter
				expect(caught).to.not.be.instanceOf(DbConnectError)
				expect((caught as Error).message).to.equal(DRIVER_TIMEOUT)
				// connect still running → own deadline fire later → count + log as usual
				await until(() => log.calls.length > 0, 5000)
				expect(log.calls).to.have.lengthOf(1)
				expect(log.calls[0]?.fields).to.deep.equal({ reason: 'CONNECT_TIMEOUT' })
				await pool.end()
			})

			it('with checkoutTimeoutMs gives the plain driver Error to a waiter whose connect then finishes: the client goes idle and nothing is counted or logged', async () => {
				// timer of driver at 1250 from queueing. connect begin at 500, session check answer at 500 + 1000 (fake SLOW_ANSWER_MS) → after driver timer, before own deadline at 1740
				// → pg-pool release client whose request timed out → idle, no failure → log.calls empty. 250 ms slack each side
				const { pool, log, fake } = await poolOn('utc', { connectTimeoutMs: 1240, checkoutTimeoutMs: 1250 })
				const held = await pool.connect()
				const waiter = settled(pool.connect())
				await sleep(500)
				fake.setBehaviour('slow')
				// release(true) → destroy client → slot free → pool open new client for waiter → slow peer
				held.release(true)
				const caught = await waiter
				expect(caught).to.not.be.instanceOf(DbConnectError)
				expect((caught as Error).message).to.equal(DRIVER_TIMEOUT)
				// connect still running at timeout → finish later → client idle, pool keep it
				await until(() => pool.idleCount === 1, 5000)
				expect([pool.idleCount, pool.totalCount, pool.waitingCount]).to.deep.equal([1, 1, 0])
				// own deadline long past → still no failure line, no count
				await sleep(600)
				expect(log.calls).to.deep.equal([])
				await pool.end()
			})
		})
	})
})
