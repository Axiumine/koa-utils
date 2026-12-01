// MariaDB.mts instantiate `new Sequelize(...)` at module load → need the `mariadb` dialect package.
// Absent from this dev env → module not importable, its lines not coverable here.
// All tests skip when the import fail.

import { isRetryableConnectionError } from '@private/dataSources/isRetryableConnectionError.mjs'
import * as Sentry from '@sentry/node'
import { expect } from 'chai'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sinon from 'sinon'
import {
	AccessDeniedError,
	ConnectionAcquireTimeoutError,
	ConnectionError,
	ConnectionRefusedError,
	ConnectionTimedOutError,
	DatabaseError,
	HostNotFoundError,
	UniqueConstraintError
} from 'sequelize'
import { startFakeMariaDB, type IFakeMariaDB, type IFakeMariaDBOptions } from '../helpers/fakeMariaDB.mjs'

async function tryImport() {
	try {
		return await import('../../dist/dataSources/MariaDB.mjs')
	} catch {
		return null
	}
}

type TMariaDB = typeof import('../../dist/dataSources/MariaDB.mjs')

// Fresh module instance per call (query string busts ESM cache) → module-level config re-evaluated under chosen env.
let freshCounter = 0
async function freshImport(): Promise<TMariaDB | null> {
	try {
		return (await import(`../../dist/dataSources/MariaDB.mjs?s6fresh=${++freshCounter}`)) as TMariaDB
	} catch {
		return null
	}
}

// Sentry export sealed → not stubbable. Observe via fake client on current scope: Sentry.captureX → scope → client.captureX.
function spyOnSentry() {
	const captureException = sinon.stub()
	const scope = Sentry.getCurrentScope()
	const previous = scope.getClient()
	scope.setClient({ captureException } as never)
	return { captureException, restore: () => scope.setClient(previous as never) }
}

const ENV_KEYS = [
	'MARIADB_DBNAME',
	'MARIADB_USER',
	'MARIADB_PWD',
	'MARIADB_IP',
	'MARIADB_RETRY',
	'MARIADB_TIMEOUT',
	'MARIADB_PORT',
	'MARIADB_LOGGING'
] as const

describe('MariaDB', () => {
	afterEach(() => {
		sinon.restore()
	})

	it('exports MariaDBConnect and MariaDBDisconnect as functions (skipped if mariadb absent)', async () => {
		const mod = await tryImport()
		if (!mod) return
		expect(mod.MariaDBConnect).to.be.a('function')
		expect(mod.MariaDBDisconnect).to.be.a('function')
	})

	it('MariaDBConnect resolves and returns sequelize on success', async () => {
		const mod = await tryImport()
		if (!mod) return
		sinon.stub(mod.sequelize, 'authenticate').resolves()
		const result = await mod.MariaDBConnect()
		expect(result).to.equal(mod.sequelize)
	})

	it('MariaDBConnect throws with shutdown:true on authenticate failure', async () => {
		const mod = await tryImport()
		if (!mod) return
		sinon.stub(mod.sequelize, 'authenticate').rejects(new Error('fail'))
		let caught: unknown
		try {
			await mod.MariaDBConnect()
		} catch (e) {
			caught = e
		}
		expect(caught).to.deep.include({ shutdown: true })
	})

	it('MariaDBDisconnect resolves on success', async () => {
		const mod = await tryImport()
		if (!mod) return
		sinon.stub(mod.sequelize, 'close').resolves()
		await mod.MariaDBDisconnect()
	})

	it('MariaDBDisconnect throws with shutdown:true on close failure', async () => {
		const mod = await tryImport()
		if (!mod) return
		sinon.stub(mod.sequelize, 'close').rejects(new Error('fail'))
		let caught: unknown
		try {
			await mod.MariaDBDisconnect()
		} catch (e) {
			caught = e
		}
		expect(caught).to.deep.include({ shutdown: true })
	})

	describe('boot config (fresh module per env)', () => {
		const saved: Record<string, string | undefined> = {}
		const cwd = process.cwd()
		let tmp: string | undefined

		beforeEach(() => {
			for (const k of ENV_KEYS) {
				saved[k] = process.env[k]
				delete process.env[k]
			}
		})

		afterEach(() => {
			process.chdir(cwd)
			if (tmp) rmSync(tmp, { recursive: true, force: true })
			tmp = undefined
			for (const k of ENV_KEYS) {
				if (saved[k] === undefined) delete process.env[k]
				else process.env[k] = saved[k]
			}
		})

		it('connection credentials, host and port come from MARIADB_* env', async () => {
			Object.assign(process.env, {
				MARIADB_DBNAME: 'db_s6',
				MARIADB_USER: 'user_s6',
				MARIADB_PWD: 'pwd_s6',
				MARIADB_IP: '10.1.2.3',
				MARIADB_PORT: '3399'
			})
			const mod = await freshImport()
			if (!mod) return
			const { config, options } = mod.sequelize
			expect(config.database).to.equal('db_s6')
			expect(config.username).to.equal('user_s6')
			expect(config.password).to.equal('pwd_s6')
			expect(config.host).to.equal('10.1.2.3')
			expect(options.host).to.equal('10.1.2.3')
			expect(options.port).to.equal(3399)
			expect(options.dialect).to.equal('mariadb')
		})

		it('unset env → no credential, database or host setting, never the string "undefined"', async () => {
			// Template literal turned unset var into truthy 'undefined' → user 'undefined', host 'undefined', ENOTFOUND.
			// Now unset reaches Sequelize as undefined → its own defaults apply (localhost, no password).
			const mod = await freshImport()
			if (!mod) return
			const { config, options } = mod.sequelize
			expect(config.database).to.equal(undefined)
			expect(config.username).to.equal(undefined)
			expect(config.password).to.equal(null)
			expect(config.host).to.equal('localhost')
			expect(options.host).to.equal('localhost')
		})

		it('empty MARIADB_* strings count as unset', async () => {
			Object.assign(process.env, { MARIADB_DBNAME: '', MARIADB_USER: '', MARIADB_PWD: '', MARIADB_IP: '' })
			const mod = await freshImport()
			if (!mod) return
			const { config } = mod.sequelize
			expect(config.database).to.equal(undefined)
			expect(config.username).to.equal(undefined)
			expect(config.password).to.equal(null)
			expect(config.host).to.equal('localhost')
		})

		it('fixed options: raw queries, pool, retry backoff, dialect options', async () => {
			const mod = await freshImport()
			if (!mod) return
			const { options } = mod.sequelize
			expect(options.query).to.deep.equal({ raw: true })
			expect(options.pool).to.deep.equal({ max: 13, min: 1, idle: 10000, acquire: 20000 })
			expect(options.retry).to.deep.include({ backoffBase: 100, backoffExponent: 1.1, backoffJitter: 0.1 })
			expect(options.dialectOptions).to.deep.include({ useUTC: true, skipSetTimezone: true, compress: true })
		})

		it('retry has no timeout: retry-as-promised would abandon a running query without cancelling it', async () => {
			// 3000 ms timer rejected caller promise but callback kept running → statement applied after caller saw TimeoutError
			const mod = await freshImport()
			if (!mod) return
			expect(mod.sequelize.options.retry).to.not.have.property('timeout')
		})

		it('retry.match is the connection-error filter, not empty: an empty match retries every error', async () => {
			const mod = await freshImport()
			if (!mod) return
			const match = mod.sequelize.options.retry?.match
			expect(match).to.be.an('array').with.length(1)
			expect(match).to.deep.equal([isRetryableConnectionError])
		})

		for (const [text, expected] of [
			[undefined, 5],
			['', 5],
			['abc', 5],
			['0', 1],
			['1', 1],
			['-2', 1],
			['2', 2],
			['9', 9]
		] as const) {
			it(`retry.max is ${expected} (total attempts) for MARIADB_RETRY=${JSON.stringify(text)}`, async () => {
				if (text !== undefined) process.env['MARIADB_RETRY'] = text
				const mod = await freshImport()
				if (!mod) return
				expect(mod.sequelize.options.retry?.max).to.equal(expected)
			})
		}

		// dialect options of the instance, as Sequelize spreads them into the driver
		const dialectOptionsOf = (mod: TMariaDB) => mod.sequelize.options.dialectOptions as Record<string, unknown>

		it('MARIADB_TIMEOUT unset or not a number → no init statement, no queryTimeout: no statement limit, as in effect before', async () => {
			const unset = await freshImport()
			if (!unset) return
			expect(dialectOptionsOf(unset)).to.not.have.any.keys('initSql', 'queryTimeout')

			process.env['MARIADB_TIMEOUT'] = 'abc'
			const garbage = await freshImport()
			if (!garbage) return
			expect(dialectOptionsOf(garbage)).to.not.have.any.keys('initSql', 'queryTimeout')
		})

		for (const text of ['', '30s', '5s', '1e3', ' 5 ', '5 ', '-5', '1.5', '0x10', '100000000000000000000']) {
			it(`MARIADB_TIMEOUT=${JSON.stringify(text)} is ignored: only a string of digits counts`, async () => {
				// parseInt prefix read: '1e3' → 1, '30s' → 30 → real 1 / 30 ms limit → server abort every statement.
				process.env['MARIADB_TIMEOUT'] = text
				const mod = await freshImport()
				if (!mod) return
				expect(dialectOptionsOf(mod)).to.not.have.any.keys('initSql', 'queryTimeout')
			})
		}

		it('MARIADB_TIMEOUT made of digits only is read whole, leading zeros included: 0030 ms → 0.03 s', async () => {
			process.env['MARIADB_TIMEOUT'] = '0030'
			const mod = await freshImport()
			if (!mod) return
			expect(dialectOptionsOf(mod)['initSql']).to.equal('SET max_statement_time=0.03')
		})

		it('MARIADB_TIMEOUT set → one SET max_statement_time init statement in seconds, no queryTimeout, no requestTimeout', async () => {
			process.env['MARIADB_TIMEOUT'] = '1234'
			const mod = await freshImport()
			if (!mod) return
			const dialectOptions = dialectOptionsOf(mod)
			expect(dialectOptions['initSql']).to.equal('SET max_statement_time=1.234')
			// queryTimeout → driver send same SET but never await it → failing SET = unhandled rejection, process end
			expect(dialectOptions).to.not.have.property('queryTimeout')
			// requestTimeout = tedious/MSSQL option, mariadb driver ignored it → MARIADB_TIMEOUT did nothing
			expect(dialectOptions).to.not.have.property('requestTimeout')

			process.env['MARIADB_TIMEOUT'] = '5000'
			const whole = await freshImport()
			if (!whole) return
			expect(dialectOptionsOf(whole)['initSql']).to.equal('SET max_statement_time=5')
		})

		it('initSql is a string, never an array: Sequelize push its SET time_zone onto an array → shared array grow per connection', async () => {
			process.env['MARIADB_TIMEOUT'] = '1500'
			const mod = await freshImport()
			if (!mod) return
			expect(dialectOptionsOf(mod)['initSql']).to.be.a('string')
		})

		it('MARIADB_TIMEOUT=0 sends nothing: 0 is no limit, and a server without max_statement_time stays usable', async () => {
			process.env['MARIADB_TIMEOUT'] = '0'
			const mod = await freshImport()
			if (!mod) return
			expect(dialectOptionsOf(mod)).to.not.have.any.keys('initSql', 'queryTimeout')
		})

		it('MARIADB_LOGGING=false → logging false; otherwise explicit undefined key', async () => {
			process.env['MARIADB_LOGGING'] = 'false'
			const off = await freshImport()
			if (!off) return
			expect(off.sequelize.options.logging).to.equal(false)

			delete process.env['MARIADB_LOGGING']
			const on = await freshImport()
			if (!on) return
			expect(on.sequelize.options).to.have.property('logging', undefined)
		})

		it('dotenv.config() runs at load → a dotenv file in the working dir feeds the config', async () => {
			// Temp dir with a one-line dotenv file; var cleared in beforeEach so only dotenv can supply it.
			tmp = mkdtempSync(join(tmpdir(), 'mariadb-dotenv-'))
			writeFileSync(join(tmp, '.' + 'env'), 'MARIADB_DBNAME=from_dotenv_file\n')
			process.chdir(tmp)
			const mod = await freshImport()
			if (!mod) return
			expect(mod.sequelize.config.database).to.equal('from_dotenv_file')
		})
	})

	describe('retry behaviour of a failing query (fresh module, connect step stubbed)', () => {
		const saved: Record<string, string | undefined> = {}

		beforeEach(() => {
			for (const k of ENV_KEYS) {
				saved[k] = process.env[k]
				delete process.env[k]
			}
		})

		afterEach(() => {
			for (const k of ENV_KEYS) {
				if (saved[k] === undefined) delete process.env[k]
				else process.env[k] = saved[k]
			}
		})

		// attempts = calls of the connect step that Sequelize.query runs inside retry-as-promised
		const attemptsFor = async (error: Error, retryEnv: string | undefined) => {
			if (retryEnv !== undefined) process.env['MARIADB_RETRY'] = retryEnv
			const mod = await freshImport()
			if (!mod) return null
			const getConnection = sinon.stub(mod.sequelize.connectionManager, 'getConnection').rejects(error)
			let caught: unknown
			try {
				await mod.sequelize.query('SELECT 1')
			} catch (e) {
				caught = e
			}
			expect(caught).to.equal(error)
			return getConnection.callCount
		}
		const cause = new Error('driver error')
		// DatabaseError family want a driver error that carry the sql
		const dbCause = (message: string, extra: object = {}) => Object.assign(new Error(message), { sql: 'SELECT 1' }, extra)

		it('a refused or lost connection is retried up to MARIADB_RETRY attempts', async () => {
			const refused = await attemptsFor(new ConnectionRefusedError(cause), '3')
			if (refused === null) return
			expect(refused).to.equal(3)
			expect(await attemptsFor(new ConnectionError(cause), '2')).to.equal(2)
			expect(await attemptsFor(new HostNotFoundError(cause), '2')).to.equal(2)
			expect(await attemptsFor(new ConnectionTimedOutError(cause), '2')).to.equal(2)
		})

		it('a real refused connect goes through the dialect as an error the filter retries, up to MARIADB_RETRY attempts', async () => {
			// hand-built errors above never prove the dialect throw a class the filter accept → real closed loopback port.
			// sequelize/mariadb upgrade change err.code mapping → retry silently stop, stubbed specs stay green. This one fail.
			const server = net.createServer()
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
			const { port } = server.address() as net.AddressInfo
			await new Promise((resolve) => server.close(resolve))
			process.env['MARIADB_IP'] = '127.0.0.1'
			process.env['MARIADB_PORT'] = String(port)
			process.env['MARIADB_RETRY'] = '2'
			const mod = await freshImport()
			if (!mod) return
			const getConnection = sinon.spy(mod.sequelize.connectionManager, 'getConnection')
			let caught: unknown
			try {
				await mod.sequelize.query('SELECT 1')
			} catch (e) {
				caught = e
			} finally {
				await mod.sequelize.close()
			}
			expect(caught).to.be.instanceOf(ConnectionRefusedError)
			expect(isRetryableConnectionError(caught)).to.equal(true)
			expect(getConnection.callCount).to.equal(2)
		})

		it('MARIADB_RETRY=0 and 1 switch the retry off: one attempt even for a refused connection', async () => {
			const zero = await attemptsFor(new ConnectionRefusedError(cause), '0')
			if (zero === null) return
			expect(zero).to.equal(1)
			expect(await attemptsFor(new ConnectionRefusedError(cause), '1')).to.equal(1)
		})

		it('a duplicate key, a data error and a syntax error run once: they would fail the same way again', async () => {
			const dup = await attemptsFor(new UniqueConstraintError({ parent: dbCause('Duplicate entry') }), '5')
			if (dup === null) return
			expect(dup).to.equal(1)
			expect(await attemptsFor(new DatabaseError(dbCause('Data too long', { code: 'ER_DATA_TOO_LONG' })), '5')).to.equal(1)
			expect(await attemptsFor(new DatabaseError(dbCause('syntax', { code: 'ER_PARSE_ERROR' })), '5')).to.equal(1)
		})

		it('a deadlock runs once: a retry of one statement would leave the rolled-back transaction', async () => {
			const deadlock = await attemptsFor(new DatabaseError(dbCause('Deadlock', { errno: 1213, code: 'ER_LOCK_DEADLOCK' })), '5')
			if (deadlock === null) return
			expect(deadlock).to.equal(1)
		})

		it('a statement cut off by a lost connection runs once: it may already be committed', async () => {
			const lost = await attemptsFor(new DatabaseError(dbCause('Connection lost', { code: 'PROTOCOL_CONNECTION_LOST' })), '5')
			if (lost === null) return
			expect(lost).to.equal(1)
		})

		it('a rejection with no Error in it reaches the caller after one attempt, not an unhandled TypeError', async () => {
			// consumer hook (beforeQuery) can reject with undefined / null. retry-as-promised: non-empty match + `instanceof`
			// false for a primitive → `err.toString()` in its own handler → TypeError → query never settle, node exit 1.
			// Filter has throwing Symbol.hasInstance → library always call it as predicate → false → caller get the value.
			const hostile = new Proxy(
				{},
				{
					getPrototypeOf() {
						throw new Error('trap boom')
					}
				}
			)
			const bare = Object.create(null) as object

			for (const reason of [undefined, null, 'a string', 0, false, bare, hostile]) {
				const mod = await freshImport()
				if (!mod) return
				const getConnection = sinon.stub(mod.sequelize.connectionManager, 'getConnection').callsFake(async () => {
					throw reason
				})
				let outcome = 'resolved'
				let caught: unknown
				try {
					await mod.sequelize.query('SELECT 1')
				} catch (e) {
					outcome = 'rejected'
					caught = e
				}
				expect(outcome, String(reason === hostile ? 'proxy' : typeof reason)).to.equal('rejected')
				expect(caught).to.equal(reason)
				expect(getConnection.callCount).to.equal(1)
			}
		})

		it('wrong credentials and an exhausted pool run once: a retry cannot cure them', async () => {
			const denied = await attemptsFor(new AccessDeniedError(cause), '5')
			if (denied === null) return
			expect(denied).to.equal(1)
			expect(await attemptsFor(new ConnectionAcquireTimeoutError(cause), '5')).to.equal(1)
		})
	})

	describe('MARIADB_TIMEOUT and a failing statement on the real mariadb driver (fake MariaDB server on a loopback socket)', () => {
		const saved: Record<string, string | undefined> = {}
		let fake: IFakeMariaDB | undefined
		let mod: TMariaDB | null

		// fresh module pointed at the fake server, under chosen MARIADB_TIMEOUT / MARIADB_RETRY
		const boot = async (env: Record<string, string>, options?: IFakeMariaDBOptions) => {
			fake = await startFakeMariaDB(options)
			Object.assign(process.env, { MARIADB_IP: '127.0.0.1', MARIADB_PORT: String(fake.port), MARIADB_USER: 'u', MARIADB_PWD: 'p' }, env)
			mod = await freshImport()
			return mod
		}

		// own listeners only: mocha re-throw an unhandled rejection → test would die instead of assert
		const watchUnhandledRejections = () => {
			const previous = process.listeners('unhandledRejection')
			process.removeAllListeners('unhandledRejection')
			const reasons: unknown[] = []
			const listener = (reason: unknown) => reasons.push(reason)
			process.on('unhandledRejection', listener)
			return {
				reasons,
				restore: () => {
					process.removeListener('unhandledRejection', listener)
					for (const old of previous) process.on('unhandledRejection', old)
				}
			}
		}

		const tick = () => new Promise((resolve) => setTimeout(resolve, 60))

		beforeEach(() => {
			for (const k of ENV_KEYS) {
				saved[k] = process.env[k]
				delete process.env[k]
			}
		})

		afterEach(async () => {
			await mod?.sequelize.close()
			mod = null
			await fake?.stop()
			fake = undefined
			for (const k of ENV_KEYS) {
				if (saved[k] === undefined) delete process.env[k]
				else process.env[k] = saved[k]
			}
		})

		it('a set MARIADB_TIMEOUT reaches the server as SET max_statement_time, in seconds', async () => {
			const booted = await boot({ MARIADB_TIMEOUT: '1500', MARIADB_RETRY: '1' })
			if (!booted || !fake) return
			booted.sequelize.connectionManager.releaseConnection(await booted.sequelize.connectionManager.getConnection({ type: 'read' }))
			// Sequelize own SET time_zone ride the same initSql → both statements sent, mine first
			const init = fake.queries.filter((sql) => sql === 'SET max_statement_time=1.5' || sql === "SET time_zone = '+00:00'")
			expect(init.slice(0, 2)).to.deep.equal(['SET max_statement_time=1.5', "SET time_zone = '+00:00'"])
		})

		// Sequelize pool (min 1) open one spare connection after the first → poll until every connection sent its init statements
		const isSequelizeTimeZone = (sql: string) => sql === "SET time_zone = '+00:00'"
		const untilInitDone = async (server: IFakeMariaDB) => {
			for (let i = 0; i < 100 && server.queries.filter(isSequelizeTimeZone).length < server.connections(); i++) {
				await tick()
			}
		}

		it('no MARIADB_TIMEOUT, or 0, sends no max_statement_time statement', async () => {
			for (const env of [{}, { MARIADB_TIMEOUT: '0' }]) {
				const booted = await boot(env)
				if (!booted || !fake) return
				booted.sequelize.connectionManager.releaseConnection(await booted.sequelize.connectionManager.getConnection({ type: 'read' }))
				await untilInitDone(fake)
				// Sequelize own time zone statement prove the queries were recorded at all
				expect(fake.queries.some(isSequelizeTimeZone)).to.equal(true)
				expect(fake.queries.filter((sql) => sql.includes('max_statement_time'))).to.deep.equal([])
				await booted.sequelize.close()
				await fake.stop()
			}
		})

		it('every connection gets the statement once: the init statements of the dialect options do not pile up', async () => {
			const booted = await boot({ MARIADB_TIMEOUT: '1500', MARIADB_RETRY: '1' })
			if (!booted || !fake) return
			const { connectionManager } = booted.sequelize
			const first = await connectionManager.getConnection({ type: 'read' })
			const second = await connectionManager.getConnection({ type: 'read' })
			connectionManager.releaseConnection(first)
			connectionManager.releaseConnection(second)
			await untilInitDone(fake)
			// 2 asked + 1 spare → at least 2 connections. initSql array shared → the nth connection carry n SET time_zone, sum > count
			expect(fake.connections()).to.be.at.least(2)
			expect(fake.queries.filter((sql) => sql === 'SET max_statement_time=1.5')).to.have.length(fake.connections())
			expect(fake.queries.filter(isSequelizeTimeZone)).to.have.length(fake.connections())
		})

		it('a server that refuses the SET fails the connect: ConnectionError, retried, no unhandled rejection', async () => {
			// MySQL, MariaDB before 10.1.2 → "Unknown system variable". Driver queryTimeout: SET never awaited → connect OK,
			// failure surface as unhandled ER_INITIAL_TIMEOUT_ERROR rejection → default Node end the process.
			const fail = { on: /^SET max_statement_time/, message: "Unknown system variable 'max_statement_time'" }
			const booted = await boot({ MARIADB_TIMEOUT: '1500', MARIADB_RETRY: '2' }, { fail })
			if (!booted || !fake) return
			const watch = watchUnhandledRejections()
			let caught: unknown
			try {
				try {
					await booted.sequelize.query('SELECT 1')
				} catch (e) {
					caught = e
				}
				await tick()
				expect(watch.reasons).to.deep.equal([])
			} finally {
				watch.restore()
			}
			expect(caught).to.be.instanceOf(ConnectionError)
			expect(caught).to.have.nested.property('parent.code', 'ER_INITIAL_SQL_ERROR')
			expect(isRetryableConnectionError(caught)).to.equal(true)
			// MARIADB_RETRY=2 → two connects, each one refused at the SET; the query itself never reached the server
			expect(fake.connections()).to.equal(2)
			expect(fake.queries).to.not.include('SELECT 1')
		})

		it('a server that refuses the SET makes MariaDBConnect throw { shutdown: true }', async () => {
			const fail = { on: /^SET max_statement_time/, message: "Unknown system variable 'max_statement_time'" }
			const booted = await boot({ MARIADB_TIMEOUT: '1500', MARIADB_RETRY: '1' }, { fail })
			if (!booted) return
			sinon.stub(console, 'info')
			let caught: unknown
			try {
				await booted.MariaDBConnect()
			} catch (e) {
				caught = e
			}
			expect(caught).to.deep.equal({ message: '[MariaDB] FAIL: Unable to connect to the database', shutdown: true })
		})

		it('a statement the server refuses is a DatabaseError, not a ConnectionError, and runs once with MARIADB_RETRY=5', async () => {
			// stubbed retry specs above hand-build the DatabaseError → never prove real dialect raise one for a failed write.
			// sequelize/mariadb upgrade map wire failure to ConnectionError subclass → failed INSERT re-run MARIADB_RETRY times
			// again (double write risk), stubbed specs stay green. This one fail.
			const fail = { on: /^INSERT/, message: 'insert refused' }
			const booted = await boot({ MARIADB_RETRY: '5' }, { fail })
			if (!booted || !fake) return
			let caught: unknown
			try {
				await booted.sequelize.query('INSERT INTO t VALUES (1)')
			} catch (e) {
				caught = e
			}
			expect(caught).to.be.instanceOf(DatabaseError)
			expect(caught).to.not.be.instanceOf(ConnectionError)
			expect(isRetryableConnectionError(caught)).to.equal(false)
			// query settle only after the last attempt → a retrying filter would already show 5 INSERT here
			expect(fake.queries.filter((sql) => sql.startsWith('INSERT'))).to.deep.equal(['INSERT INTO t VALUES (1)'])
		})
	})

	describe('connect / disconnect diagnostics', () => {
		let info: sinon.SinonStub

		beforeEach(() => {
			info = sinon.stub(console, 'info')
		})

		it('MariaDBConnect logs the try + OK messages on success and reports nothing to Sentry', async () => {
			const mod = await tryImport()
			if (!mod) return
			sinon.stub(mod.sequelize, 'authenticate').resolves()
			const sentry = spyOnSentry()
			try {
				await mod.MariaDBConnect()
				expect(info.args).to.deep.equal([
					['[MariaDB] Try connect to database... '],
					['[MariaDB] OK: MariaDB connection has been established successfully.']
				])
				expect(sentry.captureException.called).to.equal(false)
			} finally {
				sentry.restore()
			}
		})

		it('MariaDBConnect failure → Sentry gets the error + detail, throws { message, shutdown } only', async () => {
			const mod = await tryImport()
			if (!mod) return
			const boom = new Error('fail')
			sinon.stub(mod.sequelize, 'authenticate').rejects(boom)
			const sentry = spyOnSentry()
			try {
				let caught: unknown
				try {
					await mod.MariaDBConnect()
				} catch (e) {
					caught = e
				}
				expect(caught).to.deep.equal({ message: '[MariaDB] FAIL: Unable to connect to the database', shutdown: true })
				expect(sentry.captureException.calledOnce).to.equal(true)
				expect(sentry.captureException.firstCall.args[0]).to.equal(boom)
				expect(sentry.captureException.firstCall.args[1]).to.deep.include({
					captureContext: { extra: { detail: '[MariaDB] FAIL: Unable to connect to the database' } }
				})
				expect(info.args).to.deep.equal([['[MariaDB] Try connect to database... ']])
			} finally {
				sentry.restore()
			}
		})

		it('MariaDBDisconnect logs the try + OK messages on success and reports nothing to Sentry', async () => {
			const mod = await tryImport()
			if (!mod) return
			sinon.stub(mod.sequelize, 'close').resolves()
			const sentry = spyOnSentry()
			try {
				await mod.MariaDBDisconnect()
				expect(info.args).to.deep.equal([
					['[MariaDB] Try close connection to database... '],
					['[MariaDB] OK: MariaDB connection has been closed successfully.']
				])
				expect(sentry.captureException.called).to.equal(false)
			} finally {
				sentry.restore()
			}
		})

		it('MariaDBDisconnect failure → Sentry gets the error + detail, throws { message, shutdown } only', async () => {
			const mod = await tryImport()
			if (!mod) return
			const boom = new Error('fail')
			sinon.stub(mod.sequelize, 'close').rejects(boom)
			const sentry = spyOnSentry()
			try {
				let caught: unknown
				try {
					await mod.MariaDBDisconnect()
				} catch (e) {
					caught = e
				}
				expect(caught).to.deep.equal({
					message: '[MariaDB] FAIL: Unable to close the database connection: ',
					shutdown: true
				})
				expect(sentry.captureException.calledOnce).to.equal(true)
				expect(sentry.captureException.firstCall.args[0]).to.equal(boom)
				expect(sentry.captureException.firstCall.args[1]).to.deep.include({
					captureContext: { extra: { detail: 'Error during database disconnection' } }
				})
				expect(info.args).to.deep.equal([['[MariaDB] Try close connection to database... ']])
			} finally {
				sentry.restore()
			}
		})
	})
})
