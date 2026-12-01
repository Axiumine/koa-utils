// MariaDB.mts instantiate `new Sequelize(...)` at module load → need `mariadb` driver + built `dist/`.
// Both always there: driver = devDependency, `yarn test` build `dist/` first. Import fail = real break → spec fail.
// Never catch the import, never return early: a swallowed failure turn every dependent spec green.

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

type TMariaDB = typeof import('../../dist/dataSources/MariaDB.mjs')

// Cached module → same instance as every other import without query string.
const cachedImport = (): Promise<TMariaDB> => import('../../dist/dataSources/MariaDB.mjs')

// Fresh module instance per call (query string busts ESM cache) → module-level config re-evaluated under chosen env.
let freshCounter = 0
const freshImport = async (): Promise<TMariaDB> =>
	(await import(`../../dist/dataSources/MariaDB.mjs?s6fresh=${++freshCounter}`)) as TMariaDB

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

// Exact text, no driver text: driver message can carry host + user name.
const STATEMENT_TIMEOUT_HINT =
	'[MariaDB] MARIADB_TIMEOUT is set and the server refused SET max_statement_time. It needs MariaDB 10.1.2 or later: unset MARIADB_TIMEOUT for this server.'
const CONNECT_FAILED = { message: '[MariaDB] FAIL: Unable to connect to the database', shutdown: true }
const CONNECT_LINE = '[MariaDB] Try connect to database... '

// "No driver text" must hold for EVERY console method, not only error → stub all five, pin exact args of each.
// Call after boot/freshImport: Sequelize keep the console.log it see at construct time.
const stubConsole = () => ({
	info: sinon.stub(console, 'info'),
	warn: sinon.stub(console, 'warn'),
	log: sinon.stub(console, 'log'),
	debug: sinon.stub(console, 'debug'),
	error: sinon.stub(console, 'error')
})
// args of all five methods → one deep.equal pin every line printed, driver text anywhere = fail
const printed = (c: ReturnType<typeof stubConsole>) => ({
	info: c.info.args,
	warn: c.warn.args,
	log: c.log.args,
	debug: c.debug.args,
	error: c.error.args
})

describe('MariaDB', () => {
	afterEach(() => {
		sinon.restore()
	})

	it('exports MariaDBConnect and MariaDBDisconnect as functions', async () => {
		const mod = await cachedImport()
		expect(mod.MariaDBConnect).to.be.a('function')
		expect(mod.MariaDBDisconnect).to.be.a('function')
	})

	it('MariaDBConnect resolves and returns sequelize on success', async () => {
		const mod = await cachedImport()
		// db name read from env of the machine → pin it, else result depend on dotenv file
		sinon.stub(mod.sequelize, 'getDatabaseName').returns('db_s10')
		sinon.stub(mod.sequelize, 'authenticate').resolves()
		const result = await mod.MariaDBConnect()
		expect(result).to.equal(mod.sequelize)
	})

	it('MariaDBConnect throws with shutdown:true on authenticate failure', async () => {
		const mod = await cachedImport()
		sinon.stub(mod.sequelize, 'getDatabaseName').returns('db_s10')
		const authenticate = sinon.stub(mod.sequelize, 'authenticate').rejects(new Error('fail'))
		let caught: unknown
		try {
			await mod.MariaDBConnect()
		} catch (e) {
			caught = e
		}
		// authenticate called → throw come from the connect, not from the db name check
		expect(authenticate.calledOnce).to.equal(true)
		expect(caught).to.deep.include({ shutdown: true })
	})

	it('MariaDBDisconnect resolves on success', async () => {
		const mod = await cachedImport()
		sinon.stub(mod.sequelize, 'close').resolves()
		await mod.MariaDBDisconnect()
	})

	it('MariaDBDisconnect throws with shutdown:true on close failure', async () => {
		const mod = await cachedImport()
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
			// Import itself must not throw without MARIADB_DBNAME: the check live in MariaDBConnect.
			const mod = await freshImport()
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
			const { config } = mod.sequelize
			expect(config.database).to.equal(undefined)
			expect(config.username).to.equal(undefined)
			expect(config.password).to.equal(null)
			expect(config.host).to.equal('localhost')
		})

		it('fixed options: raw queries, pool, retry backoff, dialect options', async () => {
			const mod = await freshImport()
			const { options } = mod.sequelize
			expect(options.query).to.deep.equal({ raw: true })
			expect(options.pool).to.deep.equal({ max: 13, min: 1, idle: 10000, acquire: 20000 })
			expect(options.retry).to.deep.include({ backoffBase: 100, backoffExponent: 1.1, backoffJitter: 0.1 })
			expect(options.dialectOptions).to.deep.include({ useUTC: true, skipSetTimezone: true, compress: true })
		})

		it('retry has no timeout: retry-as-promised would abandon a running query without cancelling it', async () => {
			// 3000 ms timer rejected caller promise but callback kept running → statement applied after caller saw TimeoutError
			const mod = await freshImport()
			expect(mod.sequelize.options.retry).to.not.have.property('timeout')
		})

		it('retry.match is the connection-error filter, not empty: an empty match retries every error', async () => {
			const mod = await freshImport()
			const match = mod.sequelize.options.retry?.match
			expect(match).to.be.an('array').with.length(1)
			expect(match).to.deep.equal([isRetryableConnectionError])
		})

		// MARIADB_RETRY: only digits count (else 5) · 0 and 1 → 1 attempt · above 30 → 30. One row each side of every edge.
		for (const [text, expected] of [
			[undefined, 5],
			['', 5],
			['abc', 5],
			['0', 1],
			['1', 1],
			['2', 2],
			['9', 9],
			['29', 29],
			['30', 30],
			['31', 30],
			['100', 30],
			['1000000', 30],
			['9007199254740991', 30],
			// not made of digits alone: prefix read gave 1 / 5 / 5 / 0 / 3 / -2 before, now unset → 5
			['1e3', 5],
			['5s', 5],
			[' 5', 5],
			['5 ', 5],
			['-2', 5],
			['+3', 5],
			['3.5', 5],
			['0x10', 5],
			// digits too large to be exact → unset → 5, not 30
			['9007199254740992', 5],
			['100000000000000000000', 5]
		] as const) {
			it(`retry.max is ${expected} (total attempts) for MARIADB_RETRY=${JSON.stringify(text)}`, async () => {
				if (text !== undefined) process.env['MARIADB_RETRY'] = text
				const mod = await freshImport()
				expect(mod.sequelize.options.retry?.max).to.equal(expected)
			})
		}

		// dialect options of the instance, as Sequelize spreads them into the driver
		const dialectOptionsOf = (mod: TMariaDB) => mod.sequelize.options.dialectOptions as Record<string, unknown>

		it('MARIADB_TIMEOUT unset or not a number → no init statement, no queryTimeout: no statement limit, as in effect before', async () => {
			const unset = await freshImport()
			expect(dialectOptionsOf(unset)).to.not.have.any.keys('initSql', 'queryTimeout')

			process.env['MARIADB_TIMEOUT'] = 'abc'
			const garbage = await freshImport()
			expect(dialectOptionsOf(garbage)).to.not.have.any.keys('initSql', 'queryTimeout')
		})

		for (const text of ['', '30s', '5s', '1e3', ' 5 ', '5 ', '-5', '1.5', '0x10', '100000000000000000000']) {
			it(`MARIADB_TIMEOUT=${JSON.stringify(text)} is ignored: only a string of digits counts`, async () => {
				// parseInt prefix read: '1e3' → 1, '30s' → 30 → real 1 / 30 ms limit → server abort every statement.
				process.env['MARIADB_TIMEOUT'] = text
				const mod = await freshImport()
				expect(dialectOptionsOf(mod)).to.not.have.any.keys('initSql', 'queryTimeout')
			})
		}

		it('MARIADB_TIMEOUT made of digits only is read whole, leading zeros included: 0030 ms → 0.03 s', async () => {
			process.env['MARIADB_TIMEOUT'] = '0030'
			const mod = await freshImport()
			expect(dialectOptionsOf(mod)['initSql']).to.equal('SET max_statement_time=0.03')
		})

		// server max = 31 536 000 s. Above it: default sql_mode clamp (warning 1292), strict sql_mode refuse (errno 1231) → connect fail.
		// one row per side of the cap → `Math.min` mutated to `Math.max` or to a bare division fail a row.
		for (const [text, sent] of [
			['31535999999', 'SET max_statement_time=31535999.999'],
			['31536000000', 'SET max_statement_time=31536000'],
			['31536000001', 'SET max_statement_time=31536000'],
			['9007199254740991', 'SET max_statement_time=31536000']
		] as const) {
			it(`MARIADB_TIMEOUT=${text} sends ${sent}: a value above the maximum of the server is capped at it`, async () => {
				process.env['MARIADB_TIMEOUT'] = text
				const mod = await freshImport()
				expect(dialectOptionsOf(mod)['initSql']).to.equal(sent)
			})
		}

		it('MARIADB_TIMEOUT set → one SET max_statement_time init statement in seconds, no queryTimeout, no requestTimeout', async () => {
			process.env['MARIADB_TIMEOUT'] = '1234'
			const mod = await freshImport()
			const dialectOptions = dialectOptionsOf(mod)
			expect(dialectOptions['initSql']).to.equal('SET max_statement_time=1.234')
			// queryTimeout → driver send same SET but never await it → failing SET = unhandled rejection, process end
			expect(dialectOptions).to.not.have.property('queryTimeout')
			// requestTimeout = tedious/MSSQL option, mariadb driver ignored it → MARIADB_TIMEOUT did nothing
			expect(dialectOptions).to.not.have.property('requestTimeout')

			process.env['MARIADB_TIMEOUT'] = '5000'
			const whole = await freshImport()
			expect(dialectOptionsOf(whole)['initSql']).to.equal('SET max_statement_time=5')
		})

		it('initSql is a string, never an array: Sequelize push its SET time_zone onto an array → shared array grow per connection', async () => {
			process.env['MARIADB_TIMEOUT'] = '1500'
			const mod = await freshImport()
			expect(dialectOptionsOf(mod)['initSql']).to.be.a('string')
		})

		it('MARIADB_TIMEOUT=0 sends nothing: 0 is no limit, and a server without max_statement_time stays usable', async () => {
			process.env['MARIADB_TIMEOUT'] = '0'
			const mod = await freshImport()
			expect(dialectOptionsOf(mod)).to.not.have.any.keys('initSql', 'queryTimeout')
		})

		it('MARIADB_LOGGING=false → logging false; otherwise explicit undefined key', async () => {
			process.env['MARIADB_LOGGING'] = 'false'
			const off = await freshImport()
			expect(off.sequelize.options.logging).to.equal(false)

			delete process.env['MARIADB_LOGGING']
			const on = await freshImport()
			expect(on.sequelize.options).to.have.property('logging', undefined)
		})

		it('dotenv.config() runs at load → a dotenv file in the working dir feeds the config', async () => {
			// Temp dir with a one-line dotenv file; var cleared in beforeEach so only dotenv can supply it.
			tmp = mkdtempSync(join(tmpdir(), 'mariadb-dotenv-'))
			writeFileSync(join(tmp, '.' + 'env'), 'MARIADB_DBNAME=from_dotenv_file\n')
			process.chdir(tmp)
			const mod = await freshImport()
			expect(mod.sequelize.config.database).to.equal('from_dotenv_file')
		})
	})

	describe('MariaDBConnect and the database name (fresh module, authenticate stubbed)', () => {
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

		// MARIADB_DBNAME unset or empty → connect refused before authenticate, with the same shutdown object as any failed connect
		for (const text of [undefined, '']) {
			it(`MARIADB_DBNAME=${JSON.stringify(text)} → MariaDBConnect throws { shutdown: true }, never reaches authenticate, names the variable`, async () => {
				if (text !== undefined) process.env['MARIADB_DBNAME'] = text
				const mod = await freshImport()
				const authenticate = sinon.stub(mod.sequelize, 'authenticate').resolves()
				const consoleSpies = stubConsole()
				const sentry = spyOnSentry()
				let caught: unknown
				try {
					await mod.MariaDBConnect()
				} catch (e) {
					caught = e
				} finally {
					sentry.restore()
				}
				expect(caught).to.deep.equal(CONNECT_FAILED)
				expect(authenticate.called).to.equal(false)
				// all five console methods: info = connect line, error = DBNAME line, rest silent
				expect(printed(consoleSpies)).to.deep.equal({
					info: [[CONNECT_LINE]],
					warn: [],
					log: [],
					debug: [],
					error: [['[MariaDB] MARIADB_DBNAME is not set']]
				})
				// Sentry get the cause, like any failed connect
				expect(sentry.captureException.calledOnce).to.equal(true)
				const reported = sentry.captureException.firstCall.args[0] as Error
				expect(reported).to.be.instanceOf(Error)
				expect(reported.message).to.equal('MARIADB_DBNAME is not set')
				expect(sentry.captureException.firstCall.args[1]).to.deep.include({
					captureContext: { extra: { detail: '[MariaDB] FAIL: Unable to connect to the database' } }
				})
			})
		}

		it('MARIADB_DBNAME set → MariaDBConnect authenticates once and returns sequelize, logs no error', async () => {
			process.env['MARIADB_DBNAME'] = 'db_s10'
			const mod = await freshImport()
			const authenticate = sinon.stub(mod.sequelize, 'authenticate').resolves()
			sinon.stub(console, 'info')
			const errorLog = sinon.stub(console, 'error')
			expect(await mod.MariaDBConnect()).to.equal(mod.sequelize)
			expect(authenticate.calledOnce).to.equal(true)
			expect(errorLog.called).to.equal(false)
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
			expect(await attemptsFor(new ConnectionRefusedError(cause), '3')).to.equal(3)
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
			expect(await attemptsFor(new ConnectionRefusedError(cause), '0')).to.equal(1)
			expect(await attemptsFor(new ConnectionRefusedError(cause), '1')).to.equal(1)
		})

		it('a duplicate key, a data error and a syntax error run once: they would fail the same way again', async () => {
			expect(await attemptsFor(new UniqueConstraintError({ parent: dbCause('Duplicate entry') }), '5')).to.equal(1)
			expect(await attemptsFor(new DatabaseError(dbCause('Data too long', { code: 'ER_DATA_TOO_LONG' })), '5')).to.equal(1)
			expect(await attemptsFor(new DatabaseError(dbCause('syntax', { code: 'ER_PARSE_ERROR' })), '5')).to.equal(1)
		})

		it('a deadlock runs once: a retry of one statement would leave the rolled-back transaction', async () => {
			const deadlock = await attemptsFor(new DatabaseError(dbCause('Deadlock', { errno: 1213, code: 'ER_LOCK_DEADLOCK' })), '5')
			expect(deadlock).to.equal(1)
		})

		it('a statement cut off by a lost connection runs once: it may already be committed', async () => {
			const lost = await attemptsFor(new DatabaseError(dbCause('Connection lost', { code: 'PROTOCOL_CONNECTION_LOST' })), '5')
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
			expect(await attemptsFor(new AccessDeniedError(cause), '5')).to.equal(1)
			expect(await attemptsFor(new ConnectionAcquireTimeoutError(cause), '5')).to.equal(1)
		})
	})

	describe('MARIADB_TIMEOUT and a failing statement on the real mariadb driver (fake MariaDB server on a loopback socket)', () => {
		const saved: Record<string, string | undefined> = {}
		let fake: IFakeMariaDB | undefined
		let loaded: TMariaDB | undefined

		// fresh module pointed at the fake server, under chosen MARIADB_TIMEOUT / MARIADB_RETRY. MARIADB_DBNAME always set:
		// MariaDBConnect refuse to connect without it → a spec on its failure would pass for that reason, not the one under test.
		const boot = async (env: Record<string, string>, options?: IFakeMariaDBOptions) => {
			const server = await startFakeMariaDB(options)
			fake = server
			Object.assign(
				process.env,
				{ MARIADB_IP: '127.0.0.1', MARIADB_PORT: String(server.port), MARIADB_USER: 'u', MARIADB_PWD: 'p', MARIADB_DBNAME: 'db_s10' },
				env
			)
			const mod = await freshImport()
			loaded = mod
			return { mod, server }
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
			await loaded?.sequelize.close()
			loaded = undefined
			await fake?.stop()
			fake = undefined
			for (const k of ENV_KEYS) {
				if (saved[k] === undefined) delete process.env[k]
				else process.env[k] = saved[k]
			}
		})

		it('a set MARIADB_TIMEOUT reaches the server as SET max_statement_time, in seconds', async () => {
			const { mod, server } = await boot({ MARIADB_TIMEOUT: '1500', MARIADB_RETRY: '1' })
			mod.sequelize.connectionManager.releaseConnection(await mod.sequelize.connectionManager.getConnection({ type: 'read' }))
			// Sequelize own SET time_zone ride the same initSql → both statements sent, mine first
			const init = server.queries.filter((sql) => sql === 'SET max_statement_time=1.5' || sql === "SET time_zone = '+00:00'")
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
				const { mod, server } = await boot(env)
				mod.sequelize.connectionManager.releaseConnection(await mod.sequelize.connectionManager.getConnection({ type: 'read' }))
				await untilInitDone(server)
				// Sequelize own time zone statement prove the queries were recorded at all
				expect(server.queries.some(isSequelizeTimeZone)).to.equal(true)
				expect(server.queries.filter((sql) => sql.includes('max_statement_time'))).to.deep.equal([])
				await mod.sequelize.close()
				await server.stop()
			}
		})

		it('every connection gets the statement once: the init statements of the dialect options do not pile up', async () => {
			const { mod, server } = await boot({ MARIADB_TIMEOUT: '1500', MARIADB_RETRY: '1' })
			const { connectionManager } = mod.sequelize
			const first = await connectionManager.getConnection({ type: 'read' })
			const second = await connectionManager.getConnection({ type: 'read' })
			connectionManager.releaseConnection(first)
			connectionManager.releaseConnection(second)
			await untilInitDone(server)
			// 2 asked + 1 spare → at least 2 connections. initSql array shared → the nth connection carry n SET time_zone, sum > count
			expect(server.connections()).to.be.at.least(2)
			expect(server.queries.filter((sql) => sql === 'SET max_statement_time=1.5')).to.have.length(server.connections())
			expect(server.queries.filter(isSequelizeTimeZone)).to.have.length(server.connections())
		})

		// server without the system variable: MySQL, MariaDB before 10.1.2 → ERR 1193 "Unknown system variable"
		const REFUSE_SET = { on: /^SET max_statement_time/, message: "Unknown system variable 'max_statement_time'" }

		it('a server that refuses the SET fails the connect: ConnectionError, retried, no unhandled rejection', async () => {
			// MySQL, MariaDB before 10.1.2 → "Unknown system variable". Driver queryTimeout: SET never awaited → connect OK,
			// failure surface as unhandled ER_INITIAL_TIMEOUT_ERROR rejection → default Node end the process.
			const { mod, server } = await boot({ MARIADB_TIMEOUT: '1500', MARIADB_RETRY: '2' }, { fail: REFUSE_SET })
			const watch = watchUnhandledRejections()
			let caught: unknown
			try {
				try {
					await mod.sequelize.query('SELECT 1')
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
			expect(server.connections()).to.equal(2)
			expect(server.queries).to.not.include('SELECT 1')
		})

		it('a server that refuses the SET makes MariaDBConnect throw { shutdown: true } and log one constant hint line', async () => {
			const { mod } = await boot({ MARIADB_TIMEOUT: '1500', MARIADB_RETRY: '1' }, { fail: REFUSE_SET })
			const consoleSpies = stubConsole()
			let caught: unknown
			try {
				await mod.MariaDBConnect()
			} catch (e) {
				caught = e
			}
			expect(caught).to.deep.equal(CONNECT_FAILED)
			// exactly the constant line on error, nothing on the other four: no driver text ("Unknown system variable"), no host,
			// no user, no port, on any console method
			expect(printed(consoleSpies)).to.deep.equal({
				info: [[CONNECT_LINE]],
				warn: [],
				log: [],
				debug: [],
				error: [[STATEMENT_TIMEOUT_HINT]]
			})
		})

		// no hint: variable unset, or set while the failed statement is another one (Sequelize own SET time_zone, refused with
		// the errno of an unknown variable, or aborted by the limit with errno 1969: its server text name max_statement_time too)
		const FAILED_TIME_ZONE = [
			{ name: 'refused', fail: { on: /^SET time_zone = /, message: 'time zone refused' } },
			{
				name: 'aborted by the limit (errno 1969)',
				fail: {
					on: /^SET time_zone = /,
					errno: 1969,
					sqlState: 'HY000',
					message: 'Query execution was interrupted (max_statement_time exceeded)'
				}
			}
		]
		for (const { name, fail } of FAILED_TIME_ZONE) {
			for (const env of [{}, { MARIADB_TIMEOUT: '1500' }]) {
				it(`a SET time_zone ${name} fails MariaDBConnect without the timeout hint (MARIADB_TIMEOUT ${JSON.stringify(env)})`, async () => {
					const { mod, server } = await boot({ ...env, MARIADB_RETRY: '1' }, { fail })
					const consoleSpies = stubConsole()
					let caught: unknown
					try {
						await mod.MariaDBConnect()
					} catch (e) {
						caught = e
					}
					expect(caught).to.deep.equal(CONNECT_FAILED)
					// the failed statement is Sequelize own, never the timeout one: this spec reaches the helper
					expect(server.queries.filter(isSequelizeTimeZone)).to.have.length(1)
					expect(printed(consoleSpies)).to.deep.equal({ info: [[CONNECT_LINE]], warn: [], log: [], debug: [], error: [] })
				})
			}
		}

		it('a statement the server refuses is a DatabaseError, not a ConnectionError, and runs once with MARIADB_RETRY=5', async () => {
			// stubbed retry specs above hand-build the DatabaseError → never prove real dialect raise one for a failed write.
			// sequelize/mariadb upgrade map wire failure to ConnectionError subclass → failed INSERT re-run MARIADB_RETRY times
			// again (double write risk), stubbed specs stay green. This one fail.
			const fail = { on: /^INSERT/, message: 'insert refused' }
			const { mod, server } = await boot({ MARIADB_RETRY: '5' }, { fail })
			let caught: unknown
			try {
				await mod.sequelize.query('INSERT INTO t VALUES (1)')
			} catch (e) {
				caught = e
			}
			expect(caught).to.be.instanceOf(DatabaseError)
			expect(caught).to.not.be.instanceOf(ConnectionError)
			expect(isRetryableConnectionError(caught)).to.equal(false)
			// query settle only after the last attempt → a retrying filter would already show 5 INSERT here
			expect(server.queries.filter((sql) => sql.startsWith('INSERT'))).to.deep.equal(['INSERT INTO t VALUES (1)'])
		})

		// What the real dialect raise for the server errors a consumer meet, + a socket lost mid-statement. The stubbed specs
		// above hand-build these classes; here the real driver parse real ERR packets (errno + SQL state) and Sequelize map them.
		// None is a ConnectionError → filter false → one connection, one statement, MARIADB_RETRY=5 or not. Dup key = UniqueConstraintError.
		const FAILED_STATEMENTS = [
			{
				name: 'a duplicate key (errno 1062, 23000)',
				fail: { on: /^INSERT/, errno: 1062, sqlState: '23000', message: "Duplicate entry '1' for key 'PRIMARY'" },
				kind: UniqueConstraintError,
				code: 'ER_DUP_ENTRY'
			},
			{
				name: 'a deadlock (errno 1213, 40001)',
				fail: { on: /^INSERT/, errno: 1213, sqlState: '40001', message: 'Deadlock found when trying to get lock; try restarting transaction' },
				kind: DatabaseError,
				code: 'ER_LOCK_DEADLOCK'
			},
			{
				name: 'a statement aborted by max_statement_time (errno 1969, HY000)',
				fail: { on: /^INSERT/, errno: 1969, sqlState: 'HY000', message: 'Query execution was interrupted (max_statement_time exceeded)' },
				kind: DatabaseError,
				code: 'ER_STATEMENT_TIMEOUT'
			},
			{
				name: 'a socket dropped while the statement runs',
				fail: { on: /^INSERT/, message: '', drop: true },
				kind: DatabaseError,
				code: 'ER_SOCKET_UNEXPECTED_CLOSE'
			}
		]
		for (const { name, fail, kind, code } of FAILED_STATEMENTS) {
			it(`${name} is not retried: one connection, one statement, no unhandled rejection`, async () => {
				const { mod, server } = await boot({ MARIADB_RETRY: '5' }, { fail })
				const getConnection = sinon.spy(mod.sequelize.connectionManager, 'getConnection')
				const watch = watchUnhandledRejections()
				let caught: unknown
				try {
					try {
						await mod.sequelize.query('INSERT INTO t VALUES (1)')
					} catch (e) {
						caught = e
					}
					await tick()
					expect(watch.reasons).to.deep.equal([])
				} finally {
					watch.restore()
				}
				expect(caught).to.be.instanceOf(kind)
				expect(caught).to.not.be.instanceOf(ConnectionError)
				expect(caught).to.have.nested.property('parent.code', code)
				expect(isRetryableConnectionError(caught)).to.equal(false)
				expect(getConnection.callCount).to.equal(1)
				expect(server.queries.filter((sql) => sql.startsWith('INSERT'))).to.deep.equal(['INSERT INTO t VALUES (1)'])
			})
		}
	})

	describe('connect / disconnect diagnostics', () => {
		let info: sinon.SinonStub

		beforeEach(() => {
			info = sinon.stub(console, 'info')
		})

		it('MariaDBConnect logs the try + OK messages on success and reports nothing to Sentry', async () => {
			const mod = await cachedImport()
			sinon.stub(mod.sequelize, 'getDatabaseName').returns('db_s10')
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

		it('MariaDBConnect failure → Sentry gets the error + detail, throws { message, shutdown } only, no timeout hint', async () => {
			const mod = await cachedImport()
			const boom = new Error('fail')
			sinon.stub(mod.sequelize, 'getDatabaseName').returns('db_s10')
			sinon.stub(mod.sequelize, 'authenticate').rejects(boom)
			const errorLog = sinon.stub(console, 'error')
			const sentry = spyOnSentry()
			try {
				let caught: unknown
				try {
					await mod.MariaDBConnect()
				} catch (e) {
					caught = e
				}
				expect(caught).to.deep.equal(CONNECT_FAILED)
				expect(sentry.captureException.calledOnce).to.equal(true)
				expect(sentry.captureException.firstCall.args[0]).to.equal(boom)
				expect(sentry.captureException.firstCall.args[1]).to.deep.include({
					captureContext: { extra: { detail: '[MariaDB] FAIL: Unable to connect to the database' } }
				})
				expect(info.args).to.deep.equal([['[MariaDB] Try connect to database... ']])
				// hint is for a refused SET max_statement_time only → nothing on the console for any other failure
				expect(errorLog.called).to.equal(false)
			} finally {
				sentry.restore()
			}
		})

		it('MariaDBConnect keeps the shutdown object when the rejection is not an Error (a consumer hook can reject with undefined)', async () => {
			const mod = await cachedImport()
			sinon.stub(mod.sequelize, 'getDatabaseName').returns('db_s10')
			// sinon `.rejects(undefined)` build an Error → callsFake to reject with the bare value
			sinon.stub(mod.sequelize, 'authenticate').callsFake(() => Promise.reject(undefined as unknown))
			const errorLog = sinon.stub(console, 'error')
			let caught: unknown
			try {
				await mod.MariaDBConnect()
			} catch (e) {
				caught = e
			}
			expect(caught).to.deep.equal(CONNECT_FAILED)
			expect(errorLog.called).to.equal(false)
		})

		it('MariaDBDisconnect logs the try + OK messages on success and reports nothing to Sentry', async () => {
			const mod = await cachedImport()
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
			const mod = await cachedImport()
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
