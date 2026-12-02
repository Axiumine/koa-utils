// Real servers: MariaDB LTS (`MARIADB_TEST_PORT`) + MySQL 8.4 (`MYSQL_TEST_PORT`). Password `MARIADB_TEST_PASSWORD` /
// `MYSQL_TEST_PASSWORD`, database `MARIADB_TEST_DATABASE`. `yarn test:mariadb` start both in Docker + set the vars.
// Port var unset → suite pending: `this.skip()` in `before`, never early `return` (mocha count that as passed).
// Script run mocha with `--fail-zero --forbid-pending`: 0 spec matched or any spec skipped (var not reach it) → exit non-zero.
// Fake-server specs in `MariaDB.spec.mts` prove wire shapes. This file prove what a server do: errnos, abort, refusal, clamp.
// Every helper stay in this file: skipped without the vars, nothing else import it.
// Wall-clock deadlines the rows depend on (each assert carry a message naming it):
// - `until`: server state (row lock wait, SLEEP in process list) must show within 5 s = 100 polls x 50 ms.
// - limit 500 ms: `SELECT SLEEP(5)` must end under 3000 ms; `SELECT SLEEP(0.05)` must finish inside the limit (450 ms margin).
// - kill row: no second SLEEP 400 ms after the kill. First retry back-off = 100 ms, so a retry would show by then.
// - mocha timeout 20 s per spec (`.mocharc.json`).

import { isRefusedStatementTimeout } from '@private/dataSources/isRefusedStatementTimeout.mjs'
import { isRetryableConnectionError } from '@private/dataSources/isRetryableConnectionError.mjs'
import { expect } from 'chai'
import { mkdtempSync, rmSync } from 'node:fs'
import { createConnection, type Connection } from 'mariadb'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sinon from 'sinon'
import { AccessDeniedError, ConnectionError, DatabaseError, QueryTypes, UniqueConstraintError, type Transaction } from 'sequelize'

type TMariaDB = typeof import('../../dist/dataSources/MariaDB.mjs')

interface IServer {
	port: string
	password: string
}

interface IDriverError {
	errno: number
	code: string
	message: string
}

const DATABASE = process.env['MARIADB_TEST_DATABASE'] ?? ''
const MARIADB: IServer = { port: process.env['MARIADB_TEST_PORT'] ?? '', password: process.env['MARIADB_TEST_PASSWORD'] ?? '' }
const MYSQL: IServer = { port: process.env['MYSQL_TEST_PORT'] ?? '', password: process.env['MYSQL_TEST_PASSWORD'] ?? '' }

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

const STATEMENT_TIMEOUT_HINT_START = '[MariaDB] MARIADB_TIMEOUT is set and the server refused SET max_statement_time.'
const CONNECT_FAILED = { message: '[MariaDB] FAIL: Unable to connect to the database', shutdown: true }

// Fresh module instance per call (query string bust ESM cache) → module-level config re-read under chosen env.
let freshCounter = 0
const freshImport = async (): Promise<TMariaDB> =>
	(await import(`../../dist/dataSources/MariaDB.mjs?server=${++freshCounter}`)) as TMariaDB

const driverError = (error: unknown): IDriverError => (error as { parent: IDriverError }).parent

const failure = async (run: Promise<unknown>): Promise<unknown> => {
	try {
		await run
	} catch (e) {
		return e
	}
	return expect.fail('expected a rejection')
}

// error of a run, or undefined when it ended well
const settle = (run: Promise<unknown>): Promise<unknown> =>
	run.then(
		() => undefined,
		(e: unknown) => e
	)

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const until = async (check: () => Promise<boolean>, what: string) => {
	for (let attempt = 0; attempt < 100; attempt++) {
		if (await check()) return
		await pause(50)
	}
	return expect.fail(`the server never showed within 5 s (100 polls of 50 ms): ${what}`)
}

// `finished` of a transaction is set by Sequelize itself on commit / rollback, not in its typings
const finished = (transaction: Transaction) => (transaction as unknown as { finished?: string }).finished

// root login of the throwaway server. allowPublicKeyRetrieval: MySQL 8.4 default login (caching_sha2_password) need it.
const adminConnection = (server: IServer) =>
	createConnection({
		host: '127.0.0.1',
		port: Number(server.port),
		user: 'root',
		password: server.password,
		database: DATABASE,
		allowPublicKeyRetrieval: true
	})

// Boot of the package against `server`, one fresh module per call. Run from an empty directory: dotenv read `.env` of cwd
// at import, a `.env` of the tree could set MARIADB_* and break "unset" cases.
const withServer = (server: IServer) => {
	const cwd = process.cwd()
	const saved: Record<string, string | undefined> = {}
	const loaded: TMariaDB[] = []
	let emptyDir: string | undefined

	const boot = async (env: Record<string, string | undefined> = {}) => {
		emptyDir ??= mkdtempSync(join(tmpdir(), 'mariadb-server-spec-'))
		process.chdir(emptyDir)
		for (const key of ENV_KEYS) {
			saved[key] ??= process.env[key]
			delete process.env[key]
		}
		Object.assign(
			process.env,
			{
				MARIADB_IP: '127.0.0.1',
				MARIADB_PORT: server.port,
				MARIADB_USER: 'root',
				MARIADB_PWD: server.password,
				MARIADB_DBNAME: DATABASE,
				MARIADB_LOGGING: 'false',
				MARIADB_RETRY: '5'
			},
			env
		)
		// an assigned undefined would become the string 'undefined'
		for (const [key, value] of Object.entries(env)) if (value === undefined) delete process.env[key]
		const mod = await freshImport()
		loaded.push(mod)
		const getConnection = sinon.spy(mod.sequelize.connectionManager, 'getConnection')
		return { mod, sequelize: mod.sequelize, getConnection }
	}

	const release = async () => {
		sinon.restore()
		for (const mod of loaded.splice(0)) await mod.sequelize.close()
		process.chdir(cwd)
		for (const key of ENV_KEYS) {
			if (saved[key] === undefined) delete process.env[key]
			else process.env[key] = saved[key]
			delete saved[key]
		}
		if (emptyDir) rmSync(emptyDir, { recursive: true, force: true })
		emptyDir = undefined
	}

	return { boot, release }
}

describe('mariadb server — MariaDB LTS image', () => {
	const { boot, release } = withServer(MARIADB)
	let admin: Connection | undefined

	// the pool of Sequelize hold its own connections: server-side facts come from this one
	const adminQuery = async (sql: string, values?: unknown[]): Promise<Record<string, unknown>[]> =>
		(admin as Connection).query(sql, values)
	const statusCount = async (name: string) => Number((await adminQuery(`SHOW GLOBAL STATUS LIKE '${name}'`))[0]?.['Value'])

	before(async function () {
		if (!MARIADB.port) this.skip()
		admin = await adminConnection(MARIADB)
		await adminQuery('DROP TABLE IF EXISTS koa_utils_dup')
		await adminQuery('CREATE TABLE koa_utils_dup (id INT PRIMARY KEY) ENGINE=InnoDB')
		await adminQuery('DROP TABLE IF EXISTS koa_utils_lock')
		await adminQuery('CREATE TABLE koa_utils_lock (id INT PRIMARY KEY, v INT) ENGINE=InnoDB')
		await adminQuery('INSERT INTO koa_utils_lock (id, v) VALUES (1, 0), (2, 0)')
	})

	after(async () => {
		if (!admin) return
		await adminQuery('DROP TABLE IF EXISTS koa_utils_dup')
		await adminQuery('DROP TABLE IF EXISTS koa_utils_lock')
		await admin.end()
	})

	afterEach(release)

	it('is a MariaDB server', async () => {
		const [row] = await adminQuery('SELECT VERSION() AS version')
		expect(row?.['version']).to.match(/MariaDB/)
	})

	it('MARIADB_TIMEOUT=1500 sets max_statement_time to 1.5 seconds on every connection of the pool; unset leaves 0', async () => {
		const sql = 'SELECT CONNECTION_ID() AS id, @@session.max_statement_time AS seconds, SLEEP(0.3) AS slept'
		// SLEEP hold each connection → the 3 parallel statements need 3 connections
		const parallel = async (env: Record<string, string>) => {
			const { sequelize } = await boot(env)
			const results = await Promise.all(
				[1, 2, 3].map(() => sequelize.query<{ id: bigint | number; seconds: number }>(sql, { type: QueryTypes.SELECT }))
			)
			return results.flat()
		}

		const limited = await parallel({ MARIADB_TIMEOUT: '1500' })
		expect(new Set(limited.map((row) => String(row.id))).size).to.equal(3)
		expect(limited.map((row) => row.seconds)).to.deep.equal([1.5, 1.5, 1.5])

		await release()
		const unlimited = await parallel({})
		expect(new Set(unlimited.map((row) => String(row.id))).size).to.equal(3)
		expect(unlimited.map((row) => row.seconds)).to.deep.equal([0, 0, 0])
	})

	it('the statement limit ends a running statement: DatabaseError 1969, not retried, early', async () => {
		const { sequelize, getConnection } = await boot({ MARIADB_TIMEOUT: '500' })
		const started = Date.now()
		const error = await failure(sequelize.query('SELECT SLEEP(5) AS koa_utils_slow'))
		const elapsed = Date.now() - started

		expect(error).to.be.instanceOf(DatabaseError)
		expect(error).to.not.be.instanceOf(ConnectionError)
		expect(driverError(error).errno).to.equal(1969)
		expect(driverError(error).code).to.equal('ER_STATEMENT_TIMEOUT')
		expect(isRetryableConnectionError(error)).to.equal(false)
		expect(getConnection.callCount).to.equal(1)
		// server stop it near 0.5 s, far before the 5 s of the SLEEP
		expect(elapsed, 'deadline: the 500 ms limit must end SELECT SLEEP(5) in under 3000 ms').to.be.below(3000)
		// same pool still work
		expect(await sequelize.query('SELECT 1 AS one', { type: QueryTypes.SELECT })).to.deep.equal([{ one: 1 }])
	})

	it('a statement shorter than the limit runs to the end', async () => {
		const { sequelize } = await boot({ MARIADB_TIMEOUT: '500' })
		// SLEEP answer 0 when it was not cut short
		expect(
			await sequelize.query('SELECT SLEEP(0.05) AS slept', { type: QueryTypes.SELECT }),
			'deadline: SELECT SLEEP(0.05) must finish inside the 500 ms limit'
		).to.deep.equal([{ slept: 0 }])
	})

	it('a duplicate key is errno 1062, a UniqueConstraintError the filter refuses: one connection, one row', async () => {
		await adminQuery('DELETE FROM koa_utils_dup')
		await adminQuery('INSERT INTO koa_utils_dup (id) VALUES (1)')
		const { sequelize, getConnection } = await boot({ MARIADB_RETRY: '5' })
		const error = await failure(sequelize.query('INSERT INTO koa_utils_dup (id) VALUES (1)'))

		expect(error).to.be.instanceOf(UniqueConstraintError)
		expect(error).to.not.be.instanceOf(ConnectionError)
		expect(driverError(error).errno).to.equal(1062)
		expect(driverError(error).code).to.equal('ER_DUP_ENTRY')
		expect(isRetryableConnectionError(error)).to.equal(false)
		expect(getConnection.callCount).to.equal(1)
		expect(await adminQuery('SELECT COUNT(*) AS n FROM koa_utils_dup')).to.deep.equal([{ n: 1n }])
	})

	it('a deadlock is errno 1213, a DatabaseError the filter refuses: the loser is rolled back and its statement ran once', async () => {
		const { sequelize } = await boot({ MARIADB_RETRY: '5' })
		const lockRow = (transaction: Transaction, id: number) =>
			sequelize.query(`SELECT * FROM koa_utils_lock WHERE id = ${id} FOR UPDATE`, { type: QueryTypes.SELECT, transaction })
		// first query of a Sequelize instance also read the server version with a SELECT → done before the count starts
		await sequelize.query('SELECT 1 AS one', { type: QueryTypes.SELECT })
		const transactionA = await sequelize.transaction()
		const transactionB = await sequelize.transaction()
		const selectsBefore = await statusCount('Com_select')
		try {
			await lockRow(transactionA, 1)
			await lockRow(transactionB, 2)
			const waitingA = settle(lockRow(transactionA, 2))
			// live counter. NOT information_schema.INNODB_TRX: its cache is refreshed only after 100 ms without a read, polling
			// faster than that keep it stale (a wait never show)
			await until(async () => (await statusCount('Innodb_row_lock_current_waits')) > 0, 'a statement waiting for a row lock')
			// closes the cycle: A wait for B, B ask for A
			const waitingB = settle(lockRow(transactionB, 1))
			const [errorA, errorB] = await Promise.all([waitingA, waitingB])

			// server pick one victim, the other go on
			const errors = [errorA, errorB].filter((error) => error !== undefined)
			expect(errors).to.have.length(1)
			const [loserError] = errors
			const loser = errorA === undefined ? transactionB : transactionA
			const winner = errorA === undefined ? transactionA : transactionB
			expect(loserError).to.be.instanceOf(DatabaseError)
			expect(loserError).to.not.be.instanceOf(ConnectionError)
			expect(driverError(loserError).errno).to.equal(1213)
			expect(driverError(loserError).code).to.equal('ER_LOCK_DEADLOCK')
			expect(isRetryableConnectionError(loserError)).to.equal(false)
			// Sequelize rolled the transaction back itself
			expect(finished(loser)).to.equal('rollback')
			expect(finished(winner)).to.equal(undefined)
			await winner.commit()
			// 4 lock statements sent (SHOW STATUS is no SELECT), a retried loser would make 5
			expect((await statusCount('Com_select')) - selectsBefore).to.equal(4)
		} finally {
			// failed assert must not leave a transaction open: closing the pool wait for it
			for (const transaction of [transactionA, transactionB]) if (finished(transaction) === undefined) await transaction.rollback()
		}
	})

	it('a connection killed during a statement is a DatabaseError (45009), not retried: the statement is not run again', async () => {
		const { sequelize, getConnection } = await boot({ MARIADB_RETRY: '5' })
		const running =
			"SELECT ID FROM information_schema.PROCESSLIST WHERE INFO LIKE 'SELECT SLEEP(10) AS koa_utils_kill_me%' AND ID <> CONNECTION_ID()"
		const run = settle(sequelize.query('SELECT SLEEP(10) AS koa_utils_kill_me'))
		let id = 0
		await until(async () => {
			const [row] = await adminQuery(running)
			id = Number(row?.['ID'])
			return row !== undefined
		}, 'the SLEEP statement in the process list')
		await adminQuery(`KILL CONNECTION ${id}`)
		const error = await run

		expect(error).to.be.instanceOf(DatabaseError)
		expect(error).to.not.be.instanceOf(ConnectionError)
		expect(driverError(error).errno).to.equal(45009)
		expect(driverError(error).code).to.equal('ER_SOCKET_UNEXPECTED_CLOSE')
		expect(isRetryableConnectionError(error)).to.equal(false)
		expect(getConnection.callCount).to.equal(1)
		// first back-off of a retry is 100 ms → a second SLEEP would show by now
		await pause(400)
		expect(
			await adminQuery(running),
			'deadline: no second SLEEP 400 ms after the kill (first retry back-off is 100 ms)'
		).to.deep.equal([])
		expect(await sequelize.query('SELECT 1 AS one', { type: QueryTypes.SELECT })).to.deep.equal([{ one: 1 }])
	})

	it('a wrong password is errno 1045, an AccessDeniedError the filter refuses: one connection attempt', async () => {
		const { sequelize, getConnection } = await boot({ MARIADB_PWD: 'not-the-password', MARIADB_RETRY: '5' })
		const error = await failure(sequelize.query('SELECT 1 AS one'))

		expect(error).to.be.instanceOf(AccessDeniedError)
		expect(driverError(error).errno).to.equal(1045)
		expect(driverError(error).code).to.equal('ER_ACCESS_DENIED_ERROR')
		expect(isRetryableConnectionError(error)).to.equal(false)
		expect(getConnection.callCount).to.equal(1)
	})

	it('an unknown database is errno 1049, a ConnectionError the filter retries: MARIADB_RETRY attempts', async () => {
		const { sequelize, getConnection } = await boot({ MARIADB_DBNAME: 'koa_utils_no_such_db', MARIADB_RETRY: '3' })
		const error = await failure(sequelize.query('SELECT 1 AS one'))

		expect(error).to.be.instanceOf(ConnectionError)
		expect(error).to.not.be.instanceOf(AccessDeniedError)
		expect(driverError(error).errno).to.equal(1049)
		expect(driverError(error).code).to.equal('ER_BAD_DB_ERROR')
		expect(isRetryableConnectionError(error)).to.equal(true)
		expect(getConnection.callCount).to.equal(3)
	})

	it('no MARIADB_DBNAME: MariaDBConnect refuses before any connection, a query on a table is errno 1046 run once', async () => {
		sinon.stub(console, 'info')
		const errorLog = sinon.stub(console, 'error')
		const { mod, sequelize, getConnection } = await boot({ MARIADB_DBNAME: undefined })

		expect(await failure(mod.MariaDBConnect())).to.deep.equal(CONNECT_FAILED)
		expect(errorLog.args).to.deep.equal([['[MariaDB] MARIADB_DBNAME is not set']])
		expect(getConnection.callCount).to.equal(0)

		// a statement the server can answer with no database selected still work
		expect(await sequelize.query('SELECT 1 AS one', { type: QueryTypes.SELECT })).to.deep.equal([{ one: 1 }])
		getConnection.resetHistory()
		const error = await failure(sequelize.query('SELECT * FROM koa_utils_dup'))
		expect(error).to.be.instanceOf(DatabaseError)
		expect(driverError(error).errno).to.equal(1046)
		expect(driverError(error).code).to.equal('ER_NO_DB_ERROR')
		expect(getConnection.callCount).to.equal(1)
	})

	// statement the package sent for the largest MARIADB_TIMEOUT before it capped the value: the JS division, not a rounded text
	const UNCAPPED_SET = `SET max_statement_time=${9007199254740991 / 1000}`
	const initSqlOf = (mod: TMariaDB) => (mod.sequelize.options.dialectOptions as { initSql?: string }).initSql

	it('a MARIADB_TIMEOUT above the server maximum is sent as the maximum: the connect works and the limit reads 31536000 s', async () => {
		sinon.stub(console, 'info')
		// largest accepted value of the variable
		const { mod, sequelize } = await boot({ MARIADB_TIMEOUT: '9007199254740991' })
		expect(initSqlOf(mod)).to.equal('SET max_statement_time=31536000')
		await mod.MariaDBConnect()
		expect(await sequelize.query('SELECT @@session.max_statement_time AS seconds', { type: QueryTypes.SELECT })).to.deep.equal([
			{ seconds: 31536000 }
		])
	})

	it('the uncapped statement is clamped with warning 1292 in the default sql_mode and refused with errno 1231 in a strict one', async () => {
		expect(UNCAPPED_SET).to.equal('SET max_statement_time=9007199254740.99')
		const [{ mode }] = (await adminQuery('SELECT @@session.sql_mode AS mode')) as [{ mode: string }]
		try {
			await adminQuery(UNCAPPED_SET)
			const warnings = await adminQuery('SHOW WARNINGS')
			expect(warnings).to.have.length(1)
			expect(warnings[0]?.['Code']).to.equal(1292)
			expect(String(warnings[0]?.['Message'])).to.include('max_statement_time')
			expect(await adminQuery('SELECT @@session.max_statement_time AS seconds')).to.deep.equal([{ seconds: 31536000 }])

			for (const strict of ['STRICT_ALL_TABLES', 'TRADITIONAL']) {
				await adminQuery('SET max_statement_time=0')
				await adminQuery('SET SESSION sql_mode = ?', [strict])
				const error = await failure(adminQuery(UNCAPPED_SET))
				expect(error, strict).to.include({ errno: 1231, code: 'ER_WRONG_VALUE_FOR_VAR', sqlState: '42000' })
				// refused, so nothing was set
				expect(await adminQuery('SELECT @@session.max_statement_time AS seconds'), strict).to.deep.equal([{ seconds: 0 }])
			}
		} finally {
			await adminQuery('SET SESSION sql_mode = ?', [mode])
			await adminQuery('SET max_statement_time=0')
		}
	})

	it('under STRICT_ALL_TABLES the package still connects with the largest MARIADB_TIMEOUT: the limit reads 31536000 s', async () => {
		sinon.stub(console, 'info')
		const [{ mode }] = (await adminQuery('SELECT @@global.sql_mode AS mode')) as [{ mode: string }]
		// new connections take the global mode: the pool of the package gets the strict one. Restored whatever the spec does.
		await adminQuery("SET GLOBAL sql_mode = 'STRICT_ALL_TABLES'")
		try {
			// premise of the cap: the uncapped statement as init statement fails the whole connect in this mode
			const refused = await failure(
				createConnection({
					host: '127.0.0.1',
					port: Number(MARIADB.port),
					user: 'root',
					password: MARIADB.password,
					database: DATABASE,
					initSql: UNCAPPED_SET
				})
			)
			expect(refused).to.include({ code: 'ER_INITIAL_SQL_ERROR', errno: 45030 })
			expect((refused as Error).message).to.include('no: 1231')

			const { mod, sequelize } = await boot({ MARIADB_TIMEOUT: '9007199254740991' })
			await mod.MariaDBConnect()
			// premise: the connection of the package really runs in the strict mode. Sequelize adds IGNORE_SPACE to it.
			const [session] = await sequelize.query<{ mode: string }>('SELECT @@session.sql_mode AS mode', { type: QueryTypes.SELECT })
			expect(session?.mode.split(',')).to.have.members(['IGNORE_SPACE', 'STRICT_ALL_TABLES'])
			expect(await sequelize.query('SELECT @@session.max_statement_time AS seconds', { type: QueryTypes.SELECT })).to.deep.equal([
				{ seconds: 31536000 }
			])
		} finally {
			await adminQuery('SET GLOBAL sql_mode = ?', [mode])
		}
	})
})

describe('mariadb server — MySQL 8.4 image', () => {
	const { boot, release } = withServer(MYSQL)
	let admin: Connection | undefined

	const adminQuery = async (sql: string): Promise<Record<string, unknown>[]> => (admin as Connection).query(sql)
	// one full login with the public key fills the server cache of the root login: fast logins without it work after
	const warmLoginCache = async () => (await adminConnection(MYSQL)).end()

	before(async function () {
		if (!MYSQL.port) this.skip()
		admin = await adminConnection(MYSQL)
	})

	after(async () => {
		await admin?.end()
	})

	afterEach(release)

	it('is a MySQL server, not MariaDB', async () => {
		const [row] = await adminQuery('SELECT VERSION() AS version')
		expect(row?.['version']).to.be.a('string').and.not.match(/MariaDB/)
	})

	it('the server refuses SET max_statement_time: errno 1193, unknown system variable', async () => {
		const error = await failure(adminQuery('SET max_statement_time=1.5'))
		expect(error).to.include({ errno: 1193, code: 'ER_UNKNOWN_SYSTEM_VARIABLE', sqlState: 'HY000' })
		expect(String((error as Error).message)).to.include("Unknown system variable 'max_statement_time'")
	})

	it('the server knows max_execution_time, which MySQL has instead', async () => {
		// driver give a BIGINT back as bigint
		expect(await adminQuery('SELECT @@session.max_execution_time AS ms')).to.deep.equal([{ ms: 0n }])
	})

	it('without MARIADB_TIMEOUT the package connects and runs a statement once the login cache of the server is warm', async () => {
		await warmLoginCache()
		const { sequelize } = await boot({})
		expect(await sequelize.query('SELECT 1 AS one', { type: QueryTypes.SELECT })).to.deep.equal([{ one: 1 }])
	})

	it('MARIADB_TIMEOUT is refused by the server at connect: ConnectionError on each of the MARIADB_RETRY attempts, MariaDBConnect throws and logs the hint', async () => {
		await warmLoginCache()
		sinon.stub(console, 'info')
		const errorLog = sinon.stub(console, 'error')
		const { mod, sequelize, getConnection } = await boot({ MARIADB_TIMEOUT: '1500', MARIADB_RETRY: '3' })

		const error = await failure(sequelize.query('SELECT 1 AS one'))
		expect(error).to.be.instanceOf(ConnectionError)
		expect(driverError(error).errno).to.equal(45030)
		expect(driverError(error).code).to.equal('ER_INITIAL_SQL_ERROR')
		expect(driverError(error).message).to.include('no: 1193')
		expect(driverError(error).message).to.include("Unknown system variable 'max_statement_time'")
		expect(isRefusedStatementTimeout(error)).to.equal(true)
		expect(isRetryableConnectionError(error)).to.equal(true)
		expect(getConnection.callCount).to.equal(3)

		getConnection.resetHistory()
		expect(await failure(mod.MariaDBConnect())).to.deep.equal(CONNECT_FAILED)
		expect(getConnection.callCount).to.equal(3)
		expect(errorLog.callCount).to.equal(1)
		expect(String(errorLog.firstCall.args[0])).to.include(STATEMENT_TIMEOUT_HINT_START)
	})

	it('a cold login cache stops the connect before any init statement: errno 45044 on each of the MARIADB_RETRY attempts', async () => {
		// FLUSH PRIVILEGES empty the cache. The package set no ssl and no allowPublicKeyRetrieval → a fast login cannot be done
		await adminQuery('FLUSH PRIVILEGES')
		const { sequelize, getConnection } = await boot({ MARIADB_RETRY: '3' })
		const error = await failure(sequelize.query('SELECT 1 AS one'))

		expect(error).to.be.instanceOf(ConnectionError)
		expect(driverError(error).errno).to.equal(45044)
		expect(driverError(error).code).to.equal('ER_CANNOT_RETRIEVE_RSA_KEY')
		expect(isRetryableConnectionError(error)).to.equal(true)
		expect(getConnection.callCount).to.equal(3)
	})
})
