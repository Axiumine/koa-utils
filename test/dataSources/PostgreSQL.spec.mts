import { expect } from 'chai'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import sinon from 'sinon'

import { dotenvConfigRanOnFreshImport } from '../helpers/dotenvProbe.mjs'
import { startSentryCapture } from '../helpers/sentryEventCapture.mjs'

// Sentry.captureException non-stubbable in ESM (non-configurable live binding).
// Stub instance methods on pgClient/pgPool (mutable object properties).

describe('PostgreSQL', () => {
	afterEach(() => {
		sinon.restore()
	})

	it('pgPool and pgClient are exported instances', async () => {
		const { pgPool, pgClient } = await import('../../dist/dataSources/PostgreSQL.mjs')
		expect(pgPool).to.exist
		expect(pgClient).to.exist
	})

	it('PostgreSQLClientConnect succeeds and attaches listeners', async () => {
		const { pgClient, PostgreSQLClientConnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
		const connectStub = sinon.stub(pgClient, 'connect').resolves()
		// reset listeners → attach fresh
		pgClient.removeAllListeners('error')
		pgClient.removeAllListeners('notification')
		pgClient.removeAllListeners('notice')
		await PostgreSQLClientConnect()
		expect(connectStub.calledOnce).to.equal(true)
		expect(pgClient.listenerCount('error')).to.be.greaterThan(0)
		expect(pgClient.listenerCount('notification')).to.be.greaterThan(0)
		expect(pgClient.listenerCount('notice')).to.be.greaterThan(0)
	})

	it('PostgreSQLClientConnect does not add duplicate listeners on second call', async () => {
		const { pgClient, PostgreSQLClientConnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
		sinon.stub(pgClient, 'connect').resolves()
		const countBefore = pgClient.listenerCount('error')
		await PostgreSQLClientConnect()
		expect(pgClient.listenerCount('error')).to.equal(countBefore)
	})

	it('PostgreSQLClientConnect throws on connect failure', async () => {
		const { pgClient, PostgreSQLClientConnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
		sinon.stub(pgClient, 'connect').rejects(new Error('fail'))
		let caught: unknown
		try {
			await PostgreSQLClientConnect()
		} catch (e) {
			caught = e
		}
		expect(caught).to.deep.include({ shutdown: true })
	})

	it('error listener fires without throwing', async () => {
		const { pgClient, PostgreSQLClientConnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
		pgClient.removeAllListeners('error')
		sinon.stub(pgClient, 'connect').resolves()
		await PostgreSQLClientConnect()
		// Sentry.captureException non-stubbable → verify no throw
		const err = new Error('pg error')
		pgClient.emit('error', err)
	})

	it('notification listener fires without throwing', async () => {
		const { pgClient, PostgreSQLClientConnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
		pgClient.removeAllListeners('notification')
		sinon.stub(pgClient, 'connect').resolves()
		await PostgreSQLClientConnect()
		pgClient.emit('notification', { channel: 'test', payload: 'data' })
	})

	it('notice listener fires without throwing', async () => {
		const { pgClient, PostgreSQLClientConnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
		pgClient.removeAllListeners('notice')
		sinon.stub(pgClient, 'connect').resolves()
		await PostgreSQLClientConnect()
		pgClient.emit('notice', 'some notice')
	})

	it('PostgreSQLClientDisconnect resolves on success', async () => {
		const { pgClient, PostgreSQLClientDisconnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
		const endStub = sinon.stub(pgClient, 'end').resolves()
		await PostgreSQLClientDisconnect()
		expect(endStub.calledOnce).to.equal(true)
	})

	it('PostgreSQLClientDisconnect throws on failure', async () => {
		const { pgClient, PostgreSQLClientDisconnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
		sinon.stub(pgClient, 'end').rejects(new Error('end fail'))
		let caught: unknown
		try {
			await PostgreSQLClientDisconnect()
		} catch (e) {
			caught = e
		}
		expect(caught).to.deep.include({ shutdown: true })
	})

	it('PostgreSQLPoolDisconnect resolves on success', async () => {
		const { pgPool, PostgreSQLPoolDisconnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
		const endStub = sinon.stub(pgPool, 'end').resolves()
		await PostgreSQLPoolDisconnect()
		expect(endStub.calledOnce).to.equal(true)
	})

	it('PostgreSQLPoolDisconnect throws on failure', async () => {
		const { pgPool, PostgreSQLPoolDisconnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
		sinon.stub(pgPool, 'end').rejects(new Error('pool end fail'))
		let caught: unknown
		try {
			await PostgreSQLPoolDisconnect()
		} catch (e) {
			caught = e
		}
		expect(caught).to.deep.include({ shutdown: true })
	})

	describe('mutation guards', () => {
		const ENV_KEYS = [
			'POSTGRESQL_USER',
			'POSTGRESQL_PWD',
			'POSTGRESQL_HOST',
			'POSTGRESQL_PORT',
			'POSTGRESQL_DBNAME',
			'POSTGRESQL_POOL_MAX',
			'POSTGRESQL_IDLE_TIMEOUT'
		] as const
		const url = new URL('../../dist/dataSources/PostgreSQL.mjs', import.meta.url).href
		let seq = 0
		let savedEnv: Record<string, string | undefined>

		beforeEach(() => {
			savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
		})

		afterEach(() => {
			for (const k of ENV_KEYS) {
				if (savedEnv[k] === undefined) delete process.env[k]
				else process.env[k] = savedEnv[k]
			}
		})

		// pgClient with no listeners, connect stubbed → fresh listener attach
		const connectFresh = async () => {
			const { pgClient, PostgreSQLClientConnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
			pgClient.removeAllListeners('error')
			pgClient.removeAllListeners('notification')
			pgClient.removeAllListeners('notice')
			sinon.stub(pgClient, 'connect').resolves()
			return { pgClient, PostgreSQLClientConnect }
		}

		it('builds pgClient and pgPool from the POSTGRESQL_* env vars', async () => {
			process.env['POSTGRESQL_USER'] = 'probe_user'
			process.env['POSTGRESQL_PWD'] = 'probe_pwd'
			process.env['POSTGRESQL_HOST'] = 'probe.host.invalid'
			process.env['POSTGRESQL_PORT'] = '5499'
			process.env['POSTGRESQL_DBNAME'] = 'probe_db'
			process.env['POSTGRESQL_POOL_MAX'] = '7'
			process.env['POSTGRESQL_IDLE_TIMEOUT'] = '1234'
			const fresh = (await import(`${url}?cfg=${++seq}`)) as typeof import('../../dist/dataSources/PostgreSQL.mjs')

			expect(fresh.pgClient.user).to.equal('probe_user')
			expect(fresh.pgClient.password).to.equal('probe_pwd')
			expect(fresh.pgClient.host).to.equal('probe.host.invalid')
			expect(fresh.pgClient.port).to.equal(5499)
			expect(fresh.pgClient.database).to.equal('probe_db')

			const opts = (fresh.pgPool as unknown as { options: Record<string, unknown> }).options
			expect(opts).to.include({
				user: 'probe_user',
				password: 'probe_pwd',
				host: 'probe.host.invalid',
				port: 5499,
				database: 'probe_db',
				max: 7,
				idleTimeoutMillis: 1234
			})
		})

		it('loads the dotenv file when the module is evaluated', async () => {
			expect(await dotenvConfigRanOnFreshImport(url)).to.equal(true)
		})

		it('pool idle-client error logs it then exits the process with -1', async () => {
			const { pgPool } = await import('../../dist/dataSources/PostgreSQL.mjs')
			const errorLog = sinon.stub(console, 'error')
			const exit = sinon.stub(process, 'exit')
			const err = new Error('idle boom')
			pgPool.emit('error', err)
			expect(errorLog.calledOnceWithExactly('Unexpected error on idle client', err)).to.equal(true)
			expect(exit.calledOnceWithExactly(-1)).to.equal(true)
		})

		it('connect logs progress and success messages', async () => {
			const { PostgreSQLClientConnect } = await connectFresh()
			const info = sinon.stub(console, 'info')
			await PostgreSQLClientConnect()
			expect(info.getCalls().map((c) => c.args)).to.deep.equal([
				['[PostgreSQL Client] Try connect to database... '],
				['[PostgreSQL Client] OK: PostgreSQL connection has been established successfully.']
			])
		})

		it('connect failure throws the prefixed message with shutdown flag', async () => {
			const { pgClient, PostgreSQLClientConnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
			sinon.stub(console, 'info')
			sinon.stub(pgClient, 'connect').rejects(new Error('fail'))
			let caught: unknown
			try {
				await PostgreSQLClientConnect()
			} catch (e) {
				caught = e
			}
			expect(caught).to.deep.equal({
				message: '[PostgreSQL Client] FAIL: Unable to connect to the database: Error: fail',
				shutdown: true
			})
		})

		it('calling connect twice attaches each of error, notification, notice once', async () => {
			const { pgClient, PostgreSQLClientConnect } = await connectFresh()
			sinon.stub(console, 'info')
			await PostgreSQLClientConnect()
			await PostgreSQLClientConnect()
			expect(pgClient.listenerCount('error')).to.equal(1)
			expect(pgClient.listenerCount('notification')).to.equal(1)
			expect(pgClient.listenerCount('notice')).to.equal(1)
		})

		it('error listener logs the fixed message with the cause and reports the error to Sentry with detail', async () => {
			const { pgClient, PostgreSQLClientConnect } = await connectFresh()
			sinon.stub(console, 'info')
			await PostgreSQLClientConnect()
			const errorLog = sinon.stub(console, 'error')
			const capture = startSentryCapture()
			try {
				pgClient.emit('error', new Error('pg error'))
			} finally {
				await capture.stop()
			}
			expect(errorLog.args).to.deep.equal([['[PostgreSQL Client] something bad has happened!', 'pg error']])
			expect(capture.events).to.have.length(1)
			expect(capture.events[0]?.exception?.values?.[0]).to.deep.include({ type: 'Error', value: 'pg error' })
			expect(capture.events[0]?.extra).to.deep.include({ detail: '[PostgreSQL Client] something bad has happened!' })
		})

		it('error listener logs the cause of a connection drop even when Sentry is absent', async () => {
			// Sentry never init'd in suite → capture no-op → console line is the only trace of the cause
			const { pgClient, PostgreSQLClientConnect } = await connectFresh()
			sinon.stub(console, 'info')
			await PostgreSQLClientConnect()
			const errorLog = sinon.stub(console, 'error')
			const drop = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })

			pgClient.emit('error', drop)

			expect(errorLog.calledOnce).to.equal(true)
			expect(errorLog.firstCall.args).to.deep.equal(['[PostgreSQL Client] something bad has happened!', 'read ECONNRESET'])
		})

		it('error listener logs an AggregateError with an empty message by the messages of the errors it holds', async () => {
			// unit case on emitted value: message '', code ECONNREFUSED → listener use inner messages → line must not end empty.
			// pg never emit this for connect failure: connect() reject, listener attached only after connect() resolve.
			const { pgClient, PostgreSQLClientConnect } = await connectFresh()
			sinon.stub(console, 'info')
			await PostgreSQLClientConnect()
			const errorLog = sinon.stub(console, 'error')
			const refused = Object.assign(
				new AggregateError([new Error('connect ECONNREFUSED ::1:5432'), new Error('connect ECONNREFUSED 127.0.0.1:5432')]),
				{ code: 'ECONNREFUSED' }
			)

			pgClient.emit('error', refused)

			expect(errorLog.args).to.deep.equal([
				['[PostgreSQL Client] something bad has happened!', 'connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432']
			])
		})

		it('error listener logs a fixed placeholder, never the value, for a non-Error', async () => {
			const { pgClient, PostgreSQLClientConnect } = await connectFresh()
			sinon.stub(console, 'info')
			await PostgreSQLClientConnect()
			const errorLog = sinon.stub(console, 'error')

			pgClient.emit('error', { options: { password: 'hunter2' } })

			expect(errorLog.args).to.deep.equal([['[PostgreSQL Client] something bad has happened!', 'not an Error']])
		})

		it('notification listener logs and reports the channel and the payload length, never the payload', async () => {
			// NOTIFY often carry a whole row (row_to_json(NEW)::text) → personal data into the log and Sentry. Length only.
			const { pgClient, PostgreSQLClientConnect } = await connectFresh()
			// all five console methods stubbed → payload can leak through none of them. Listener print via info only → rest silent.
			const info = sinon.stub(console, 'info')
			const silent = {
				log: sinon.stub(console, 'log'),
				warn: sinon.stub(console, 'warn'),
				error: sinon.stub(console, 'error'),
				debug: sinon.stub(console, 'debug')
			}
			await PostgreSQLClientConnect()
			for (const spy of [info, ...Object.values(silent)]) spy.resetHistory()
			const capture = startSentryCapture()
			try {
				pgClient.emit('notification', { channel: 'chan1', payload: '{"email":"a@b.c"}' })
			} finally {
				await capture.stop()
			}
			expect(info.getCalls().map((c) => c.args)).to.deep.equal([
				['[PostgreSQL Client]', 'chan1'],
				['[PostgreSQL Client]', 'payload length', 17]
			])
			expect({ log: silent.log.args, warn: silent.warn.args, error: silent.error.args, debug: silent.debug.args }).to.deep.equal({
				log: [],
				warn: [],
				error: [],
				debug: []
			})
			expect(capture.events).to.have.length(1)
			expect(capture.events[0]).to.deep.include({
				message: '[PostgreSQL Client] notification: chan1',
				level: 'warning'
			})
			expect(capture.events[0]?.extra).to.deep.equal({ channel: 'chan1', payloadLength: 17 })
			// args of all five console methods + whole event: payload text nowhere
			const everyArg = [info.args, silent.log.args, silent.warn.args, silent.error.args, silent.debug.args]
			expect(JSON.stringify([everyArg, capture.events])).to.not.include('a@b.c')
		})

		it('notification listener reports length 0 for an empty payload and for a missing one', async () => {
			const { pgClient, PostgreSQLClientConnect } = await connectFresh()
			const info = sinon.stub(console, 'info')
			await PostgreSQLClientConnect()
			for (const payload of ['', undefined]) {
				info.resetHistory()
				const capture = startSentryCapture()
				try {
					pgClient.emit('notification', { channel: 'chan2', payload })
				} finally {
					await capture.stop()
				}
				expect(info.getCalls().map((c) => c.args)).to.deep.equal([
					['[PostgreSQL Client]', 'chan2'],
					['[PostgreSQL Client]', 'payload length', 0]
				])
				expect(capture.events[0]?.extra).to.deep.equal({ channel: 'chan2', payloadLength: 0 })
			}
		})

		it('a notification listener of the consumer, registered before connect, replaces the default one', async () => {
			// guard `listenerCount('notification')` → doc tell consumer this is the way to read payloads on their own terms
			const { pgClient, PostgreSQLClientConnect } = await connectFresh()
			const own = sinon.stub()
			pgClient.on('notification', own)
			const info = sinon.stub(console, 'info')
			await PostgreSQLClientConnect()
			info.resetHistory()
			const capture = startSentryCapture()
			try {
				pgClient.emit('notification', { channel: 'chan3', payload: 'pay3' })
			} finally {
				await capture.stop()
			}
			expect(pgClient.listenerCount('notification')).to.equal(1)
			expect(own.calledOnceWithExactly({ channel: 'chan3', payload: 'pay3' })).to.equal(true)
			expect(info.called).to.equal(false)
			expect(capture.events).to.deep.equal([])
		})

		it('notice listener reports a warning with the notice text', async () => {
			const { pgClient, PostgreSQLClientConnect } = await connectFresh()
			sinon.stub(console, 'info')
			await PostgreSQLClientConnect()
			const capture = startSentryCapture()
			try {
				// pg emit `NoticeMessage` obj, no `toString` → text live in `.message`
				pgClient.emit('notice', { name: 'notice', length: 0, message: 'some notice' })
			} finally {
				await capture.stop()
			}
			expect(capture.events).to.have.length(1)
			expect(capture.events[0]).to.deep.include({ message: '[PostgreSQL Client] notice: some notice', level: 'warning' })
		})

		it('disconnect logs progress and success, failure throws prefixed message', async () => {
			const { pgClient, PostgreSQLClientDisconnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
			const info = sinon.stub(console, 'info')
			const end = sinon.stub(pgClient, 'end')
			end.resolves()
			await PostgreSQLClientDisconnect()
			expect(info.getCalls().map((c) => c.args)).to.deep.equal([
				['[PostgreSQL Client] Try close connection to database... '],
				['[PostgreSQL Client] OK: PostgreSQL connection has been closed successfully.']
			])
			end.rejects(new Error('end fail'))
			let caught: unknown
			try {
				await PostgreSQLClientDisconnect()
			} catch (e) {
				caught = e
			}
			expect(caught).to.deep.equal({
				message: '[PostgreSQL Client] FAIL: Unable to close the database connection: Error: end fail',
				shutdown: true
			})
		})

		it('pool disconnect logs progress and success, failure throws prefixed message', async () => {
			const { pgPool, PostgreSQLPoolDisconnect } = await import('../../dist/dataSources/PostgreSQL.mjs')
			const log = sinon.stub(console, 'log')
			const info = sinon.stub(console, 'info')
			const end = sinon.stub(pgPool, 'end')
			end.resolves()
			await PostgreSQLPoolDisconnect()
			expect(log.getCalls().map((c) => c.args)).to.deep.equal([['[PostgreSQL Pool] Try close connection to database... ']])
			expect(info.getCalls().map((c) => c.args)).to.deep.equal([
				['[PostgreSQL Pool] OK: PostgreSQL connection has been closed successfully.']
			])
			end.rejects(new Error('pool end fail'))
			let caught: unknown
			try {
				await PostgreSQLPoolDisconnect()
			} catch (e) {
				caught = e
			}
			expect(caught).to.deep.equal({
				message: '[PostgreSQL Pool] FAIL: Unable to close the database connection: Error: pool end fail',
				shutdown: true
			})
		})
	})

	describe('unset env → driver defaults, never the string "undefined"', () => {
		const KEYS = [
			'POSTGRESQL_USER',
			'POSTGRESQL_PWD',
			'POSTGRESQL_HOST',
			'POSTGRESQL_PORT',
			'POSTGRESQL_DBNAME',
			'POSTGRESQL_POOL_MAX',
			'POSTGRESQL_IDLE_TIMEOUT',
			'PGUSER',
			'PGPASSWORD',
			'PGHOST',
			'PGPORT',
			'PGDATABASE'
		] as const
		const url = new URL('../../dist/dataSources/PostgreSQL.mjs', import.meta.url).href
		let seq = 0
		let saved: Record<string, string | undefined>

		beforeEach(() => {
			saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
			for (const k of KEYS) delete process.env[k]
		})

		afterEach(() => {
			for (const k of KEYS) {
				if (saved[k] === undefined) delete process.env[k]
				else process.env[k] = saved[k]
			}
		})

		const loadFresh = async () => (await import(`${url}?unset=${++seq}`)) as typeof import('../../dist/dataSources/PostgreSQL.mjs')
		const poolOptions = (pool: unknown) => (pool as { options: Record<string, unknown> }).options

		it('libpq PG* variables apply when POSTGRESQL_* is unset', async () => {
			process.env['PGUSER'] = 'app_role'
			process.env['PGPASSWORD'] = 'app_secret'
			process.env['PGHOST'] = 'db.internal.example'
			process.env['PGPORT'] = '6543'
			process.env['PGDATABASE'] = 'appdb'

			const { pgClient, pgPool } = await loadFresh()

			expect(pgClient.user).to.equal('app_role')
			expect(pgClient.password).to.equal('app_secret')
			expect(pgClient.host).to.equal('db.internal.example')
			expect(pgClient.port).to.equal(6543)
			expect(pgClient.database).to.equal('appdb')
			expect(poolOptions(pgPool)).to.include({ user: undefined, password: undefined, host: undefined, database: undefined })
		})

		it('an unset POSTGRESQL_DBNAME gives the pg default, the user name, not "undefined"', async () => {
			process.env['POSTGRESQL_USER'] = 'app_role'

			const { pgClient } = await loadFresh()

			expect(pgClient.user).to.equal('app_role')
			expect(pgClient.database).to.equal('app_role')
		})

		it('with nothing set pgClient gets the pg defaults and pgPool gets no connection setting', async () => {
			const { pgClient, pgPool } = await loadFresh()

			expect(pgClient.host).to.equal('localhost')
			expect(pgClient.port).to.equal(5432)
			expect(pgClient.user).to.not.equal('undefined')
			expect(pgClient.password).to.not.equal('undefined')
			expect(pgClient.database).to.not.equal('undefined')
			const opts = poolOptions(pgPool)
			for (const key of ['user', 'password', 'host', 'port', 'database']) {
				expect(opts[key], key).to.equal(undefined)
			}
		})

		it('POSTGRESQL_* wins over PG* when both are set', async () => {
			process.env['PGHOST'] = 'from-pg-var.example'
			process.env['POSTGRESQL_HOST'] = 'from-postgresql-var.example'

			const { pgClient, pgPool } = await loadFresh()

			expect(pgClient.host).to.equal('from-postgresql-var.example')
			expect(poolOptions(pgPool)['host']).to.equal('from-postgresql-var.example')
		})

		it('an unset POSTGRESQL_IDLE_TIMEOUT keeps the pg-pool default of 10 s, so idle clients are evicted', async () => {
			const { pgPool } = await loadFresh()

			expect(poolOptions(pgPool)['idleTimeoutMillis']).to.equal(10000)
		})

		it('a POSTGRESQL_IDLE_TIMEOUT that is not a number keeps the default of 10 s', async () => {
			process.env['POSTGRESQL_IDLE_TIMEOUT'] = 'abc'

			const { pgPool } = await loadFresh()

			expect(poolOptions(pgPool)['idleTimeoutMillis']).to.equal(10000)
		})

		it('POSTGRESQL_IDLE_TIMEOUT=0 stays 0, so the operator can still switch the eviction off', async () => {
			process.env['POSTGRESQL_IDLE_TIMEOUT'] = '0'

			const { pgPool } = await loadFresh()

			expect(poolOptions(pgPool)['idleTimeoutMillis']).to.equal(0)
		})

		it('POSTGRESQL_IDLE_TIMEOUT=1234 is used as set', async () => {
			process.env['POSTGRESQL_IDLE_TIMEOUT'] = '1234'

			const { pgPool } = await loadFresh()

			expect(poolOptions(pgPool)['idleTimeoutMillis']).to.equal(1234)
		})

		it('POSTGRESQL_POOL_MAX unset or not a number keeps the pg-pool default of 10, a number is used as set', async () => {
			const unset = await loadFresh()
			expect(poolOptions(unset.pgPool)['max']).to.equal(10)

			process.env['POSTGRESQL_POOL_MAX'] = 'abc'
			const garbage = await loadFresh()
			expect(poolOptions(garbage.pgPool)['max']).to.equal(10)

			process.env['POSTGRESQL_POOL_MAX'] = '7'
			const set = await loadFresh()
			expect(poolOptions(set.pgPool)['max']).to.equal(7)
		})
	})

	describe('pgClient is single-use', () => {
		// 1 test pin the claim in docs/code/data-sources.md: pg refuse 2nd connect() on same client.
		// Fresh module + real loopback socket on closed port → 1st connect fail ECONNREFUSED, no mock hides it.
		const KEYS = ['POSTGRESQL_HOST', 'POSTGRESQL_PORT'] as const
		const url = new URL('../../dist/dataSources/PostgreSQL.mjs', import.meta.url).href
		let saved: Record<string, string | undefined>

		beforeEach(() => {
			saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
		})

		afterEach(() => {
			for (const k of KEYS) {
				if (saved[k] === undefined) delete process.env[k]
				else process.env[k] = saved[k]
			}
		})

		const closedPort = async () => {
			const server = createServer()
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
			const { port } = server.address() as AddressInfo
			await new Promise<void>((resolve) => server.close(() => resolve()))
			return port
		}

		it('a failed connect cannot be retried: the second PostgreSQLClientConnect throws "already been connected"', async () => {
			process.env['POSTGRESQL_HOST'] = '127.0.0.1'
			process.env['POSTGRESQL_PORT'] = String(await closedPort())
			sinon.stub(console, 'info')
			const { PostgreSQLClientConnect } = (await import(`${url}?single=1`)) as typeof import('../../dist/dataSources/PostgreSQL.mjs')

			const attempt = async () => {
				try {
					await PostgreSQLClientConnect()
				} catch (e) {
					return e as { message: string; shutdown: boolean }
				}
				return undefined
			}
			const first = await attempt()
			const second = await attempt()

			expect(first?.shutdown).to.equal(true)
			expect(first?.message).to.contain('ECONNREFUSED')
			expect(second?.shutdown).to.equal(true)
			expect(second?.message).to.contain('Client has already been connected. You cannot reuse a client.')
		})
	})
})
